const BOT_PLAN_LIMITS = {
  1: { min_amount: 1000, max_amount: 4999 },
  2: { min_amount: 5000, max_amount: 24999 },
  3: { min_amount: 25000, max_amount: 49999 },
  4: { min_amount: 50000, max_amount: null },
};

export function getBotPlanLimits(id) {
  return BOT_PLAN_LIMITS[Number(id)] || null;
}

export function getDefaultPlans() {
  return [
    { id: 1, name: 'Pulse Scalper', tagline: 'Fast entries across high-liquidity markets', min_amount: 1000, max_amount: 4999, daily_rate: 2.5, duration_days: 6, total_return: 275, featured: false },
    { id: 2, name: 'Momentum Grid', tagline: 'Adaptive grid trading for active cycles', min_amount: 5000, max_amount: 24999, daily_rate: 3.5, duration_days: 9, total_return: 357, featured: true },
    { id: 3, name: 'Trend Engine', tagline: 'Multi-market trend and swing automation', min_amount: 25000, max_amount: 49999, daily_rate: 4.5, duration_days: 14, total_return: 480, featured: false },
    { id: 4, name: 'Quant Alpha', tagline: 'Private multi-asset quantitative mandate', min_amount: 50000, max_amount: null, daily_rate: 6, duration_days: 21, total_return: 640, featured: false },
  ];
}