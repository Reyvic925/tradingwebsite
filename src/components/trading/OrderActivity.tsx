import { useEffect, useState } from 'react';
import { apiGet } from '../../lib/api';
import { formatMoney, formatOpaqueId, formatPrice, formatReference } from '../../lib/format';
import type { TerminalOrder } from './types';
export default function OrderActivity({ orders, timezone }: { orders: TerminalOrder[]; timezone: string }) {
  const [history, setHistory] = useState<TerminalOrder[]>([]);
  const [cursor, setCursor] = useState(Number.MAX_SAFE_INTEGER);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    const loadInitialHistory = async () => {
      try {
        const rows = await apiGet<TerminalOrder[]>(`/api/paper/orders?before=${Number.MAX_SAFE_INTEGER}`);
        if (!active) return;
        setHistory(rows);
        setCursor(rows.at(-1) ? Number(rows.at(-1)!.id) : 0);
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : 'Order history unavailable');
      } finally {
        if (active) setLoading(false);
      }
    };
    void loadInitialHistory();
    return () => {
      active = false;
    };
  }, []);

  const load = async (before: number) => {
    setLoading(true);
    try {
      const rows = await apiGet<TerminalOrder[]>(`/api/paper/orders?before=${before}`);
      setHistory((old) => [...new Map([...old, ...rows].map((order) => [order.id, order])).values()]);
      setCursor(rows.at(-1) ? Number(rows.at(-1)!.id) : 0);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Order history unavailable');
    } finally {
      setLoading(false);
    }
  };

  const date = (value: string | null | undefined) => value
    ? new Intl.DateTimeFormat('en-GB', { timeZone: timezone, dateStyle: 'short', timeStyle: 'medium' }).format(Date.parse(value))
    : '—';
  const mergedHistory = [...new Map([...history, ...orders].map((order) => [order.id, order])).values()];
  const sortedHistory = mergedHistory.sort((a, b) => Number(b.id) - Number(a.id));

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/5 px-3 py-2">
        <span className="text-[10px] text-stone-400">{history.length} orders loaded</span>
        <span className="text-[9px] text-stone-500">Realized P&amp;L is shown on closing fills.</span>
      </div>
      <div className="overflow-x-auto">
        <table className="terminal-table min-w-[860px]">
          <thead>
            <tr>
              <th>Order</th>
              <th>Status</th>
              <th>Realized P&amp;L</th>
              <th>Received · {timezone}</th>
              <th>Trigger / fill</th>
              <th>Time to fill</th>
            </tr>
          </thead>
          <tbody>
            {sortedHistory.map((order) => {
              const duration = order.filled_at && order.received_at
                ? Math.max(0, Date.parse(order.filled_at) - Date.parse(order.received_at))
                : null;
              const realizedPnl = order.realized_pnl == null ? null : Number(order.realized_pnl);
              const hasRealizedPnl = realizedPnl !== null && Number.isFinite(realizedPnl);
              const orderReference = order.client_order_id || formatOpaqueId(order.id);

              return (
                <tr key={order.id}>
                  <td className="font-mono" title={orderReference}>
                    {formatReference(orderReference)} {order.symbol}
                    <div className="text-[9px] text-stone-500">{order.side} {order.quantity} · {order.type} · {order.time_in_force}</div>
                  </td>
                  <td>
                    <span className={order.status === 'filled' ? 'text-emerald-300' : order.status === 'rejected' ? 'text-rose-300' : 'text-stone-400'}>
                      {order.status === 'cancelled' && order.reject_reason === 'Order expired.' ? 'expired' : order.status}
                    </span>
                    <div className="mt-1 max-w-48 text-[9px] text-stone-500">{order.reject_reason}</div>
                  </td>
                  <td className="font-mono text-xs">
                    {hasRealizedPnl ? (
                      <span className={realizedPnl >= 0 ? 'text-emerald-300' : 'text-rose-300'}>
                        {realizedPnl > 0 ? '+' : ''}{formatMoney(realizedPnl)}
                      </span>
                    ) : order.status === 'filled' && order.intent === 'open' ? (
                      <span className="text-amber-200" title="Entry orders do not realize P&L; it appears on closing fills.">Entry</span>
                    ) : '—'}
                  </td>
                  <td className="text-[10px]">{date(order.received_at || order.created_at)}</td>
                  <td className="text-[10px]">
                    {order.filled_price != null ? formatPrice(order.filled_price) : '—'}
                    <div className="text-[9px] text-stone-500">{date(order.filled_at || order.triggered_at)}</div>
                  </td>
                  <td className="font-mono text-[10px]">
                    {duration === null ? '—' : duration < 1000 ? `${duration}ms` : `${(duration / 1000).toFixed(1)}s`}
                    <div className="text-[9px] text-stone-600">Includes queue time; separate from market-data delay.</div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {error && <p className="p-3 text-xs text-rose-300">{error}</p>}
        <button type="button" className="terminal-button m-3" disabled={loading || !cursor} onClick={() => void load(cursor)}>
          {loading ? 'Loading…' : cursor ? 'Load older orders' : 'All available orders loaded'}
        </button>
      </div>
    </div>
  );
}
