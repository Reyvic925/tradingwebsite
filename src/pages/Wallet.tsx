import { useEffect, useEffectEvent, useState, type FormEvent } from 'react';
import { QRCodeCanvas } from 'qrcode.react';
import AppShell from '../components/AppShell';
import WithdrawalCertificates from '../components/WithdrawalCertificates';
import { apiGet, apiList, apiSend, asList } from '../lib/api';
import { formatMoney, formatOpaqueId, formatReference } from '../lib/format';
import type { Txn, Wallet as WalletT, Profile as ProfileT } from '../types';

// Fallback - will be replaced by config from API
const FALLBACK_SUPPORTED_CRYPTOS = ['BTC', 'ETH', 'USDT', 'USDC', 'BNB', 'SOL', 'XRP', 'ADA', 'DOGE', 'MATIC'];

type DepositAddress = { id: number; currency: string; network: string; address: string };
type DepositRequest = { id: number; currency: string; network: string; amount: number; tx_hash: string; status: string; credited_usd?: number | null };

export default function Wallet() {
  const [wallet, setWallet] = useState<WalletT | null>(null);
  const [profile, setProfile] = useState<ProfileT | null>(null);
  const [txns, setTxns] = useState<Txn[]>([]);
  const [type, setType] = useState<'deposit' | 'withdrawal'>('deposit');
  const [amount, setAmount] = useState('500');
  const [currency, setCurrency] = useState('USDT');
  const [withdrawAddress, setWithdrawAddress] = useState('');
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [depositAddresses, setDepositAddresses] = useState<DepositAddress[]>([]);
  const [depositRequests, setDepositRequests] = useState<DepositRequest[]>([]);
  const [depositTxHash, setDepositTxHash] = useState('');
  const [network, setNetwork] = useState('');
  const [coinQuery, setCoinQuery] = useState('');
  const [copied, setCopied] = useState(false);
  const [supportedCryptos, setSupportedCryptos] = useState<string[]>(FALLBACK_SUPPORTED_CRYPTOS);
  const configuredCurrencies = [...new Set(depositAddresses.map((address) => address.currency))];
  const currencyAddresses = depositAddresses.filter((address) => address.currency === currency);
  const selectedDepositAddress = currencyAddresses.find((address) => address.network === network) || currencyAddresses[0];

  const load = async () => {
    try {
      const [w, p, t, addresses, deposits, config] = await Promise.all([
        apiGet<WalletT>('/api/wallet').catch(() => null),
        apiGet<{ profile: ProfileT }>('/api/profile').then(r => r.profile).catch(() => null),
        apiList<Txn>('/api/transactions'),
        apiGet<DepositAddress[]>('/api/user/crypto-addresses').catch((cause) => {
          setError(cause instanceof Error ? cause.message : 'Deposit wallet unavailable.');
          return [];
        }),
        apiList<DepositRequest>('/api/deposits/history').catch(() => []),
        fetch('/api/app-config?key=supported_cryptos').then(r => r.json()).catch(() => null),
      ]);
      if (w) setWallet(w);
      if (p) setProfile(p);
      setTxns(asList(t));
      const uniqueAddresses = addresses.reduce<DepositAddress[]>((acc, item) => {
        const key = `${item.currency}|${item.network || ''}|${item.address}`;
        const alreadyPresent = acc.some((existing) => `${existing.currency}|${existing.network || ''}|${existing.address}` === key);
        if (!alreadyPresent) acc.push(item);
        return acc;
      }, []);
      setDepositAddresses(uniqueAddresses);
      setDepositRequests(asList(deposits));
      if (uniqueAddresses.length) {
        const initialCurrency = uniqueAddresses.some((item) => item.currency === currency) ? currency : uniqueAddresses[0].currency;
        setCurrency(initialCurrency);
        setNetwork((current) => uniqueAddresses.some((item) => item.currency === initialCurrency && item.network === current)
          ? current
          : uniqueAddresses.find((item) => item.currency === initialCurrency)?.network || '');
      }
      if (config?.value && Array.isArray(config.value)) {
        setSupportedCryptos(config.value);
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to load');
    } finally {
      setLoading(false);
    }
  };

  const loadEffect = useEffectEvent(load);
  useEffect(() => {
    const timeout = window.setTimeout(() => { void loadEffect(); }, 0);
    return () => window.clearTimeout(timeout);
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const amt = Number(amount);
    if (!(amt > 0)) return setError('Enter a valid amount');
    if (type === 'withdrawal' && !withdrawAddress.trim()) {
      return setError('Please enter a destination address for withdrawal');
    }

    // KYC gate: withdrawals require verified KYC
    if (type === 'withdrawal' && profile?.kyc_status !== 'verified') {
      return setError('KYC verification required before withdrawing. Please complete KYC in the KYC section.');
    }

    setBusy(true);
    setError('');
    setMsg('');

    try {
      if (type === 'deposit') {
        if (!selectedDepositAddress) throw new Error('No receiving address is configured for this currency.');
        if (!depositTxHash.trim()) throw new Error('Enter the transaction hash after sending your crypto.');
        await apiSend('/api/deposits', 'POST', {
          amount: amt,
          currency,
          network: selectedDepositAddress.network,
          tx_hash: depositTxHash.trim(),
          method: 'manual_crypto',
        });
        setMsg(`Your deposit has been submitted for verification. Your USD wallet will be credited once the transaction is verified.`);
        setDepositTxHash('');
        await load();
        return;
      }

      await apiSend('/api/user/withdraw/crypto', 'POST', {
        currency,
        amount: amt,
        address: withdrawAddress,
      });
      setMsg(`Withdrawal of ${formatMoney(amt)} ${currency} to ${withdrawAddress} initiated.`);
      load();
      setWithdrawAddress('');
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Transfer failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppShell>
      <div className="text-[11px] uppercase tracking-[0.24em] text-amber-300/70">Treasury</div>
      <h1 className="font-display text-4xl">Wallet</h1>

      {loading && <div className="mt-8 h-32 animate-pulse rounded-md bg-white/5" />}

      <div className="mt-8 grid gap-4 md:grid-cols-3">
        {[
          { label: 'Available', value: formatMoney(Number(wallet?.available || 0)) },
          { label: 'Reserved / margin', value: formatMoney(Number(wallet?.reserved || 0)) },
          { label: 'Equity', value: formatMoney(Number(wallet?.equity ?? 0)) },
        ].map((c) => (
          <div key={c.label} className="rounded-md border border-white/5 p-5">
            <div className="text-[10px] uppercase tracking-widest text-stone-500">{c.label}</div>
            <div className="mt-2 font-display text-3xl">{c.value}</div>
          </div>
        ))}
      </div>

      <div className="mt-8 grid gap-6 lg:grid-cols-2">
        <form onSubmit={submit} className="rounded-md border border-white/5 p-5">
          <div className="grid grid-cols-2 gap-1 rounded-sm bg-black/40 p-1">
            <button
              type="button"
              onClick={() => {
                setType('deposit');
                setCurrency('USDT');
                setWithdrawAddress('');
              }}
              className={`py-2 text-xs uppercase tracking-widest ${type === 'deposit' ? 'bg-amber-400 text-[#1a1304]' : 'text-stone-500'}`}
            >
              Deposit
            </button>
            <button
              type="button"
              onClick={() => {
                setType('withdrawal');
                setCurrency('USDT');
              }}
              className={`py-2 text-xs uppercase tracking-widest ${type === 'withdrawal' ? 'bg-amber-400 text-[#1a1304]' : 'text-stone-500'}`}
            >
              Withdraw
            </button>
          </div>

         {/* Deposit flow: Binance-like coin selector and QR/address card */}
         {type === 'deposit' ? (
           <>
             <label className="mt-4 block text-[10px] uppercase tracking-widest text-stone-500">Crypto amount sent ({currency})</label>
             <input
               value={amount}
               onChange={(e) => setAmount(e.target.value)}
               type="number"
               min="0"
               step="any"
               className="mt-1 w-full rounded-sm border border-white/10 bg-black/40 px-3 py-2 font-mono text-sm outline-none"
             />

             <label className="mt-4 block text-[10px] uppercase tracking-widest text-stone-500">Coin</label>
             <input
               value={coinQuery}
               onChange={(e) => setCoinQuery(e.target.value)}
               placeholder="Search coin (e.g. USDT, BTC)"
               className="mt-1 w-full rounded-sm border border-white/10 bg-black/40 px-3 py-2 text-sm outline-none"
             />

             <div className="mt-2 grid grid-cols-2 gap-2">
               {configuredCurrencies.filter((c) => c.toLowerCase().includes(coinQuery.toLowerCase())).map((c) => (
                 <button
                   key={c}
                   type="button"
                   onClick={() => {
                     setCurrency(c);
                     setNetwork(depositAddresses.find((address) => address.currency === c)?.network || '');
                   }}
                   className={`rounded-sm border p-2 text-sm ${currency === c ? 'border-amber-400 bg-amber-400/10' : 'border-white/10'}`}
                 >
                   <div className="font-medium">{c}</div>
                   <div className="text-xs text-stone-500">{c}</div>
                 </button>
               ))}
             </div>

             {currencyAddresses.length > 1 && (
               <>
                 <label className="mt-4 block text-[10px] uppercase tracking-widest text-stone-500">Network</label>
                 <select
                   value={selectedDepositAddress?.network || ''}
                   onChange={(event) => setNetwork(event.target.value)}
                   className="mt-1 w-full rounded-sm border border-white/10 bg-black/40 px-3 py-2 text-sm outline-none"
                 >
                   {currencyAddresses.map((address) => (
                     <option key={address.id} value={address.network}>{address.network}</option>
                   ))}
                 </select>
               </>
             )}

             <div className="mt-4 rounded-sm border border-white/10 bg-black/20 p-3">
               <div className="mb-3 rounded bg-amber-400/10 px-3 py-2 text-xs text-amber-300">Send only {currency} to this address on the selected network. Deposits via other networks may result in loss of funds.</div>

               {/* Address / QR card */}
               <div className="flex flex-col items-center gap-4">
                 {depositAddresses.length === 0 && (
                   <div className="text-sm text-amber-200">Your deposit wallets are unavailable. No funds can be submitted; contact support.</div>
                 )}

                 {depositAddresses.length > 0 && (
                   (() => {
                     const addr = selectedDepositAddress;
                     const address = addr?.address || '';
                     const selectedNetwork = addr?.network || 'network';
                     return (
                       <div className="w-full max-w-md rounded-md bg-white p-4 text-center">
                         <div className="bg-white p-4 rounded-md inline-block">
                           <QRCodeCanvas value={address || ' '} size={200} bgColor={'#ffffff'} fgColor={'#000000'} />
                         </div>
                         <div className="mt-3 font-mono text-sm break-all text-stone-900">{address || 'No address assigned'}</div>

                         <div className="mt-3 flex w-full items-center justify-center gap-2">
                           <button
                             type="button"
                             onClick={() => {
                               if (!address) return;
                               navigator.clipboard.writeText(address);
                               setCopied(true);
                               setTimeout(() => setCopied(false), 2500);
                             }}
                             className="rounded-sm bg-amber-400 px-4 py-2 text-sm font-semibold text-[#1a1304]"
                           >
                             {copied ? 'Copied' : 'Copy Address'}
                           </button>
                         </div>

                         <div className="mt-3 text-xs text-stone-500">Network: {selectedNetwork}. After sending your deposit, submit the transaction hash for verification. Your USD wallet will be credited once the transaction is verified.</div>
                       </div>
                     );
                   })()
                 )}
               </div>

               {/* Deposit history */}
               <div className="mt-4">
                 <div className="text-[10px] uppercase tracking-widest text-stone-500">Recent Deposits</div>
                 <div className="mt-2 space-y-2">
                   {depositRequests.filter((deposit) => deposit.currency === currency).slice(0,5).map((deposit) => {
                     const isPending = deposit.status === 'pending';
                     return (
                       <div key={deposit.id} className={`flex items-center justify-between rounded-sm border p-2 ${isPending ? 'border-amber-400/30 bg-amber-400/5' : 'border-white/5'}`}>
                         <div>
                           <div className="text-sm flex items-center gap-2">
                             {formatOpaqueId(deposit.id)} · {deposit.network}
                             <span className={`text-[10px] uppercase tracking-widest ${isPending ? 'text-amber-400' : 'text-stone-400'}`}>{deposit.status}</span>
                           </div>
                           <div className="max-w-[220px] truncate font-mono text-xs text-stone-500">{deposit.tx_hash}</div>
                         </div>
                         <div className={`font-mono ${isPending ? 'text-amber-400' : 'text-emerald-400'}`}>{Number(deposit.amount).toLocaleString(undefined, { maximumFractionDigits: 8 })} {deposit.currency}</div>
                       </div>
                     );
                   })}
                   {!depositRequests.some((deposit) => deposit.currency === currency) && (
                     <div className="text-sm text-stone-500">No recent deposits for {currency}.</div>
                   )}
                 </div>
               </div>
             </div>

             <label className="mt-4 block text-[10px] uppercase tracking-widest text-stone-500">Transaction hash</label>
             <input
               value={depositTxHash}
               onChange={(event) => setDepositTxHash(event.target.value)}
               placeholder="Paste the on-chain transaction hash"
               className="mt-1 w-full rounded-sm border border-white/10 bg-black/40 px-3 py-2 font-mono text-sm outline-none"
             />
           </>
         ) : (
           <>
             {profile?.kyc_status !== 'verified' && (
               <div className="mb-4 rounded border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
                 <strong>KYC Required:</strong> Complete identity verification before withdrawing. Go to <a href="/app/kyc" className="underline">KYC section</a>.
               </div>
             )}
             <label className="mt-4 block text-[10px] uppercase tracking-widest text-stone-500">Withdrawal amount (USD)</label>
             <input
               type="number"
               min="0.01"
               max={Number(wallet?.available || 0)}
               step="0.01"
               value={amount}
               onChange={(e) => setAmount(e.target.value)}
               className="mt-1 w-full rounded-sm border border-white/10 bg-black/40 px-3 py-2 font-mono outline-none"
             />
             <div className="mt-2 flex items-center justify-between gap-3">
               <span className="text-[11px] text-stone-500">
                 Available: {formatMoney(Number(wallet?.available || 0))}
               </span>
               <div className="flex gap-2" aria-label="Select percentage of available balance">
                 {[10, 50, 100].map((percent) => (
                   <button
                     key={percent}
                     type="button"
                     onClick={() => setAmount((Number(wallet?.available || 0) * percent / 100).toFixed(2))}
                     disabled={!Number(wallet?.available || 0)}
                     className="rounded-sm border border-white/10 px-2.5 py-1 text-xs text-stone-300 transition hover:border-amber-400/60 hover:text-amber-200 disabled:cursor-not-allowed disabled:opacity-40"
                     aria-label={`Use ${percent}% of available balance`}
                   >
                     {percent}%
                   </button>
                 ))}
               </div>
             </div>

             <label className="mt-4 block text-[10px] uppercase tracking-widest text-stone-500">Currency</label>
             <select
               value={currency}
               onChange={(e) => setCurrency(e.target.value)}
               className="mt-1 w-full rounded-sm border border-white/10 bg-black/40 px-3 py-2 text-sm outline-none"
             >
               {supportedCryptos.map((c) => (
                 <option key={c} value={c}>{c}</option>
               ))}
             </select>

             <label className="mt-4 block text-[10px] uppercase tracking-widest text-stone-500">
               Destination Address (external wallet)
             </label>
             <input
               value={withdrawAddress}
               onChange={(e) => setWithdrawAddress(e.target.value)}
               placeholder="0x... or bc1..."
               className="mt-1 w-full rounded-sm border border-white/10 bg-black/40 px-3 py-2 font-mono text-sm outline-none"
             />

             <div className="mt-5 rounded-sm border border-amber-400/20 bg-amber-400/5 p-4 text-xs text-stone-300">
               <div className="text-[10px] uppercase tracking-[0.18em] text-amber-200">Withdrawal billing details</div>
               <dl className="mt-3 space-y-3">
                 <div>
                   <dt className="font-semibold text-stone-200">Capital Gains Tax (CGT)</dt>
                   <dd className="mt-1 text-stone-400">
                     Rates vary by jurisdiction and holding period. Illustrative rates include 0% in some jurisdictions, 15%-20% for some U.S. long-term gains, and up to 37% for some U.S. short-term gains. CGT is based on taxable gains, not automatically on the withdrawal amount; this platform does not calculate or withhold it.
                   </dd>
                 </div>
                 <div>
                   <dt className="font-semibold text-stone-200">Network fee</dt>
                   <dd className="mt-1 text-stone-400">Any blockchain/network fee depends on the selected asset and network and is not estimated here.</dd>
                 </div>
                 <div>
                   <dt className="font-semibold text-stone-200">Other taxes and trading costs</dt>
                   <dd className="mt-1 text-stone-400">Transaction taxes, stamp duties, commissions, spreads, and currency conversion costs depend on the market and trade. They are not calculated as withdrawal charges here.</dd>
                 </div>
               </dl>
               <p className="mt-3 border-t border-white/10 pt-3 text-stone-500">
                 No tax or fee total is calculated or deducted by this form. Applicable amounts depend on your circumstances and any external network charges. This information is general and not tax advice.
               </p>
             </div>
           </>
         )}

         {error && <div className="mt-3 text-sm text-rose-300">{error}</div>}
         {msg && <div className="mt-3 text-sm text-emerald-300">{msg}</div>}

         <button
           disabled={busy || (type === 'deposit' && (!selectedDepositAddress || !depositTxHash.trim()))}
           className="mt-5 w-full rounded-sm bg-amber-400 py-2.5 text-xs font-semibold uppercase tracking-widest text-[#1a1304] disabled:cursor-not-allowed disabled:opacity-60"
         >
           {busy ? 'Processing…' : type === 'withdrawal' ? 'Request Withdrawal' : 'Submit for Review'}
         </button>
         <p className="mt-3 text-[11px] text-stone-600">
           {type === 'deposit'
             ? 'Only send the selected currency on the displayed network. Never submit a transaction hash before the transfer is confirmed on-chain.'
             : 'Withdrawals are processed after manual review (test processing).'}
         </p>
        </form>

        <div className="rounded-md border border-white/5">
          <div className="border-b border-white/5 px-5 py-3 text-xs uppercase tracking-[0.18em] text-stone-500">
            Recent Transactions
          </div>
          <div className="max-h-[420px] divide-y divide-white/5 overflow-auto">
            {txns.filter((t) => t.type === 'deposit' || t.type === 'withdrawal').map((t) => (
              <div key={t.id} className="flex items-center justify-between px-5 py-3 text-sm">
                <div>
                  <div className="capitalize">{t.type} · {t.method || t.currency}</div>
                  <div className="text-[11px] text-stone-500" title={t.reference}>{formatReference(t.reference)}</div>
                </div>
                <div className={`font-mono ${t.type === 'deposit' ? 'text-emerald-400' : 'text-rose-300'}`}>
                  {t.type === 'deposit' ? '+' : '−'}{formatMoney(Number(t.amount))}
                </div>
              </div>
            ))}
            {!txns.some((t) => t.type === 'deposit' || t.type === 'withdrawal') && (
              <div className="px-5 py-8 text-sm text-stone-500">No cash activity.</div>
            )}
          </div>
        </div>
      </div>

      {depositAddresses.length > 0 && (
        <div className="mt-8 rounded-md border border-white/5 p-5">
          <div className="text-[10px] uppercase tracking-widest text-stone-500">Your Deposit Addresses</div>
          <div className="mt-2 space-y-2">
            {depositAddresses.map((item) => (
              <div key={item.id} className="flex items-center gap-3 text-sm">
                <span className="w-20 font-medium">{item.currency}</span>
                <span className="rounded border border-white/10 bg-white/5 px-2 py-1 text-[10px] uppercase tracking-[0.18em] text-stone-400">
                  {item.network || 'network'}
                </span>
                <code className="flex-1 truncate rounded bg-black/40 px-2 py-1 font-mono text-xs text-amber-200/80">
                  {item.address}
                </code>
                <button
                  type="button"
                  onClick={() => navigator.clipboard.writeText(item.address)}
                  className="text-xs text-amber-400/70 hover:text-amber-400"
                >
                  Copy
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
      <WithdrawalCertificates refreshKey={txns.filter(t=>t.type==='withdrawal').map(t=>`${t.id}:${t.status}`).join(',')} />
    </AppShell>
  );
}
