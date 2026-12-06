import supabase from './db-client.js';
import { createNotification } from './notification-service.js';
import { getUsdWallet, first, findById, requireUser as authUser } from './helpers.js';

const BOT_PLAN_NAMES = {
  1: 'Pulse Scalper',
  2: 'Momentum Grid',
  3: 'Trend Engine',
  4: 'Quant Alpha',
};

function botPlanName(id, fallback) {
  return BOT_PLAN_NAMES[Number(id)] || fallback || 'Bot trading';
}

function botPlanRange(id, plan) {
  const ranges = {
    1: { min_amount: 1000, max_amount: 4999 },
    2: { min_amount: 5000, max_amount: 24999 },
    3: { min_amount: 25000, max_amount: 49999 },
    4: { min_amount: 50000, max_amount: null },
  };
  return ranges[Number(id)] ? { ...plan, ...ranges[Number(id)] } : plan;
}

async function requireUser(req) {
  return authUser(supabase, req);
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(204).end();

  try {
    const user = await requireUser(req);
    if (!user) return res.status(401).json({ error: 'Unauthorized' });

    if (req.method === 'GET') {
      const requestedId = req.query?.id;
      if (requestedId) {
        const { data: investment, error: investmentError } = await supabase
          .from('investments')
          .select('*')
          .eq('id', requestedId)
          .eq('user_id', user.id)
          .maybeSingle();
        if (investmentError) throw investmentError;
        if (!investment) return res.status(404).json({ error: 'Investment not found' });

        const [{ data: tier }, { data: plan }, { data: transactions }, { data: withdrawals }, { data: profile }] = await Promise.all([
          investment.tier_id
            ? supabase.from('investment_tiers').select('*').eq('id', investment.tier_id).maybeSingle()
            : Promise.resolve({ data: null }),
          investment.plan_id
            ? supabase.from('plans').select('*').eq('id', investment.plan_id).maybeSingle()
            : Promise.resolve({ data: null }),
          supabase.from('investment_transactions').select('*').eq('investment_id', investment.id).order('created_at', { ascending: true }),
          supabase.from('withdrawals').select('status').eq('investment_id', investment.id).eq('user_id', user.id),
          supabase.from('profiles').select('tier, locked_balance').eq('user_id', user.id).maybeSingle(),
        ]);

        return res.status(200).json({
          investment: {
            ...investment,
            plan_name: botPlanName(investment.plan_id || investment.tier_id, tier?.name || plan?.name || investment.plan_name),
            tier_details: tier ? { ...tier, name: botPlanName(investment.tier_id, tier.name) } : tier,
            plan: plan ? { ...plan, name: botPlanName(investment.plan_id, plan.name) } : plan,
          },
          transactions: transactions || [],
          userTier: profile?.tier || tier?.name || plan?.name || investment.plan_name || 'Member',
          lockedBalance: Number(profile?.locked_balance || 0),
          withdrawalPending: (withdrawals || []).some((withdrawal) => withdrawal.status === 'pending'),
        });
      }

      const { data: investments, error } = await supabase
        .from('investments')
        .select('*')
        .eq('user_id', user.id)
        .order('id', { ascending: false });
      if (error) throw error;
      const { data: plans } = await supabase.from('plans').select('*');
      const byId = Object.fromEntries((plans || []).map((p) => [p.id, p]));
      // ROI values are advanced exclusively by /api/cron/roi. A read request
      // must never change balances, payouts, or accrued value; doing so caused
      // the allocation list and investment detail to disagree.
      const out = (investments || []).map((inv) => ({
        ...inv,
        plan_name: botPlanName(inv.plan_id || inv.tier_id, inv.plan_name),
        plan: byId[inv.plan_id] ? { ...byId[inv.plan_id], name: botPlanName(inv.plan_id, byId[inv.plan_id].name) } : undefined,
      }));
      return res.status(200).json(out);
    }

    if (req.method === 'POST') {
      const { plan_id, amount } = req.body || {};
      const amt = Number(amount);
      if (!plan_id || !(amt > 0)) return res.status(400).json({ error: 'Invalid plan or amount' });
      if (amt < 1000) return res.status(400).json({ error: 'Minimum investment is $1,000' });

      const plan = await findById(supabase, 'plans', plan_id);
      if (!plan) return res.status(400).json({ error: 'Unknown plan' });
      plan.name = botPlanName(plan_id, plan.name);
      Object.assign(plan, botPlanRange(plan_id, plan));
      if (amt < Number(plan.min_amount)) return res.status(400).json({ error: `Minimum is $${plan.min_amount}` });
      if (plan.max_amount != null && amt > Number(plan.max_amount)) {
        return res.status(400).json({ error: `Maximum is $${plan.max_amount}` });
      }

      const wallet = await getUsdWallet(supabase, user.id);
      if (!wallet || Number(wallet.available) < amt) return res.status(400).json({ error: 'Insufficient balance' });

      await supabase.from('wallets').update({ available: Number(wallet.available) - amt }).eq('id', wallet.id);

      const start = new Date();
      const end = new Date(start.getTime() + plan.duration_days * 86400000);
      const { data, error } = await supabase
        .from('investments')
        .insert({
          user_id: user.id,
          plan_id,
          plan_name: plan.name,
          amount: amt,
          daily_rate: plan.daily_rate,
          duration_days: plan.duration_days,
          start_date: start.toISOString(),
          end_date: end.toISOString(),
          status: 'active',
          earned: 0,
        })
        .select();
      if (error) throw error;
      const created = first(data);

      await supabase.from('transactions').insert({
        user_id: user.id,
        type: 'investment',
        amount: amt,
        currency: 'USD',
        method: 'wallet',
        status: 'completed',
        reference: `INV-${created.id}`,
      });

      await createNotification(supabase, {
        user_id: user.id,
        title: `Bot deployment confirmed: ${plan.name}`,
        body: `Your ${plan.name} bot deployment is active.\n\nAmount allocated\n${amt.toFixed(2)} USD\n\nTrading cycle\n${plan.duration_days} days\n\nTarget total return\n${plan.total_return}%\n\nPlease review the bot performance, risks, and applicable terms in your account.`,
        read: false,
      });

      return res.status(201).json({ ...created, plan });
    }

    res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    console.error('API error:', err);
    res.status(500).json({ error: err.message });
  }
}
