import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import worker from '../../worker/index.js';

class TestDatabase {
  constructor() {
    this.sql = new DatabaseSync(':memory:');
    for (const migration of ['0001_d1_foundation.sql', '0003_user_activity.sql', '0004_manual_crypto_deposits.sql', '0008_investment_ledger.sql']) {
      this.sql.exec(readFileSync(new URL(`../../d1-migrations/${migration}`, import.meta.url), 'utf8'));
    }
  }

  prepare(sql) {
    const database = this.sql;
    return {
      values: [],
      bind(...values) {
        this.values = values;
        return this;
      },
      async first() {
        return database.prepare(sql).get(...this.values) || null;
      },
      async all() {
        return { results: database.prepare(sql).all(...this.values) };
      },
      async run() {
        const statement = database.prepare(sql);
        if (/\bRETURNING\b/i.test(sql)) {
          const results = statement.all(...this.values);
          return { results, meta: { changes: results.length } };
        }
        const result = statement.run(...this.values);
        return { meta: { changes: Number(result.changes) } };
      },
    };
  }

  async batch(statements) {
    this.sql.exec('BEGIN');
    try {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      this.sql.exec('COMMIT');
      return results;
    } catch (error) {
      this.sql.exec('ROLLBACK');
      throw error;
    }
  }
}

const db = new TestDatabase();
const migrationDb = new DatabaseSync(':memory:');
migrationDb.exec(readFileSync(new URL('../../d1-migrations/0001_d1_foundation.sql', import.meta.url), 'utf8'));
migrationDb.prepare(`
  INSERT INTO investment_tiers (id, name, tier_level, percent_return, duration_days, min_investment, max_investment)
  VALUES (4, 'Diamond', 4, 640, 21, 25000, 49999)
`).run();
 migrationDb.prepare(`
  INSERT INTO plans (id, name, min_amount, max_amount, duration_days, total_return)
  VALUES (4, 'Diamond', 25000, 50000, 21, 640)
`).run();
migrationDb.exec(readFileSync(new URL('../../d1-migrations/0044_bot_trading_minimums.sql', import.meta.url), 'utf8'));
assert.equal(
  migrationDb.prepare('SELECT max_investment FROM investment_tiers WHERE id = 4').get().max_investment,
  50000,
  'the migration must not set the NOT NULL tier cap to NULL',
);
assert.equal(migrationDb.prepare('SELECT max_amount FROM plans WHERE id = 4').get().max_amount, null);
migrationDb.close();
const userId = 'bot-smoke-user';
const sessionToken = 'bot-smoke-session';
const tokenHash = Buffer.from(await crypto.subtle.digest(
  'SHA-256',
  new TextEncoder().encode(sessionToken),
)).toString('base64url');

db.sql.prepare(`
  INSERT INTO auth_users (id, email, password_hash, email_verified_at)
  VALUES (?, ?, 'test-only', CURRENT_TIMESTAMP)
`).run(userId, 'bot-smoke@example.test');
db.sql.prepare(`
  INSERT INTO auth_sessions (id, user_id, expires_at)
  VALUES (?, ?, '2099-01-01')
`).run(tokenHash, userId);
db.sql.prepare(`
  INSERT INTO wallets (user_id, currency, available)
  VALUES (?, 'USD', 200000)
`).run(userId);

const stalePlans = [
  ['Starter', 'Old starter', 200, 999, 6, 275],
  ['Premium', 'Old premium', 1000, 4900, 9, 357],
  ['Gold', 'Old gold', 5000, 24900, 14, 480],
  ['Diamond', 'Old diamond', 25000, 49999, 21, 640],
];
for (const [index, [name, tagline, min, max, duration, totalReturn]] of stalePlans.entries()) {
  db.sql.prepare(`
    INSERT INTO plans (id, name, tagline, min_amount, max_amount, daily_rate, duration_days, total_return)
    VALUES (?, ?, ?, ?, ?, 2, ?, ?)
  `).run(index + 1, name, tagline, min, max, duration, totalReturn);
}

const staleTiers = [
  ['Starter', 1, 275, 6, 200, 999],
  ['Premium', 2, 357, 9, 1000, 4900],
  ['Gold', 3, 480, 14, 5000, 24900],
  ['Diamond', 4, 640, 21, 25000, 49999],
];
for (const [name, level, percent, duration, min, max] of staleTiers) {
  db.sql.prepare(`
    INSERT INTO investment_tiers (name, tier_level, percent_return, duration_days, min_investment, max_investment)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(name, level, percent, duration, min, max);
}

async function deploy(product, amount) {
  return worker.fetch(new Request('https://app.test/api/investments', {
    method: 'POST',
    headers: {
      cookie: `apex_session=${sessionToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ plan_id: product, amount }),
  }), { DB: db });
}

const planRanges = [
  { id: 1, minimum: 1000, maximum: 4999, name: 'Pulse Scalper' },
  { id: 2, minimum: 5000, maximum: 24999, name: 'Momentum Grid' },
  { id: 3, minimum: 25000, maximum: 49999, name: 'Trend Engine' },
  { id: 4, minimum: 50000, maximum: null, name: 'Quant Alpha' },
];

const tiersResponse = await worker.fetch(new Request('https://app.test/api/investment-tiers'), { DB: db });
assert.equal(tiersResponse.status, 200);
assert.deepEqual((await tiersResponse.json()).map(({ name, min_investment, max_investment }) => ({
  name,
  min_investment,
  max_investment,
})), [
  { name: 'Pulse Scalper', min_investment: 1000, max_investment: 4999 },
  { name: 'Momentum Grid', min_investment: 5000, max_investment: 24999 },
  { name: 'Trend Engine', min_investment: 25000, max_investment: 49999 },
  { name: 'Quant Alpha', min_investment: 50000, max_investment: null },
]);

const belowMinimum = await deploy(1, 999);
assert.equal(belowMinimum.status, 400);
assert.match((await belowMinimum.json()).error, /Minimum investment is \$1000/);

for (const plan of planRanges) {
  const response = await deploy(plan.id, plan.minimum);
  assert.equal(response.status, 201, `${plan.name} should accept its minimum despite stale stored bounds`);
  const investment = await response.json();
  assert.equal(investment.plan_name, plan.name);
  assert.equal(investment.amount, plan.minimum);
}

const uncappedQuantAlpha = await deploy(4, 60000);
assert.equal(uncappedQuantAlpha.status, 201, 'Quant Alpha must accept amounts above its database placeholder cap');

for (const plan of planRanges.slice(0, 3)) {
  const response = await deploy(plan.id, plan.maximum + 1);
  assert.equal(response.status, 400, `${plan.name} should reject amounts beyond its range`);
}

const staleTierDeploy = await worker.fetch(new Request('https://app.test/api/investments', {
  method: 'POST',
  headers: {
    cookie: `apex_session=${sessionToken}`,
    'content-type': 'application/json',
  },
  body: JSON.stringify({ tier_id: 1, amount: 1000 }),
}), { DB: db });
assert.equal(staleTierDeploy.status, 201, 'legacy Pulse Scalper tier must not reject $1,000 due to a stored $999 maximum');
assert.equal((await staleTierDeploy.json()).plan_name, 'Pulse Scalper');

const wallet = db.sql.prepare('SELECT available FROM wallets WHERE user_id = ? AND currency = ?').get(userId, 'USD');
assert.equal(wallet.available, 58000, 'only valid plan and tier deployments debit the wallet');
console.log('BOT_INVESTMENT_API_SMOKE_TESTS_PASSED');
