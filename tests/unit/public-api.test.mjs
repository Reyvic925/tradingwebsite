import assert from 'node:assert/strict';
import { handlePublicRequest, selectPublicDatabase } from '../../worker/public-api.js';
import { getBotPlanLimits } from '../../api-handlers/plan-data.js';

class FakeDatabase {
  constructor(label) {
    this.label = label;
    this.statements = [];
  }

  prepare(sql) {
    const statement = new FakeStatement(this.label, sql);
    this.statements.push(statement);
    return statement;
  }
}

class FakeStatement {
  constructor(label, sql) {
    this.label = label;
    this.sql = sql;
    this.values = [];
  }

  bind(...values) {
    this.values = values;
    return this;
  }

  async all() {
    if (this.sql.includes('FROM markets')) {
      if (this.values.includes('BTCUSD')) {
        return { results: [{ id: 2, symbol: 'BTCUSD', name: 'Bitcoin / USD', asset_class: 'crypto', price: 63250, change_24h: 0, volume: 1, high_24h: 63250, low_24h: 63250 }] };
      }
      return { results: [{ id: 1, symbol: this.label === 'staging' ? 'STAGE' : 'PROD', name: `${this.label} market`, asset_class: 'stock', price: 1, change_24h: 0, volume: 1, high_24h: 1, low_24h: 1 }] };
    }
    if (this.sql.includes('FROM plans')) {
      return { results: [
        { id: 1, name: 'Starter', tagline: 'Old starter', min_amount: 200, max_amount: 999 },
        { id: 2, name: 'Premium', tagline: 'Old premium', min_amount: 1000, max_amount: 4900 },
        { id: 3, name: 'Gold', tagline: 'Old gold', min_amount: 5000, max_amount: 24900 },
        { id: 4, name: 'Diamond', tagline: 'Old diamond', min_amount: 25000, max_amount: null },
      ] };
    }
    return { results: [{ id: 1, source: this.label }] };
  }

  async first() {
    return { total: 1 };
  }
}

const productionDb = new FakeDatabase('production');
const stagingDb = new FakeDatabase('staging');
const request = (path) => new Request(`http://localhost${path}`);
const originalFetch = globalThis.fetch;
let externalFetchCalls = 0;
globalThis.fetch = async (url) => {
  externalFetchCalls += 1;
  return Response.json(String(url).includes('coinbase')
    ? { price: '63251', time: new Date().toISOString(), volume: '1' }
    : { chart: { result: [{ meta: { currency: 'USD', regularMarketPrice: 1, regularMarketTime: Math.floor(Date.now() / 1000), chartPreviousClose: 1, regularMarketVolume: 1, regularMarketDayHigh: 1, regularMarketDayLow: 1 } }] } });
};

assert.equal(selectPublicDatabase({ DB: productionDb, STAGING_DB: stagingDb }), productionDb);
assert.equal(selectPublicDatabase({ PUBLIC_API_DATABASE: 'production', DB: productionDb, STAGING_DB: stagingDb }), productionDb);
assert.equal(selectPublicDatabase({ PUBLIC_API_DATABASE: 'staging', DB: productionDb, STAGING_DB: stagingDb }), stagingDb);
assert.throws(() => selectPublicDatabase({ PUBLIC_API_DATABASE: 'staging', DB: productionDb }), /STAGING_DB is unavailable/);
assert.deepEqual(getBotPlanLimits(1), { min_amount: 1000, max_amount: 4999 },
  'the first bot tier accepts the $1,000 minimum instead of stale $999 database limits');
assert.deepEqual(getBotPlanLimits(4), { min_amount: 50000, max_amount: null },
  'the highest bot tier remains uncapped');

const productionLanding = await handlePublicRequest(request('/api/landing'), { DB: productionDb, STAGING_DB: stagingDb });
assert.equal(productionLanding.status, 200);
const landingData = await productionLanding.json();
assert.deepEqual(Object.keys(landingData), ['features', 'partners', 'stats', 'plans', 'testimonials']);
assert.equal(landingData.plans[0].name, 'Pulse Scalper');
assert.equal(landingData.plans[0].min_amount, 1000);
assert.equal(landingData.plans[0].max_amount, 4999);

const plansResponse = await handlePublicRequest(request('/api/plans'), { DB: productionDb });
const normalizedPlans = await plansResponse.json();
assert.deepEqual(normalizedPlans.map(({ name, min_amount, max_amount }) => ({ name, min_amount, max_amount })), [
  { name: 'Pulse Scalper', min_amount: 1000, max_amount: 4999 },
  { name: 'Momentum Grid', min_amount: 5000, max_amount: 24999 },
  { name: 'Trend Engine', min_amount: 25000, max_amount: 49999 },
  { name: 'Quant Alpha', min_amount: 50000, max_amount: null },
], 'stale database plan ranges are normalized for bot trading');

const stagingLanding = await handlePublicRequest(request('/api/landing'), { PUBLIC_API_DATABASE: 'staging', DB: productionDb, STAGING_DB: stagingDb });
assert.equal((await stagingLanding.json()).features[0].source, 'staging');

const stagingMarkets = await handlePublicRequest(request('/api/markets?featured=1&limit=12'), { PUBLIC_API_DATABASE: 'staging', DB: productionDb, STAGING_DB: stagingDb });
const stagingQuotes = await stagingMarkets.json();
assert.equal(stagingQuotes.items[0].symbol, 'STAGE');
assert.equal(stagingQuotes.items[0].price_source, 'Yahoo Finance (may be delayed)');
assert.ok(stagingQuotes.items[0].quote_updated_at);
assert.equal(stagingQuotes.total, 1);

const stockMarkets = await handlePublicRequest(request('/api/markets?class=stocks'), { DB: productionDb });
assert.equal((await stockMarkets.json()).items[0].price, 1);
assert.deepEqual(productionDb.statements.at(-1).values, ['stock', 12, 0]);
await handlePublicRequest(request('/api/markets?class=fx'), { DB: productionDb });
assert.deepEqual(productionDb.statements.at(-1).values, ['forex', 12, 0]);

const storedBtcResponse = await handlePublicRequest(request('/api/markets?symbol=BTCUSD&limit=1'), { DB: productionDb });
const storedBtc = await storedBtcResponse.json();
assert.equal(storedBtcResponse.status, 200);
assert.equal(storedBtc.items[0].price, 63251);
assert.equal(storedBtc.items[0].price_source, 'Coinbase');
assert.ok(externalFetchCalls > 0, 'market reads fetch provider quotes');
globalThis.fetch = originalFetch;

const missingStaging = await handlePublicRequest(request('/api/markets'), { PUBLIC_API_DATABASE: 'staging', DB: productionDb });
assert.equal(missingStaging.status, 503);
assert.match((await missingStaging.json()).error, /STAGING_DB is unavailable/);

const emptyDb = {
  prepare() {
    return { bind() { return this; }, async first() { return { total: 0 }; }, async all() { return { results: [] }; } };
  },
};
const emptyLanding = await handlePublicRequest(request('/api/landing'), { DB: emptyDb });
assert.deepEqual((await emptyLanding.json()).stats.slice(0, 3).map(({ label, value, prefix, suffix }) => ({ label, value, prefix, suffix })), [
  { label: 'Active clients', value: 12000, prefix: undefined, suffix: '+' },
  { label: 'Client deposits', value: 36000000, prefix: '$', suffix: '+' },
  { label: 'Daily trades', value: 18000, prefix: undefined, suffix: '+' },
], 'empty public stats use the calibrated landing-page figures');

const emptySearch = await handlePublicRequest(request('/api/markets?q=NO_SUCH_SYMBOL&offset=12'), { DB: emptyDb });
assert.deepEqual(await emptySearch.json(), { items: [], total: 0, limit: 12, offset: 12 },
  'empty search or page must not be replaced with unrelated seeded markets');

console.log('PUBLIC_API_DATABASE_TESTS_PASSED');
