UPDATE plans
SET name = CASE id
  WHEN 1 THEN 'Pulse Scalper'
  WHEN 2 THEN 'Momentum Grid'
  WHEN 3 THEN 'Trend Engine'
  WHEN 4 THEN 'Quant Alpha'
END,
tagline = CASE id
  WHEN 1 THEN 'Fast entries across high-liquidity markets'
  WHEN 2 THEN 'Adaptive grid trading for active cycles'
  WHEN 3 THEN 'Multi-market trend and swing automation'
  WHEN 4 THEN 'Private multi-asset quantitative mandate'
END
WHERE id IN (1, 2, 3, 4);

UPDATE investment_tiers
SET name = CASE id
  WHEN 1 THEN 'Pulse Scalper'
  WHEN 2 THEN 'Momentum Grid'
  WHEN 3 THEN 'Trend Engine'
  WHEN 4 THEN 'Quant Alpha'
END
WHERE id IN (1, 2, 3, 4);
