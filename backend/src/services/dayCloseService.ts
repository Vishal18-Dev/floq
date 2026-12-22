import crypto from 'crypto';
import { CashOut, DayStatus, OpenToken } from '@floq/types';
import { DAY_START_HOUR, businessDate, businessDayRange, shiftDate } from '@floq/utils';
import { query, queryOne, execute } from '../db';
import { HttpError } from '../api/middleware/errorHandler';
import { analyticsService } from './analyticsService';
import { auditLogger } from './auditLogger';
import { orderEngine } from './orderEngine';
import { realtimeService } from './realtimeService';
import { qrPausedNow } from './qrOrdering';

/**
 * The end of the shop's day.
 *
 * A day needs nobody to close it: it ends at 4 am, and past days are read from
 * the orders. "Close the day" is the owner's wrap-up on top: clear the open
 * tokens, count the cash box, and pause QR orders until morning.
 */

const OPEN = "('NEW','ACCEPTED','PREPARING','READY')";
const num = (v: any): number | undefined => (v === null || v === undefined ? undefined : Number(v));
const round2 = (n: number) => Math.round(n * 100) / 100;

/** When the shop next opens: its opening time on the next business day, never before the day itself starts. */
export function nextOpening(today: string, openingTime?: string | null): string {
  const next = shiftDate(today, 1);
  const m = /^(\d{1,2}):(\d{2})/.exec(openingTime || '');
  const minutes = m ? Number(m[1]) * 60 + Number(m[2]) : 0;
  const start = Date.parse(businessDayRange(next).start);
  return new Date(start + Math.max(0, minutes - DAY_START_HOUR * 60) * 60000).toISOString();
}

async function cashBox(storeId: string, date: string, cashSales: number, openingIn?: number) {
  const closure = await queryOne('SELECT opening_cash FROM day_closures WHERE store_id = $1 AND business_date = $2', [storeId, date]);
  let opening = openingIn ?? num(closure?.opening_cash);
  if (opening === undefined) {
    // What the owner left in the box at the last count.
    const last = await queryOne(
      'SELECT kept_for_tomorrow FROM day_closures WHERE store_id = $1 AND business_date < $2 ORDER BY business_date DESC LIMIT 1',
      [storeId, date]
    );
    opening = num(last?.kept_for_tomorrow) ?? 0;
  }
  // Dues paid back in cash. Older app versions don't say how; those count as
  // cash, as the bills screen has always assumed.
  const dues = await queryOne(
    `SELECT COALESCE(SUM(-amount), 0) AS n FROM dues_entries
      WHERE store_id = $1 AND business_date = $2 AND kind = 'PAYMENT' AND (method IS NULL OR method = 'CASH')`,
    [storeId, date]
  );
  const rows = await query('SELECT * FROM cash_outs WHERE store_id = $1 AND business_date = $2 ORDER BY created_at ASC', [storeId, date]);
  const cashOuts: CashOut[] = rows.map((r: any) => ({ id: r.id, amount: Number(r.amount), reason: r.reason || undefined, createdAt: r.created_at }));
  const takenOut = round2(cashOuts.reduce((n, c) => n + c.amount, 0));
  const duesCash = Number(dues?.n || 0);
  return {
    cash: { opening, sales: cashSales, dues: duesCash, takenOut, expected: round2(opening + cashSales + duesCash - takenOut) },
    cashOuts,
  };
}

async function openTokens(storeId: string, today: string): Promise<OpenToken[]> {
  const rows = await query(
    `SELECT id, ticket_number, status, total, business_date FROM orders
      WHERE store_id = $1 AND business_date <= $2 AND status IN ${OPEN} ORDER BY created_at ASC`,
    [storeId, today]
  );
  if (!rows.length) return [];
  const items = await query('SELECT order_id, product_name_snapshot, quantity FROM order_items WHERE order_id = ANY($1::varchar[])', [rows.map((r: any) => r.id)]);
  return rows.map((r: any) => ({
    id: r.id,
    ticketNumber: r.ticket_number,
    status: r.status,
    total: Number(r.total),
    items: items.filter((i: any) => i.order_id === r.id).map((i: any) => `${Number(i.quantity)} ${i.product_name_snapshot}`).join(', '),
    carried: r.business_date < today,
  }));
}

export async function getDayStatus(storeId: string): Promise<DayStatus> {
  const today = businessDate();
  const [totals, closure, tokens, store, settings, lastWeek] = await Promise.all([
    dayTotals(storeId, today, today),
    queryOne('SELECT * FROM day_closures WHERE store_id = $1 AND business_date = $2', [storeId, today]),
    openTokens(storeId, today),
    queryOne('SELECT opening_time FROM stores WHERE id = $1', [storeId]),
    queryOne('SELECT * FROM store_settings WHERE store_id = $1', [storeId]),
    dayTotals(storeId, shiftDate(today, -7), shiftDate(today, -7)),
  ]);
  const now = totals.get(today);
  const box = await cashBox(storeId, today, now?.cashRevenue || 0);
  const closed = Boolean(closure && !closure.reopened_at);
  const before = lastWeek.get(shiftDate(today, -7));
  const pausedNow = qrPausedNow(settings);
  return {
    businessDate: today,
    carriedOverTokens: tokens.filter((t) => t.carried).length,
    closed,
    closure: closed
      ? {
          closedAt: closure.closed_at,
          expectedCash: num(closure.expected_cash),
          countedCash: num(closure.counted_cash),
          keptForTomorrow: num(closure.kept_for_tomorrow),
          ordersSince: Math.max(0, (now?.orders || 0) - Number(closure.total_orders)),
          revenueSince: Math.max(0, round2((now?.revenue || 0) - Number(closure.total_revenue))),
        }
      : null,
    ...box,
    openTokens: tokens,
    lastWeek: before && before.orders > 0 ? { businessDate: before.businessDate, revenue: before.revenue, orders: before.orders } : null,
    qr: {
      enabled: Boolean(settings?.qr_enabled),
      paused: pausedNow,
      pausedUntil: pausedNow && !settings?.qr_paused ? settings?.qr_paused_until : undefined,
      resumesAt: nextOpening(today, store?.opening_time),
    },
  };
}

export interface CloseDayInput {
  openingCash?: number;
  countedCash?: number;
  keptForTomorrow?: number;
  pauseQr?: boolean;
}

/** Close today (again, if it was reopened or more was sold). Fields left out keep what was saved before. */
export async function closeDay(storeId: string, input: CloseDayInput, actorId?: string) {
  const today = businessDate();
  const summary = await analyticsService.getDailySummary(storeId, today);
  const { cash } = await cashBox(storeId, today, summary.cashRevenue, input.openingCash);
  const carried = await queryOne(`SELECT COUNT(*) AS n FROM orders WHERE store_id = $1 AND business_date <= $2 AND status IN ${OPEN}`, [storeId, today]);
  const counted = input.countedCash !== undefined;
  const values = [
    new Date().toISOString(), summary.revenue, summary.orders, summary.cashRevenue, summary.upiRevenue, Number(carried?.n || 0),
    input.openingCash ?? null, counted ? cash.expected : null, input.countedCash ?? null, input.keptForTomorrow ?? null,
  ];
  // Upsert: two phones closing at once must not fail on the one-per-day rule.
  await query(
    `INSERT INTO day_closures (closed_at, total_revenue, total_orders, cash_revenue, upi_revenue, carried_over_tokens,
        opening_cash, expected_cash, counted_cash, kept_for_tomorrow, reopened_at, id, store_id, business_date)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NULL,$11,$12,$13)
     ON CONFLICT (store_id, business_date) DO UPDATE SET
       closed_at = EXCLUDED.closed_at, total_revenue = EXCLUDED.total_revenue, total_orders = EXCLUDED.total_orders,
       cash_revenue = EXCLUDED.cash_revenue, upi_revenue = EXCLUDED.upi_revenue, carried_over_tokens = EXCLUDED.carried_over_tokens,
       opening_cash = COALESCE(EXCLUDED.opening_cash, day_closures.opening_cash),
       expected_cash = COALESCE(EXCLUDED.expected_cash, day_closures.expected_cash),
       counted_cash = COALESCE(EXCLUDED.counted_cash, day_closures.counted_cash),
       kept_for_tomorrow = COALESCE(EXCLUDED.kept_for_tomorrow, day_closures.kept_for_tomorrow),
       reopened_at = NULL`,
    [...values, crypto.randomUUID(), storeId, today]
  );
  if (input.pauseQr) {
    const store = await queryOne('SELECT opening_time FROM stores WHERE id = $1', [storeId]);
    await execute('UPDATE store_settings SET qr_paused_until = $1 WHERE store_id = $2', [nextOpening(today, store?.opening_time), storeId]);
  }
  await auditLogger.log({
    actorId: actorId || 'STAFF', actorRole: 'STAFF', storeId, action: 'DAY_CLOSED', entityType: 'DAY', entityId: today, amount: summary.revenue,
    details: { expectedCash: counted ? cash.expected : undefined, countedCash: input.countedCash },
  });
  return { success: true, summary, status: await getDayStatus(storeId) };
}

/** Open the day again. The count stays saved, to start from when closing later. */
export async function reopenDay(storeId: string, actorId?: string): Promise<DayStatus> {
  const today = businessDate();
  await execute('UPDATE day_closures SET reopened_at = $1 WHERE store_id = $2 AND business_date = $3', [new Date().toISOString(), storeId, today]);
  await execute('UPDATE store_settings SET qr_paused_until = NULL WHERE store_id = $1', [storeId]);
  await auditLogger.log({ actorId: actorId || 'STAFF', actorRole: 'STAFF', storeId, action: 'DAY_REOPENED', entityType: 'DAY', entityId: today });
  return getDayStatus(storeId);
}

/** Hand over everything still in the queue. Unpaid QR orders are left alone: they lapse by themselves. */
export async function finishOpenTokens(storeId: string, actorId?: string): Promise<DayStatus> {
  const today = businessDate();
  const rows = await query(
    `SELECT id, status FROM orders WHERE store_id = $1 AND business_date <= $2 AND status IN ('ACCEPTED','PREPARING','READY')`,
    [storeId, today]
  );
  const now = new Date().toISOString();
  for (const r of rows) {
    // Straight to done: the food left long ago, nobody tapped it through.
    const done = await execute(
      "UPDATE orders SET status = 'COMPLETED', completed_at = $1 WHERE id = $2 AND store_id = $3 AND status IN ('ACCEPTED','PREPARING','READY')",
      [now, r.id, storeId]
    );
    if (!done) continue;
    await execute('UPDATE queue_tickets SET completed_at = $1 WHERE order_id = $2', [now, r.id]);
    realtimeService.emit(storeId, { type: 'ORDER_UPDATED', order: (await orderEngine.getOrderById(r.id))!, previousStatus: r.status });
  }
  if (rows.length) {
    await auditLogger.log({
      actorId: actorId || 'STAFF', actorRole: 'STAFF', storeId, action: 'OPEN_TOKENS_FINISHED', entityType: 'DAY', entityId: today,
      details: { count: rows.length },
    });
  }
  return getDayStatus(storeId);
}

export async function addCashOut(storeId: string, amount: number, reason?: string, actorId?: string): Promise<DayStatus> {
  await query('INSERT INTO cash_outs (id, store_id, business_date, amount, reason, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)', [
    crypto.randomUUID(), storeId, businessDate(), amount, reason?.trim() || null, actorId || null, new Date().toISOString(),
  ]);
  return getDayStatus(storeId);
}

/** Take back a wrong entry. Only today's: a past day's count already used it. */
export async function removeCashOut(storeId: string, id: string): Promise<DayStatus> {
  const n = await execute('DELETE FROM cash_outs WHERE id = $1 AND store_id = $2 AND business_date = $3', [id, storeId, businessDate()]);
  if (!n) throw new HttpError(404, 'CASH_OUT_NOT_FOUND', 'That entry is no longer there.');
  return getDayStatus(storeId);
}

interface DayTotals { businessDate: string; revenue: number; orders: number; cashRevenue: number; upiRevenue: number; creditRevenue: number }

/** Sales per business day, straight from the orders. */
async function dayTotals(storeId: string, from: string, to: string): Promise<Map<string, DayTotals>> {
  const start = businessDayRange(from).start;
  const end = businessDayRange(to).end;
  const [orders, payments] = await Promise.all([
    query(
      `SELECT created_at, total, pay_method FROM orders
        WHERE store_id = $1 AND created_at >= $2 AND created_at <= $3 AND status != 'CANCELLED'`,
      [storeId, start, end]
    ),
    query(
      `SELECT p.created_at, p.method, p.amount FROM payments p JOIN orders o ON p.order_id = o.id
        WHERE o.store_id = $1 AND p.created_at >= $2 AND p.created_at <= $3 AND p.status = 'SUCCESS' AND o.status != 'CANCELLED'`,
      [storeId, start, end]
    ),
  ]);
  // Grouped here by the same clock as the live totals, so a past day always
  // shows the figure the Day screen showed.
  const days = new Map<string, DayTotals>();
  const day = (at: any) => {
    const d = businessDate(new Date(at));
    if (!days.has(d)) days.set(d, { businessDate: d, revenue: 0, orders: 0, cashRevenue: 0, upiRevenue: 0, creditRevenue: 0 });
    return days.get(d)!;
  };
  for (const o of orders) {
    const d = day(o.created_at);
    d.orders += 1;
    d.revenue = round2(d.revenue + Number(o.total));
    if (o.pay_method === 'CREDIT') d.creditRevenue = round2(d.creditRevenue + Number(o.total));
  }
  for (const p of payments) {
    const d = day(p.created_at);
    if (p.method === 'CASH') d.cashRevenue = round2(d.cashRevenue + Number(p.amount));
    else if (p.method === 'UPI') d.upiRevenue = round2(d.upiRevenue + Number(p.amount));
  }
  return days;
}

/** The last 60 days with sales or a cash count, newest first. Today joins once it is closed. */
export async function getHistory(storeId: string) {
  const today = businessDate();
  const from = shiftDate(today, -60);
  const totals = await dayTotals(storeId, from, today);
  const closures = await query('SELECT * FROM day_closures WHERE store_id = $1 AND business_date >= $2', [storeId, from]);
  const byDate = new Map(closures.map((c: any) => [c.business_date, c]));
  const dates = [...new Set([...totals.keys(), ...byDate.keys()])].filter((d) => {
    if (d !== today) return true;
    const c: any = byDate.get(d);
    return c && !c.reopened_at;
  });
  return dates.sort().reverse().map((d) => {
    const c: any = byDate.get(d);
    const t = totals.get(d) || { businessDate: d, revenue: 0, orders: 0, cashRevenue: 0, upiRevenue: 0, creditRevenue: 0 };
    return { ...t, closedAt: c?.closed_at, expectedCash: num(c?.expected_cash), countedCash: num(c?.counted_cash) };
  });
}
