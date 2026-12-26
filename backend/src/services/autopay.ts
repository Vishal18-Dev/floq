import crypto from 'crypto';
import * as Sentry from '@sentry/node';
import { config } from '../config';
import { query, queryOne, execute, transaction } from '../db';
import { HttpError } from '../api/middleware/errorHandler';
import { priceOf, Tier } from './plans';
import { addPeriod, defaultTier, storeOf, subscriptionService, Plan } from './subscriptionService';

/** Automatic renewal over UPI AutoPay. The shop approves once on Razorpay's own
 *  page; Razorpay then debits each period and tells us through the webhook. */

const DAY = 86400000;
const HOUR = 3600000;
const LINK_LIFE = DAY;
/** Approved and collecting. "pending" means a debit failed and Razorpay is still retrying. */
const ON = ['authenticated', 'active', 'pending'];
/** Razorpay never collects on these again. */
const FINAL = ['cancelled', 'completed', 'expired'];

export const autopayAvailable = () =>
  Boolean(config.razorpay.keyId && config.razorpay.keySecret && config.razorpay.webhookSecret);

/** Test shops (ticked in the admin dashboard) come first; everyone else once it is opened to all. */
async function offeredTo(storeId: string): Promise<boolean> {
  if (!autopayAvailable()) return false;
  if (config.razorpay.allShops) return true;
  return Boolean((await queryOne('SELECT is_test FROM stores WHERE id = $1', [storeId]))?.is_test);
}

async function razorpay(method: 'GET' | 'POST', path: string, body?: object): Promise<any> {
  const res = await fetch(`https://api.razorpay.com/v1${path}`, {
    method,
    headers: {
      Authorization: `Basic ${Buffer.from(`${config.razorpay.keyId}:${config.razorpay.keySecret}`).toString('base64')}`,
      'Content-Type': 'application/json',
    },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Razorpay ${method} ${path} ${res.status}: ${json?.error?.description || 'no detail'}`);
  return json;
}

/** The shop reads plain words; the real reason goes to our logs. */
const unavailable = (err: unknown, message: string) => {
  console.error('[FLOQ autopay]:', err);
  Sentry.captureException(err);
  return new HttpError(503, 'AUTOPAY_UNAVAILABLE', message);
};

async function planId(tier: Tier, plan: Plan, amount: number): Promise<string> {
  const id = `${tier}-${plan}-${amount}`;
  const saved = await queryOne('SELECT razorpay_plan_id FROM autopay_plans WHERE id = $1', [id]);
  if (saved) return saved.razorpay_plan_id;
  const made = await razorpay('POST', '/plans', {
    period: plan === 'annual' ? 'yearly' : 'monthly',
    interval: 1,
    item: { name: `floq ${tier === 'early' ? '' : `${tier === 'standard' ? 'Standard' : 'Basic'} `}${plan === 'annual' ? 'yearly' : 'monthly'} plan`, amount: Math.round(amount * 100), currency: 'INR' },
  });
  await execute('INSERT INTO autopay_plans (id, razorpay_plan_id) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [id, made.id]);
  return made.id;
}

/** Stop a mandate at Razorpay. Throws unless it is certain no more money will be taken. */
async function stop(client: any, mandateId: string): Promise<void> {
  let status = 'cancelled';
  try {
    await razorpay('POST', `/subscriptions/${mandateId}/cancel`, { cancel_at_cycle_end: false });
  } catch (err) {
    // Refused because it had already ended (the shop stopped it in its UPI app, or never approved it)?
    status = (await razorpay('GET', `/subscriptions/${mandateId}`)).status;
    if (!FINAL.includes(status)) throw err;
  }
  await client.query('UPDATE autopay_mandates SET status = $1 WHERE id = $2', [status, mandateId]);
}

const openMandates = async (client: any, storeId: string): Promise<any[]> =>
  (await client.query('SELECT * FROM autopay_mandates WHERE store_id = $1 ORDER BY created_at DESC', [storeId])).rows
    .filter((m: any) => !FINAL.includes(m.status));

/** Stop everything a shop ever approved, before it is deleted. */
export async function stopAllForStore(client: any, storeId: string): Promise<void> {
  try {
    for (const m of await openMandates(client, storeId)) await stop(client, m.id);
  } catch (err) {
    throw unavailable(err, 'We could not stop automatic payments just now, so nothing was deleted. Please try again in a few minutes.');
  }
}

export const autopay = {
  /** Where the shop approves automatic payments. Nothing is on until it does. */
  async start(storeId: string, plan: Plan, wanted?: Tier): Promise<{ link: string }> {
    if (!(await offeredTo(storeId))) throw new HttpError(503, 'AUTOPAY_UNAVAILABLE', 'Automatic renewal is not available yet.');
    await subscriptionService.getStatus(storeId); // makes the row that is locked below
    const { early } = await storeOf(storeId);
    const tier = wanted || defaultTier(early);
    const amount = priceOf(tier, plan, early);
    if (amount === null) throw new HttpError(400, 'INVALID_TIER', 'This plan is not open to your shop. Pick Basic or Standard.');
    try {
      return await transaction(async (client) => {
        // Locked, so a double tap can't set up two mandates that both take money.
        const sub = (await client.query('SELECT status, tier, trial_ends_at, current_period_end FROM subscriptions WHERE store_id = $1 FOR UPDATE', [storeId])).rows[0];
        const open = await openMandates(client, storeId);
        if (open.some((m) => ON.includes(m.status))) {
          throw new HttpError(409, 'AUTOPAY_ON', 'Automatic renewal is already on. Turn it off first to change your plan.');
        }
        const now = Date.now();
        const same = open.find((m) => m.status === 'created' && m.plan === plan && m.tier === tier && Number(m.amount) === amount && Date.parse(m.link_expires_at) > now + HOUR);
        if (same) return { link: same.link as string };
        for (const m of open) await stop(client, m.id);

        // The first debit waits for the days the shop already has. A change of plan is
        // paid now, so Standard opens at once; the days left are added when it is paid.
        const until = Date.parse(sub.status === 'trial' ? sub.trial_ends_at : sub.current_period_end) || 0;
        const later = until > now + 2 * HOUR && (sub.status === 'trial' || !sub.tier || sub.tier === tier);
        const expires = Math.min(now + LINK_LIFE, later ? until : Infinity);
        const made = await razorpay('POST', '/subscriptions', {
          plan_id: await planId(tier, plan, amount),
          total_count: plan === 'annual' ? 10 : 120, // ten years
          ...(later ? { start_at: Math.floor(until / 1000) } : {}),
          expire_by: Math.floor(expires / 1000),
          notes: { store_id: storeId },
        });
        await client.query(
          `INSERT INTO autopay_mandates (id, store_id, plan, tier, amount, status, status_at, link, link_expires_at, created_at)
           VALUES ($1,$2,$3,$4,$5,'created',0,$6,$7,$8)`,
          [made.id, storeId, plan, tier, amount, made.short_url, new Date(expires).toISOString(), new Date(now).toISOString()]
        );
        return { link: made.short_url as string };
      });
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw unavailable(err, 'We could not open automatic renewal just now. Please try again in a few minutes.');
    }
  },

  /** Stop future payments. The days already paid for stay. */
  async cancel(storeId: string): Promise<void> {
    try {
      await transaction(async (client) => {
        for (const m of await openMandates(client, storeId)) await stop(client, m.id);
      });
    } catch (err) {
      throw unavailable(err, 'We could not turn off automatic renewal just now. Please try again, or stop it in your UPI app.');
    }
  },

  /** What the app shows. */
  async status(storeId: string) {
    const [latest] = await query('SELECT plan, tier, amount, status FROM autopay_mandates WHERE store_id = $1 AND status_at > 0 ORDER BY created_at DESC LIMIT 1', [storeId]);
    return {
      available: await offeredTo(storeId),
      on: Boolean(latest && ON.includes(latest.status)),
      plan: (latest?.plan as string) || null,
      tier: (latest?.tier as string) || null,
      amount: latest ? Number(latest.amount) : null,
      /** A debit failed: "RETRYING" sorts itself out, "FAILED" needs the shop to pay or approve again. */
      problem: latest?.status === 'pending' ? 'RETRYING' : latest?.status === 'halted' ? 'FAILED' : null,
    };
  },

  signatureOk(raw: Buffer, signature: unknown): boolean {
    if (!autopayAvailable() || typeof signature !== 'string') return false;
    const want = Buffer.from(crypto.createHmac('sha256', config.razorpay.webhookSecret).update(raw).digest('hex'));
    const got = Buffer.from(signature);
    return want.length === got.length && crypto.timingSafeEqual(want, got);
  },

  /** One signed event from Razorpay. It may come twice, late, or out of order. */
  async handleEvent(event: any): Promise<void> {
    const sub = event?.payload?.subscription?.entity;
    if (!sub?.id || !String(event.event).startsWith('subscription.')) return;
    const at = Number(event.created_at) || 0;

    await transaction(async (client) => {
      const mandate = (await client.query('SELECT * FROM autopay_mandates WHERE id = $1 FOR UPDATE', [sub.id])).rows[0];
      if (!mandate) {
        // Money for a shop we no longer have needs a person to look at it.
        if (event.event === 'subscription.charged') Sentry.captureMessage(`Autopay charge for unknown mandate ${sub.id}`, 'error');
        console.error(`[FLOQ autopay] ${event.event} for unknown mandate ${sub.id}`);
        return;
      }
      if (at >= Number(mandate.status_at) && !FINAL.includes(mandate.status)) {
        await client.query('UPDATE autopay_mandates SET status = $1, status_at = $2 WHERE id = $3', [sub.status, at, sub.id]);
      }

      const payment = event.payload.payment?.entity;
      if (event.event !== 'subscription.charged' || !payment?.id) return;
      const id = `razorpay_${payment.id}`;
      const now = new Date().toISOString();
      // The same event can come twice. The mandate is locked, so this check can't race.
      if ((await client.query('SELECT id FROM subscription_payments WHERE id = $1', [id])).rows.length) return;
      await client.query(
        `INSERT INTO subscription_payments (id, store_id, plan, tier, amount, upi_reference, status, submitted_at, verified_at)
         VALUES ($1,$2,$3,$4,$5,$6,'verified',$7,$7)`,
        [id, mandate.store_id, mandate.plan, mandate.tier, Number(payment.amount) / 100, payment.id, now]
      );
      // Razorpay bills by calendar month, so take its dates: 30 days would fall behind by 5 days a year.
      const cycle = sub.current_start && sub.current_end ? { from: sub.current_start * 1000, length: (sub.current_end - sub.current_start) * 1000 } : {};
      const periodEnd = await addPeriod(client, mandate.store_id, mandate.plan, mandate.tier, cycle);
      await client.query('UPDATE subscription_payments SET period_end = $1 WHERE id = $2', [periodEnd, id]);
    });
  },
};

/** Shops whose plan renews by itself, for the owner dashboard. */
export async function autoRenewingStores(): Promise<Set<string>> {
  const rows = await query('SELECT store_id, status FROM autopay_mandates');
  return new Set(rows.filter((m) => ON.includes(m.status)).map((m) => m.store_id as string));
}
