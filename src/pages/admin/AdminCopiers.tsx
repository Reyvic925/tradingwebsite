import { useEffect, useState, type FormEvent } from 'react';
import AdminShell from '../../components/AdminShell';
import { authHeaders } from '../../lib/api';
import { formatMoney } from '../../lib/format';

type Copier = {
  id: string;
  user_id: string;
  email: string;
  full_name?: string | null;
  trader_id: number;
  trader_name: string;
  allocated_amount: number;
  current_value: number;
  pnl: number;
  status: 'active' | 'paused';
  open_symbol?: string | null;
  open_side?: string | null;
  updated_at: string;
};

type Adjustment = {
  copier: Copier;
  action: 'add' | 'subtract';
  amount: string;
  reason: string;
  requestId: string;
};

async function readJson(response: Response) {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(text || `Request failed (${response.status})`);
  }
}

export default function AdminCopiers() {
  const [copiers, setCopiers] = useState<Copier[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [adjustment, setAdjustment] = useState<Adjustment | null>(null);

  async function load() {
    setLoading(true);
    setError('');
    try {
      const response = await fetch('/api/admin/copy-follows', { headers: await authHeaders() });
      const data = await readJson(response);
      if (!response.ok) throw new Error(data?.error || 'Unable to load active copiers.');
      setCopiers(Array.isArray(data) ? data : []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to load active copiers.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(() => { void load(); }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  function openAdjustment(copier: Copier) {
    setNotice('');
    setAdjustment({
      copier,
      action: 'add',
      amount: '',
      reason: '',
      requestId: crypto.randomUUID(),
    });
  }

  async function submitAdjustment(event: FormEvent) {
    event.preventDefault();
    if (!adjustment || saving) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const headers = await authHeaders();
      headers['Content-Type'] = 'application/json';
      const response = await fetch('/api/admin/copy-follows', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          follow_id: adjustment.copier.id,
          action: adjustment.action,
          amount: Number(adjustment.amount),
          reason: adjustment.reason,
          request_id: adjustment.requestId,
        }),
      });
      const data = await readJson(response);
      if (!response.ok) throw new Error(data?.error || 'Unable to adjust copier P&L.');
      setAdjustment(null);
      setNotice('P&L adjustment recorded. It will be included in the wallet settlement when this copy stops.');
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to adjust copier P&L.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <AdminShell title="Copier P&L adjustments">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-3xl text-sm text-stone-400">
          Adjust the current value of an active or paused copy. The change is recorded in its activity and audit log, and settles to the user’s available wallet balance when copying stops.
        </p>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="rounded-sm border border-white/10 px-3 py-2 text-xs uppercase tracking-widest text-stone-300 hover:border-amber-400/50 disabled:opacity-50"
        >
          Refresh
        </button>
      </div>

      {error && <div role="alert" className="mb-4 rounded-sm border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-200">{error}</div>}
      {notice && <div role="status" className="mb-4 rounded-sm border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200">{notice}</div>}

      <div className="overflow-hidden rounded-md border border-white/10 bg-[#0a0f17]">
        <div className="overflow-x-auto">
          <table className="min-w-full text-left text-sm">
            <thead className="bg-white/[0.02] text-[10px] uppercase tracking-[0.18em] text-stone-500">
              <tr>
                <th className="px-4 py-3">Copier</th>
                <th className="px-4 py-3">Trader / position</th>
                <th className="px-4 py-3">Allocated</th>
                <th className="px-4 py-3">Current value</th>
                <th className="px-4 py-3">P&amp;L</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Action</th>
              </tr>
            </thead>
            <tbody>
              {copiers.map((copier) => (
                <tr key={copier.id} className="border-t border-white/10 align-top">
                  <td className="px-4 py-3">
                    <div className="text-stone-200">{copier.full_name || copier.email}</div>
                    <div className="mt-1 text-[10px] text-stone-500">{copier.email || copier.user_id}</div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="text-stone-200">{copier.trader_name}</div>
                    <div className="mt-1 text-[10px] text-stone-500">
                      {copier.open_symbol ? `${copier.open_side || ''} ${copier.open_symbol}`.trim() : 'No open position'}
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 font-mono text-stone-300">{formatMoney(Number(copier.allocated_amount))}</td>
                  <td className="whitespace-nowrap px-4 py-3 font-mono text-stone-300">{formatMoney(Number(copier.current_value))}</td>
                  <td className={`whitespace-nowrap px-4 py-3 font-mono ${Number(copier.pnl) >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                    {Number(copier.pnl) >= 0 ? '+' : ''}{formatMoney(Number(copier.pnl))}
                  </td>
                  <td className="px-4 py-3 capitalize text-stone-300">{copier.status}</td>
                  <td className="px-4 py-3">
                    <button
                      type="button"
                      onClick={() => openAdjustment(copier)}
                      className="whitespace-nowrap rounded-sm bg-amber-400/10 px-3 py-1.5 text-[11px] uppercase tracking-widest text-amber-200 hover:bg-amber-400/20"
                    >
                      Adjust P&amp;L
                    </button>
                  </td>
                </tr>
              ))}
              {!copiers.length && !loading && (
                <tr><td colSpan={7} className="px-4 py-10 text-center text-sm text-stone-500">No active or paused copies found.</td></tr>
              )}
              {loading && (
                <tr><td colSpan={7} className="px-4 py-10 text-center text-sm text-stone-500">Loading copiers…</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {adjustment && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <form onSubmit={submitAdjustment} className="w-full max-w-lg rounded-md border border-white/10 bg-[#0a0f17] p-5">
            <h2 className="text-lg font-semibold text-white">Adjust copy P&amp;L</h2>
            <p className="mt-2 text-sm text-stone-400">
              {adjustment.copier.full_name || adjustment.copier.email} · {adjustment.copier.trader_name}
            </p>
            <div className="mt-4 rounded border border-white/10 bg-black/20 p-3 text-xs text-stone-300">
              Current P&amp;L: <span className={Number(adjustment.copier.pnl) >= 0 ? 'text-emerald-300' : 'text-rose-300'}>{formatMoney(Number(adjustment.copier.pnl))}</span>
              <p className="mt-2 text-stone-500">This changes copy value only. It is not paid out immediately; the adjusted value is settled to the wallet when copying stops.</p>
            </div>
            <div className="mt-4 grid grid-cols-2 gap-2">
              {(['add', 'subtract'] as const).map((action) => (
                <button
                  key={action}
                  type="button"
                  aria-pressed={adjustment.action === action}
                  onClick={() => setAdjustment({ ...adjustment, action })}
                  className={`rounded-sm border px-3 py-2 text-xs uppercase tracking-widest ${
                    adjustment.action === action
                      ? action === 'add' ? 'border-emerald-400/50 bg-emerald-400/10 text-emerald-200' : 'border-rose-400/50 bg-rose-400/10 text-rose-200'
                      : 'border-white/10 text-stone-400'
                  }`}
                >
                  {action} P&amp;L
                </button>
              ))}
            </div>
            <label className="mt-4 block text-xs text-stone-400">
              Amount (USD)
              <input
                required
                type="number"
                min="0.01"
                max="1000000000"
                step="0.01"
                value={adjustment.amount}
                onChange={(event) => setAdjustment({ ...adjustment, amount: event.target.value })}
                className="mt-1 w-full rounded-sm border border-white/10 bg-black/30 px-3 py-2 font-mono text-sm text-white"
              />
            </label>
            <label className="mt-4 block text-xs text-stone-400">
              Reason (required; included in activity/audit history)
              <textarea
                required
                minLength={3}
                maxLength={500}
                value={adjustment.reason}
                onChange={(event) => setAdjustment({ ...adjustment, reason: event.target.value })}
                className="mt-1 h-24 w-full rounded-sm border border-white/10 bg-black/30 px-3 py-2 text-sm text-white"
              />
            </label>
            {error && <p role="alert" className="mt-3 text-sm text-rose-300">{error}</p>}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={saving}
                onClick={() => setAdjustment(null)}
                className="rounded-sm border border-white/10 px-3 py-2 text-xs uppercase tracking-widest text-stone-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-sm bg-amber-400 px-4 py-2 text-xs font-semibold uppercase tracking-widest text-[#1a1304] disabled:opacity-50"
              >
                {saving ? 'Saving…' : 'Apply adjustment'}
              </button>
            </div>
          </form>
        </div>
      )}
    </AdminShell>
  );
}
