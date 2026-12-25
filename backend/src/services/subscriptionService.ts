import crypto from 'crypto';
import { query, queryOne, execute, transaction } from '../db';
import { config } from '../config';
import { Business, PlanOffer, Tier, carryOver, plansFor, priceOf } from './plans';

export type Plan = 'monthly' | 'annual';

export interface SubStatus {
  status: 'trial' | 'active' | 'expired';
  plan: string | null; // billing period: monthly, annual, or 'exempt'
  tier: string | null;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  daysLeft: number; // until trial/period end, 0 if expired
  canSell: boolean;
  /** False only for a new shop that pays for Basic: Standard features are locked. */
  hasStandard: boolean;
  /** Business type, and the plans it can choose from. */
  business: Business;
  plans: PlanOffer[];
  /** What an app from before the plans charges: it sends no tier back. */
  prices: { monthly: number; annual: number };
  collectionUpiId: string;
  collectionUpiName: string;
}

const DAY = 86400000;
// ponytail: month=30d, year=365d. Calendar-exact periods not worth it for a
// manual-UPI subscription; swap to date-fns addMonths if billing precision matters.

function daysUntil(target: string): number {
  return Math.max(0, Math.ceil((new Date(target).getTime() - Date.now()) / DAY));
}

/** Create a 7-day trial row if the store has none, so no store is ever un-gated
 *  by accident. Covers white-glove onboard and self-serve signup alike. */
async function ensureRow(storeId: string): Promise<any> {
  const existing = await queryOne('SELECT * FROM subscriptions WHERE store_id=$1', [storeId]);
  if (existing) return existing;
  const now = new Date();
  const trialEnds = new Date(now.getTime() + config.subscription.trialDays * DAY).toISOString();
  await execute(
    `INSERT INTO subscriptions (store_id, plan, status, trial_ends_at, current_period_end, updated_at)
     VALUES ($1, NULL, 'trial', $2, NULL, $3) ON CONFLICT (store_id) DO NOTHING`,
    [storeId, trialEnds, now.toISOString()]
  );
  return await queryOne('SELECT * FROM subscriptions WHERE store_id=$1', [storeId]);
}

async function storeOf(storeId: string): Promise<{ business: Business; early: boolean }> {
  const row = await queryOne('SELECT mode, early_price FROM stores WHERE id=$1', [storeId]);
  return { business: row?.mode === 'RETAIL' ? 'RETAIL' : 'FOOD', early: Boolean(row?.early_price) };
}
/** Trials (also after paying for Basic, until the free days are over), early shops and free passes have everything. So does an ended trial: it can look, not sell. */
const standardFor = (sub: any, early: boolean) =>
  early || sub?.tier !== 'basic' || (!!sub.trial_ends_at && Date.parse(sub.trial_ends_at) > Date.now());
const defaultTier = (early: boolean): Tier => (early ? 'early' : 'basic');

/** Resolve the stored row to an effective status using the clock. */
export function effective(row: any): { status: SubStatus['status']; end: string | null } {
  const now = Date.now();
  if (row.status === 'active') {
    const end = row.current_period_end;
    return end && new Date(end).getTime() > now ? { status: 'active', end } : { status: 'expired', end };
  }
  if (row.status === 'trial') {
    const end = row.trial_ends_at;
    return end && new Date(end).getTime() > now ? { status: 'trial', end } : { status: 'expired', end };
  }
  return { status: 'expired', end: row.current_period_end || row.trial_ends_at || null };
}

export const subscriptionService = {
  async getStatus(storeId: string): Promise<SubStatus> {
    const [row, store] = await Promise.all([ensureRow(storeId), storeOf(storeId)]);
    const eff = effective(row);
    const tier = defaultTier(store.early);
    return {
      status: eff.status,
      plan: row.plan || null,
      tier: row.tier || null,
      trialEndsAt: row.trial_ends_at || null,
      currentPeriodEnd: row.current_period_end || null,
      daysLeft: eff.end ? daysUntil(eff.end) : 0,
      canSell: eff.status !== 'expired',
      hasStandard: standardFor(row, store.early),
      business: store.business,
      plans: plansFor(store.business, store.early),
      prices: { monthly: priceOf(tier, 'monthly', store.early)!, annual: priceOf(tier, 'annual', store.early)! },
      collectionUpiId: config.subscription.collectionUpiId,
      collectionUpiName: config.subscription.collectionUpiName,
    };
  },

  async canSell(storeId: string): Promise<boolean> {
    const row = await ensureRow(storeId);
    return effective(row).status !== 'expired';
  },

  /** Read as is: asking must not start a shop's free trial. */
  async hasStandard(storeId: string): Promise<boolean> {
    const [sub, store] = await Promise.all([queryOne('SELECT tier, trial_ends_at FROM subscriptions WHERE store_id=$1', [storeId]), storeOf(storeId)]);
    return standardFor(sub, store.early);
  },

  async submitPayment(storeId: string, plan: Plan, upiReference?: string, wanted?: Tier) {
    const { early } = await storeOf(storeId);
    const tier = wanted || defaultTier(early);
    const amount = priceOf(tier, plan, early);
    if (amount === null) return null; // not a plan this shop can buy
    const id = crypto.randomUUID();
    await execute(
      `INSERT INTO subscription_payments (id, store_id, plan, amount, upi_reference, status, submitted_at, tier)
       VALUES ($1,$2,$3,$4,$5,'pending',$6,$7)`,
      [id, storeId, plan, amount, upiReference || null, new Date().toISOString(), tier]
    );
    return { id, storeId, plan, tier, amount, status: 'pending' as const };
  },

  async listPending() {
    return query(
      `SELECT p.*, s.name AS store_name, s.phone AS store_phone
       FROM subscription_payments p JOIN stores s ON s.id = p.store_id
       WHERE p.status='pending' ORDER BY p.submitted_at ASC`
    );
  },

  /** Admin: verify a pending payment, activate the sub, extend the period.
   *  Renewals stack onto an unexpired period or trial rather than resetting it. */
  async verifyPayment(paymentId: string) {
    const pay = await queryOne('SELECT * FROM subscription_payments WHERE id=$1', [paymentId]);
    if (!pay) return { ok: false as const, error: 'PAYMENT_NOT_FOUND' };
    await ensureRow(pay.store_id);
    const plan = pay.plan as Plan;
    const now = new Date().toISOString();
    return transaction(async (client) => {
      // Claim the payment first: a double tap, or two open tabs, must not add the period twice.
      const claimed = await client.query(
        `UPDATE subscription_payments SET status='verified', verified_at=$1 WHERE id=$2 AND status<>'verified'`,
        [now, paymentId]
      );
      if (!claimed.rowCount) return { ok: true as const, alreadyVerified: true, storeId: pay.store_id as string };
      // Locked, so two payments from one shop approved together both count.
      const sub = (await client.query('SELECT status, tier, trial_ends_at, current_period_end FROM subscriptions WHERE store_id=$1 FOR UPDATE', [pay.store_id])).rows[0];
      // Paid during the free trial: the plan starts when the trial ends, so no free day is lost.
      const until = sub?.status === 'trial' ? sub.trial_ends_at : sub?.current_period_end;
      const end = until ? new Date(until).getTime() : 0;
      // Changing plan keeps the value of the days left, not the number of days.
      const base = Date.now() + carryOver(Math.max(0, end - Date.now()), sub?.tier, pay.tier);
      const periodEnd = new Date(base + (plan === 'annual' ? 365 * DAY : 30 * DAY)).toISOString();
      await client.query(
        `UPDATE subscriptions SET plan=$1, tier=$2, status='active', current_period_end=$3, updated_at=$4 WHERE store_id=$5`,
        [plan, pay.tier || null, periodEnd, now, pay.store_id]
      );
      await client.query('UPDATE subscription_payments SET period_end=$1 WHERE id=$2', [periodEnd, paymentId]);
      return { ok: true as const, storeId: pay.store_id as string, plan, periodEnd };
    });
  },

  /** Admin: the money never arrived. Only a waiting payment can be turned down;
   *  verifyPayment still accepts it later if the money turns up. */
  async rejectPayment(paymentId: string) {
    const pay = await queryOne('SELECT store_id FROM subscription_payments WHERE id=$1', [paymentId]);
    if (!pay) return { ok: false as const, error: 'PAYMENT_NOT_FOUND' };
    const changed = await execute(`UPDATE subscription_payments SET status='rejected' WHERE id=$1 AND status='pending'`, [paymentId]);
    return changed ? { ok: true as const, storeId: pay.store_id as string } : { ok: false as const, error: 'NOT_PENDING' };
  },
};
