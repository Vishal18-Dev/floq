import { businessDate, businessDayRange, shiftDate } from '@floq/utils';
import { query } from '../db';
import { effective } from './subscriptionService';
import { autoRenewingStores } from './autopay';

const DAY = 86400000;
const ENDING_DAYS = 3; // warn this long before a trial or plan ends
const QUIET_DAYS = 3; // no bill for this long = gone quiet
const FOLLOW_UP_DAYS = 7; // keep a lapsed shop or an unpaid claim on the call list this long
const GIVE_UP_DAYS = 30; // past this, a silent shop leaves the call list

export type CallReason = 'NOT_RECEIVED' | 'ENDED' | 'ENDING' | 'NO_BILLS' | 'QUIET';

export interface DashboardShop {
  id: string;
  name: string;
  city: string | null;
  phone: string | null;
  isTest: boolean;
  joinedAt: string | null;
  status: 'trial' | 'active' | 'expired' | 'new'; // new = has never opened floq
  plan: string | null;
  tier: string | null;
  paid: boolean; // inside a period we received money for, not on free days or a beta pass
  endsAt: string | null;
  daysLeft: number;
  autoRenews: boolean;
  lastOpenedAt: string | null;
  lastBillDate: string | null;
  billsThisWeek: number;
}

const daysSince = (iso: string) => Math.floor((Date.now() - Date.parse(iso)) / DAY);

/** Everything the owner dashboard shows. Shops only: never their customers, dues or sales amounts. */
export async function getDashboard() {
  const today = businessDate();
  const weekStart = shiftDate(today, -6);
  const monthStart = businessDayRange(`${today.slice(0, 7)}-01`).start;

  const [stores, subs, payments, users, bills, autoRenewing] = await Promise.all([
    query('SELECT id, merchant_id, name, city, phone, created_at, is_test FROM stores ORDER BY created_at DESC'),
    query('SELECT * FROM subscriptions'),
    query('SELECT id, store_id, plan, tier, amount, upi_reference, status, submitted_at, verified_at, period_end FROM subscription_payments ORDER BY submitted_at ASC'),
    query('SELECT merchant_id, phone, role, last_active_at FROM users'),
    // ponytail: counts every bill on each load; keep a running total per shop once this gets slow.
    query(
      `SELECT store_id, MAX(business_date) AS last_date, SUM(CASE WHEN business_date >= $1 THEN 1 ELSE 0 END) AS week
       FROM orders WHERE status <> 'CANCELLED' GROUP BY store_id`,
      [weekStart]
    ),
    autoRenewingStores(),
  ]);

  const subOf = new Map(subs.map((s) => [s.store_id, s]));
  const billsOf = new Map(bills.map((b) => [b.store_id, b]));

  const shops: DashboardShop[] = stores.map((s) => {
    const sub = subOf.get(s.id);
    const eff = sub ? effective(sub, autoRenewing.has(s.id)) : null;
    const people = users.filter((u) => u.merchant_id === s.merchant_id);
    const opened = people.map((u) => u.last_active_at).filter(Boolean).sort();
    const bill = billsOf.get(s.id);
    return {
      id: s.id,
      name: s.name,
      city: s.city || null,
      phone: s.phone || people.find((u) => u.role === 'OWNER')?.phone || null,
      isTest: Boolean(s.is_test),
      joinedAt: s.created_at || null,
      status: eff ? eff.status : 'new',
      plan: sub?.plan || null,
      tier: sub?.tier || null,
      paid: payments.some((p) => p.store_id === s.id && p.status === 'verified' && Date.parse(p.period_end) > Date.now()),
      endsAt: eff?.end || null,
      daysLeft: eff?.end ? Math.max(0, Math.ceil((Date.parse(eff.end) - Date.now()) / DAY)) : 0,
      autoRenews: autoRenewing.has(s.id),
      lastOpenedAt: opened[opened.length - 1] || null,
      lastBillDate: bill?.last_date || null,
      billsThisWeek: Number(bill?.week || 0),
    };
  });
  const real = shops.filter((s) => !s.isTest);
  const testIds = new Set(shops.filter((s) => s.isTest).map((s) => s.id));
  const shopOf = new Map(shops.map((s) => [s.id, s]));

  const waiting = payments.filter((p) => p.status === 'pending');
  const pending = waiting.map((p) => ({
    id: p.id as string,
    storeId: p.store_id as string,
    shopName: shopOf.get(p.store_id)?.name || '',
    phone: shopOf.get(p.store_id)?.phone || null,
    plan: p.plan as string,
    tier: (p.tier as string) || null,
    amount: Number(p.amount),
    upiReference: (p.upi_reference as string) || null,
    submittedAt: p.submitted_at as string,
    // Tapped "I have paid" more than once: approving each one adds a period each time.
    sameShop: waiting.filter((o) => o.store_id === p.store_id).length,
  }));

  // One line per shop, for the most pressing reason.
  const calls: { shopId: string; reason: CallReason; days: number; paymentId?: string; amount?: number }[] = [];
  for (const s of real) {
    const mine = payments.filter((p) => p.store_id === s.id);
    const latest = mine[mine.length - 1];
    if (latest?.status === 'rejected' && daysSince(latest.submitted_at) < FOLLOW_UP_DAYS) {
      calls.push({ shopId: s.id, reason: 'NOT_RECEIVED', days: daysSince(latest.submitted_at), paymentId: latest.id, amount: Number(latest.amount) });
      continue;
    }
    const hasPaid = mine.some((p) => p.status === 'pending'); // waiting on us, not on them
    if (!hasPaid && s.status === 'expired' && s.endsAt && daysSince(s.endsAt) < FOLLOW_UP_DAYS) {
      calls.push({ shopId: s.id, reason: 'ENDED', days: daysSince(s.endsAt) });
    } else if (!hasPaid && !s.autoRenews && (s.status === 'trial' || s.status === 'active') && s.daysLeft <= ENDING_DAYS) {
      calls.push({ shopId: s.id, reason: 'ENDING', days: s.daysLeft });
    } else if (!s.lastBillDate) {
      const age = s.joinedAt ? daysSince(s.joinedAt) : 0;
      if (age >= 1 && age < GIVE_UP_DAYS) calls.push({ shopId: s.id, reason: 'NO_BILLS', days: age });
    } else if (s.status !== 'expired') {
      const quiet = Math.round((Date.parse(today) - Date.parse(s.lastBillDate)) / DAY);
      if (quiet >= QUIET_DAYS && quiet < GIVE_UP_DAYS) calls.push({ shopId: s.id, reason: 'QUIET', days: quiet });
    }
  }
  const order: CallReason[] = ['NOT_RECEIVED', 'ENDING', 'ENDED', 'NO_BILLS', 'QUIET'];
  calls.sort((a, b) => order.indexOf(a.reason) - order.indexOf(b.reason) || a.days - b.days);

  return {
    numbers: {
      activeShops: real.filter((s) => s.billsThisWeek > 0).length,
      totalShops: real.length,
      newThisWeek: real.filter((s) => s.joinedAt && s.joinedAt >= businessDayRange(weekStart).start).length,
      payingShops: real.filter((s) => s.paid).length,
      collectedThisMonth: payments
        .filter((p) => p.status === 'verified' && !testIds.has(p.store_id) && p.verified_at >= monthStart)
        .reduce((sum, p) => sum + Number(p.amount), 0),
    },
    pending,
    calls,
    shops,
  };
}
