import { ItemChange, WeekDay, WeekFinding, WeekSummary } from '@floq/types';
import { DAY_START_HOUR, businessDate, businessDayRange, businessHour, shiftDate } from '@floq/utils';
import { query, queryOne } from '../db';
import { returningCustomers } from './qrVisitors';

/**
 * The owner's week: sales against the week before, busy hours, and items going
 * up or down. Everything is fixed arithmetic on the bills, and it stays quiet
 * when there is too little to go on.
 */

const DAY_MS = 86400000;
const HOURS_WEEKS = 4;
const round2 = (n: number) => Math.round(n * 100) / 100;
const round1 = (n: number) => Math.round(n * 10) / 10;

/** 0 = Monday ... 6 = Sunday. */
export const weekday = (date: string): number => (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
export const weekStart = (date: string): string => shiftDate(date, -weekday(date));

/** Clock hours in the order a business day runs: 4 am first, 3 am last. */
const DAY_HOURS = Array.from({ length: 24 }, (_, i) => (i + DAY_START_HOUR) % 24);

/** Average bills an hour on Monday to Friday. */
const weekdayHours = (grid: number[][]) => DAY_HOURS.map((h) => grid.slice(0, 5).reduce((n, d) => n + d[h], 0) / 5);

/**
 * The slowest two hours in the middle of a weekday, if they are really slow:
 * under half of the other open hours. Opening and closing hours are always
 * slow, so they don't count.
 */
export function quietHours(grid: number[][]): Extract<WeekFinding, { kind: 'QUIET_HOURS' }> | null {
  const line = weekdayHours(grid);
  const open = line.map((v, i) => (v >= 1 ? i : -1)).filter((i) => i >= 0);
  if (open.length < 6) return null;
  const first = open[0];
  const last = open[open.length - 1];
  let best = -1;
  for (let i = first + 1; i + 1 < last; i++) {
    if (best < 0 || line[i] + line[i + 1] < line[best] + line[best + 1]) best = i;
  }
  if (best < 0) return null;
  const others = line.slice(first, last + 1).filter((_, k) => k + first !== best && k + first !== best + 1);
  const perHour = (line[best] + line[best + 1]) / 2;
  const otherPerHour = others.reduce((n, v) => n + v, 0) / others.length;
  if (otherPerHour < 3 || perHour >= otherPerHour / 2) return null;
  return { kind: 'QUIET_HOURS', from: DAY_HOURS[best], to: (DAY_HOURS[best] + 2) % 24, perHour: round1(perHour), otherPerHour: round1(otherPerHour) };
}

/** The two busiest hours in a row of the week. */
export function busyHours(grid: number[][]): Extract<WeekFinding, { kind: 'BUSY_HOURS' }> | null {
  let best = { sum: 0, day: 0, i: 0 };
  grid.forEach((d, day) => {
    for (let i = 0; i < 23; i++) {
      const sum = d[DAY_HOURS[i]] + d[DAY_HOURS[i + 1]];
      if (sum > best.sum) best = { sum, day, i };
    }
  });
  if (best.sum < 6) return null;
  return { kind: 'BUSY_HOURS', weekday: best.day, from: DAY_HOURS[best.i], to: (DAY_HOURS[best.i] + 2) % 24, perHour: round1(best.sum / 2) };
}

/** Items sold per product or pack between two moments. Typed-in amounts and deleted items are left out. */
async function itemsSold(storeId: string, from: string, before: string) {
  const rows = await query(
    `SELECT oi.product_id, oi.pack_id, oi.sell_unit, MAX(oi.product_name_snapshot) AS name, SUM(oi.quantity) AS quantity
       FROM order_items oi
       JOIN orders o ON oi.order_id = o.id
       JOIN products p ON p.id = oi.product_id
      WHERE o.store_id = $1 AND o.created_at >= $2 AND o.created_at < $3 AND o.status != 'CANCELLED'
      GROUP BY oi.product_id, oi.pack_id, oi.sell_unit`,
    [storeId, from, before]
  );
  return new Map(
    rows.map((r: any) => [
      `${r.product_id}|${r.pack_id || ''}|${r.sell_unit}`,
      { name: r.name as string, quantity: Number(r.quantity), unit: (r.sell_unit === 'GRAM' ? 'GRAM' : 'UNIT') as ItemChange['unit'] },
    ])
  );
}

export async function getWeek(storeId: string, date?: string, now: Date = new Date()): Promise<WeekSummary> {
  const today = businessDate(now);
  // Opened on a Monday, this week is still empty: start with the one that just ended.
  const asked = date && date < today ? date : date ? today : weekday(today) === 0 ? shiftDate(today, -1) : today;
  const start = weekStart(asked);
  const end = shiftDate(start, 6);
  const current = end >= today;
  const startMs = Date.parse(businessDayRange(start).start);
  // This week runs up to now, and is compared with last week up to the same
  // weekday and time, so a Wednesday isn't measured against a whole week.
  const untilMs = current ? now.getTime() + 1 : startMs + 7 * DAY_MS;
  const iso = (ms: number) => new Date(ms).toISOString();

  // Hours use whole days only: today is not over, so its evening would look quiet.
  const hoursEnd = current ? today : shiftDate(end, 1);
  const hoursStart = shiftDate(hoursEnd, -7 * HOURS_WEEKS);
  const readFrom = [shiftDate(start, -21), hoursStart].sort()[0];

  const [orders, closures, firstRow, items, itemsBefore, returning] = await Promise.all([
    query(
      `SELECT created_at, total FROM orders
        WHERE store_id = $1 AND created_at >= $2 AND created_at < $3 AND status != 'CANCELLED'`,
      [storeId, businessDayRange(readFrom).start, iso(untilMs)]
    ),
    query('SELECT business_date, expected_cash, counted_cash FROM day_closures WHERE store_id = $1 AND business_date >= $2 AND business_date <= $3', [storeId, start, end]),
    queryOne("SELECT MIN(created_at) AS first FROM orders WHERE store_id = $1 AND status != 'CANCELLED'", [storeId]),
    itemsSold(storeId, iso(startMs), iso(untilMs)),
    itemsSold(storeId, iso(startMs - 7 * DAY_MS), iso(untilMs - 7 * DAY_MS)),
    returningCustomers(storeId, start, current ? today : end),
  ]);

  const firstDay = firstRow?.first ? businessDate(new Date(firstRow.first)) : null;
  const totals = new Map<string, { revenue: number; orders: number }>();
  const counts = Array.from({ length: 7 }, () => new Array(24).fill(0) as number[]);
  const previous = { revenue: 0, orders: 0 };
  for (const o of orders) {
    const at = new Date(o.created_at);
    const d = businessDate(at);
    const t = totals.get(d) || { revenue: 0, orders: 0 };
    t.orders += 1;
    t.revenue = round2(t.revenue + Number(o.total));
    totals.set(d, t);
    if (at.getTime() >= startMs - 7 * DAY_MS && at.getTime() < untilMs - 7 * DAY_MS && at.getTime() < startMs) {
      previous.orders += 1;
      previous.revenue = round2(previous.revenue + Number(o.total));
    }
    if (d >= hoursStart && d < hoursEnd) counts[weekday(d)][businessHour(at.toISOString())] += 1;
  }

  const cash = new Map(closures.map((c: any) => [c.business_date, c]));
  const num = (v: any) => (v === null || v === undefined ? undefined : Number(v));
  const days: WeekDay[] = Array.from({ length: 7 }, (_, i) => {
    const d = shiftDate(start, i);
    const t = totals.get(d) || { revenue: 0, orders: 0 };
    const c: any = cash.get(d);
    return { businessDate: d, ...t, future: d > today || undefined, expectedCash: num(c?.expected_cash), countedCash: num(c?.counted_cash) };
  });

  // Compare only when the shop was already using floq for all of last week.
  const comparable = Boolean(firstDay && firstDay <= shiftDate(start, -7) && previous.orders > 0);
  const changes: ItemChange[] = [];
  if (comparable) {
    for (const key of new Set([...items.keys(), ...itemsBefore.keys()])) {
      const a = items.get(key);
      const b = itemsBefore.get(key);
      const c: ItemChange = { name: (a || b)!.name, now: a?.quantity || 0, before: b?.quantity || 0, unit: (a || b)!.unit };
      const diff = Math.abs(c.now - c.before);
      // A few more or less is noise.
      if (diff >= (c.unit === 'GRAM' ? 1000 : 3) && diff >= Math.max(c.now, c.before) * 0.1) changes.push(c);
    }
  }
  // Loose goods weigh in as kilos next to pieces.
  const size = (c: ItemChange) => Math.abs(c.now - c.before) / (c.unit === 'GRAM' ? 1000 : 1);
  const bySize = (a: ItemChange, b: ItemChange) => size(b) - size(a);
  const up = changes.filter((c) => c.now > c.before).sort(bySize).slice(0, 3);
  const down = changes.filter((c) => c.now < c.before).sort(bySize).slice(0, 3);

  // Days the shop sold nothing (closed, or not on floq yet) don't pull the average down.
  const openDays = new Array(7).fill(0) as number[];
  for (const d of totals.keys()) if (d >= hoursStart && d < hoursEnd) openDays[weekday(d)] += 1;
  const enoughHours = Boolean(firstDay && firstDay <= shiftDate(hoursEnd, -14)) && openDays.reduce((n, v) => n + v, 0) >= 8;
  const hours = enoughHours ? counts.map((row, i) => row.map((v) => (openDays[i] ? round1(v / openDays[i]) : 0))) : null;

  const findings: WeekFinding[] = [];
  if (hours) {
    const f = quietHours(hours) || busyHours(hours);
    if (f) findings.push(f);
  }
  // Early in the week a drop is only a slow morning: wait for three days of sales.
  const daysSoFar = days.filter((d) => !d.future && d.orders > 0).length;
  const drop = down.find((c) => c.before >= (c.unit === 'GRAM' ? 3000 : 10) && c.now <= c.before * 0.6);
  if (drop && daysSoFar >= 3) findings.push({ kind: 'ITEM_DOWN', ...drop });
  const best = days.reduce((a, b) => (b.revenue > a.revenue ? b : a));
  const earlier = Array.from({ length: 21 }, (_, i) => totals.get(shiftDate(start, -1 - i))?.revenue || 0);
  if (firstDay && firstDay <= shiftDate(start, -21) && best.revenue > Math.max(...earlier)) {
    findings.push({ kind: 'BEST_DAY', businessDate: best.businessDate, revenue: best.revenue });
  }

  return {
    start, end, current,
    hasEarlier: Boolean(firstDay && firstDay < start),
    revenue: round2(days.reduce((n, d) => n + d.revenue, 0)),
    orders: days.reduce((n, d) => n + d.orders, 0),
    days,
    previous: comparable ? previous : null,
    up, down, findings, hours, returning,
  };
}
