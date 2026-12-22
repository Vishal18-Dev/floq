import { businessDate, businessDayRange, shiftDate } from '@floq/utils';
import { query } from '../db';
import { SHOP_DAYS_SQL } from './accountService';

const DAY = 86400000;
const MONTHS_SHOWN = 12;
const COHORT_MONTHS = 6;
const PERIOD_DAYS: Record<string, number> = { monthly: 30, annual: 365 };

interface Paid { at: number; from: number; to: number; amount: number; perMonth: number }
interface ShopHistory {
  joinedAt: number;
  deleted: boolean; // only shops that made a bill or paid are remembered
  trialEndsAt: number | null;
  freePass: boolean; // set active by us without paying (beta shops)
  paid: Paid[];
  days: Map<string, { bills: number; sales: number }>;
}

const toPaid = (p: any): Paid => {
  const to = Date.parse(p.period_end || p.verified_at);
  const amount = Number(p.amount);
  return { at: Date.parse(p.verified_at), from: to - (PERIOD_DAYS[p.plan] || 30) * DAY, to, amount, perMonth: p.plan === 'annual' ? amount / 12 : amount };
};
const toDays = (rows: any[]) => new Map(rows.map((d) => [d.business_date as string, { bills: Number(d.bills), sales: Number(d.sales) }]));
const nextMonth = (month: string) => shiftDate(`${month}-28`, 5).slice(0, 7);
const monthStart = (month: string) => Date.parse(businessDayRange(`${month}-01`).start);
const monthOf = (ms: number) => businessDate(new Date(ms)).slice(0, 7);
const round = (n: number) => Math.round(n * 100) / 100;
const share = (part: number, of: number) => ({ part, of });

/** Every shop floq has had, deleted ones included, test shops left out. */
async function loadShops(): Promise<{ shops: ShopHistory[]; testShops: number }> {
  const [stores, subs, payments, days, gone] = await Promise.all([
    query('SELECT id, created_at, is_test FROM stores'),
    query('SELECT store_id, status, trial_ends_at FROM subscriptions'),
    query("SELECT store_id, plan, amount, verified_at, period_end FROM subscription_payments WHERE status = 'verified'"),
    // ponytail: reads every shop-day on each open; store monthly totals once this gets slow.
    query(SHOP_DAYS_SQL('1 = 1')),
    query('SELECT * FROM deleted_shops'),
  ]);
  const group = (rows: any[]) => {
    const m = new Map<string, any[]>();
    for (const r of rows) m.set(r.store_id, [...(m.get(r.store_id) || []), r]);
    return m;
  };
  const subOf = new Map(subs.map((s) => [s.store_id, s]));
  const paidOf = group(payments);
  const daysOf = new Map<string, any[]>();
  for (const d of days) (daysOf.get(d.store_id) || daysOf.set(d.store_id, []).get(d.store_id)!).push(d);

  const live = stores.filter((s) => !s.is_test).map((s): ShopHistory => {
    const sub = subOf.get(s.id);
    const paid = (paidOf.get(s.id) || []).map(toPaid);
    return {
      joinedAt: Date.parse(s.created_at),
      deleted: false,
      trialEndsAt: sub?.trial_ends_at ? Date.parse(sub.trial_ends_at) : null,
      freePass: sub?.status === 'active' && !paid.length,
      paid,
      days: toDays(daysOf.get(s.id) || []),
    };
  });
  const left = gone.map((g): ShopHistory => ({
    joinedAt: Date.parse(g.joined_at),
    deleted: true,
    trialEndsAt: g.trial_ends_at ? Date.parse(g.trial_ends_at) : null,
    freePass: false,
    paid: JSON.parse(g.payments_json).map(toPaid),
    days: toDays(JSON.parse(g.days_json)),
  }));
  return { shops: [...live, ...left], testShops: stores.length - live.length };
}

/** floq's own revenue and usage, in the terms investors ask for. All sales figures are totals across shops. */
export async function getMetrics() {
  const now = Date.now();
  const today = businessDate();
  const { shops, testShops } = await loadShops();

  // Money per month from shops inside a paid period at that moment; a yearly plan counts as a twelfth.
  const payingAt = (t: number) => shops.filter((s) => s.paid.some((p) => p.from <= t && t < p.to));
  const mrrAt = (t: number) =>
    shops.reduce((sum, s) => sum + (s.paid.find((p) => p.from <= t && t < p.to)?.perMonth || 0), 0);
  const billedBetween = (s: ShopHistory, from: string, to: string) => [...s.days.keys()].some((d) => d >= from && d <= to);
  const totals = (from: string, to: string) => {
    let bills = 0;
    let sales = 0;
    for (const s of shops) for (const [d, v] of s.days) if (d >= from && d <= to) { bills += v.bills; sales += v.sales; }
    return { bills, sales: round(sales) };
  };

  const thisMonth = today.slice(0, 7);
  const months: any[] = [];
  let month = shops.length ? monthOf(Math.min(...shops.map((s) => s.joinedAt))) : thisMonth;
  for (; month <= thisMonth; month = nextMonth(month)) {
    const start = monthStart(month);
    const end = Math.min(monthStart(nextMonth(month)), now);
    const stillPaying = new Set(payingAt(end));
    months.push({
      month,
      newShops: shops.filter((s) => s.joinedAt >= start && s.joinedAt < end).length,
      activeShops: shops.filter((s) => billedBetween(s, `${month}-01`, `${month}-31`)).length,
      payingShops: stillPaying.size,
      stoppedPaying: shops.filter((s) => !stillPaying.has(s) && s.paid.some((p) => p.from < end && p.to > start)).length,
      mrr: round(mrrAt(end)),
      collected: round(shops.reduce((sum, s) => sum + s.paid.reduce((x, p) => x + (p.at >= start && p.at < end ? p.amount : 0), 0), 0)),
      ...totals(`${month}-01`, `${month}-31`),
    });
  }

  const cohorts = months.map(({ month: joined }) => {
    const members = shops.filter((s) => monthOf(s.joinedAt) === joined);
    const active: number[] = [];
    for (let m = joined, i = 0; m <= thisMonth && i < COHORT_MONTHS; m = nextMonth(m), i++) {
      active.push(members.filter((s) => billedBetween(s, `${m}-01`, `${m}-31`)).length);
    }
    return { month: joined, shops: members.length, active };
  }).filter((c) => c.shops > 0);

  const week = [shiftDate(today, -6), today] as const;
  const days30 = [shiftDate(today, -29), today] as const;
  const weekTotals = totals(...week);
  const monthTotals = totals(...days30);
  const mrr = round(mrrAt(now));
  const paying = payingAt(now).length;
  // Only shops that have had their chance to pay: the trial is over, or they paid, or they left.
  const decided = shops.filter((s) => !s.freePass && (s.paid.length || s.deleted || (s.trialEndsAt !== null && s.trialEndsAt <= now)));
  const older = shops.filter((s) => s.joinedAt <= now - 30 * DAY);

  return {
    asOf: new Date(now).toISOString(),
    testShops,
    revenue: {
      mrr,
      arr: round(mrr * 12),
      payingShops: paying,
      perPayingShop: paying ? round(mrr / paying) : null,
      collectedTotal: round(shops.reduce((sum, s) => sum + s.paid.reduce((x, p) => x + p.amount, 0), 0)),
      trialToPaid: share(decided.filter((s) => s.paid.length).length, decided.length),
    },
    usage: {
      shops: shops.filter((s) => !s.deleted).length,
      deletedShops: shops.filter((s) => s.deleted).length,
      activeWeek: shops.filter((s) => billedBetween(s, ...week)).length,
      activeMonth: shops.filter((s) => billedBetween(s, ...days30)).length,
      billsPerDay: round(weekTotals.bills / 7),
      sales30: monthTotals.sales,
      averageBill: monthTotals.bills ? round(monthTotals.sales / monthTotals.bills) : null,
      stillBilling30: share(older.filter((s) => billedBetween(s, ...week)).length, older.length),
    },
    months: months.slice(-MONTHS_SHOWN),
    cohorts: cohorts.slice(-MONTHS_SHOWN),
  };
}
