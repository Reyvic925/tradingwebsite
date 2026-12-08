import { getCatalogMarket } from '../../shared/market-catalog.js';
import { useEffect, useId, useRef, useState } from 'react';

type Props = { symbol: string; price: number; change: number; interval?:string; timezone?:string };
type TradingViewWidget = { remove?: () => void };
type TradingViewApi = { widget: new (options: Record<string, unknown>) => TradingViewWidget };

let tradingViewScriptPromise: Promise<void> | null = null;

function tradingViewApi() {
  return (window as typeof window & { TradingView?: TradingViewApi }).TradingView;
}

function loadTradingViewScript() {
  if (tradingViewApi()) return Promise.resolve();
  if (tradingViewScriptPromise) return tradingViewScriptPromise;

  const existing = document.getElementById('tradingview-widget-script') as HTMLScriptElement | null;
  const script = existing || document.createElement('script');
  const promise = new Promise<void>((resolve, reject) => {
    const onLoad = () => tradingViewApi()
      ? resolve()
      : reject(new Error('TradingView chart library did not initialize.'));
    const onError = () => reject(new Error('TradingView chart library failed to load.'));

    script.addEventListener('load', onLoad, { once: true });
    script.addEventListener('error', onError, { once: true });
    if (!existing) {
      script.id = 'tradingview-widget-script';
      script.src = 'https://s3.tradingview.com/tv.js';
      script.async = true;
      document.body.appendChild(script);
    }
  });
  tradingViewScriptPromise = promise.catch(error => {
    tradingViewScriptPromise = null;
    throw error;
  });
  return tradingViewScriptPromise;
}

export default function PriceChart({ symbol, interval='1d', timezone='UTC' }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetId = `tv-${useId().replace(/:/g, '')}`;
  const widgetVersion = useRef(0);
  const [loadError, setLoadError] = useState<{ symbol: string; message: string } | null>(null);
  const market = getCatalogMarket(symbol);

  useEffect(() => {
    if (!market?.tradingview_symbol) return;
    const container = containerRef.current;
    if (!container) return;
    let active = true;
    let widget: TradingViewWidget | null = null;
    let notifyTimer = 0;
    const host = document.createElement('div');
    host.id = `${widgetId}-${++widgetVersion.current}`;
    host.style.width = '100%';
    host.style.height = '100%';
    container.appendChild(host);
    void loadTradingViewScript().then(() => {
      if (!active) return;
      const tv = tradingViewApi();
      if (!tv) throw new Error('TradingView chart library is unavailable.');
      widget = new tv.widget({
        autosize: true,
        symbol: market.tradingview_symbol,
        interval: ({'1m':'1','5m':'5','15m':'15','1h':'60','1d':'D'})[interval]||'D',
        timezone: timezone==='UTC'?'Etc/UTC':timezone,
        theme: 'dark',
        style: '1',
        locale: 'en',
        toolbar_bg: '#0b0d12',
        enable_publishing: false,
        hide_top_toolbar: false,
        hide_legend: false,
        save_image: false,
        allow_symbol_change: false,
        withdateranges: true,
        details: false,
        container_id: host.id,
        studies: [],
        watchlist: [],
        logo: 'none',
      });
      setLoadError(null);
      notifyTimer = window.setTimeout(() => {
        host.querySelector('iframe')?.setAttribute('allowtransparency', 'true');
      }, 300);
    }).catch(error => {
      if (active) setLoadError({
        symbol,
        message: error instanceof Error ? error.message : 'TradingView chart failed to load.',
      });
    });
    return () => {
      active = false;
      window.clearTimeout(notifyTimer);
      widget?.remove?.();
      host.remove();
    };
  }, [interval,market,symbol,timezone,widgetId]);

  if (!market?.tradingview_symbol) return <div className="flex h-full items-center justify-center text-sm text-stone-500">No verified chart is available for {symbol}.</div>;
  if (loadError?.symbol === symbol) return <div role="alert" className="flex h-full items-center justify-center text-sm text-stone-500">{loadError.message}</div>;

  return <div id={widgetId} ref={containerRef} className="h-full w-full overflow-hidden" />;
}
