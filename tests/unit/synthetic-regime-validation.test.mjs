import assert from 'node:assert/strict';
import { normalizeSyntheticConfig, seededRandom, simulateTick } from '../../api-handlers/synthetic-simulation.js';

const strategies = ['momentum', 'mean_reversion', 'scalper', 'swing', 'conservative'];
const regimeOrders = [
  ['bull', 'bear', 'range'],
  ['range', 'bear', 'bull'],
  ['bear', 'range', 'bull'],
];
let profilesTested = 0;
let profitableProfiles = 0;
let worstDrawdown = 0;

for (let seed = 1; seed <= 3; seed += 1) {
  for (const regimeOrder of regimeOrders) {
    for (let traderId = 1; traderId <= 20; traderId += 1) {
      const config = normalizeSyntheticConfig({
        strategyType: strategies[traderId % strategies.length],
        assets: ['BTC-USD'],
        session: 'crypto',
        startingEquity: 100000,
        spreadBps: 2,
        slippageBps: 1,
        feeBps: 1,
      });
      let state = { equity: config.startingEquity, prices: {}, peakEquity: config.startingEquity };
      let price = 50000;
      let tick = 0;

      for (const regime of regimeOrder) {
        for (let index = 0; index < 600; index += 1) {
          tick += 1;
          const random = seededRandom(`${seed}:${regime}:${index}`);
          const noise = (random() - 0.5) * 0.0008;
          const move = regime === 'bull'
            ? 0.0002 + noise
            : regime === 'bear'
              ? -0.0002 + noise
              : Math.sin(index * 0.035) * 0.0004 + noise * 0.5;
          price *= 1 + move;
          const timestamp = new Date(tick * 60000).toISOString();
          const result = simulateTick({
            traderId,
            tickId: tick,
            timestamp,
            config,
            state,
            marketQuotes: {
              'BTC-USD': {
                price,
                quote_updated_at: timestamp,
                price_source: 'Deterministic regime fixture',
                quote_stale: false,
              },
            },
          });
          state = result.state;
        }
      }

      profilesTested += 1;
      if (state.equity > config.startingEquity) profitableProfiles += 1;
      worstDrawdown = Math.max(worstDrawdown, state.maxDrawdown);
    }
  }
}

assert(profitableProfiles > profilesTested / 2,
  `${profitableProfiles}/${profilesTested} balanced synthetic profiles were profitable`);
assert(worstDrawdown <= 20, `observed drawdown ${worstDrawdown}% exceeded the 20% guard`);
console.log(`BALANCED_REGIME_FIXTURE_PASSED: ${profitableProfiles}/${profilesTested} profitable; max drawdown ${worstDrawdown.toFixed(2)}%`);
