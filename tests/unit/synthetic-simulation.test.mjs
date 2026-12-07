import assert from 'node:assert/strict';
import {
  analyzeMarketRegime,
  deriveMetrics,
  normalizeSyntheticConfig,
  simulateTick,
} from '../../api-handlers/synthetic-simulation.js';

const config = normalizeSyntheticConfig({
  strategyType: 'momentum',
  assets: ['BTC-USD', 'BTC-USD', 'UNKNOWN'],
  startingEquity: 100000,
  compounding: true,
});
assert.deepEqual(config.assets, ['BTC-USD']);
assert.equal(config.compounding, true);
assert.equal(config.maxDrawdownLimitPercent, 20);
assert.equal(config.maxExposureFraction, 0.5);

const initialState = { equity: 100000, prices: {}, peakEquity: 100000, lossStreak: 0 };
const first = simulateTick({ traderId: 7, tickId: 1, timestamp: '2026-01-01T00:00:00.000Z', config, state: initialState });
const repeat = simulateTick({ traderId: 7, tickId: 1, timestamp: '2026-01-01T00:00:00.000Z', config, state: initialState });
assert.deepEqual(first, repeat);

const next = simulateTick({ traderId: 7, tickId: 2, timestamp: '2026-01-01T00:01:00.000Z', config, state: first.state });
if (next.trade) {
  const expectedPnl = next.trade.side === 'BUY'
    ? next.trade.quantity * (next.trade.exit_price - next.trade.entry_price)
    : next.trade.quantity * (next.trade.entry_price - next.trade.exit_price);
  assert(Math.abs(next.trade.pnl - (expectedPnl - next.trade.fees)) < 0.02);
  assert(next.trade.notional <= config.startingEquity * config.maxExposureFraction + 0.01);
}

const metrics = deriveMetrics({
  startingEquity: 100000,
  equity: 101000,
  trades: [{ status: 'CLOSED', pnl: 1000 }, { status: 'CLOSED', pnl: -100 }],
  history: [{ equity: 100000 }, { equity: 101000 }, { equity: 100900 }],
});
assert.equal(metrics.totalReturn, 1);
assert.equal(metrics.winRate, 50);
assert.equal(metrics.maxDrawdown, 0.1);
assert(metrics.volatility >= 0);

const otherTrader = simulateTick({ traderId: 99, tickId: 1, timestamp: '2026-01-01T00:00:00.000Z', config, state: initialState });
assert.deepEqual(first.marketMoves, otherTrader.marketMoves, 'market shocks must be shared across traders');
let running = initialState;
const closed = [];
for (let tick = 1; tick <= 300; tick += 1) {
  const result = simulateTick({ traderId: 7, tickId: tick, timestamp: new Date(tick * 300000).toISOString(), config, state: running });
  running = result.state;
  if (result.trade) closed.push(result.trade);
}
assert(closed.some(trade => trade.pnl < 0), 'strategy must experience losing trades');
assert(closed.some(trade => trade.pnl > 0));
assert(closed.every(trade => trade.fees > 0));
assert(closed.every(trade => Date.parse(trade.closed_at) > Date.parse(trade.traded_at)), 'positions must persist between ticks');

assert.equal(analyzeMarketRegime([100, 100.1, 100.2, 100.3, 100.4, 100.5, 100.6], 'BTC-USD').regime, 'trend');
assert.equal(analyzeMarketRegime([100, 100.1, 100, 100.1, 100, 100.1, 100], 'BTC-USD').regime, 'range');
assert.equal(analyzeMarketRegime([100, 104, 98, 103, 97, 102, 98], 'BTC-USD').regime, 'high_volatility');

const quoteTime = '2026-11-14T12:00:00.000Z';
const quotePrice = 96321.45;
const quoteAt = (price, tick) => {
  const at = new Date(Date.parse(quoteTime) + tick * 60000).toISOString();
  return { price, quote_updated_at: at, price_source: 'Fixture exchange', quote_stale: false };
};
const quotedConfig = {
  ...config,
  minimumSignalBps: 6,
  session: 'crypto',
  spreadBps: 0,
  slippageBps: 0,
  feeBps: 0,
};

function openTrend(strategyType, slope, extraConfig = {}) {
  const traderConfig = { ...quotedConfig, strategyType, ...extraConfig };
  let state = { ...initialState, equity: 100000, peakEquity: 100000 };
  for (let tick = 1; tick <= 120; tick += 1) {
    const price = quotePrice * (1 + slope * tick);
    const result = simulateTick({
      traderId: 7,
      tickId: tick,
      timestamp: quoteAt(price, tick).quote_updated_at,
      config: traderConfig,
      state,
      marketQuotes: { 'BTC-USD': quoteAt(price, tick) },
    });
    state = result.state;
    if (result.openedTrade) return { ...result, state, config: traderConfig, tick };
  }
  return null;
}

const marketEntry = openTrend('momentum', 0.001);
assert(marketEntry, 'a sustained trend should produce a market-backed entry');
assert.equal(marketEntry.openedTrade.side, 'BUY');
assert.equal(marketEntry.openedTrade.price_basis, 'market');
assert.equal(marketEntry.openedTrade.entry_quote_at, quoteAt(quotePrice * (1 + 0.001 * marketEntry.tick), marketEntry.tick).quote_updated_at);
assert.equal(marketEntry.openedTrade.entry_price_source, 'Fixture exchange');
assert(marketEntry.openedTrade.notional <= marketEntry.state.peakEquity * 0.5 + 0.01);

const bearishEntry = openTrend('momentum', -0.001, {
  enforceTargetWinRate: true,
  targetWinRate: 0.99,
  directionBias: 0.99,
});
assert(bearishEntry, 'a sustained bearish trend should produce an entry');
assert.equal(bearishEntry.openedTrade.side, 'SELL', 'direction follows the market signal rather than a configured win-rate bias');
assert.equal(normalizeSyntheticConfig({ enforceTargetWinRate: true }).enforceTargetWinRate, undefined);
const borrowAt = new Date(Date.parse(bearishEntry.openedTrade.traded_at) + 24 * 60 * 60 * 1000).toISOString();
const borrowQuote = { ...quoteAt(bearishEntry.openedTrade.entry_price, bearishEntry.tick + 1440), quote_updated_at: borrowAt };
const borrowMark = simulateTick({
  traderId: 7,
  tickId: bearishEntry.tick + 1440,
  timestamp: borrowAt,
  config: { ...quotedConfig, advancePositionAge: false, dailyLossLimitPercent: 100 },
  state: bearishEntry.state,
  marketQuotes: { 'BTC-USD': borrowQuote },
});
assert(borrowMark.state.position.borrowFeesAccrued > 0, 'short positions accrue borrow costs over elapsed time');
assert(borrowMark.state.equity < bearishEntry.state.equity, 'short borrow costs reduce marked equity');

const entryPrice = marketEntry.openedTrade.entry_price;
const closingTick = marketEntry.tick + 1;
const closeQuote = quoteAt(entryPrice * 1.001, closingTick);
const marketClose = simulateTick({
  traderId: 7,
  tickId: closingTick,
  timestamp: closeQuote.quote_updated_at,
  config: quotedConfig,
  state: {
    ...marketEntry.state,
    position: { ...marketEntry.state.position, age: 3 },
  },
  marketQuotes: { 'BTC-USD': closeQuote },
});
assert(marketClose.trade, 'an aged position should close');
assert.equal(marketClose.trade.exit_price, closeQuote.price);
assert.equal(marketClose.trade.exit_quote_at, closeQuote.quote_updated_at);
assert.equal(marketClose.trade.exit_price_source, 'Fixture exchange');
assert.equal(marketClose.trade.close_reason, 'max_holding_ticks');

let noSignalState = {
  ...initialState,
  priceBasis: 'market',
  prices: { 'BTC-USD': quotePrice },
  priceHistory: { 'BTC-USD': Array(7).fill(quotePrice) },
  marketAnalysis: { 'BTC-USD': analyzeMarketRegime(Array(7).fill(quotePrice), 'BTC-USD') },
};
for (let tick = 1; tick <= 20; tick += 1) {
  const result = simulateTick({
    traderId: 7,
    tickId: tick,
    timestamp: quoteAt(quotePrice, tick).quote_updated_at,
    config: { ...quotedConfig, minimumSignalBps: 0 },
    state: noSignalState,
    marketQuotes: { 'BTC-USD': quoteAt(quotePrice, tick) },
  });
  assert.equal(result.openedTrade, null, 'flat prices must remain flat even with zero threshold');
  noSignalState = result.state;
}

for (const invalid of [
  { ...quoteAt(quotePrice, 0), quote_stale: true },
  { ...quoteAt(0, 0) },
  { ...quoteAt(quotePrice, 0), quote_updated_at: '2020-01-01T00:00:00Z' },
  { ...quoteAt(quotePrice, 0), quote_updated_at: '2030-01-01T00:00:00Z' },
]) {
  assert.throws(() => simulateTick({
    traderId: 7,
    tickId: 1,
    timestamp: quoteTime,
    config: quotedConfig,
    state: initialState,
    marketQuotes: { 'BTC-USD': invalid },
  }), /Invalid execution quote/);
}

const lossPosition = marketEntry.state.position;
const lossPrice = lossPosition.side === 'BUY' ? lossPosition.entry_price * 0.97 : lossPosition.entry_price * 1.03;
const lossQuote = quoteAt(lossPrice, marketEntry.tick + 1);
const lossResult = simulateTick({
  traderId: 7,
  tickId: marketEntry.tick + 1,
  timestamp: lossQuote.quote_updated_at,
  config: { ...quotedConfig, dailyLossLimitPercent: 1 },
  state: {
    ...marketEntry.state,
    equity: 100000,
    peakEquity: 100000,
    tradingDay: lossQuote.quote_updated_at.slice(0, 10),
    dailyOpeningEquity: 100000,
  },
  marketQuotes: { 'BTC-USD': lossQuote },
});
assert.equal(lossResult.trade.close_reason, 'daily_loss_limit');
assert.equal(lossResult.state.dailyLossPaused, true);
let pausedState = lossResult.state;
for (let tick = marketEntry.tick + 2; tick < marketEntry.tick + 8; tick += 1) {
  const result = simulateTick({
    traderId: 7,
    tickId: tick,
    timestamp: quoteAt(lossPrice, tick).quote_updated_at,
    config: { ...quotedConfig, dailyLossLimitPercent: 1 },
    state: pausedState,
    marketQuotes: { 'BTC-USD': quoteAt(lossPrice, tick) },
  });
  assert.equal(result.openedTrade, null, 'the daily loss pause must stop entries for the UTC day');
  pausedState = result.state;
}
const nextDayQuote = quoteAt(lossPrice, marketEntry.tick + 9);
const nextDay = new Date(Date.parse(nextDayQuote.quote_updated_at) + 24 * 60 * 60 * 1000).toISOString();
const resumed = simulateTick({
  traderId: 7,
  tickId: marketEntry.tick + 9,
  timestamp: nextDay,
  config: quotedConfig,
  state: pausedState,
  marketQuotes: { 'BTC-USD': { ...nextDayQuote, quote_updated_at: nextDay } },
});
assert.equal(resumed.state.dailyLossPaused, false);
assert.equal(resumed.state.dailyOpeningEquity, pausedState.equity);

const drawdownPosition = marketEntry.state.position;
const drawdownPrice = drawdownPosition.side === 'BUY' ? drawdownPosition.entry_price * 0.5 : drawdownPosition.entry_price * 1.5;
const drawdownQuote = quoteAt(drawdownPrice, marketEntry.tick + 1);
const drawdownResult = simulateTick({
  traderId: 7,
  tickId: marketEntry.tick + 1,
  timestamp: drawdownQuote.quote_updated_at,
  config: { ...quotedConfig, dailyLossLimitPercent: 100, maxDrawdownLimitPercent: 20 },
  state: {
    ...marketEntry.state,
    equity: 100000,
    peakEquity: 100000,
    tradingDay: drawdownQuote.quote_updated_at.slice(0, 10),
    dailyOpeningEquity: 100000,
  },
  marketQuotes: { 'BTC-USD': drawdownQuote },
});
assert.equal(drawdownResult.trade.close_reason, 'max_drawdown_limit');
assert.equal(drawdownResult.state.maxDrawdownHalted, true);
const halted = simulateTick({
  traderId: 7,
  tickId: marketEntry.tick + 2,
  timestamp: quoteAt(drawdownPrice, marketEntry.tick + 2).quote_updated_at,
  config: quotedConfig,
  state: drawdownResult.state,
  marketQuotes: { 'BTC-USD': quoteAt(drawdownPrice, marketEntry.tick + 2) },
});
assert.equal(halted.openedTrade, null, 'the max drawdown limit permanently halts new entries');

const sizingConfig = {
  assets: ['BTC-USD'],
  session: 'crypto',
  startingEquity: 1000,
  minimumSignalBps: 0,
  spreadBps: 0,
  slippageBps: 0,
  feeBps: 0,
  dailyLossLimitPercent: 100,
};
const initialTrendState = {
  equity: 1500,
  prices: {},
  priceBasis: 'market',
  peakEquity: 1500,
  marketAnalysis: {
    'BTC-USD': {
      regime: 'trend',
      observations: 7,
      trendReturn: 0.01,
      shortReturn: 0.01,
      rangeDeviation: 0.01,
      realizedVolatility: 0.0001,
      volatilityFloor: 0.0006,
      efficiency: 1,
    },
  },
};
let fullEntry;
let entryTick;
for (const strategyType of ['momentum', 'mean_reversion', 'scalper', 'swing', 'martingale', 'conservative']) {
  const analysis = ['mean_reversion', 'martingale'].includes(strategyType)
    ? { ...initialTrendState.marketAnalysis['BTC-USD'], regime: 'range' }
    : initialTrendState.marketAnalysis['BTC-USD'];
  let entry;
  for (let tick = 1; tick <= 100 && !entry; tick += 1) {
    const result = simulateTick({
      traderId: 7,
      tickId: tick,
      timestamp: quoteAt(quotePrice, tick).quote_updated_at,
      config: { ...sizingConfig, strategyType, compounding: false, maxExposureFraction: 0.05, riskFraction: 0.001 },
      state: { ...initialTrendState, marketAnalysis: { 'BTC-USD': analysis } },
      marketQuotes: { 'BTC-USD': quoteAt(quotePrice, tick) },
    });
    if (result.openedTrade) {
      entry = result;
      if (strategyType === 'conservative') {
        fullEntry = result;
        entryTick = tick;
      }
    }
  }
  assert(entry, `${strategyType} should open when its strategy signal is eligible`);
  assert(Math.abs(entry.openedTrade.notional - 50) < 1e-8, `${strategyType} must honor the 5% exposure cap against starting equity`);
  assert.equal(entry.openedTrade.leverage, 1);
}

const held = simulateTick({
  traderId: 7,
  tickId: entryTick + 1,
  timestamp: quoteAt(quotePrice * 1.001, entryTick + 1).quote_updated_at,
  config: { ...sizingConfig, strategyType: 'conservative' },
  state: { ...fullEntry.state, position: { ...fullEntry.state.position, age: 5 } },
  marketQuotes: { 'BTC-USD': quoteAt(quotePrice * 1.001, entryTick + 1) },
});
assert(held.trade, 'the conservative holding window should close at its configured age');
assert.equal(held.trade.close_reason, 'max_holding_ticks');

console.log('MARKET_REGIME_RISK_AND_EXECUTION_TESTS_PASSED');
