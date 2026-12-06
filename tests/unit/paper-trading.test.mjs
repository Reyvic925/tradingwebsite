import { tradingSnapshot } from '../../worker/advanced-trading.js';
import { clearQuoteCache } from '../../worker/market-quotes.js';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { handlePaperTradingRequest, runPaperTradingTick } from '../../worker/paper-trading.js';

class SqliteStatement {
  constructor(db, sql) {
    this.db = db;
    this.sql = sql;
    this.values = [];
  }

  bind(...values) {
    this.values = values;
    return this;
  }

  async first() {
    return this.db.prepare(this.sql).get(...this.values) || null;
  }

  async all() {
    return { results: this.db.prepare(this.sql).all(...this.values) };
  }

  async run() {
    const result = this.db.prepare(this.sql).run(...this.values);
    return { success: true, meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid || 0) } };
  }
}

class D1TestDatabase {
  constructor() {
    this.sqlite = new DatabaseSync(':memory:');
    this.sqlite.exec('PRAGMA foreign_keys = ON');
    this.sqlite.exec(`
      CREATE TABLE auth_users (id TEXT PRIMARY KEY, email TEXT, created_at TEXT, email_verified_at TEXT);
      CREATE TABLE auth_sessions (id TEXT PRIMARY KEY, user_id TEXT, expires_at TEXT);
      CREATE TABLE wallets(user_id TEXT,currency TEXT DEFAULT 'USD',available REAL DEFAULT 0,reserved REAL DEFAULT 0,locked_balance REAL DEFAULT 0,UNIQUE(user_id,currency));
      CREATE TABLE markets (id INTEGER PRIMARY KEY, symbol TEXT, name TEXT, asset_class TEXT,
        price REAL, change_24h REAL, volume REAL, high_24h REAL, low_24h REAL);
    `);
    this.sqlite.exec(readFileSync(new URL('../../d1-migrations/0017_paper_trading_ledger.sql', import.meta.url), 'utf8'));
    this.sqlite.exec(readFileSync(new URL('../../d1-migrations/0023_advanced_paper_trading.sql', import.meta.url), 'utf8'));
    this.sqlite.exec("INSERT INTO auth_users(id,email) VALUES('legacy-demo','legacy@example.test'); INSERT INTO paper_accounts(user_id,cash_balance,realized_pnl) VALUES('legacy-demo',99480.94,-519.06);");
    this.sqlite.exec(readFileSync(new URL('../../d1-migrations/0030_wallet_funded_trading.sql', import.meta.url), 'utf8'));
  }

  prepare(sql) {
    return new SqliteStatement(this.sqlite, sql);
  }

  async batch(statements) {
    this.sqlite.exec('BEGIN');
    try {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      this.sqlite.exec('COMMIT');
      return results;
    } catch (error) {
      this.sqlite.exec('ROLLBACK');
      throw error;
    }
  }
}

const db = new D1TestDatabase();
const userIds = ['paper-user-a', 'paper-user-b'];
for (const userId of userIds) {
  db.sqlite.prepare(`INSERT INTO auth_users (id, email, created_at, email_verified_at) VALUES (?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`)
    .run(userId, `${userId}@example.test`);
}
db.sqlite.prepare('INSERT INTO markets (id, symbol, name, asset_class, price) VALUES (1, ?, ?, ?, ?)')
  .run('BTCUSD', 'Bitcoin / USD', 'crypto', 100);

const sessionTokens = new Map();
for (const userId of userIds) {
  const token = `session-${userId}`;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  const hash = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  sessionTokens.set(userId, token);
  db.sqlite.prepare("INSERT INTO auth_sessions (id, user_id, expires_at) VALUES (?, ?, datetime('now', '+1 day'))")
    .run(hash, userId);
}

const originalFetch = globalThis.fetch;
let externalFetchCalls = 0;
globalThis.fetch = async () => {
  externalFetchCalls += 1;
  return Response.json({ price: String(db.sqlite.prepare('SELECT price FROM markets WHERE id = 1').get().price), time: new Date().toISOString(), volume: '1' });
};
const setMarketPrice = (price) => { clearQuoteCache(); db.sqlite.prepare('UPDATE markets SET price = ? WHERE id = 1').run(price); };

const env = { DB: db };
const request = (path, userId, method = 'GET', body) => new Request(`https://app.test${path}`, {
  method,
  headers: {
    cookie: `apex_session=${sessionTokens.get(userId)}`,
    ...(body ? { 'content-type': 'application/json' } : {}),
  },
  ...(body ? { body: JSON.stringify({ client_order_id: crypto.randomUUID(), client_request_id: crypto.randomUUID(), ...body }) } : {}),
});

try {
  const legacy=await tradingSnapshot(db,'legacy-demo');
  assert.equal(legacy.account.available_cash,0,'legacy demo cash cannot fund the active account');
  assert.equal(legacy.account.realized_pnl,0,'demo P&L cannot become funded P&L');
  assert.equal(db.sqlite.prepare("SELECT cash_balance FROM paper_accounts WHERE user_id='legacy-demo'").get().cash_balance,99480.94,'original demo history is preserved');
  assert.throws(()=>db.sqlite.exec("UPDATE paper_accounts SET cash_balance=100000 WHERE user_id='legacy-demo'"),/archived/);
  assert.throws(()=>db.sqlite.exec("INSERT INTO paper_accounts(user_id) VALUES('paper-user-a')"),/disabled/);
  const accountA = await (await handlePaperTradingRequest(request('/api/paper/account', userIds[0]), env)).json();
  const accountB = await (await handlePaperTradingRequest(request('/api/paper/account', userIds[1]), env)).json();
  assert.equal(accountA.initial_cash, 0);
  assert.equal(accountA.available_cash, 0, 'new accounts receive no demo credit');
  assert.equal((await handlePaperTradingRequest(request('/api/paper/orders', userIds[0], 'POST', {market_id:1,side:'buy',type:'market',quantity:1}),env)).status,400,'unfunded wallets cannot trade');
  for(const id of userIds)db.sqlite.prepare("INSERT INTO wallets(user_id,currency,available) VALUES (?,'USD',100000) ON CONFLICT(user_id,currency) DO UPDATE SET available=100000").run(id);
  assert.equal(accountB.initial_cash, 0);

  const marketBuy = await handlePaperTradingRequest(request('/api/paper/orders', userIds[0], 'POST', {
    market_id: 1, side: 'buy', type: 'market', quantity: 1,
  }), env);
  const marketBuyBody = await marketBuy.json();
  assert.equal(marketBuy.status, 201);
  assert.equal(marketBuyBody.order.status, 'filled');
  assert.equal(marketBuyBody.order.filled_price, 100);
  assert.equal(marketBuyBody.position.reserved_cash, 100);
  assert.equal((await (await handlePaperTradingRequest(request('/api/paper/account', userIds[1]), env)).json()).reserved_cash, 0);

  const changesBeforeReadRequests = db.sqlite.prepare('SELECT total_changes() AS total').get().total;
  await handlePaperTradingRequest(request('/api/paper/positions', userIds[0]), env);
  await handlePaperTradingRequest(request('/api/paper/orders', userIds[0]), env);
  await handlePaperTradingRequest(request('/api/paper/account', userIds[0]), env);
  assert.equal(
    db.sqlite.prepare('SELECT total_changes() AS total').get().total,
    changesBeforeReadRequests,
    'account, positions, and orders reads must not write to D1',
  );

  setMarketPrice(110);
  await runPaperTradingTick(env);
  const positions = await (await handlePaperTradingRequest(request('/api/paper/positions', userIds[0]), env)).json();
  assert.equal(positions[0].unrealized_pnl, 10);
  assert.equal(positions[0].price_source, 'Coinbase');
  const accountAtMark = await (await handlePaperTradingRequest(request('/api/paper/account', userIds[0]), env)).json();
  assert.equal(accountAtMark.equity, 100010);

  const closed = await handlePaperTradingRequest(request('/api/paper/positions', userIds[0], 'DELETE', { id: positions[0].id }), env);
  assert.equal((await closed.json()).realized_pnl, 10);
  const closeOrders = await (await handlePaperTradingRequest(request('/api/paper/orders', userIds[0]), env)).json();
  const closeOrder = closeOrders.find((order) => order.type === 'close');
  assert.equal(closeOrder.realized_pnl, 10, 'order snapshot exposes the close fill net P&L');
  const pagedCloseOrders = await (await handlePaperTradingRequest(
    request(`/api/paper/orders?before=${Number.MAX_SAFE_INTEGER}`, userIds[0]),
    env,
  )).json();
  assert.equal(pagedCloseOrders.find((order) => order.id === closeOrder.id).realized_pnl, 10,
    'paginated order history exposes the close fill net P&L');
  const afterClose = await (await handlePaperTradingRequest(request('/api/paper/account', userIds[0]), env)).json();
  assert.equal(afterClose.cash_balance, 100010);
  assert.equal(afterClose.reserved_cash, 0);

  const limit = await handlePaperTradingRequest(request('/api/paper/orders', userIds[0], 'POST', {
    market_id: 1, side: 'buy', type: 'limit', quantity: 1, limit_price: 105,
  }), env);
  assert.equal((await limit.json()).status, 'pending');
  setMarketPrice(104);
  await runPaperTradingTick(env);
  const limitOrders = await (await handlePaperTradingRequest(request('/api/paper/orders', userIds[0]), env)).json();
  assert.equal(limitOrders.find((order) => order.type === 'limit').status, 'filled');
  const limitPosition = db.sqlite.prepare("SELECT * FROM funded_positions WHERE user_id = ? AND status = 'open'").get(userIds[0]);
  await handlePaperTradingRequest(request('/api/paper/positions', userIds[0], 'DELETE', { id: limitPosition.id }), env);

  const stop = await handlePaperTradingRequest(request('/api/paper/orders', userIds[0], 'POST', {
    market_id: 1, side: 'buy', type: 'stop', quantity: 1, stop_price: 105,
  }), env);
  assert.equal((await stop.json()).status, 'pending');
  setMarketPrice(106);
  await runPaperTradingTick(env);
  const stopOrders = await (await handlePaperTradingRequest(request('/api/paper/orders', userIds[0]), env)).json();
  assert.equal(stopOrders.find((order) => order.type === 'stop').status, 'filled');
  const stopPosition = db.sqlite.prepare("SELECT * FROM funded_positions WHERE user_id = ? AND status = 'open'").get(userIds[0]);
  await handlePaperTradingRequest(request('/api/paper/positions', userIds[0], 'DELETE', { id: stopPosition.id }), env);

  setMarketPrice(100);
  const stopLimit = await handlePaperTradingRequest(request('/api/paper/orders', userIds[0], 'POST', {
    market_id: 1, side: 'buy', type: 'stop_limit', quantity: 1, stop_price: 105, limit_price: 104,
  }), env);
  assert.equal((await stopLimit.json()).status, 'pending');
  setMarketPrice(106);
  await runPaperTradingTick(env);
  const triggeredOrders = await (await handlePaperTradingRequest(request('/api/paper/orders', userIds[0]), env)).json();
  assert.equal(triggeredOrders.find((order) => order.type === 'stop_limit').status, 'triggered');
  setMarketPrice(104);
  await runPaperTradingTick(env);
  const stopLimitOrders = await (await handlePaperTradingRequest(request('/api/paper/orders', userIds[0]), env)).json();
  assert.equal(stopLimitOrders.find((order) => order.type === 'stop_limit').status, 'filled');
  const stopLimitPosition = db.sqlite.prepare("SELECT * FROM funded_positions WHERE user_id = ? AND status = 'open'").get(userIds[0]);
  await handlePaperTradingRequest(request('/api/paper/positions', userIds[0], 'DELETE', { id: stopLimitPosition.id }), env);

  const protectedOrder = await handlePaperTradingRequest(request('/api/paper/orders', userIds[0], 'POST', {
    market_id: 1, side: 'buy', type: 'market', quantity: 1, take_profit: 105,
  }), env);
  assert.equal((await protectedOrder.json()).position.status, 'open');
  setMarketPrice(105);
  await runPaperTradingTick(env);
  const afterTakeProfit = await (await handlePaperTradingRequest(request('/api/paper/positions', userIds[0]), env)).json();
  assert.equal(afterTakeProfit.length, 0);
  const autoClosed = db.sqlite.prepare("SELECT status, realized_pnl FROM funded_positions WHERE user_id = ? ORDER BY id DESC LIMIT 1").get(userIds[0]);
  assert.equal(autoClosed.status, 'closed');
  assert.equal(autoClosed.realized_pnl, 1);

  const scheduledLimit = await handlePaperTradingRequest(request('/api/paper/orders', userIds[1], 'POST', {
    market_id: 1, side: 'buy', type: 'limit', quantity: 1, limit_price: 95,
  }), env);
  assert.equal((await scheduledLimit.json()).status, 'pending');
  setMarketPrice(94);
  await runPaperTradingTick(env);
  const scheduledOrders = await db.prepare('SELECT status FROM funded_orders WHERE user_id = ? AND type = ?')
    .bind(userIds[1], 'limit').all();
  assert.equal(scheduledOrders.results[0].status, 'filled');

  assert.ok(externalFetchCalls > 0, 'paper trading must fetch provider prices');
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS count FROM funded_fills WHERE user_id = ?').get(userIds[0]).count, 10);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS count FROM funded_fills WHERE user_id = ?').get(userIds[1]).count, 1);
  clearQuoteCache();
  db.sqlite.prepare('INSERT INTO markets (id, symbol, name, asset_class, price) VALUES (2, ?, ?, ?, ?)')
    .run('FLT12', 'FLT12 Holdings', 'stock', 1);
  const excluded = await handlePaperTradingRequest(request('/api/paper/orders', userIds[0], 'POST', {
    market_id: 2, side: 'buy', type: 'limit', quantity: 1, limit_price: 1,
  }), env);
  assert.equal(excluded.status, 400, 'direct order requests cannot bypass catalog exclusions');
  db.sqlite.prepare('INSERT INTO markets (id, symbol, name, asset_class, price) VALUES (3, ?, ?, ?, ?)')
    .run('7203.T', 'Toyota Motor', 'jp', 3000);
  const nativeCurrency = await handlePaperTradingRequest(request('/api/paper/orders', userIds[0], 'POST', {
    market_id: 3, side: 'buy', type: 'limit', quantity: 1, limit_price: 3000,
  }), env);
  assert.equal(nativeCurrency.status, 400, 'quotes-only markets cannot create unsettled USD orders');
  globalThis.fetch = async () => new Response('', { status: 429 });
  const beforeOutage = db.sqlite.prepare('SELECT COUNT(*) AS count FROM funded_orders').get().count;
  const unavailable = await handlePaperTradingRequest(request('/api/paper/orders', userIds[0], 'POST', {
    market_id: 1, side: 'buy', type: 'market', quantity: 1,
  }), env);
  assert.equal(unavailable.status, 503);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS count FROM funded_orders').get().count, beforeOutage,
    'provider outage must not place an order or use the seeded D1 price');
  console.log('PAPER_TRADING_TESTS_PASSED');
} finally {
  globalThis.fetch = originalFetch;
  db.sqlite.close();
}
