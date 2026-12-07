import { loadCopyQuotes } from './copy-quotes.js';
import { getAuthenticatedUser } from './auth.js';
import { getD1Admin } from './admin-auth.js';
import { MIN_COPY_ALLOCATION, validateCopyRisk, valueCopy } from '../shared/copy-risk.js';
import { normalizeSyntheticConfig, seededRandom, simulateTick } from '../api-handlers/synthetic-simulation.js';

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const rowToFollow = row => ({ ...row, is_copying: row.status !== 'stopped',
  pnl: Number((row.current_value - row.allocated_amount).toFixed(2)),
  pnl_percent: (row.current_value / row.allocated_amount - 1) * 100,
  drawdown_percent: row.peak_value > 0 ? (row.peak_value - row.current_value) / row.peak_value * 100 : 0 });
const statement = (db, sql, ...args) => db.prepare(sql).bind(...args);
const MARK_HERGOTT_TRADER_ID = 4;
const MARK_COPY_TRADE_STOP_LOSS_USD = 5;

// Optimistic revision + unique event IDs make retries and overlapping ticks safe.
export async function applyCopyEvent(db, follow, result, event, position = undefined, extraStatements = []) {
  if (await statement(db, 'SELECT id FROM copy_activity WHERE id=?', event.id).first()) return false;
  const guard = `EXISTS (SELECT 1 FROM copy_follows WHERE id = ? AND revision = ? AND status <> 'stopped')`;
  const status = result.reason ? 'stopped' : (event.status || follow.status);
  const values = [follow.id, follow.revision];
  const statements = [
    statement(db, `INSERT OR IGNORE INTO copy_activity
      (id,follow_id,kind,symbol,side,quantity,entry_price,exit_price,gross_pnl,fees,net_pnl,trade_pnl,value_after,reason,created_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE ${guard}`,
      event.id, follow.id, event.kind, event.symbol || null, event.side || null, event.quantity ?? null,
      event.entry_price ?? null, event.exit_price ?? null,
      result.value - follow.current_value + result.fee, result.fee, result.value - follow.current_value,
      event.trade_pnl ?? null, result.value, result.reason || event.reason, event.at, ...values),
  ];
  if (position) statements.push(statement(db, `INSERT INTO copy_positions
    (follow_id,event_id,symbol,side,quantity,entry_price,mark_price,total_fees) SELECT ?,?,?,?,?,?,?,? WHERE ${guard}
    ON CONFLICT(follow_id) DO UPDATE SET mark_price=excluded.mark_price,total_fees=excluded.total_fees`,
    follow.id, position.event_id, position.symbol, position.side, position.quantity, position.entry_price, position.mark_price, position.total_fees || 0, ...values));
  if (position === null || status === 'stopped') statements.push(statement(db,
    `DELETE FROM copy_positions WHERE follow_id=? AND ${guard}`, follow.id, ...values));
  const updateIndex = statements.length;
  statements.push(
    statement(db, `UPDATE copy_follows SET current_value=?, peak_value=?, fee_high_water=?, fees=fees+?,
      status=?,stop_reason=?,revision=revision+1,updated_at=?,last_tick=max(last_tick,?)
      WHERE id=? AND revision=? AND status <> 'stopped'
      AND EXISTS (SELECT 1 FROM copy_activity WHERE id=? AND follow_id=?)`,
      result.value, result.peak, result.feeHighWater, result.fee, status,
      result.reason || (status === 'stopped' ? event.reason : null), event.at, event.tick || 0, ...values, event.id, follow.id),
  );
  statements.push(...extraStatements);
  const batch = await db.batch(statements);
  return Number(batch[updateIndex].meta?.changes || 0) > 0;
}

async function listFollows(db, userId, history = false) {
  const { results } = await statement(db, `SELECT * FROM copy_follows WHERE user_id=? ${history ? '' : "AND status <> 'stopped'"} ORDER BY followed_at DESC`, userId).all();
  const { results: traders } = await db.prepare('SELECT * FROM traders').all();
  const byId = new Map((traders || []).map(t => [t.id, { ...t, is_active: Boolean(t.is_active), asset_focus: JSON.parse(t.asset_focus) }]));
  return (results || []).map(row => ({ ...rowToFollow(row), trader: byId.get(row.trader_id) }));
}

export async function handleCopyRequest(request, env) {
  const url = new URL(request.url);
  try {
    const db = env.DB;
    if (url.pathname === '/api/admin/copy-follows') {
      const admin = await getD1Admin(request, env);
      if (!admin) return json({ error: 'Forbidden' }, 403);
      if (request.method === 'GET') {
        const { results } = await statement(db, `SELECT f.*,u.email,p.full_name,t.name AS trader_name,
            cp.symbol AS open_symbol,cp.side AS open_side
          FROM copy_follows f
          JOIN auth_users u ON u.id=f.user_id
          LEFT JOIN profiles p ON p.user_id=f.user_id
          JOIN traders t ON t.id=f.trader_id
          LEFT JOIN copy_positions cp ON cp.follow_id=f.id
          WHERE f.status IN ('active','paused')
          ORDER BY f.updated_at DESC,f.followed_at DESC LIMIT 500`).all();
        return json((results || []).map(rowToFollow));
      }
      if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: 'A valid JSON body is required.' }, 400);
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'A valid JSON object is required.' }, 400);
      const followId = String(body.follow_id || '').trim();
      const action = String(body.action || '');
      const amount = Number(body.amount);
      const reason = String(body.reason || '').trim();
      const requestId = String(body.request_id || '').trim();
      if (!followId || !['add', 'subtract'].includes(action) || !Number.isFinite(amount) || amount <= 0 ||
        amount > 1e9 || Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-5 ||
        reason.length < 3 || reason.length > 500 || !/^[a-zA-Z0-9-]{8,100}$/.test(requestId)) {
        return json({ error: 'Provide a copy, add/subtract action, positive amount in cents, reason, and unique request_id.' }, 400);
      }

      const eventId = `admin-adjustment:${requestId}`;
      const signedAmount = action === 'add' ? amount : -amount;
      const eventReason = `Admin P&L adjustment: ${reason}`;
      const priorEvent = await statement(db, 'SELECT * FROM copy_activity WHERE id=?', eventId).first();
      if (priorEvent) {
        const audit = await statement(db, `SELECT admin_user_id FROM admin_audit_logs
          WHERE entity_type='copy_adjustment' AND entity_id=?`, eventId).first();
        if (priorEvent.follow_id !== followId || Number(priorEvent.net_pnl) !== signedAmount ||
          priorEvent.reason !== eventReason || audit?.admin_user_id !== admin.id) {
          return json({ error: 'Request ID was already used for a different adjustment.' }, 409);
        }
        const current = await statement(db, 'SELECT * FROM copy_follows WHERE id=?', followId).first();
        return json({ ok: true, duplicate: true, follow: current ? rowToFollow(current) : null });
      }

      const follow = await statement(db, `SELECT * FROM copy_follows
        WHERE id=? AND status IN ('active','paused')`, followId).first();
      if (!follow) return json({ error: 'Active or paused copy not found.' }, 404);
      const previousValue = Number(follow.current_value);
      const nextValue = Math.round((previousValue + signedAmount + Number.EPSILON) * 100) / 100;
      if (!Number.isFinite(nextValue) || nextValue < 0) return json({ error: 'Subtraction cannot reduce the copy value below zero.' }, 400);

      const at = new Date().toISOString();
      const result = {
        value: nextValue,
        fee: 0,
        peak: Math.max(Number(follow.peak_value), nextValue),
        feeHighWater: action === 'add'
          ? Math.max(Number(follow.fee_high_water), nextValue)
          : Number(follow.fee_high_water),
      };
      const audit = statement(db, `INSERT INTO admin_audit_logs
        (admin_user_id,action,entity_type,entity_id,details_json)
        SELECT ?,'copy.pnl_adjustment','copy_adjustment',?,
          json_object('request_id',?,'amount',?,'reason',?,'previous_value',?,'new_value',?)
        WHERE changes()=1`,
        admin.id, eventId, requestId, signedAmount, reason, previousValue, nextValue);
      const applied = await applyCopyEvent(db, follow, result, {
        id: eventId,
        kind: 'admin_adjustment',
        reason: eventReason,
        at,
      }, undefined, [audit]);
      if (!applied) {
        const duplicate = await statement(db, 'SELECT * FROM copy_activity WHERE id=?', eventId).first();
        const duplicateAudit = await statement(db, `SELECT admin_user_id FROM admin_audit_logs
          WHERE entity_type='copy_adjustment' AND entity_id=?`, eventId).first();
        if (duplicate?.follow_id === followId && Number(duplicate.net_pnl) === signedAmount &&
          duplicate.reason === eventReason && duplicateAudit?.admin_user_id === admin.id) {
          const current = await statement(db, 'SELECT * FROM copy_follows WHERE id=?', followId).first();
          return json({ ok: true, duplicate: true, follow: current ? rowToFollow(current) : null });
        }
        return json({ error: 'Copy changed while applying the adjustment. Refresh and retry.' }, 409);
      }
      const updated = await statement(db, 'SELECT * FROM copy_follows WHERE id=?', followId).first();
      return json({ ok: true, follow: updated ? rowToFollow(updated) : null });
    }

    const user = await getAuthenticatedUser(request, env);
    if (!user) return json({ error: 'Unauthorized' }, 401);
    if (url.pathname === '/api/copy-activity' && request.method === 'GET') {
      const id = url.searchParams.get('followId');
      const { results } = await statement(db, `SELECT a.*,t.name AS trader_name FROM copy_activity a
        JOIN copy_follows f ON f.id=a.follow_id JOIN traders t ON t.id=f.trader_id
        WHERE f.user_id=? AND (? IS NULL OR f.id=?) ORDER BY a.created_at DESC,a.rowid DESC LIMIT 200`, user.id, id, id).all();
      return json(results || []);
    }
    if (url.pathname === '/api/copy-summary' && request.method === 'GET') {
      const follows = await listFollows(db, user.id);
      const total_invested = follows.reduce((n, f) => n + f.allocated_amount, 0);
      const total_current = follows.reduce((n, f) => n + f.current_value, 0);
      return json({ total_invested, total_current, total_pnl: total_current - total_invested,
        total_pnl_percent: total_invested ? (total_current / total_invested - 1) * 100 : 0, count: follows.length });
    }
    if (url.pathname !== '/api/copy-trades') return json({ error: 'Method not allowed' }, 405);
    if (request.method === 'GET') return json(await listFollows(db, user.id, url.searchParams.get('history') === '1'));
    if (request.method === 'POST') {
      const body = await request.json();
      const amount = Number(body.allocated_amount);
      const traderId = Number(body.trader_id);
      if (!Number.isSafeInteger(traderId) || traderId < 1 || !Number.isFinite(amount) || amount < MIN_COPY_ALLOCATION || amount > 1e9 || Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-5) return json({ error: `Enter a valid allocation of at least $${MIN_COPY_ALLOCATION}, in cents.` }, 400);
      const risk = validateCopyRisk(body);
      const trader = await statement(db, 'SELECT * FROM traders WHERE id=? AND is_active=1', traderId).first();
      if (!trader) return json({ error: 'Trader is not accepting new copies.' }, 409);
      const id = crypto.randomUUID();
      const at = new Date().toISOString();
      await db.batch([
        statement(db, `INSERT INTO copy_follows (id,user_id,trader_id,allocated_amount,current_value,peak_value,fee_high_water,
          stop_loss_percent,take_profit_percent,leverage_multiplier,followed_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
          id, user.id, traderId, amount, amount, amount, amount, risk.stop_loss_percent, risk.take_profit_percent, risk.leverage_multiplier, at, at),
        statement(db, `INSERT INTO copy_activity (id,follow_id,kind,value_after,reason,created_at) VALUES (?,?,'started',?,'allocation',?)`, `${id}:start`, id, amount, at),
      ]);
      return json({ id }, 201);
    }
    const follow = await statement(db, 'SELECT * FROM copy_follows WHERE id=? AND user_id=?', url.searchParams.get('id'), user.id).first();
    if (!follow) return json({ error: 'Copy not found' }, 404);
    if (follow.status === 'stopped') return request.method === 'DELETE' ? json({ ok: true }) : json({ error: 'This copy has stopped.' }, 409);
    if (request.method === 'DELETE') {
      const position = await statement(db, 'SELECT * FROM copy_positions WHERE follow_id=?', follow.id).first();
      const executionFee = position ? position.quantity * position.mark_price * 0.0001 : 0;
      const exit = position ? position.mark_price * (1 + (position.side === 'BUY' ? -1 : 1) * 0.0002) : 0;
      const delta = position ? (position.side === 'BUY' ? 1 : -1) * (exit - position.mark_price) * position.quantity - executionFee : 0;
      const result = valueCopy(follow, follow.current_value > 0 ? delta / follow.current_value / follow.leverage_multiplier : 0);
      result.fee += executionFee;
      result.reason = 'user_stopped';
      const applied = await applyCopyEvent(db, follow, result, { id: `${follow.id}:stop:${follow.revision}`, kind: 'stopped', reason: 'user_stopped',
        trade_pnl: position ? (position.side === 'BUY' ? 1 : -1) * (exit - position.entry_price) * position.quantity - position.total_fees - result.fee : null,
        symbol: position?.symbol, side: position?.side, quantity: position?.quantity, entry_price: position?.entry_price, exit_price: position ? exit : null, at: new Date().toISOString() });
      return applied ? json({ ok: true }) : json({ error: 'Copy changed. Refresh and retry.' }, 409);
    }
    if (request.method === 'PUT') {
      const body = await request.json();
      if (body.status !== undefined && !['active', 'paused'].includes(body.status)) return json({ error: 'Invalid copy status' }, 400);
      const risk = validateCopyRisk({ ...follow, ...body });
      const result = valueCopy({ ...follow, ...risk }, 0);
      if (result.reason) return json({ error: 'These limits are already reached. Close this copy or choose wider limits.' }, 400);
      const at = new Date().toISOString();
      const eventId = `${follow.id}:settings:${follow.revision}`;
      // Settings and the revision check are one atomic transaction.
      const changes = await db.batch([
        statement(db, `UPDATE copy_follows SET stop_loss_percent=?,take_profit_percent=?,leverage_multiplier=?,
          status=?,stop_reason=?,revision=revision+1,updated_at=? WHERE id=? AND revision=? AND status <> 'stopped'`,
          risk.stop_loss_percent, risk.take_profit_percent, risk.leverage_multiplier,
          result.reason ? 'stopped' : body.status || follow.status, result.reason, at, follow.id, follow.revision),
        statement(db, `INSERT OR IGNORE INTO copy_activity (id,follow_id,kind,value_after,reason,created_at)
          SELECT ?,?,'settings',?,?,? WHERE changes()=1`, eventId, follow.id, follow.current_value,
          result.reason || (body.status === 'paused' ? 'paused' : body.status === 'active' ? 'resumed' : 'risk_updated'), at),
      ]);
      return changes[0].meta?.changes ? json({ ok: true }) : json({ error: 'Copy changed. Refresh and retry.' }, 409);
    }
    return json({ error: 'Method not allowed' }, 405);
  } catch (error) {
    const message = String(error?.message || error);
    if (/Insufficient balance|UNIQUE constraint|Maximum drawdown|Profit target|Trade multiplier/i.test(message)) return json({ error: /UNIQUE/.test(message) ? 'You already copy this trader.' : message }, 400);
    console.error('[copy-trading]', error);
    return json({ error: 'Copy trading is unavailable. Please retry.' }, 503);
  }
}

export async function runCopyTradingTick(env, now = new Date(), { quoteProvider, executionClock = () => new Date() } = {}) {
  const db = env.DB;
  const tick = Math.floor(now.getTime() / 60000);
  const at = now.toISOString();
  const summary = { traders: 0, updated: 0, follower_events: 0, quote_unavailable: 0, timestamp: at };
  const { results: traders } = await db.prepare("SELECT * FROM traders WHERE is_active=1 OR EXISTS (SELECT 1 FROM copy_follows WHERE trader_id=traders.id AND status<>'stopped')").all();
  const quoteCache = new Map();
  for (const trader of traders || []) {
    summary.traders++;
    const strategies = ['momentum', 'mean_reversion', 'scalper', 'swing', 'conservative'];
    const config = normalizeSyntheticConfig({ assets: JSON.parse(trader.asset_focus), session: trader.session_type, startingEquity: trader.recorded_starting_equity || trader.current_equity,
      strategyType: strategies[trader.id % strategies.length], riskProfile: trader.risk_score });
    await statement(db, `INSERT OR IGNORE INTO copy_simulation_state (trader_id,config,state) VALUES (?,?,?)`,
      trader.id, JSON.stringify(config), JSON.stringify({ equity: trader.current_equity, peakEquity: trader.current_equity, prices: {} })).run();
    const simulation = await statement(db, 'SELECT * FROM copy_simulation_state WHERE trader_id=?', trader.id).first();
    if (simulation.last_tick < tick) {
      const before = JSON.parse(simulation.state);
      const decisionDue = !(Date.parse(before.nextExecutionAt) > now.getTime());
      if (!decisionDue && !before.position) continue;
      const config = JSON.parse(simulation.config);
      // Historical positions require an audited price repair before market valuation.
      const legacyPosition = before.position && before.priceBasis !== 'market';
      if (legacyPosition) { summary.quote_unavailable++; continue; }
      let marketQuotes;
      if (!legacyPosition) {
        const assets = [...new Set([...config.assets, ...(before.position ? [before.position.symbol] : [])])];
        const missing = assets.filter(asset => !quoteCache.has(asset));
        const loaded = await loadCopyQuotes(missing, quoteProvider);
        for (const asset of missing) quoteCache.set(asset, loaded[asset] || null);
        marketQuotes = Object.fromEntries(assets.filter(asset => quoteCache.get(asset)).map(asset => [asset, quoteCache.get(asset)]));
        if ((before.position && !marketQuotes[before.position.symbol]) || !Object.keys(marketQuotes).length) {
          summary.quote_unavailable++;
          continue;
        }
      }
      const executionAt = executionClock().toISOString();
      let result;
      try {
        result = simulateTick({ marketQuotes, traderId: trader.id, tickId: tick, timestamp: executionAt,
          config: { ...config, tradingEnabled: Boolean(trader.is_active) && decisionDue, advancePositionAge: decisionDue }, state: before });
      } catch (error) {
        if (!/execution quote|position quote/.test(error.message)) throw error;
        summary.quote_unavailable++;
        continue;
      }
      // Persist each trader's own due time with the tick transaction so retries
      // retain the same schedule. Execution uses the actual fresh-quote time.
      const delayMs = 60000 + Math.floor(seededRandom(`schedule:${trader.id}:${tick}`)() * 240000);
      result.state.nextExecutionAt = decisionDue
        ? new Date(Date.parse(executionAt) + delayMs).toISOString()
        : before.nextExecutionAt;
      const change = before.equity > 0 ? (result.state.equity - before.equity) / before.equity : 0;
      const guard = 'EXISTS (SELECT 1 FROM copy_simulation_state WHERE trader_id=? AND last_tick=?)';
      const guardArgs = [trader.id, simulation.last_tick];
      const batch = [statement(db, `INSERT OR IGNORE INTO copy_simulation_ticks (trader_id,tick,change,detail,created_at)
        SELECT ?,?,?,?,? WHERE ${guard}`, trader.id, tick, change, JSON.stringify(result), at, ...guardArgs)];
      const position = result.state.position;
      const openFees = position ? Number(position.entry_fee || 0) + Number(position.borrowFeesAccrued || 0) : 0;
      const openPnl = position
        ? (position.side === 'BUY' ? 1 : -1) * (result.state.prices[position.symbol] - position.entry_price) * position.quantity - openFees
        : 0;
      const markedTrade = position ? { ...position, pnl: openPnl, pnl_percent: openPnl / position.equity_at_entry * 100, fees: openFees } : null;
      for (const trade of [result.trade || markedTrade].filter(Boolean)) {
        batch.push(statement(db, `INSERT INTO trader_trades
          (trader_id,event_id,symbol,side,quantity,entry_price,exit_price,pnl,pnl_percent,status,traded_at,closed_at,fees,close_reason,price_basis,entry_price_source,entry_quote_at,exit_price_source,exit_quote_at,price_review_status)
          SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE ${guard}
          ON CONFLICT(event_id) WHERE event_id IS NOT NULL DO UPDATE SET exit_price=excluded.exit_price,pnl=excluded.pnl,
            pnl_percent=excluded.pnl_percent,status=excluded.status,closed_at=excluded.closed_at,fees=excluded.fees,close_reason=excluded.close_reason,exit_price_source=excluded.exit_price_source,exit_quote_at=excluded.exit_quote_at,price_review_status=excluded.price_review_status`,
          trader.id, trade.event_id, trade.symbol, trade.side, trade.quantity, trade.entry_price, trade.exit_price ?? null,
          trade.pnl ?? 0, trade.pnl_percent ?? 0, trade.status, trade.traded_at, trade.closed_at ?? null, trade.fees || 0, trade.close_reason || null, trade.price_basis || 'synthetic', trade.entry_price_source || null, trade.entry_quote_at || null, trade.exit_price_source || null, trade.exit_quote_at || null,
          trade.price_basis === 'market' ? 'verified' : trade.price_basis === 'historical_reference' ? 'reconstructed' : 'pending', ...guardArgs));
      }
      batch.push(statement(db, `INSERT INTO trader_history (trader_id,snapshot_date,equity,daily_return)
        SELECT ?,?,?,? WHERE ${guard} ON CONFLICT(trader_id,snapshot_date) DO UPDATE SET equity=excluded.equity,daily_return=excluded.daily_return`,
        trader.id, at.slice(0, 10), result.state.equity, change * 100, ...guardArgs));
      batch.push(statement(db, `UPDATE traders SET current_equity=?,total_return=?,max_drawdown=max(max_drawdown,?),
        recorded_starting_equity=coalesce(recorded_starting_equity,?),performance_started_at=coalesce(performance_started_at,?),
        monthly_return=coalesce((?/(SELECT equity FROM trader_history WHERE trader_id=? AND snapshot_date<date(?,'start of month') ORDER BY snapshot_date DESC LIMIT 1)-1)*100,0),updated_at=?
        WHERE id=? AND ${guard}`, result.state.equity, (result.state.equity / config.startingEquity - 1) * 100,
        result.state.maxDrawdown, config.startingEquity, executionAt, result.state.equity, trader.id, executionAt, executionAt, trader.id, ...guardArgs));
      batch.push(statement(db, `UPDATE copy_simulation_state SET last_tick=?,state=? WHERE trader_id=? AND last_tick=?`, tick, JSON.stringify(result.state), ...guardArgs));
      const applied = await db.batch(batch);
      if (applied.at(-1).meta?.changes) summary.updated++;
    }
    const stored = await statement(db, 'SELECT * FROM copy_simulation_ticks WHERE trader_id=? AND tick=?', trader.id, tick).first();
    if (!stored) continue;
    const detail = JSON.parse(stored.detail);
    const { results: follows } = await statement(db, `SELECT * FROM copy_follows WHERE trader_id=? AND status<>'stopped' AND followed_at < ?`, trader.id, at).all();
    for (const follow of follows || []) {
      if (follow.last_tick >= tick) continue;
      const id = `${follow.id}:${tick}`;
      if (await statement(db, 'SELECT id FROM copy_activity WHERE id=?', id).first()) continue;
      let position = await statement(db, 'SELECT * FROM copy_positions WHERE follow_id=?', follow.id).first();
      let delta = 0;
      let executionFees = 0;
      let kind = 'valuation';
      let closeReason;
      let trade = position;
      let nextPosition;
      if (position) {
        const price = detail.state.prices[position.symbol];
        if (!Number.isFinite(price)) continue;
        const leadTrade = await statement(db, 'SELECT status,exit_price,close_reason FROM trader_trades WHERE event_id=?', position.event_id).first();
        const leadClosed = leadTrade?.status === 'CLOSED';
        const leaderPosition = detail.state.position?.event_id === position.event_id ? detail.state.position : null;
        const leaderTrade = detail.trade?.event_id === position.event_id ? detail.trade : null;
        const leaderBorrowAccrued = Number(leaderPosition?.borrowFeesAccrued
          ?? leaderTrade?.borrowFeesAccrued
          ?? position.leadBorrowFeesSeen
          ?? 0);
        const leaderBorrowDelta = Math.max(0, leaderBorrowAccrued - Number(position.leadBorrowFeesSeen || 0));
        const leaderQuantity = Number(leaderPosition?.quantity
          ?? leaderTrade?.quantity
          ?? position.leader_quantity
          ?? position.quantity);
        const borrowFee = leaderQuantity > 0 ? leaderBorrowDelta * position.quantity / leaderQuantity : 0;
        let mark = leadClosed ? leadTrade.exit_price : price;
        const direction = position.side === 'BUY' ? 1 : -1;
        const netTradePnl = direction * (mark - position.entry_price) * position.quantity
          - Number(position.total_fees || 0) - borrowFee - mark * position.quantity * 0.0001;
        const tradeStopReached = trader.id === MARK_HERGOTT_TRADER_ID && netTradePnl <= -MARK_COPY_TRADE_STOP_LOSS_USD;
        const closing = leadClosed || tradeStopReached;
        if (tradeStopReached && !leadClosed) mark *= 1 - direction * 0.0002;
        if (closing) closeReason = tradeStopReached ? 'trade_stop_loss' : leadTrade.close_reason;
        delta = (position.side === 'BUY' ? 1 : -1) * (mark - position.mark_price) * position.quantity;
        executionFees = borrowFee + (closing ? mark * position.quantity * 0.0001 : 0);
        trade = { ...position, exit_price: mark };
        nextPosition = closing ? null : { ...position, mark_price: mark, leadBorrowFeesSeen: leaderBorrowAccrued };
        if (closing) kind = 'closed';
      } else if (detail.openedTrade && follow.status === 'active') {
        const opened = detail.openedTrade;
        const quantity = opened.quantity * follow.current_value / opened.equity_at_entry * follow.leverage_multiplier;
        const mark = detail.state.prices[opened.symbol];
        position = { ...opened, leader_quantity: opened.quantity,
          leadBorrowFeesSeen: Number(opened.borrowFeesAccrued || 0), quantity, mark_price: mark };
        delta = (opened.side === 'BUY' ? 1 : -1) * (mark - opened.entry_price) * quantity;
        executionFees = opened.entry_price * quantity * 0.0001;
        trade = { ...position, exit_price: mark };
        nextPosition = position;
        kind = 'opened';
      } else continue;
      const effectiveChange = follow.current_value > 0 ? (delta - executionFees) / follow.current_value / follow.leverage_multiplier : 0;
      let value = valueCopy(follow, effectiveChange, trader.profit_sharing_fee);
      if (value.reason && nextPosition) {
        const reason = value.reason;
        const mark = nextPosition.mark_price;
        const exit = mark * (1 + (nextPosition.side === 'BUY' ? -1 : 1) * 0.0002);
        const closeFee = exit * nextPosition.quantity * 0.0001;
        delta += (nextPosition.side === 'BUY' ? 1 : -1) * (exit - mark) * nextPosition.quantity;
        executionFees += closeFee;
        value = valueCopy(follow, follow.current_value > 0 ? (delta - executionFees) / follow.current_value / follow.leverage_multiplier : 0, trader.profit_sharing_fee);
        value.reason = reason;
        trade = { ...trade, exit_price: exit };
        nextPosition = null;
        kind = 'stopped';
      }
      value.fee += executionFees;
      if (nextPosition) nextPosition.total_fees = Number(position?.total_fees || 0) + value.fee;
      const applied = await applyCopyEvent(db, follow, value, { id, at, kind, tick,
        trade_pnl: nextPosition === null ? (trade.side === 'BUY' ? 1 : -1) * (trade.exit_price - trade.entry_price) * trade.quantity - Number(position?.total_fees || 0) - value.fee : null,
        symbol: trade.symbol, side: trade.side, quantity: trade.quantity,
        entry_price: trade.entry_price, exit_price: trade.exit_price,
        reason: closeReason || (kind === 'opened' ? 'strategy_entry' : 'market_move') }, nextPosition);
      if (applied) summary.follower_events++;
    }
    await statement(db, `UPDATE traders SET total_trades=(SELECT count(*) FROM trader_trades WHERE trader_id=? AND status='CLOSED'),
      win_rate_trades=coalesce((SELECT 100.0*sum(pnl>0)/nullif(count(*),0) FROM trader_trades WHERE trader_id=? AND status='CLOSED'),0),
      copiers_current=(SELECT count(*) FROM copy_follows WHERE trader_id=? AND status<>'stopped'),
      under_management=coalesce((SELECT sum(current_value) FROM copy_follows WHERE trader_id=? AND status<>'stopped'),0) WHERE id=?`,
      trader.id, trader.id, trader.id, trader.id, trader.id).run();
  }
  // Tick rows remain available for two days; hourly pruning is enough and
  // avoids running the retention scan on every minute of the trading tick.
  if (now.getUTCMinutes() === 0) {
    await statement(db, 'DELETE FROM copy_simulation_ticks WHERE tick < ?', tick - 2880).run();
  }
  return summary;
}
