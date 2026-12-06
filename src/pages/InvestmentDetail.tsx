import { useEffect, useMemo, useRef, useState } from 'react';
import { Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ArrowLeft, CalendarClock, CheckCircle2, Clock3, LockKeyhole, TrendingDown, TrendingUp, WalletCards } from 'lucide-react';
import { useNavigate, useParams } from 'react-router-dom';
import AppShell from '../components/AppShell';
import BotCoreVisualizer from '../components/BotCoreVisualizer';
import { apiGet, apiSend } from '../lib/api';
import { formatMoney } from '../lib/format';
import { startVisibleInterval } from '../lib/visible-interval';

type Transaction = { id?: number; type?: string; amount?: number; description?: string; created_at?: string; logged_at?: string };
type Investment = { id: number; plan_id?: number; tier_id?: number; planName?: string; fundName?: string; plan_name?: string; initialAmount?: number; amount?: number; earned?: number; currentValue?: number; current_value?: number; startDate?: string; start_date?: string; endDate?: string; end_date?: string; status?: string; roiWithdrawn?: boolean; roi_withdrawn?: boolean; roiWithdrawalPending?: boolean; tier?: { duration_days?: number; roi_min?: number; roi_max?: number; volatility_min?: number; volatility_max?: number }; tier_details?: { duration_days?: number; roi_min?: number; roi_max?: number; volatility_min?: number; volatility_max?: number }; plan?: { name?: string; duration_days?: number; total_return?: number }; lastTransactions?: Transaction[] };
type InvestmentDetailResponse = { investment: Investment; transactions: Transaction[]; userTier?: string; lockedBalance?: number; withdrawalPending?: boolean };
type Tab = 'activity' | 'withdrawal' | 'details';

const dateLabel = (value?: string, time = false) => value ? new Date(value).toLocaleString(undefined, time ? { dateStyle: 'medium', timeStyle: 'short' } : { dateStyle: 'medium' }) : '—';
const signedAmount = (tx: Transaction) => ['loss', 'roi_loss'].includes(tx.type || '') ? -Number(tx.amount || 0) : Number(tx.amount || 0);
const isActivityTick = (tx: Transaction) => ['gain', 'loss', 'roi_gain', 'roi_loss'].includes(tx.type || '');
function normalizeInvestment(investment: Investment, transactions: Transaction[], withdrawalPending = false): Investment {
  const planTier = investment.plan ? { duration_days: investment.plan.duration_days, roi_min: Number(investment.plan.total_return || 0) * 0.9, roi_max: Number(investment.plan.total_return || 0) * 1.1, volatility_min: 2, volatility_max: 6 } : undefined;
  const initialAmount = investment.initialAmount ?? investment.amount;
  const currentValue = Number(initialAmount || 0) + Number(investment.earned || 0);
  const botPlanNames: Record<number, string> = {
    1: 'Pulse Scalper',
    2: 'Momentum Grid',
    3: 'Trend Engine',
    4: 'Quant Alpha',
  };
  const productId = Number(investment.plan_id ?? investment.tier_id);
  const planName = botPlanNames[productId] || investment.planName || investment.plan_name || investment.plan?.name;
  return { ...investment, planName, initialAmount, currentValue, startDate: investment.startDate || investment.start_date, endDate: investment.endDate || investment.end_date, roiWithdrawn: investment.roiWithdrawn ?? investment.roi_withdrawn, roiWithdrawalPending: investment.roiWithdrawalPending ?? withdrawalPending, tier: investment.tier || investment.tier_details || planTier, lastTransactions: transactions };
}

export default function InvestmentDetail() {
  const { id } = useParams(); const navigate = useNavigate();
  const [investment, setInvestment] = useState<Investment | null>(null); const [userTier, setUserTier] = useState('Member'); const [lockedBalance, setLockedBalance] = useState(0);
  const [loading, setLoading] = useState(true); const [error, setError] = useState(''); const [tab, setTab] = useState<Tab>('activity'); const [flash, setFlash] = useState<'gain' | 'loss' | null>(null);
  const lastValue = useRef<number | null>(null);
  useEffect(() => { let active = true; let firstLoad = true; let flashTimer: ReturnType<typeof setTimeout> | undefined; const load = async (initial = false) => { try { if (initial) setLoading(true); const data = await apiGet<InvestmentDetailResponse>(`/api/investments?id=${encodeURIComponent(id || '')}`); if (!active) return; const match = normalizeInvestment(data.investment, data.transactions || [], data.withdrawalPending); const nextValue = Number(match.currentValue ?? match.initialAmount ?? 0); if (lastValue.current !== null && lastValue.current !== nextValue) { setFlash(nextValue > lastValue.current ? 'gain' : 'loss'); clearTimeout(flashTimer); flashTimer = setTimeout(() => active && setFlash(null), 1250); } lastValue.current = nextValue; setInvestment(match); setUserTier(data.userTier || 'Member'); setLockedBalance(Number(data.lockedBalance || 0)); setError(''); } catch (cause) { if (active) setError(cause instanceof Error ? cause.message : 'Failed to load bot deployment'); } finally { if (active && initial) setLoading(false); } }; const stopPolling = startVisibleInterval(() => { const initial = firstLoad; firstLoad = false; return load(initial); }, 10000); return () => { active = false; stopPolling(); clearTimeout(flashTimer); }; }, [id]);
  const summary = useMemo(() => { if (!investment) return null; const principal = Number(investment.initialAmount || 0); const current = Number(investment.currentValue ?? principal); const pnl = current - principal; const start = investment.startDate ? new Date(investment.startDate).getTime() : Date.now(); const end = investment.endDate ? new Date(investment.endDate).getTime() : start; const progress = investment.status === 'active' ? Math.min(100, Math.max(0, ((Date.now() - start) / Math.max(1, end - start)) * 100)) : 100; const duration = Math.max(1, Math.ceil((end - start) / 86400000)); return { principal, current, pnl, roi: principal ? pnl / principal * 100 : 0, progress, duration, elapsed: Math.min(duration, Math.floor(duration * progress / 100)) }; }, [investment]);
  const transactions = useMemo(() => [...(investment?.lastTransactions || [])].sort((a, b) => new Date(b.created_at || b.logged_at || 0).getTime() - new Date(a.created_at || a.logged_at || 0).getTime()), [investment]);
  const activityTotals = useMemo(() => transactions.filter(isActivityTick).reduce((totals, tx) => { const amount = signedAmount(tx); if (amount >= 0) totals.gains += amount; else totals.losses += Math.abs(amount); return totals; }, { gains: 0, losses: 0 }), [transactions]);
  const chart = useMemo(() => { if (!investment || !summary) return []; let value = summary.principal; const points = [{ label: dateLabel(investment.startDate), value }]; [...transactions].reverse().filter(isActivityTick).forEach((tx) => { value += signedAmount(tx); points.push({ label: dateLabel(tx.created_at || tx.logged_at), value: Number(value.toFixed(2)) }); }); if (!transactions.length || value !== summary.current) points.push({ label: 'Live', value: summary.current }); return points; }, [investment, summary, transactions]);
  if (loading) return <AppShell><div className="mt-8 h-96 animate-pulse rounded-xl bg-white/5" /></AppShell>;
  if (error || !investment || !summary) return <AppShell><div className="max-w-xl rounded-md border border-rose-500/25 bg-rose-500/10 p-5 text-rose-100"><div className="text-sm">{error || 'Bot deployment not found.'}</div><button onClick={() => navigate('/app/bot-trading')} className="mt-4 rounded-sm bg-rose-500/15 px-3 py-2 text-xs uppercase tracking-widest">Back to bot trading</button></div></AppShell>;
  const live = investment.status === 'active'; const positive = summary.pnl >= 0; const plan = investment.planName || investment.fundName || 'Bot trading';
  return (
    <AppShell>
      <section className="overflow-hidden rounded-xl border border-white/10 bg-[#080d15]">
        <header className="border-b border-white/10 bg-gradient-to-br from-amber-400/15 via-[#101a2a] to-[#080d15] p-5 sm:p-8">
          <button onClick={() => navigate('/app/bot-trading')} className="inline-flex items-center gap-2 text-xs uppercase tracking-widest text-stone-300 hover:text-white">
            <ArrowLeft size={15} /> Back to bot trading
          </button>
          <div className="mt-8 flex flex-col justify-between gap-5 sm:flex-row sm:items-end">
            <div>
              <div className="inline-flex rounded-full border border-amber-300/30 bg-amber-300/10 px-3 py-1 text-[10px] font-bold uppercase tracking-[0.2em] text-amber-200">{plan}</div>
              <h1 className="mt-3 font-display text-3xl sm:text-4xl">Bot deployment #{investment.id}</h1>
            </div>
            <div className={`inline-flex items-center gap-2 self-start rounded-full border px-3 py-1.5 text-[10px] font-bold uppercase tracking-[0.18em] ${live ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-300' : 'border-sky-400/30 bg-sky-400/10 text-sky-300'}`}>
              <span className={`h-2 w-2 rounded-full ${live ? 'animate-pulse bg-emerald-300' : 'bg-sky-300'}`} />
              {live ? 'Live' : 'Matured'}
            </div>
          </div>
        </header>
        <div className="p-5 sm:p-8">
          <BotCoreVisualizer
            live={live}
            planName={plan}
            progress={summary.progress}
            roi={summary.roi}
            endDate={investment.endDate}
            events={transactions.filter(isActivityTick)}
          />
          <div className={`rounded-xl border p-6 text-center transition-colors duration-300 ${flash === 'gain' ? 'border-emerald-300/50 bg-emerald-400/10' : flash === 'loss' ? 'border-rose-300/50 bg-rose-400/10' : 'border-white/10 bg-white/[0.025]'}`}>
            <div className="text-[10px] uppercase tracking-[0.25em] text-stone-500">Live value</div>
            <div className="mt-3 font-mono text-4xl font-bold tracking-tight text-white sm:text-6xl">{formatMoney(summary.current)}</div>
            <div className={`mt-3 inline-flex items-center gap-1 font-mono text-sm ${positive ? 'text-emerald-300' : 'text-rose-300'}`}>
              {positive ? <TrendingUp size={16} /> : <TrendingDown size={16} />}
              {positive ? '+' : '-'}{formatMoney(Math.abs(summary.pnl))} ({summary.roi.toFixed(2)}%)
            </div>
            <div className="mt-1 text-[10px] uppercase tracking-widest text-stone-500">Estimated result · actual performance may vary</div>
            <div className="mt-3 text-xs text-stone-500">Allocated capital: {formatMoney(summary.principal)}</div>
          </div>
          <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Metric icon={TrendingUp} label="Estimated ROI" value={`${summary.roi.toFixed(2)}%`} tone={positive ? 'text-emerald-300' : 'text-rose-300'} />
            <Metric icon={TrendingUp} label="Gains" value={formatMoney(activityTotals.gains)} tone="text-emerald-300" />
            <Metric icon={TrendingDown} label="Losses" value={formatMoney(activityTotals.losses)} tone="text-rose-300" />
            <Metric icon={Clock3} label="Duration elapsed" value={`Day ${summary.elapsed} of ${summary.duration}`} sub={`${summary.progress.toFixed(0)}% complete`} />
            <Metric icon={CalendarClock} label="Maturity date" value={dateLabel(investment.endDate, true)} />
            <Metric icon={WalletCards} label="Account tier" value={userTier} />
          </div>
          <Chart data={chart} principal={summary.principal} />
          <div className="mt-6 rounded-xl border border-white/10 bg-white/[0.025] p-4 sm:p-5">
            <div className="flex items-center justify-between text-[10px] uppercase tracking-[0.2em] text-stone-500">
              <span>{live ? 'Maturity progress' : 'Maturity status'}</span>
              <span>{live ? `${summary.progress.toFixed(1)}%` : 'Completed'}</span>
            </div>
            {live ? (
              <>
                <div className="mt-3 h-3 overflow-hidden rounded-full bg-white/10">
                  <div className="h-full rounded-full bg-gradient-to-r from-amber-300 to-emerald-400" style={{ width: `${summary.progress}%` }} />
                </div>
                <div className="mt-2 flex justify-between text-xs text-stone-500">
                  <span>{dateLabel(investment.startDate)}</span>
                  <span>{dateLabel(investment.endDate)}</span>
                </div>
              </>
            ) : (
              <div className="mt-3 flex items-center gap-2 text-sm text-emerald-300">
                <CheckCircle2 size={18} /> Funds successfully matured.
              </div>
            )}
          </div>
        </div>
      </section>
      <section className="mt-6 rounded-xl border border-white/10 bg-[#080d15] p-4 sm:p-6">
        <div className="flex gap-1 overflow-x-auto border-b border-white/10">
          {(['activity', 'withdrawal', 'details'] as Tab[]).map((item) => (
            <button key={item} onClick={() => setTab(item)} className={`whitespace-nowrap px-3 py-3 text-xs uppercase tracking-widest ${tab === item ? 'border-b-2 border-amber-300 text-amber-200' : 'text-stone-500 hover:text-stone-200'}`}>
              {item === 'activity' ? 'Transaction log' : item === 'withdrawal' ? 'Withdrawal status' : 'Details'}
            </button>
          ))}
        </div>
        {tab === 'activity' && <Activity transactions={transactions.filter(isActivityTick)} currentValue={summary.current} />}
        {tab === 'withdrawal' && <Withdrawal live={live} withdrawn={Boolean(investment.roiWithdrawn)} pending={Boolean(investment.roiWithdrawalPending)} locked={lockedBalance} onWithdraw={() => navigate('/app/wallet')} />}
        {tab === 'details' && <InvestmentDetails investment={investment} latest={transactions.find(isActivityTick)} />}
      </section>
    </AppShell>
  );
}

function Metric({ icon: Icon, label, value, sub, tone = 'text-white' }: { icon: typeof TrendingUp; label: string; value: string; sub?: string; tone?: string }) { return <div className="rounded-lg border border-white/10 bg-white/[0.025] p-4"><div className="flex items-center justify-between text-[10px] uppercase tracking-[0.18em] text-stone-500"><span>{label}</span><Icon size={15} /></div><div className={`mt-3 font-mono text-lg ${tone}`}>{value}</div>{sub && <div className="mt-1 text-xs text-stone-500">{sub}</div>}</div>; }
function Chart({ data, principal }: { data: Array<{ label: string; value: number }>; principal: number }) { return <div className="mt-6 rounded-xl border border-white/10 bg-white/[0.025] p-4 sm:p-5"><div className="mb-4 flex items-center justify-between"><div><div className="text-[10px] uppercase tracking-[0.22em] text-stone-500">Performance</div><div className="mt-1 text-sm text-stone-300">Bot capital value over time</div></div><div className="text-xs text-stone-500">Break-even: {formatMoney(principal)}</div></div><div className="h-64"><ResponsiveContainer width="100%" height="100%"><AreaChart data={data}><defs><linearGradient id="investmentValue" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="#fbbf24" stopOpacity={0.4} /><stop offset="100%" stopColor="#fbbf24" stopOpacity={0} /></linearGradient></defs><CartesianGrid stroke="#ffffff" strokeOpacity={0.06} vertical={false} /><XAxis dataKey="label" hide /><YAxis width={72} tickFormatter={(v) => `$${Number(v).toLocaleString()}`} tick={{ fill: '#78716c', fontSize: 10 }} axisLine={false} tickLine={false} /><Tooltip contentStyle={{ background: '#101722', border: '1px solid rgba(255,255,255,.12)', borderRadius: 8 }} formatter={(value) => [formatMoney(Number(value ?? 0)), 'Value']} /><ReferenceLine y={principal} stroke="#94a3b8" strokeDasharray="4 4" /><Area type="monotone" dataKey="value" stroke="#fbbf24" strokeWidth={2} fill="url(#investmentValue)" /></AreaChart></ResponsiveContainer></div></div>; }
function Activity({ transactions, currentValue }: { transactions: Transaction[]; currentValue: number }) {
  return (
    <div className="mt-5">
      {transactions.length ? (
        <div
          role="region"
          aria-label="Transaction log entries"
          tabIndex={0}
          className="max-h-[45rem] overflow-y-auto overscroll-contain pr-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300/50"
        >
          <div className="space-y-2">
            {transactions.map((tx, i) => {
              const amount = signedAmount(tx);
              return (
                <div
                  key={`${tx.id || 'tx'}-${i}`}
                  className="grid h-16 grid-cols-[1fr_auto] items-center gap-3 rounded-lg border border-white/10 bg-white/[0.02] p-3 text-sm sm:grid-cols-[1.3fr_1fr_0.7fr]"
                >
                  <div className="min-w-0">
                    <div className="truncate font-medium text-stone-200">{tx.description || tx.type || 'Transaction'}</div>
                    <div className="mt-1 whitespace-nowrap text-xs text-stone-500">{dateLabel(tx.created_at || tx.logged_at)}</div>
                  </div>
                  <div className={`self-center whitespace-nowrap font-mono ${amount >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                    {amount >= 0 ? '+' : '-'}{formatMoney(Math.abs(amount))}
                  </div>
                  <div className="hidden self-center whitespace-nowrap text-right font-mono text-xs text-stone-500 sm:block">
                    Live: {formatMoney(currentValue)}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="py-8 text-center text-sm text-stone-500">No activity has been recorded yet.</div>
      )}
    </div>
  );
}
function Withdrawal({ live, withdrawn, pending, locked, onWithdraw }: { live: boolean; withdrawn: boolean; pending: boolean; locked: number; onWithdraw: () => void }) {
  const { id } = useParams();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function requestRelease() {
    const investmentId = Number(id);
    if (!Number.isSafeInteger(investmentId) || investmentId <= 0) return setError('Bot deployment could not be identified.');
    setBusy(true);
    setError('');
    try {
      const detail = await apiGet<InvestmentDetailResponse>(`/api/investments?id=${encodeURIComponent(String(investmentId))}`);
      const investmentValue = Number(detail.investment.amount || 0) + Number(detail.investment.earned || 0);
      const amount = Number(Math.min(locked, investmentValue).toFixed(2));
      if (!(amount > 0)) throw new Error('No matured balance is available for this investment.');
      await apiSend('/api/withdrawal-request', 'POST', {
        type: 'roi',
        investment_id: investmentId,
        amount,
        currency: 'USD',
      });
      onWithdraw();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to request ROI release.');
    } finally {
      setBusy(false);
    }
  }

  if (live) return <div className="mt-5 rounded-lg border border-white/10 bg-white/[0.02] p-5 text-sm text-stone-400"><LockKeyhole className="mb-3 text-stone-500" size={20} />Bot profits can be withdrawn after the cycle matures.</div>;
  if (withdrawn) return <div className="mt-5 rounded-lg border border-emerald-400/20 bg-emerald-400/5 p-5 text-sm text-emerald-200"><CheckCircle2 className="mb-3" size={20} />ROI withdrawal has been requested or completed.</div>;
  return (
    <div className="mt-5 rounded-lg border border-amber-400/20 bg-amber-400/5 p-5">
      <div className="text-sm text-stone-300">Matured bot profits are awaiting release.</div>
      <div className="mt-2 font-mono text-2xl text-white">{formatMoney(locked)}</div>
      {pending ? (
        <div className="mt-3 text-xs text-amber-200">Withdrawal request is awaiting approval.</div>
      ) : (
        <button
          disabled={busy}
          onClick={() => void requestRelease()}
          className="mt-4 rounded-md bg-amber-300 px-4 py-2 text-xs font-bold uppercase tracking-widest text-[#201707] disabled:opacity-60"
        >
          {busy ? 'Requesting…' : 'Request profit release'}
        </button>
      )}
      {error && <div className="mt-3 text-sm text-rose-200">{error}</div>}
    </div>
  );
}
function InvestmentDetails({ investment, latest }: { investment: Investment; latest?: Transaction }) { const tier = investment.tier; return <div className="mt-5 grid gap-3 sm:grid-cols-2"><div className="rounded-lg border border-white/10 bg-white/[0.02] p-4"><div className="text-[10px] uppercase tracking-widest text-stone-500">Estimated ROI range</div><div className="mt-2 font-mono text-lg text-white">{tier?.roi_min ?? '—'}% – {tier?.roi_max ?? '—'}%</div></div><div className="rounded-lg border border-white/10 bg-white/[0.02] p-4"><div className="text-[10px] uppercase tracking-widest text-stone-500">Volatility range</div><div className="mt-2 font-mono text-lg text-white">{tier?.volatility_min ?? '—'}% – {tier?.volatility_max ?? '—'}%</div></div><div className="rounded-lg border border-white/10 bg-white/[0.02] p-4 sm:col-span-2"><div className="text-[10px] uppercase tracking-widest text-stone-500">Latest update</div><div className="mt-2 text-sm text-stone-300">{latest ? `${(latest.description || latest.type || 'ROI update')} · ${dateLabel(latest.created_at || latest.logged_at)}` : 'No updates have been recorded yet.'}</div></div><div className="text-xs leading-relaxed text-stone-500 sm:col-span-2">Estimated results can move higher or lower. Capital is not guaranteed.</div></div>; }


