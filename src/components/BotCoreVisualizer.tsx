import { useEffect, useState } from 'react';
import { Bot, Cpu } from 'lucide-react';
import { formatMoney } from '../lib/format';

type BotActivityEvent = {
  id?: number;
  type?: string;
  amount?: number;
  description?: string;
  created_at?: string;
  logged_at?: string;
};

type BotCoreVisualizerProps = {
  live: boolean;
  planName: string;
  progress: number;
  roi: number;
  endDate?: string;
  events: BotActivityEvent[];
};

const waveformPath = 'M0 16 H15 L21 16 L27 6 L33 27 L40 12 L46 16 H64 L70 16 L76 9 L82 23 L89 16 H107 L113 16 L120 4 L127 28 L134 11 L141 16 H158 L164 16 L170 8 L176 24 L180 16';

function formatCountdown(milliseconds: number) {
  const totalSeconds = Math.floor(milliseconds / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${days ? `${days}d ` : ''}${hours}h ${minutes}m ${seconds}s`;
}

function formatEventTime(value?: string) {
  if (!value) return 'Time unavailable';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? 'Time unavailable'
    : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export default function BotCoreVisualizer({
  live,
  planName,
  progress,
  roi,
  endDate,
  events,
}: BotCoreVisualizerProps) {
  const positive = roi >= 0;
  const cycleProgress = Number.isFinite(progress) ? Math.min(100, Math.max(0, progress)) : 0;
  const endTime = endDate ? new Date(endDate).getTime() : Number.NaN;
  const hasEndTime = Number.isFinite(endTime);
  const [now, setNow] = useState(() => Date.now());
  const remaining = hasEndTime ? Math.max(0, endTime - now) : 0;
  const phase = !live
    ? 'Cycle complete'
    : cycleProgress >= 75
      ? 'Final approach'
      : cycleProgress >= 35
        ? 'Mid-cycle'
        : 'Cycle online';
  const phaseTone = !live || cycleProgress >= 75
    ? 'text-emerald-300'
    : cycleProgress >= 35
      ? 'text-amber-300'
      : 'text-cyan-300';

  useEffect(() => {
    if (!live || !hasEndTime) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [live, hasEndTime]);

  return (
    <section
      aria-label={`Bot cycle status for ${planName}`}
      className="bot-hud-grid relative isolate mb-5 overflow-hidden rounded-xl border border-cyan-300/20 bg-[#06111a] p-4 sm:p-5"
    >
      <div className="bot-hud-sweep pointer-events-none absolute inset-0" aria-hidden="true" />
      <div className="relative flex flex-col gap-5 sm:flex-row sm:items-center">
        <div className="flex min-w-0 items-center gap-4">
          <div className="relative grid h-20 w-20 shrink-0 place-items-center sm:h-24 sm:w-24">
            <div className="absolute inset-0 rounded-full border border-cyan-300/20" />
            <div className="absolute inset-[3px] rounded-full border border-dashed border-cyan-300/30 animate-spin motion-reduce:animate-none" style={{ animationDuration: '18s' }} />
            <div className="absolute inset-[10px] rounded-full border border-cyan-200/20 border-t-cyan-200/80 animate-spin motion-reduce:animate-none" style={{ animationDuration: '7s' }} />
            <div className="absolute inset-[18px] rounded-full bg-cyan-300/15 blur-md animate-pulse motion-reduce:animate-none" />
            <div className="bot-core-scanline relative grid h-12 w-12 place-items-center overflow-hidden rounded-full border border-cyan-200/40 bg-[#071b25] text-cyan-100 shadow-[0_0_24px_rgba(34,211,238,0.2)] sm:h-14 sm:w-14">
              <Bot size={27} strokeWidth={1.5} aria-hidden="true" />
            </div>
            <span className="absolute right-2 top-2 h-2 w-2 rounded-full bg-emerald-300 shadow-[0_0_10px_rgba(110,231,183,0.8)] animate-pulse motion-reduce:animate-none" />
          </div>

          <div className="min-w-0">
            <div className="flex items-center gap-2 text-[9px] font-semibold uppercase tracking-[0.24em] text-cyan-200/70">
              <Cpu size={13} aria-hidden="true" />
              Strategy core // {planName}
            </div>
            <h2 className="mt-1 font-display text-xl text-white sm:text-2xl">
              {live ? 'Cycle engine online' : 'Cycle complete'}
            </h2>
            <p className="mt-1 text-[11px] text-slate-400">
              {live ? 'Cycle telemetry active · outcomes may vary' : 'Cycle telemetry archived · outcomes may vary'}
            </p>
          </div>
        </div>

        <div className="flex items-center justify-between gap-5 border-t border-cyan-100/10 pt-4 sm:ml-auto sm:justify-end sm:border-l sm:border-t-0 sm:pl-6 sm:pt-0">
          <div>
            <div className="text-[9px] uppercase tracking-[0.2em] text-slate-500">Estimated ROI</div>
            <div className={`mt-1 font-mono text-lg ${positive ? 'text-emerald-300' : 'text-rose-300'}`}>
              {positive ? '+' : ''}{roi.toFixed(2)}%
            </div>
          </div>
          <div className="h-9 w-px bg-cyan-100/10" aria-hidden="true" />
          <div className="min-w-[130px]">
            <div className="flex items-center justify-between gap-4 text-[9px] uppercase tracking-[0.2em] text-slate-500">
              <span>Cycle progress</span>
              <span className="font-mono text-cyan-100/80">              {cycleProgress.toFixed(1)}%</span>
            </div>
            <div
              className="mt-2 h-1.5 overflow-hidden rounded-full bg-cyan-100/10"
              role="progressbar"
              aria-label="Bot cycle progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(cycleProgress)}
            >
              <div
                className="h-full rounded-full bg-gradient-to-r from-cyan-300 via-sky-300 to-emerald-300 transition-[width] duration-700"
                style={{ width: `${cycleProgress}%` }}
              />
            </div>
          </div>
        </div>
      </div>

      <div className="relative mt-5 grid gap-5 border-t border-cyan-100/10 pt-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
        <div>
          <div className="flex items-center justify-between gap-4">
            <span className="text-[9px] uppercase tracking-[0.2em] text-slate-500">Cycle telemetry</span>
            <span className="font-mono text-[10px] text-cyan-100/70">{cycleProgress.toFixed(1)}% traced</span>
          </div>
          <svg
            className="mt-2 h-9 w-full max-w-[260px]"
            viewBox="0 0 180 32"
            role="img"
            aria-label={`Cycle telemetry waveform, ${cycleProgress.toFixed(1)} percent complete`}
            preserveAspectRatio="none"
          >
            <path d={waveformPath} fill="none" pathLength="100" stroke="currentColor" strokeOpacity="0.18" strokeWidth="1.5" />
            <path
              d={waveformPath}
              fill="none"
              pathLength="100"
              stroke="currentColor"
              strokeDasharray={`${cycleProgress} 100`}
              strokeLinecap="round"
              strokeWidth="1.8"
              className="animate-pulse text-cyan-200 motion-reduce:animate-none"
            />
          </svg>
        </div>

        <div className="sm:min-w-[220px] sm:border-l sm:border-cyan-100/10 sm:pl-5">
          <div className="flex items-center justify-between gap-4">
            <span className="text-[9px] uppercase tracking-[0.2em] text-slate-500">Maturity countdown</span>
            <span className={`flex items-center gap-1.5 text-[9px] uppercase tracking-[0.16em] ${phaseTone}`}>
              <span className={`h-1.5 w-1.5 rounded-full bg-current ${live ? 'animate-pulse motion-reduce:animate-none' : ''}`} />
              {phase}
            </span>
          </div>
          <div className={`mt-2 font-mono text-sm ${phaseTone}`}>
            {!live ? 'Maturity reached' : hasEndTime ? formatCountdown(remaining) : 'Maturity date unavailable'}
          </div>
        </div>
      </div>

      <div className="relative mt-4 border-t border-cyan-100/10 pt-4">
        <div className="flex items-center justify-between gap-3">
          <span className="text-[9px] uppercase tracking-[0.2em] text-slate-500">Mission log</span>
          <span className="text-[9px] uppercase tracking-[0.16em] text-slate-600">
            {events.length} recorded {events.length === 1 ? 'event' : 'events'}
          </span>
        </div>
        {events.length ? (
          <ol className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {events.slice(0, 3).map((event, index) => {
              const amount = Number(event.amount);
              const isLoss = ['loss', 'roi_loss'].includes(event.type || '');
              const hasAmount = Number.isFinite(amount);
              return (
                <li
                  key={event.id ?? `${event.created_at || event.logged_at || 'event'}-${index}`}
                  className="grid min-w-0 grid-cols-[1fr_auto] gap-3 rounded-lg border border-cyan-100/10 bg-[#07141d]/70 p-3"
                >
                  <div className="min-w-0">
                    <div className="truncate text-xs font-medium text-slate-200">
                      {event.description || (event.type || 'Bot event').replace(/_/g, ' ')}
                    </div>
                    <div className="mt-1 text-[10px] text-slate-500">
                      {formatEventTime(event.created_at || event.logged_at)}
                    </div>
                  </div>
                  {hasAmount && (
                    <span className={`self-center whitespace-nowrap font-mono text-xs ${isLoss ? 'text-rose-300' : 'text-emerald-300'}`}>
                      {isLoss ? '-' : '+'}{formatMoney(Math.abs(amount))}
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
        ) : (
          <p className="mt-3 text-xs text-slate-500">No cycle events recorded yet.</p>
        )}
      </div>
    </section>
  );
}
