import { MonthSummary, SlowItem, TopProductMetric } from '@floq/types';
import { businessDate, businessDayRange, shiftDate } from '@floq/utils';
import { query, queryOne } from '../db';
import { costOf, getProfit, knownCost } from './profitService';

/**
 * The owner's month: sales against the month before, and for shops with stock,
 * profit, dues and goods that don't move. Months follow business days, so they
 * start at 4 am on the 1st.
 */

const DAY_MS = 86400000;
const SLOW_DAYS = 30;
const round2 = (n: number) => Math.round(n * 100) / 100;

/** '2026-12', -1 -> '2026-11'. */
export function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
}

/** Items with stock that nobody bought for 30 days, most money first. */
async function slowStock(storeId: string, now: Date): Promise<MonthSummary['slow']> {
  const since = new Date(now.getTime() - SLOW_DAYS * DAY_MS).toISOString();
  const [sold, packs, loose] = await Promise.all([
    query(
      `SELECT DISTINCT oi.product_id, oi.pack_id FROM order_items oi JOIN orders o ON oi.order_id = o.id
        WHERE o.store_id = $1 AND o.created_at >= $2 AND o.status != 'CANCELLED'`,
      [storeId, since]
    ),
    query(
      `SELECT k.id, k.size, k.stock, k.cost_price, p.name FROM product_packs k JOIN products p ON p.id = k.product_id
        WHERE k.store_id = $1 AND k.stock > 0 AND p.created_at < $2`,
      [storeId, since]
    ),
    query('SELECT id, name, stock_grams, cost_per_kg FROM products WHERE store_id = $1 AND is_loose = true AND stock_grams > 0 AND created_at < $2', [storeId, since]),
  ]);
  const moved = new Set(sold.map((r: any) => r.pack_id || r.product_id));
  const item = (id: string, name: string, stock: number, cost: number | null, isLoose: boolean): SlowItem => ({
    id, name, stock, loose: isLoose, value: cost === null ? null : round2(costOf(stock, cost, isLoose)),
  });
  const items = [
    ...packs.filter((k: any) => !moved.has(k.id)).map((k: any) => item(k.id, `${k.name} ${k.size}`, Number(k.stock), knownCost(k.cost_price), false)),
    ...loose.filter((p: any) => !moved.has(p.id)).map((p: any) => item(p.id, p.name, Number(p.stock_grams), knownCost(p.cost_per_kg), true)),
  ].sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
  return { count: items.length, value: round2(items.reduce((n, i) => n + (i.value ?? 0), 0)), items: items.slice(0, 5) };
}

export async function getMonth(storeId: string, asked?: string, now: Date = new Date()): Promise<MonthSummary> {
  const today = businessDate(now);
  const thisMonth = today.slice(0, 7);
  // Opened on the 1st, this month is still empty: start with the one that just ended.
  const month = asked ? (asked < thisMonth ? asked : thisMonth) : today.endsWith('-01') ? shiftMonth(thisMonth, -1) : thisMonth;
  const current = month === thisMonth;
  const start = `${month}-01`;
  const end = shiftDate(`${shiftMonth(month, 1)}-01`, -1);
  const prevStart = `${shiftMonth(month, -1)}-01`;
  const at = (date: string) => Date.parse(businessDayRange(date).start);
  const iso = (ms: number) => new Date(ms).toISOString();
  const startMs = at(start);
  const untilMs = current ? now.getTime() + 1 : at(shiftDate(end, 1));
  // This month up to now is measured against the same days of last month, up to the same time.
  const prevUntilMs = current ? Math.min(at(prevStart) + (untilMs - startMs), startMs) : startMs;

  const [store, orders, firstRow] = await Promise.all([
    queryOne('SELECT mode FROM stores WHERE id = $1', [storeId]),
    query(
      `SELECT created_at, total FROM orders WHERE store_id = $1 AND created_at >= $2 AND created_at < $3 AND status != 'CANCELLED'`,
      [storeId, iso(at(prevStart)), iso(untilMs)]
    ),
    queryOne("SELECT MIN(created_at) AS first FROM orders WHERE store_id = $1 AND status != 'CANCELLED'", [storeId]),
  ]);
  const retail = store?.mode === 'RETAIL';
  const firstDay = firstRow?.first ? businessDate(new Date(firstRow.first)) : null;

  const totals = new Map<string, number>();
  const previous = { revenue: 0, orders: 0, end: businessDate(new Date(prevUntilMs - 1)) };
  let revenue = 0;
  let count = 0;
  for (const o of orders) {
    const ms = Date.parse(o.created_at);
    const total = Number(o.total);
    if (ms >= startMs) {
      const d = businessDate(new Date(ms));
      totals.set(d, round2((totals.get(d) || 0) + total));
      revenue += total;
      count += 1;
    } else if (ms < prevUntilMs) {
      previous.revenue = round2(previous.revenue + total);
      previous.orders += 1;
    }
  }
  const days = [];
  for (let d = start; d <= end; d = shiftDate(d, 1)) days.push({ businessDate: d, revenue: totals.get(d) || 0 });

  const topRows = await query(
    `SELECT oi.product_id, oi.pack_id, MAX(oi.product_name_snapshot) AS name, SUM(oi.quantity) AS quantity, SUM(oi.subtotal) AS revenue
       FROM order_items oi
       JOIN orders o ON oi.order_id = o.id
       JOIN products p ON p.id = oi.product_id
      WHERE o.store_id = $1 AND o.created_at >= $2 AND o.created_at < $3 AND o.status != 'CANCELLED'
      GROUP BY oi.product_id, oi.pack_id`,
    [storeId, iso(startMs), iso(untilMs)]
  );
  const top: TopProductMetric[] = topRows
    .map((r: any) => ({ productId: r.pack_id || r.product_id, name: r.name, quantity: Number(r.quantity), revenue: Number(r.revenue) }))
    .sort((a: TopProductMetric, b: TopProductMetric) => b.revenue - a.revenue)
    .slice(0, 5);

  const summary: MonthSummary = {
    month, start, end, current,
    hasEarlier: Boolean(firstDay && firstDay < start),
    revenue: round2(revenue),
    orders: count,
    days,
    // Only when the shop was already using floq for all of the month before.
    previous: firstDay && firstDay <= prevStart && previous.orders > 0 ? previous : null,
    top,
  };
  if (!retail) return summary;

  const [profit, dues, owed, slow] = await Promise.all([
    getProfit(storeId, iso(startMs), iso(untilMs)),
    query('SELECT kind, SUM(amount) AS amount FROM dues_entries WHERE store_id = $1 AND business_date >= $2 AND business_date <= $3 GROUP BY kind', [storeId, start, end]),
    queryOne('SELECT COALESCE(SUM(owes), 0) AS owes FROM credit_customers WHERE store_id = $1', [storeId]),
    // Stock is counted now, so it says nothing about an older month.
    current && firstDay && firstDay <= shiftDate(today, -SLOW_DAYS) ? slowStock(storeId, now) : undefined,
  ]);
  const sum = (kind: string) => Math.abs(Number(dues.find((d: any) => d.kind === kind)?.amount || 0));
  return {
    ...summary,
    profit,
    dues: { given: round2(sum('CHARGE')), collected: round2(sum('PAYMENT')), owedNow: Number(owed?.owes || 0) },
    slow,
  };
}
