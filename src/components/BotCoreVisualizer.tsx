import { Bot, Cpu } from 'lucide-react';

type BotCoreVisualizerProps = {
  live: boolean;
  planName: string;
  progress: number;
  roi: number;
};

export default function BotCoreVisualizer({ live, planName, progress, roi }: BotCoreVisualizerProps) {
  const positive = roi >= 0;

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
              <span className="font-mono text-cyan-100/80">{progress.toFixed(1)}%</span>
            </div>
            <div
              className="mt-2 h-1.5 overflow-hidden rounded-full bg-cyan-100/10"
              role="progressbar"
              aria-label="Bot cycle progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(progress)}
            >
              <div
                className="h-full rounded-full bg-gradient-to-r from-cyan-300 via-sky-300 to-emerald-300 transition-[width] duration-700"
                style={{ width: `${progress}%` }}
              />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
