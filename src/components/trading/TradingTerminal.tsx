import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import AppShell from '../AppShell';
import PriceChart from '../PriceChart';
import { apiGet, apiList, apiSend } from '../../lib/api';
import { formatMoney, formatPrice, formatPct, formatOpaqueId } from '../../lib/format';
import { getInstrument, priceFromUsdAmount, usdAmountFromPrice } from '../../../shared/trading-instruments.js';
import { marketSession } from '../../../shared/trading-sessions.js';
import { useCryptoStream, useTerminal } from './useTerminal';
import MarketBrowser from './MarketBrowser';
import ExecutionChart from './ExecutionChart';
import OrderActivity from './OrderActivity';
import OrderTicket, { freshTicket, ticketCalculation, type Ticket } from './OrderTicket';
import type { CatalogMarket, Journal, Quote, TerminalOrder, TerminalPosition } from './types';

type Layout={watchWidth:number;ticketWidth:number;timezone:string;chart:'execution'|'analysis';interval:string;confirm:boolean};
const defaultLayout:Layout={watchWidth:260,ticketWidth:320,timezone:'exchange',chart:'execution',interval:'1m',confirm:true};
function loadLayout():Layout {try{const saved=JSON.parse(localStorage.getItem('prime-terminal-layout-v2')||'null');return {...defaultLayout,...saved,watchWidth:Math.max(210,Math.min(380,Number(saved?.watchWidth)||260)),ticketWidth:Math.max(280,Math.min(420,Number(saved?.ticketWidth)||320))};}catch{return defaultLayout;}}
type Review={title:string;description:string;run:()=>Promise<void>};
function age(time?:string|null,now=Date.now()) {if(!time)return 'Time unavailable';const seconds=Math.max(0,Math.floor((now-Date.parse(time))/1000));return seconds<60?`${seconds}s old`:seconds<3600?`${Math.floor(seconds/60)}m old`:`${Math.floor(seconds/3600)}h old`;}
function clock(time:number,zone:string) {try{return new Intl.DateTimeFormat('en-GB',{timeZone:zone,hour:'2-digit',minute:'2-digit',second:'2-digit'}).format(time);}catch{return '—';}}
function countdown(time:string|null|undefined,now:number) {if(!time)return '—';const total=Math.max(0,Math.floor((Date.parse(time)-now)/1000)),days=Math.floor(total/86400),hours=Math.floor(total/3600)%24,minutes=Math.floor(total/60)%60,seconds=total%60;return `${days?`${days}d `:''}${String(hours).padStart(2,'0')}:${String(minutes).padStart(2,'0')}:${String(seconds).padStart(2,'0')}`;}
function positionProtectionAmount(position:TerminalPosition,price:number|null) {
  if(price===null)return '';
  const rate=position.valuation_version>=2?Number(position.quote_to_usd):1;
  const amount=usdAmountFromPrice({price,entry:Number(position.entry_price),quantity:Number(position.quantity),
    pointValue:Number(position.contract_multiplier)*rate});
  return amount===null?'':amount.toFixed(2);
}

export default function TradingTerminal() {
  const {symbol}=useParams(),navigate=useNavigate();
  const terminal=useTerminal(symbol),{catalog,snapshot,quote}=terminal;
  const [layout,setLayout]=useState<Layout>(loadLayout),[ticket,setTicket]=useState<Ticket>({...freshTicket}),[now,setNow]=useState(Date.now());
  const [watch,setWatch]=useState<{id:number;market_id:number;symbol:string}[]>([]),[busy,setBusy]=useState(false),[tab,setTab]=useState('positions'),[settings,setSettings]=useState(false);
  const [showBrowser,setShowBrowser]=useState(false),[wide,setWide]=useState(()=>window.matchMedia('(min-width:1280px)').matches);
  const [review,setReview]=useState<Review|null>(null),[commission,setCommission]=useState('0'),[alertTarget,setAlertTarget]=useState(''),[alertDirection,setAlertDirection]=useState('above');
  const [journal,setJournal]=useState<Journal|null>(null),[extraFills,setExtraFills]=useState<NonNullable<typeof snapshot>['fills']>([]);
  const chartRef=useRef<HTMLDivElement>(null),dialogRef=useRef<HTMLDialogElement>(null),orderId=useRef<string|null>(null),orderFingerprint=useRef(''),uncertainOrder=useRef(false),closeIds=useRef(new Map<string,string>()),resizeCleanup=useRef<()=>void>(()=>{});
  const selected=catalog.find(m=>m.symbol===symbol),instrument=quote?.instrument||getInstrument(symbol||'');
  const zone=layout.timezone==='exchange'?(instrument?.exchange_timezone||'America/New_York'):layout.timezone==='local'?Intl.DateTimeFormat().resolvedOptions().timeZone:layout.timezone;
  const session=useMemo(()=>instrument?marketSession(instrument,new Date(now)):null,[instrument,Math.floor(now/1000)]);
  const cryptoTick=useCryptoStream(symbol,instrument?.asset_class==='crypto',terminal.serverOffset);
  const streamFresh=cryptoTick&&now-Date.parse(cryptoTick.at)<90000;
  const shownPrice=streamFresh?cryptoTick.price:quote?.price;
  useEffect(()=>{setNow(Date.now()+terminal.serverOffset);const id=setInterval(()=>setNow(Date.now()+terminal.serverOffset),1000);return()=>clearInterval(id);},[terminal.serverOffset]);
  useEffect(()=>{const media=window.matchMedia('(min-width:1280px)'),change=()=>setWide(media.matches);media.addEventListener('change',change);return()=>media.removeEventListener('change',change);},[]);
  useEffect(()=>{try{localStorage.setItem('prime-terminal-layout-v2',JSON.stringify(layout));}catch{/* storage optional */}},[layout]);
  useEffect(()=>{if(!symbol&&catalog.length)navigate(`/app/trade/${encodeURIComponent(catalog.find(m=>m.symbol==='BTCUSD')?.symbol||catalog[0].symbol)}`,{replace:true});},[symbol,catalog,navigate]);
  useEffect(()=>{setTicket({...freshTicket});if(!uncertainOrder.current)orderId.current=null;setAlertTarget('');},[symbol]);
  useEffect(()=>{apiList<{id:number;market_id:number;symbol:string}>('/api/watchlist').then(setWatch);return()=>resizeCleanup.current();},[]);
  useEffect(()=>{if(review&&!dialogRef.current?.open)dialogRef.current?.showModal();if(!review&&dialogRef.current?.open)dialogRef.current.close();},[review]);
  useEffect(()=>{if(snapshot&&!settings)setCommission(String(snapshot.preferences.commission_bps));},[snapshot?.preferences.commission_bps,settings]);
  useEffect(()=>{if(tab==='journal')apiGet<Journal>('/api/paper/journal').then(setJournal).catch(e=>terminal.setError(e.message));},[tab,snapshot?.account.realized_pnl]);
  useEffect(()=>{
    const handler=(event:KeyboardEvent)=>{
      if(event.repeat||review||busy)return;
      if((event.ctrlKey||event.metaKey)&&event.key==='Enter'){event.preventDefault();(document.querySelector('[data-terminal-ticket] form')as HTMLFormElement|null)?.requestSubmit();return;}
      const target=event.target as HTMLElement;if(target?.matches('input,textarea,select')||target?.isContentEditable||event.ctrlKey||event.metaKey||event.altKey)return;
      if(event.key.toLowerCase()==='b')setTicket(t=>({...t,side:'buy'}));if(event.key.toLowerCase()==='s')setTicket(t=>({...t,side:'sell'}));
    };
    window.addEventListener('keydown',handler);return()=>window.removeEventListener('keydown',handler);
  },[review,busy]);
  const perform=useCallback(async(path:string,method:string,body:unknown,message:string)=>{
    setBusy(true);terminal.setError('');
    try{await apiSend(path,method,body);terminal.setMessage(message);await terminal.refresh();}
    catch(error){terminal.setError(error instanceof Error?error.message:'Trading request failed.');throw error;}
    finally{setBusy(false);}
  },[terminal.refresh]);
  const decide=(value:Review)=>{if(layout.confirm)setReview(value);else void value.run().catch(()=>{});};
  const submitOrder=(body:Record<string,unknown>,description:string)=>{
    if(body.invalid){terminal.setError(String(body.invalid));return;}
    if(!selected)return;
    const fingerprint=JSON.stringify({...body,market_id:selected.id});
    if(uncertainOrder.current&&orderFingerprint.current!==fingerprint){terminal.setError('The previous submission has an unknown outcome. Sync the account before sending a changed ticket. Retrying the unchanged ticket uses the same order ID.');return;}
    if(!orderId.current)orderId.current=crypto.randomUUID();
    orderFingerprint.current=fingerprint;
    const clientId=orderId.current;
    decide({title:'Review order',description:`${description}. Execution uses a validated provider quote; orders are not routed to a broker and the final fill may differ from the estimate.`,run:async()=>{
      try{await perform('/api/paper/orders','POST',{...body,market_id:selected.id,client_order_id:clientId},'Order submitted. Check its status and fill price below.');orderId.current=null;uncertainOrder.current=false;}
      catch(error){const status=(error as {status?:number}).status;uncertainOrder.current=!status||status>=500;if(!uncertainOrder.current)orderId.current=null;throw error;}
    }});
  };
  const closePosition=(position:TerminalPosition,quantity:number)=>{
    const key=`${position.id}:${quantity}`;if(!closeIds.current.has(key))closeIds.current.set(key,crypto.randomUUID());
    decide({title:'Review position reduction',description:`Close ${quantity} of ${position.quantity} ${position.symbol} at the next valid execution quote? Stops and linked reduce-only orders are removed when the position is fully closed.`,run:async()=>{
      await perform('/api/paper/positions','DELETE',{id:position.id,quantity,client_request_id:closeIds.current.get(key)},'Position reduced.');closeIds.current.delete(key);
    }});
  };
  const toggleWatch=async(market:CatalogMarket)=>{
    const previous=watch,existing=watch.find(w=>w.market_id===market.id);setWatch(existing?watch.filter(w=>w.market_id!==market.id):[...watch,{id:-market.id,market_id:market.id,symbol:market.symbol}]);
    try{await apiSend('/api/watchlist',existing?'DELETE':'POST',{market_id:market.id,symbol:market.symbol});setWatch(await apiList('/api/watchlist'));}catch(e){setWatch(previous);terminal.setError(e instanceof Error?e.message:'Watchlist update failed.');}
  };
  const resize=(event:React.PointerEvent,which:'watchWidth'|'ticketWidth')=>{
    event.preventDefault();resizeCleanup.current();const initial=event.clientX,start=layout[which];
    const move=(e:PointerEvent)=>setLayout(l=>({...l,[which]:Math.max(which==='watchWidth'?210:280,Math.min(which==='watchWidth'?380:420,start+(e.clientX-initial)*(which==='watchWidth'?1:-1)))}));
    const end=()=>{window.removeEventListener('pointermove',move);window.removeEventListener('pointerup',end);window.removeEventListener('pointercancel',end);};
    resizeCleanup.current=end;window.addEventListener('pointermove',move);window.addEventListener('pointerup',end,{once:true});window.addEventListener('pointercancel',end,{once:true});
  };
  const {entry}=ticketCalculation(ticket,quote,snapshot);
  const fills=[...new Map([...(snapshot?.fills||[]),...extraFills].map(fill=>[fill.id,fill])).values()].sort((a,b)=>b.id-a.id);
  const activeOrders=snapshot?.orders.filter(o=>['pending','triggered'].includes(o.status))||[];
  const exposure=useMemo(()=>{
    const groups=new Map<string,{key:string;symbol:string;side:string;quantity:number;cost:number;lots:number}>();
    for(const position of snapshot?.positions||[]){const key=`${position.symbol}:${position.side}:${position.contract_multiplier}:${position.valuation_version}`,group=groups.get(key)||{key,symbol:position.symbol,side:position.side,quantity:0,cost:0,lots:0};group.quantity+=Number(position.quantity);group.cost+=Number(position.quantity)*Number(position.entry_price);group.lots++;groups.set(key,group);}
    return [...groups.values()].filter(group=>group.lots>1);
  },[snapshot?.positions]);
  return <AppShell paperAccount={snapshot?.account||null}>
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <div><div className="text-[10px] uppercase tracking-[.24em] text-amber-300">Trading workspace</div><h1 className="mt-1 font-display text-2xl">Trading terminal</h1></div>
      <div className="flex flex-wrap items-center gap-3 text-[10px]"><span className="text-emerald-300">● {terminal.connection}{terminal.latency!==null?` · ${terminal.latency}ms connection`:''}</span><span className="font-mono text-stone-500">UTC {clock(now,'UTC')}</span><button type="button" onClick={()=>setSettings(v=>!v)} className="terminal-button">Workspace settings</button><button type="button" onClick={()=>void terminal.refresh().catch(()=>{})} className="terminal-button">Sync account</button></div>
    </div>
    <p className="mb-3 text-[10px] text-stone-500">{terminal.liveMarks && 'Live crypto marks and indicative P&L. '}Funded from your USD wallet. Orders are recorded internally; external broker routing is not connected.</p>
    <div className="mb-4 grid grid-cols-2 gap-2 text-xs lg:grid-cols-5">{[['Equity',snapshot?.account.equity],['Available',snapshot?.account.available_cash],['Reserved collateral',snapshot?.account.reserved_cash],['Unrealized P&L',snapshot?.account.unrealized_pnl],['Realized P&L',snapshot?.account.realized_pnl]].map(([label,value])=><div key={String(label)} className="terminal-panel px-3 py-2"><div className="text-[9px] uppercase tracking-wider text-stone-500">{label}</div><div className="mt-1 font-mono">{value!=null?formatMoney(Number(value)):'—'}</div></div>)}</div>
    {settings&&<div className="terminal-panel mb-4 grid gap-4 p-4 text-xs md:grid-cols-4">
      <label>Clock / chart timezone<select className="terminal-input mt-2 w-full" value={layout.timezone} onChange={e=>setLayout(l=>({...l,timezone:e.target.value}))}><option value="exchange">Exchange / schedule timezone</option><option value="local">My device timezone</option><option value="UTC">UTC</option><option value="America/New_York">New York</option></select></label>
      <div><label className="flex gap-2"><input type="checkbox" checked={layout.confirm} onChange={e=>setLayout(l=>({...l,confirm:e.target.checked}))}/> Review before opening or closing</label><p className="mt-2 text-[10px] text-stone-500">B / S selects side. Ctrl/⌘ + Enter reviews the ticket. Shortcuts never bypass validation.</p></div>
      <label>Commission · basis points<div className="mt-2 flex gap-2"><input aria-label="Commission basis points" type="number" min="0" max="1000" className="terminal-input min-w-0 flex-1" value={commission} onChange={e=>setCommission(e.target.value)}/><button type="button" className="terminal-button" onClick={()=>void perform('/api/paper/preferences','PUT',{commission_bps:Number(commission)},'Fee settings updated.').catch(()=>{})}>Save</button></div><p className="mt-1 text-[9px] text-stone-500">0 = zero commission; 1 bp = 0.01%. Not a brokerage fee quote.</p></label>
      <div className="space-y-2"><button type="button" className="terminal-button mr-2" onClick={()=>void terminal.enableNotifications()}>Enable browser alerts</button><button type="button" className="terminal-button" onClick={()=>setLayout({...defaultLayout})}>Reset layout</button><p className="text-[9px] text-stone-500">Panel sizes, chart mode, interval and timezone are saved on this device.</p></div>
    </div>}
    {Number(snapshot?.account.stale_positions)>0&&<div className="mb-3 rounded border border-amber-300/20 bg-amber-300/5 p-3 text-xs text-amber-100">{snapshot?.account.stale_positions} position mark(s) are stale or unavailable. Equity includes retained marks; each position shows its quote age.</div>}
    {(terminal.error||terminal.quoteError)&&<div role="alert" className="mb-3 rounded border border-rose-400/30 bg-rose-400/5 p-3 text-xs text-rose-200">{terminal.error||terminal.quoteError}{uncertainOrder.current&&orderId.current&&<button type="button" className="terminal-button ml-3" disabled={busy} onClick={()=>{const original=JSON.parse(orderFingerprint.current),id=orderId.current;decide({title:'Reconcile previous submission',description:`Retry the original ${original.side} ${original.quantity} ${original.symbol} request with the same unique order ID. An already accepted order will be returned without creating another.`,run:async()=>{await perform('/api/paper/orders','POST',{...original,client_order_id:id},'Previous submission reconciled. No duplicate order was created.');orderId.current=null;uncertainOrder.current=false;}});}}>Reconcile previous submission</button>}</div>}
    {terminal.message&&<div role="status" className="mb-3 flex justify-between rounded border border-amber-300/20 bg-amber-300/5 p-3 text-xs text-amber-100"><span>{terminal.message}</span><button onClick={()=>terminal.setMessage('')} aria-label="Dismiss notification">×</button></div>}
    <div className="grid items-start gap-3 xl:grid-cols-[var(--watch-width)_minmax(0,1fr)_var(--ticket-width)]" style={{'--watch-width':`${layout.watchWidth}px`,'--ticket-width':`${layout.ticketWidth}px`}as React.CSSProperties}>
      <aside className="terminal-panel relative order-0 min-w-0 overflow-hidden"><button type="button" className="flex w-full items-center justify-between p-3 text-xs text-amber-200 xl:hidden" onClick={()=>setShowBrowser(v=>!v)} aria-expanded={showBrowser}>Browse {catalog.length.toLocaleString()} markets <span>{showBrowser?'Close':symbol||'Choose symbol'}</span></button><div className={`${showBrowser?'block':'hidden'} xl:block`}><MarketBrowser catalog={catalog} active={wide||showBrowser} selected={symbol} watch={watch.map(w=>w.market_id)} onWatch={market=>void toggleWatch(market)} onSelect={value=>{setShowBrowser(false);navigate(`/app/trade/${encodeURIComponent(value)}`);}}/></div><div role="separator" aria-label="Resize market panel" aria-orientation="vertical" onPointerDown={e=>resize(e,'watchWidth')} className="absolute right-0 top-0 hidden h-full w-1 cursor-col-resize bg-white/5 hover:bg-amber-400/50 xl:block"/></aside>
      <main className="contents min-w-0 xl:order-none xl:block xl:space-y-3">
        <div className="terminal-panel order-1 min-w-0 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3"><div><div className="text-[10px] text-stone-500">{selected?.name||'Select a verified market'}</div><h2 className="mt-1 font-mono text-2xl">{symbol||'—'}</h2><div className="mt-1 text-[10px] text-stone-500">{instrument?.exchange} · {instrument?.unit} · {instrument?.multiplier||'Unverified'}× point value</div></div><div className="text-right"><div className="font-mono text-2xl text-amber-100">{shownPrice!=null?formatPrice(shownPrice):'Unavailable'} <span className="text-xs text-stone-500">{quote?.quote_currency||selected?.currency}</span></div><div className="mt-1 text-[9px] text-stone-400">{streamFresh?'Coinbase live stream · indicative; fills use server quotes':quote?.price_source||'Waiting for provider'}</div><div className="mt-1 text-[9px] text-stone-500">{quote?`${age(quote.quote_updated_at,now)} · ${clock(Date.parse(quote.quote_updated_at),zone)} ${zone}`:'No market timestamp available'}{quote?.quote_stale?' · STALE':''}</div></div></div>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded border border-white/5 bg-black/30 px-3 py-2 text-[10px]"><span className={session?.open?'text-emerald-300':'text-amber-200'}>{session?.label||'Session unavailable'}</span><span className="font-mono text-stone-400">{clock(now,zone)} · {zone}</span><span className="text-stone-500">{session?.next_transition_at?`${session.open?'Closes':'Opens'} in ${countdown(session.next_transition_at,now)}`:instrument?.session==='crypto'?'Continuous session ? no daily close':'No verified transition available'}</span></div>
          {instrument&&!instrument.supported&&<p className="mt-2 text-[10px] text-amber-200">{instrument.unavailable_reason}</p>}
          {quote&&<div className="mt-3 grid grid-cols-4 gap-2 border-t border-white/5 pt-3 text-[10px]">{[[instrument?.asset_class==='crypto'?'24h change':'Session change',quote.change_24h==null?'—':formatPct(quote.change_24h)],['High',quote.high_24h==null?'—':formatPrice(quote.high_24h)],['Low',quote.low_24h==null?'—':formatPrice(quote.low_24h)],['Volume',quote.volume==null?'—':new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:1}).format(quote.volume)]].map(([label,value])=><div key={label}><div className="text-[9px] text-stone-500">{label}</div><div className="mt-1 font-mono text-stone-300">{value}</div></div>)}</div>}
        </div>
        <div ref={chartRef} className="terminal-panel order-2 min-w-0 flex h-[440px] min-h-[300px] flex-col overflow-hidden p-2 [&:fullscreen]:h-screen [&:fullscreen]:bg-[#080b11]">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 px-1"><div className="flex gap-1">{(['execution','analysis']as const).map(chart=><button key={chart} type="button" onClick={()=>setLayout(l=>({...l,chart}))} className={`rounded px-2 py-1 text-[10px] ${layout.chart===chart?'bg-white/10 text-white':'text-stone-500'}`}>{chart==='execution'?'Execution chart':'TradingView analysis'}</button>)}</div><div className="flex gap-1">{['1m','5m','15m','1h','1d'].map(interval=><button key={interval} type="button" onClick={()=>setLayout(l=>({...l,interval}))} className={`px-1.5 py-1 text-[10px] ${layout.interval===interval?'text-amber-200':'text-stone-500'}`}>{interval}</button>)}<button type="button" className="terminal-button ml-1" onClick={()=>{if(document.fullscreenElement)void document.exitFullscreen();else void chartRef.current?.requestFullscreen();}}>Fullscreen</button></div></div>
          <div className="min-h-0 flex-1">{layout.chart==='analysis'&&symbol?<PriceChart symbol={symbol} price={quote?.price||0} change={quote?.change_24h||0} interval={layout.interval} timezone={zone}/>:quote?<ExecutionChart quote={quote} interval={layout.interval} entry={entry||quote.price} stop={Number(ticket.sl)} take={Number(ticket.tp)} onEntry={value=>setTicket(t=>({...t,type:'limit',limit:String(value)}))} onStop={value=>setTicket(t=>({...t,sl:String(value)}))} onTake={value=>setTicket(t=>({...t,tp:String(value)}))}/>:<div className="flex h-full items-center justify-center text-xs text-stone-500">Select a market or switch to TradingView analysis while quotes recover.</div>}</div>
        </div>
        <div className="terminal-panel order-4 min-w-0 overflow-hidden">
          <div className="flex flex-wrap gap-1 border-b border-white/5 p-2">{[['positions',`Positions (${snapshot?.positions.length||0})`],['orders',`Working (${activeOrders.length})`],['history','Fills'],['activity','Order activity'],['journal','Journal & stats'],['alerts','Alerts']].map(([id,label])=><button key={id} type="button" onClick={()=>setTab(id)} className={`rounded px-3 py-2 text-[10px] ${tab===id?'bg-white/10 text-white':'text-stone-500'}`}>{label}</button>)}</div>
          {tab==='positions'&&<div>{exposure.length>0&&<div className="flex flex-wrap gap-3 border-b border-white/5 p-3">{exposure.map(group=><div key={group.key} className="text-[10px] text-stone-400"><span className="font-mono text-amber-100">{group.symbol} {group.side}</span> ? {group.quantity} across {group.lots} lots ? weighted average entry {formatPrice(group.cost/group.quantity)}</div>)}</div>}<div className="overflow-x-auto"><table className="terminal-table"><thead><tr><th>Position</th><th>Remaining / entry</th><th>Mark / age</th><th>Unrealized P&L</th><th>SL / TP / trail</th><th>Reduce</th></tr></thead><tbody>{snapshot?.positions.map(position=><PositionRow key={position.id} position={position} now={now} busy={busy} onClose={quantity=>closePosition(position,quantity)} onRisk={body=>void perform('/api/paper/positions','PUT',body,'Position protection updated.').catch(()=>{})} onSelect={()=>navigate(`/app/trade/${encodeURIComponent(position.symbol)}`)}/>)}{!snapshot?.positions.length&&<tr><td colSpan={6} className="py-8 text-center text-stone-500">No open positions. P&L is calculated by the server for the entire account.</td></tr>}</tbody></table></div></div>}
          {tab==='orders'&&<div className="divide-y divide-white/5">{activeOrders.map(order=><OrderRow key={order.id} order={order} now={now} zone={zone} busy={busy} onCancel={()=>void perform('/api/paper/orders','DELETE',{id:order.id},'Order cancelled.').catch(()=>{})} onAmend={body=>decide({title:'Review order amendment',description:`Change pending ${order.symbol} order #${order.id}.`,run:()=>perform('/api/paper/orders','PATCH',body,'Order amended.')})}/>)}{!activeOrders.length&&<p className="p-6 text-xs text-stone-500">No pending orders. Day and GTD orders expire on the server, including while this page is closed.</p>}</div>}
          {tab==='activity'&&<OrderActivity orders={snapshot?.orders||[]} timezone={zone}/>}
          {tab==='history'&&<div className="overflow-x-auto"><table className="terminal-table"><thead><tr><th>Time · {zone}</th><th>Symbol / side</th><th>Qty</th><th>Fill</th><th>Source / quote time</th></tr></thead><tbody>{fills.map(fill=><tr key={fill.id}><td>{clock(Date.parse(fill.filled_at),zone)}<div className="text-[9px] text-stone-600">{new Intl.DateTimeFormat('en-GB',{timeZone:zone,dateStyle:'short'}).format(Date.parse(fill.filled_at))}</div></td><td>{fill.symbol}<div className={fill.side==='buy'?'text-emerald-300':'text-rose-300'}>{fill.side} · {fill.fill_type}</div></td><td>{fill.quantity}</td><td>{formatPrice(fill.price)}</td><td className="text-[9px] text-stone-500">{fill.quote_source}<div>{fill.quote_updated_at?clock(Date.parse(fill.quote_updated_at),zone):'Unknown quote time'}</div></td></tr>)}{!fills.length&&<tr><td colSpan={5}>No fills yet.</td></tr>}</tbody></table><button type="button" className="terminal-button m-3" disabled={!fills.length} onClick={()=>{const before=fills.at(-1)?.id;apiGet<typeof fills>(`/api/paper/fills?before=${before||0}`).then(rows=>{setExtraFills(old=>[...old,...rows]);if(!rows.length)terminal.setMessage('No older fills.');}).catch(e=>terminal.setError(e.message));}}>Load older fills</button></div>}
          {tab==='journal'&&<JournalPanel data={journal} busy={busy} onSave={body=>perform('/api/paper/journal','PUT',body,'Journal saved.').then(()=>apiGet<Journal>('/api/paper/journal').then(setJournal))}/>}
          {tab==='alerts'&&<div className="space-y-3 p-4"><form className="flex flex-wrap gap-2" onSubmit={e=>{e.preventDefault();void perform('/api/paper/alerts','POST',{symbol,direction:alertDirection,target:Number(alertTarget)},'Price alert created.').then(()=>setAlertTarget('')).catch(()=>{});}}><span className="self-center font-mono text-xs">{symbol}</span><select aria-label="Alert direction" className="terminal-input" value={alertDirection} onChange={e=>setAlertDirection(e.target.value)}><option value="above">Above</option><option value="below">Below</option></select><input aria-label="Alert target" type="number" step="any" min="0" className="terminal-input min-w-0 flex-1" placeholder="Target price" value={alertTarget} onChange={e=>setAlertTarget(e.target.value)}/><button className="terminal-button" disabled={busy||!symbol||!Number(alertTarget)}>Create alert</button></form><p className="text-[9px] text-stone-500">Alerts use provider market timestamps and may be delayed. Browser notifications require your permission.</p>{snapshot?.alerts.map(alert=><div key={alert.id} className="flex justify-between border-t border-white/5 py-2 text-xs"><span>{alert.symbol} {alert.direction} {formatPrice(alert.target)} · <span className="text-stone-500">{alert.status}</span></span>{alert.status==='active'&&<button type="button" className="text-rose-300" onClick={()=>void perform('/api/paper/alerts','DELETE',{id:alert.id},'Alert cancelled.').catch(()=>{})}>Cancel</button>}</div>)}</div>}
        </div>
        <p className="order-5 min-w-0 px-1 text-[9px] leading-relaxed text-stone-600">Orders are not routed to a broker. Provider delay, market sessions and quote freshness apply independently. Portfolio updates target five seconds when live coordination is enabled; quote updates remain limited by each provider. Exchange calendars cover 2026–2028; unverified contract holiday schedules pause matching.</p>
      </main>
      <aside className="relative order-3 min-w-0 space-y-3 xl:order-none" data-terminal-ticket><div role="separator" aria-label="Resize ticket panel" aria-orientation="vertical" onPointerDown={e=>resize(e,'ticketWidth')} className="absolute -left-2 top-0 z-10 hidden h-full w-1 cursor-col-resize bg-white/5 hover:bg-amber-400/50 xl:block"/><OrderTicket ticket={ticket} setTicket={next=>{setTicket(next);if(!uncertainOrder.current)orderId.current=null;}} quote={quote} snapshot={snapshot} timezone={zone} busy={busy} onReview={submitOrder}/><DepthPanel symbol={symbol}/></aside>
    </div>
    <dialog ref={dialogRef} onCancel={()=>setReview(null)} className="w-[min(92vw,480px)] rounded-lg border border-white/15 bg-[#10141e] p-6 text-stone-100 backdrop:bg-black/70"><h2 className="font-display text-xl">{review?.title}</h2><p className="mt-3 text-sm leading-relaxed text-stone-400">{review?.description}</p><div className="mt-5 flex justify-end gap-3"><button type="button" className="terminal-button" disabled={busy} onClick={()=>setReview(null)}>Back</button><button type="button" className="rounded bg-amber-300 px-4 py-2 text-xs font-semibold text-black disabled:opacity-40" disabled={busy} onClick={()=>{const action=review;setReview(null);void action?.run().catch(()=>{});}}>Confirm trade</button></div></dialog>
  </AppShell>;
}

function PositionRow({position:p,now,busy,onClose,onRisk,onSelect}:{position:TerminalPosition;now:number;busy:boolean;onClose:(quantity:number)=>void;onRisk:(body:unknown)=>void;onSelect:()=>void}) {
  const side=p.side==='long'?'buy':'sell';
  const pointValue=Number(p.contract_multiplier)*(p.valuation_version>=2?Number(p.quote_to_usd):1);
  const [quantity,setQuantity]=useState(''),[protectionMode,setProtectionMode]=useState<'price'|'usd'>('usd');
  const [draft,setDraft]=useState<{sl:string;tp:string;trail:string}|null>(null);
  const [dirty,setDirty]=useState(false),[riskError,setRiskError]=useState('');
  const sl=draft?.sl??(protectionMode==='usd'?positionProtectionAmount(p,p.stop_loss):String(p.stop_loss??''));
  const tp=draft?.tp??(protectionMode==='usd'?positionProtectionAmount(p,p.take_profit):String(p.take_profit??''));
  const trail=draft?.trail??String(p.trailing_percent??'');
  const resolveProtection=(value:string,kind:'stop'|'take'):number|null=>{
    if(!value)return null;
    if(protectionMode==='price')return Number(value);
    return priceFromUsdAmount({amount:Number(value),entry:Number(p.entry_price),quantity:Number(p.quantity),
      pointValue,tick:getInstrument(p.symbol)?.tick||0,side,kind});
  };
  const stopLossPrice=resolveProtection(sl,'stop'),takeProfitPrice=resolveProtection(tp,'take');
  const changeProtectionMode=(mode:'price'|'usd')=>{
    if(mode===protectionMode)return;
    const convert=(value:string,kind:'stop'|'take')=>{
      if(!value)return '';
      if(mode==='usd')return positionProtectionAmount(p,Number(value));
      const price=priceFromUsdAmount({amount:Number(value),entry:Number(p.entry_price),quantity:Number(p.quantity),
        pointValue,tick:getInstrument(p.symbol)?.tick||0,side,kind});
      return price===null?'':String(price);
    };
    if(draft)setDraft({...draft,sl:convert(sl,'stop'),tp:convert(tp,'take')});
    setProtectionMode(mode);setRiskError('');
  };
  const saveProtection=()=>{
    if(sl&&(stopLossPrice===null||!Number.isFinite(stopLossPrice)||stopLossPrice<=0)
      ||tp&&(takeProfitPrice===null||!Number.isFinite(takeProfitPrice)||takeProfitPrice<=0)) {
      setRiskError('Enter a valid positive amount and order size to calculate the trigger price.');
      return;
    }
    if(stopLossPrice!==null&&(side==='buy'?stopLossPrice>=p.current_price:stopLossPrice<=p.current_price)) {
      setRiskError('Stop-loss trigger must be on the loss side of the current price.');
      return;
    }
    if(takeProfitPrice!==null&&(side==='buy'?takeProfitPrice<=p.current_price:takeProfitPrice>=p.current_price)) {
      setRiskError('Take-profit trigger must be on the profit side of the current price. Check the USD/Price mode.');
      return;
    }
    onRisk({id:p.id,stop_loss:stopLossPrice,take_profit:takeProfitPrice,trailing_percent:trail||null,version:p.version});
    setDraft(null);setDirty(false);setRiskError('');
  };
  return <tr><td><button type="button" onClick={onSelect} className="font-mono text-amber-100">{p.symbol}</button><div className={`text-[9px] ${p.side==='long'?'text-emerald-300':'text-rose-300'}`}>{p.side} · {formatOpaqueId(p.id)}{p.valuation_version===1?' · legacy units':''}</div></td><td className="font-mono">{p.quantity} / {p.initial_quantity}<div className="text-[9px] text-stone-500">@ {formatPrice(p.entry_price)} · {p.contract_multiplier}×</div></td><td className="font-mono">{formatPrice(p.current_price)} {p.quote_currency}<div className={`text-[9px] ${p.quote_stale?'text-amber-200':'text-stone-500'}`} title={p.price_source||''}>{age(p.quote_updated_at,now)}{p.quote_stale?' · stale':''}</div></td><td className={`font-mono ${Number(p.unrealized_pnl)>=0?'text-emerald-300':'text-rose-300'}`}>{formatMoney(Number(p.unrealized_pnl||0))}<div className="text-[9px] text-stone-500">fees {formatMoney(p.fees_paid||0)}</div></td><td><div role="group" aria-label={`${p.symbol} protection amount mode`} className="mb-1 flex gap-1"><button type="button" aria-pressed={protectionMode==='usd'} onClick={()=>changeProtectionMode('usd')} className={`rounded px-1 text-[9px] ${protectionMode==='usd'?'bg-white/10 text-white':'text-stone-500'}`}>USD</button><button type="button" aria-pressed={protectionMode==='price'} onClick={()=>changeProtectionMode('price')} className={`rounded px-1 text-[9px] ${protectionMode==='price'?'bg-white/10 text-white':'text-stone-500'}`}>Price</button></div><div className="flex gap-1"><input aria-label={`${p.symbol} SL ${protectionMode}`} placeholder={protectionMode==='usd'?'SL $':'SL price'} value={sl} type="number" min={protectionMode==='usd'?'0.01':'0'} step={protectionMode==='usd'?'0.01':getInstrument(p.symbol)?.tick||'any'} className="terminal-input w-16 !px-1 !py-1 !text-[10px]" onChange={e=>{setDirty(true);setRiskError('');setDraft({sl:e.target.value,tp,trail});}}/><input aria-label={`${p.symbol} TP ${protectionMode}`} placeholder={protectionMode==='usd'?'TP $':'TP price'} value={tp} type="number" min={protectionMode==='usd'?'0.01':'0'} step={protectionMode==='usd'?'0.01':getInstrument(p.symbol)?.tick||'any'} className="terminal-input w-16 !px-1 !py-1 !text-[10px]" onChange={e=>{setDirty(true);setRiskError('');setDraft({sl,tp:e.target.value,trail});}}/><input aria-label={`${p.symbol} Trail %`} placeholder="Trail %" value={trail} type="number" step="any" className="terminal-input w-16 !px-1 !py-1 !text-[10px]" onChange={e=>{setDirty(true);setRiskError('');setDraft({sl,tp,trail:e.target.value});}}/></div><div className="mt-1 flex justify-between gap-2 text-[8px] text-stone-500"><span>SL {stopLossPrice!==null&&Number.isFinite(stopLossPrice)?`${formatPrice(stopLossPrice)} ${p.quote_currency}`:'—'}</span><span>TP {takeProfitPrice!==null&&Number.isFinite(takeProfitPrice)?`${formatPrice(takeProfitPrice)} ${p.quote_currency}`:'—'}</span></div>{riskError&&<div role="alert" className="mt-1 max-w-48 text-[9px] text-rose-300">{riskError}</div>}<button type="button" className="mt-1 text-[9px] text-amber-200" disabled={busy||!dirty} onClick={saveProtection}>Save protection</button></td><td><div className="flex gap-1"><input aria-label={`Close quantity ${p.symbol}`} type="number" min="0" max={p.quantity} step="any" placeholder={String(p.quantity)} className="terminal-input w-16 !px-1 !py-1 !text-[10px]" value={quantity} onChange={e=>setQuantity(e.target.value)}/><button type="button" disabled={busy||Number(quantity||p.quantity)<=0} onClick={()=>onClose(Number(quantity||p.quantity))} className="text-[10px] text-rose-300">Close</button></div><div className="mt-1 flex gap-2 text-[9px] text-stone-500">{[.25,.5,1].map(fraction=><button key={fraction} type="button" onClick={()=>{const step=getInstrument(p.symbol)?.quantity_step||.00000001;setQuantity(String(Number((Math.floor(p.quantity*fraction/step)*step).toFixed(8))));}}>{fraction*100}%</button>)}</div></td></tr>;
}

function OrderRow({order:o,now,zone,busy,onCancel,onAmend}:{order:TerminalOrder;now:number;zone:string;busy:boolean;onCancel:()=>void;onAmend:(body:unknown)=>void}) {
  const [edit,setEdit]=useState(false),[quantity,setQuantity]=useState(String(o.quantity)),[limit,setLimit]=useState(String(o.limit_price??'')),[stop,setStop]=useState(String(o.stop_price??''));
  return <div className="p-3 text-xs"><div className="flex flex-wrap items-center justify-between gap-2"><div><span className="font-mono">{o.side.toUpperCase()} {o.quantity} {o.symbol}</span><span className="ml-2 text-[9px] text-stone-500">{o.type.replace('_','-')} · {o.status} · {o.time_in_force}{o.intent==='reduce'?' · reduce only':''}</span><div className="mt-1 text-[9px] text-stone-500">{o.limit_price?`Limit ${formatPrice(o.limit_price)} `:''}{o.stop_price?`Trigger ${formatPrice(o.stop_price)} `:''}{o.expires_at?`Expires ${clock(Date.parse(o.expires_at),zone)} · ${countdown(o.expires_at,now)} remaining`:'Until cancelled'}</div></div><div className="flex gap-3"><button type="button" className="text-amber-200" onClick={()=>setEdit(v=>!v)}>Amend</button><button type="button" className="text-rose-300" disabled={busy} onClick={onCancel}>Cancel</button></div></div>{edit&&<div className="mt-3 flex flex-wrap gap-2"><label className="text-[9px] text-stone-500">Quantity<input aria-label={`Amend quantity ${o.id}`} className="terminal-input ml-1 w-24" type="number" step="any" value={quantity} onChange={e=>setQuantity(e.target.value)}/></label>{['limit','stop_limit'].includes(o.type)&&<label className="text-[9px] text-stone-500">Limit<input aria-label={`Amend limit ${o.id}`} className="terminal-input ml-1 w-24" type="number" step="any" value={limit} onChange={e=>setLimit(e.target.value)}/></label>}{['stop','stop_limit'].includes(o.type)&&<label className="text-[9px] text-stone-500">Trigger<input aria-label={`Amend trigger ${o.id}`} className="terminal-input ml-1 w-24" type="number" step="any" value={stop} onChange={e=>setStop(e.target.value)}/></label>}<button type="button" className="terminal-button" disabled={busy} onClick={()=>onAmend({id:o.id,version:o.version,quantity:Number(quantity),limit_price:limit?Number(limit):undefined,stop_price:stop?Number(stop):undefined})}>Review amendment</button></div>}</div>;
}

function DepthPanel({symbol}:{symbol?:string}) {
  const [book,setBook]=useState<{available:boolean;source?:string;reason?:string;observed_at?:string;bids:{price:number;size:number}[];asks:{price:number;size:number}[]}|null>(null);
  useEffect(()=>{let active=true;setBook(null);const load=async()=>{try{const data=await apiGet<NonNullable<typeof book>>(`/api/paper/book?symbol=${encodeURIComponent(symbol||'')}`);if(active)setBook(data);}catch{if(active)setBook({available:false,reason:'Depth provider unavailable.',bids:[],asks:[]});}};void load();const timer=setInterval(load,15000);return()=>{active=false;clearInterval(timer);};},[symbol]);
  return <div className="terminal-panel p-4"><div className="text-[10px] uppercase tracking-widest text-stone-500">Exchange depth</div>{!book?.available?<p className="mt-3 text-[10px] leading-relaxed text-stone-500">{book?.reason||'Loading depth…'} Only provider-reported liquidity is displayed.</p>:<><div className="my-2 text-[9px] text-stone-500">{book.source} · observed {book.observed_at?new Date(book.observed_at).toLocaleTimeString():''}</div><div className="grid grid-cols-2 text-[9px] text-stone-600"><span>Price</span><span className="text-right">Size</span></div>{book.asks.slice(0,8).reverse().map(row=><div key={`a${row.price}`} className="flex justify-between py-0.5 font-mono text-[10px] text-rose-300"><span>{formatPrice(row.price)}</span><span>{new Intl.NumberFormat('en-US',{maximumFractionDigits:12}).format(row.size)}</span></div>)}<div className="my-2 border-t border-white/10"/>{book.bids.slice(0,8).map(row=><div key={`b${row.price}`} className="flex justify-between py-0.5 font-mono text-[10px] text-emerald-300"><span>{formatPrice(row.price)}</span><span>{new Intl.NumberFormat('en-US',{maximumFractionDigits:12}).format(row.size)}</span></div>)}</>}</div>;
}

function JournalPanel({data,busy,onSave}:{data:Journal|null;busy:boolean;onSave:(body:unknown)=>Promise<unknown>}) {
  const [selected,setSelected]=useState(''),[notes,setNotes]=useState(''),[tags,setTags]=useState(''),[saving,setSaving]=useState(false);
  const choose=(id:string)=>{setSelected(id);const row=data?.positions.find(p=>String(p.id)===id);setNotes(row?.notes||'');setTags(row?.tags||'');};
  return <div className="space-y-4 p-4">{!data?<p className="text-xs text-stone-500">Loading journal…</p>:<><div className="grid grid-cols-2 gap-2 md:grid-cols-4">{[['Closed trades',data.statistics.closed_trades],['Win rate',data.statistics.win_rate===null?'—':`${data.statistics.win_rate.toFixed(1)}%`],['Profit factor',data.statistics.profit_factor===null?'—':data.statistics.profit_factor.toFixed(2)],['Expectancy',data.statistics.expectancy===null?'—':formatMoney(data.statistics.expectancy)]].map(([label,value])=><div key={String(label)} className="rounded border border-white/5 p-3"><div className="text-[9px] text-stone-500">{label}</div><div className="mt-1 font-mono text-sm">{value}</div></div>)}</div><select aria-label="Journal position" className="terminal-input w-full" value={selected} onChange={e=>choose(e.target.value)}><option value="">Select a trade to review or annotate</option>{data.positions.map(p=><option key={p.id} value={p.id}>{formatOpaqueId(p.id)} {p.symbol} · {p.side} · {p.status} · realized {formatMoney(Number(p.realized_pnl||0))}</option>)}</select>{selected&&<><input aria-label="Trade tags" className="terminal-input w-full" placeholder="Tags, separated by commas" maxLength={250} value={tags} onChange={e=>setTags(e.target.value)}/><textarea aria-label="Trade journal notes" className="terminal-input min-h-28 w-full" placeholder="Setup, reasoning, execution and lessons…" maxLength={4000} value={notes} onChange={e=>setNotes(e.target.value)}/><button type="button" className="terminal-button" disabled={busy||saving} onClick={()=>{setSaving(true);void onSave({position_id:Number(selected),notes,tags}).catch(()=>{}).finally(()=>setSaving(false));}}>Save journal entry</button></>}<p className="text-[9px] text-stone-500">Statistics cover closed positions and recorded fees. Partial realized P&L remains attached to the same position.</p></>}</div>;
}
