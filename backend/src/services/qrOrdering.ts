import { query, queryOne } from '../db';
import { businessDate as istBusinessDate } from '@floq/utils';
import { Order } from '@floq/types';
import { orderEngine } from './orderEngine';
import crypto from 'crypto';
import { subscriptionService } from './subscriptionService';
import { auditLogger } from './auditLogger';
import { realtimeService } from './realtimeService';
import { HttpError } from '../api/middleware/errorHandler';
import { kitchenWaitMinutes } from './kitchenLine';
import { forgetOldQrDevices } from './qrVisitors';

/**
 * QR ordering: a customer scans the shop's QR, orders from /o/<slug>, and pays
 * by UPI on their own phone or at the counter.
 *
 * The rule that keeps the kitchen honest: a QR order waits outside the queue
 * (status NEW) until its money is seen, either matched from the owner's UPI
 * "money received" alert or confirmed by the owner, or until the owner accepts
 * a pay-at-counter order. Unpaid orders lapse after qr_expiry_minutes.
 */

export type QrState = 'OPEN' | 'PAUSED' | 'FULL' | 'OFF';

export interface QrSettings {
  enabled: boolean;
  paused: boolean;
  payAtCounter: boolean;
  maxOpenOrders: number;
  expiryMinutes: number;
  tickerLine?: string;
  typicalPrepMinutes: number;
  upiId?: string;
  upiName?: string;
}

const KITCHEN = "('ACCEPTED','PREPARING')";

/** Paused by hand, or since the day was closed and until the shop opens again. */
export function qrPausedNow(s: any): boolean {
  return Boolean(s?.qr_paused) || Boolean(s?.qr_paused_until && s.qr_paused_until > new Date().toISOString());
}

export async function getQrSettings(storeId: string): Promise<QrSettings> {
  const s = await queryOne('SELECT * FROM store_settings WHERE store_id = $1', [storeId]);
  return {
    enabled: Boolean(s?.qr_enabled),
    paused: qrPausedNow(s),
    payAtCounter: s?.qr_pay_at_counter === undefined || s?.qr_pay_at_counter === null ? true : Boolean(s.qr_pay_at_counter),
    maxOpenOrders: Number(s?.qr_max_open_orders) || 15,
    expiryMinutes: Number(s?.qr_expiry_minutes) || 10,
    tickerLine: s?.qr_ticker_line || undefined,
    typicalPrepMinutes: Number(s?.typical_prep_time_minutes) || 6,
    upiId: s?.upi_id || undefined,
    upiName: s?.upi_name || undefined,
  };
}

async function count(sql: string, params: any[]): Promise<number> {
  const row = await queryOne(sql, params);
  return Number(row?.n || 0);
}

/** Orders in the kitchen right now (accepted or being made), any source. */
export function kitchenCount(storeId: string): Promise<number> {
  return count(`SELECT COUNT(*) AS n FROM orders WHERE store_id = $1 AND business_date = $2 AND status IN ${KITCHEN}`, [
    storeId,
    istBusinessDate(new Date()),
  ]);
}

/** A rough, honest wait: the usual prep time plus a minute per order in the kitchen. */
export function waitMinutes(typicalPrep: number, inKitchen: number): number {
  return Math.min(45, typicalPrep + inKitchen);
}

/** The wait to show customers: from the kitchen line when the autopilot runs it, else the rough rule. */
export async function storeWait(storeId: string, s: QrSettings): Promise<number> {
  const line = await kitchenWaitMinutes(storeId);
  return line ?? waitMinutes(s.typicalPrepMinutes, await kitchenCount(storeId));
}

export async function qrState(store: { id: string; mode?: string }, s: QrSettings): Promise<{ state: QrState; waitMinutes: number }> {
  const wait = await storeWait(store.id, s);
  if (!s.enabled || (store.mode || 'FOOD') !== 'FOOD' || (!s.upiId && !s.payAtCounter)) return { state: 'OFF', waitMinutes: wait };
  if (!(await subscriptionService.canSell(store.id)) || !(await subscriptionService.hasStandard(store.id))) return { state: 'OFF', waitMinutes: wait };
  if (s.paused) return { state: 'PAUSED', waitMinutes: wait };
  const open = await count(
    `SELECT COUNT(*) AS n FROM orders WHERE store_id = $1 AND source = 'CUSTOMER_QR' AND status IN ('NEW','ACCEPTED','PREPARING')`,
    [store.id]
  );
  if (open >= s.maxOpenOrders) return { state: 'FULL', waitMinutes: wait };
  return { state: 'OPEN', waitMinutes: wait };
}

/** Token without its display prefix ("#23" -> "23"), for the UPI note. */
const bareToken = (ticket: string) => String(ticket).replace(/[^A-Za-z0-9]/g, '');

export function upiLink(upiId: string, upiName: string | undefined, amount: number, ticket: string): string {
  return `upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent(upiName || '')}&am=${amount.toFixed(2)}&cu=INR&tn=${encodeURIComponent(`FLOQ-${bareToken(ticket)}`)}`;
}

/** Place a customer's QR order. Prices always come from the menu. */
export async function placeQrOrder(
  store: { id: string; mode?: string },
  input: { items: { productId: string; quantity: number }[]; customerName?: string; payMode: 'UPI' | 'COUNTER' }
): Promise<{ order: Order; upiUri?: string }> {
  const s = await getQrSettings(store.id);
  const { state } = await qrState(store, s);
  if (state !== 'OPEN') throw new HttpError(409, `QR_${state}`, 'This shop is not taking phone orders right now. Please order at the counter.');
  if (input.payMode === 'UPI' && !s.upiId) throw new HttpError(400, 'UPI_NOT_SET', 'This shop takes payment at the counter.');
  if (input.payMode === 'COUNTER' && !s.payAtCounter) throw new HttpError(400, 'COUNTER_OFF', 'Please pay by UPI.');

  // Only items on the shop's menu that are in stock right now.
  const ids = [...new Set(input.items.map((i) => i.productId))];
  // Menus are small (target shops sell under ~30 items): read the whole menu.
  const rows = await query('SELECT id, name, is_available FROM products WHERE store_id = $1', [store.id]);
  const byId = new Map(rows.map((r: any) => [r.id, r]));
  for (const id of ids) {
    const p: any = byId.get(id);
    if (!p) throw new HttpError(400, 'INVALID_ITEMS', 'Only menu items can be ordered.');
    if (!p.is_available) throw new HttpError(409, 'ITEM_SOLD_OUT', `${p.name} just ran out. Please remove it and order again.`);
  }

  const name = (input.customerName || '').replace(/\s+/g, ' ').trim().slice(0, 24) || undefined;
  const order = await orderEngine.createOrder({
    storeId: store.id,
    customerName: name,
    source: 'CUSTOMER_QR',
    status: 'NEW',
    items: input.items.map((i) => ({ productId: i.productId, quantity: i.quantity })),
    qrPayMode: input.payMode,
    qrExpiryMinutes: s.expiryMinutes,
  });

  if (input.payMode === 'UPI' && order.qrExpectedAmount) {
    // A pending UPI payment for the exact amount; confirmed by the alert match
    // or by the owner.
    await addQrPayment(order.id, 'UPI', order.qrExpectedAmount, 'PENDING');
    return { order, upiUri: upiLink(s.upiId!, s.upiName, order.qrExpectedAmount, order.ticketNumber) };
  }
  return { order };
}

/** What the customer's page shows about their order. Nothing about other customers but their token numbers. */
export async function publicOrderView(orderId: string) {
  const order = await orderEngine.getOrderById(orderId);
  if (!order || order.source !== 'CUSTOMER_QR') return null;
  const store = await queryOne('SELECT id, name, name_local, slug FROM stores WHERE id = $1', [order.storeId]);
  const s = await getQrSettings(order.storeId);

  // Tokens ahead: kitchen orders accepted before this one (all of them while
  // this one waits for its payment).
  let ahead: string[] = [];
  if (['NEW', 'ACCEPTED', 'PREPARING'].includes(order.status)) {
    const rows = await query(
      `SELECT ticket_number, accepted_at FROM orders
        WHERE store_id = $1 AND business_date = $2 AND status IN ${KITCHEN} AND id <> $3
        ORDER BY accepted_at ASC`,
      [order.storeId, order.businessDate || istBusinessDate(new Date()), order.id]
    );
    const mine = order.acceptedAt;
    ahead = rows.filter((r: any) => order.status === 'NEW' || !mine || (r.accepted_at && new Date(r.accepted_at).toISOString() < mine)).map((r: any) => String(r.ticket_number));
  }

  const payPending = order.paymentStatus !== 'SUCCESS' && order.status === 'NEW';
  const cancelled = order.status === 'CANCELLED';
  const reasonRow = cancelled ? await queryOne('SELECT cancellation_reason FROM orders WHERE id = $1', [order.id]) : null;

  return {
    order: {
      id: order.id,
      ticketNumber: order.ticketNumber,
      source: order.source,
      status: order.status,
      paymentStatus: order.paymentStatus,
      payMode: order.qrPayMode || 'UPI',
      total: order.total,
      upiAmount: order.qrExpectedAmount,
      upiUri: payPending && order.qrPayMode === 'UPI' && s.upiId && order.qrExpectedAmount ? upiLink(s.upiId, s.upiName, order.qrExpectedAmount, order.ticketNumber) : undefined,
      customerName: order.customerName,
      items: order.items.map((i) => ({ name: i.productNameSnapshot, quantity: i.quantity, subtotal: i.subtotal })),
      createdAt: order.createdAt,
      acceptedAt: order.acceptedAt,
      preparingAt: order.preparingAt,
      readyAt: order.readyAt,
      completedAt: order.completedAt,
      cancelledAt: order.cancelledAt,
      expiresAt: order.expiresAt,
      // Autopilot: when it should be ready, and whether "ready" came from the
      // owner's tap (it is ready) or the timer (it should be ready by now).
      readyEta: ['ACCEPTED', 'PREPARING'].includes(order.status) ? order.readyEta : undefined,
      readyBy: order.status === 'READY' || order.status === 'COMPLETED' ? order.readyBy || 'TAP' : undefined,
      cancelReason: reasonRow?.cancellation_reason === 'QR_EXPIRED' ? 'EXPIRED' : cancelled ? 'SHOP' : undefined,
      ahead: ahead.slice(-6),
      aheadCount: ahead.length,
    },
    store: store ? { name: store.name, nameLocal: store.name_local || undefined, slug: store.slug } : null,
    waitMinutes: await storeWait(order.storeId, s),
  };
}

/** How long after expiring a QR order can still be revived by its payment. */
export const QR_REVIVE_WINDOW_MS = 2 * 3600000;

/**
 * The QR order's money is in: confirm its payment and send it to the kitchen.
 * Used by the owner's "Mark paid" / "Got cash" taps and by the UPI alert match.
 *
 * An order that expired unpaid is revived here: the money did arrive, only
 * late (the customer was slow, or the shop's phone was offline and its alert
 * reached us after the expiry). Orders the shop cancelled stay cancelled.
 */
// QR payments are recorded here, not through paymentEngine: that is the
// gateway seam, and in production (ALLOW_MOCK_PAYMENTS=false, no gateway yet)
// every call to it throws. A QR payment is confirmed by the owner's UPI alert
// or the owner's tap, never by a gateway, so it only needs the ledger rows.
async function addQrPayment(orderId: string, method: 'UPI' | 'CASH', amount: number, status: 'PENDING' | 'SUCCESS', reference?: string | null): Promise<string> {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await query(
    `INSERT INTO payments (id, order_id, method, status, amount, provider_reference, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, orderId, method, status, amount, reference || null, now, now]
  );
  if (status === 'SUCCESS') await query("UPDATE orders SET payment_status = 'SUCCESS' WHERE id = $1", [orderId]);
  return id;
}

async function confirmQrPayment(paymentId: string, orderId: string, reference?: string) {
  const now = new Date().toISOString();
  await query(
    "UPDATE payments SET status = 'SUCCESS', provider_reference = COALESCE($1, provider_reference), updated_at = $2 WHERE id = $3",
    [reference || null, now, paymentId]
  );
  await query("UPDATE orders SET payment_status = 'SUCCESS' WHERE id = $1", [orderId]);
}

export async function markQrPaid(
  orderId: string,
  storeId: string,
  opts: { actorId?: string; method?: 'UPI' | 'CASH'; reference?: string; auto?: boolean } = {}
): Promise<Order> {
  const order = await orderEngine.getOrderById(orderId);
  if (!order || order.storeId !== storeId) throw new HttpError(404, 'ORDER_NOT_FOUND', 'Order not found');
  if (order.source !== 'CUSTOMER_QR') throw new HttpError(400, 'NOT_QR_ORDER', 'Only QR orders are confirmed here');
  const expired = order.status === 'CANCELLED' && order.cancellationReason === 'QR_EXPIRED';
  if (order.status === 'CANCELLED' && !expired) {
    throw new HttpError(409, 'ORDER_CANCELLED', 'This order was cancelled. Make a new bill at the counter.');
  }
  if (expired && order.cancelledAt && Date.now() - new Date(order.cancelledAt).getTime() > QR_REVIVE_WINDOW_MS) {
    throw new HttpError(409, 'ORDER_CANCELLED', 'This order expired over 2 hours ago. Make a new bill at the counter.');
  }

  const method = opts.method || 'UPI';
  if (order.paymentStatus !== 'SUCCESS') {
    const pending = await queryOne("SELECT id, method FROM payments WHERE order_id = $1 AND status = 'PENDING' ORDER BY created_at DESC LIMIT 1", [orderId]);
    if (pending && pending.method === method) {
      await confirmQrPayment(pending.id, orderId, opts.reference);
    } else {
      // Paid another way than first planned (e.g. UPI order paid in cash at
      // the counter), or the first payment lapsed with the order.
      if (pending) await query("UPDATE payments SET status = 'FAILED', updated_at = $1 WHERE id = $2", [new Date().toISOString(), pending.id]);
      const amount = method === 'UPI' && order.qrExpectedAmount ? order.qrExpectedAmount : order.total;
      await addQrPayment(orderId, method, amount, 'SUCCESS', opts.reference);
    }
    await query('UPDATE orders SET pay_method = $1 WHERE id = $2', [method, orderId]);
  }

  if (order.status !== 'NEW' && !expired) return (await orderEngine.getOrderById(orderId))!;

  await auditLogger.log({
    actorId: opts.actorId || 'SYSTEM',
    actorRole: opts.auto ? undefined : 'STAFF',
    storeId,
    action: expired ? 'QR_ORDER_REVIVED_LATE_PAYMENT' : opts.auto ? 'QR_PAYMENT_AUTO_MATCHED' : 'QR_PAYMENT_MARKED',
    entityType: 'ORDER',
    entityId: orderId,
    amount: order.qrExpectedAmount ?? order.total,
    details: { ticketNumber: order.ticketNumber, method, auto: !!opts.auto },
  });

  if (!expired) return orderEngine.updateOrderStatus(orderId, storeId, 'ACCEPTED');

  // CANCELLED -> ACCEPTED is outside the normal state machine on purpose: only
  // an expired, now-paid QR order comes back, straight into the kitchen.
  const now = new Date().toISOString();
  await query(
    "UPDATE orders SET status = 'ACCEPTED', accepted_at = $1, cancelled_at = NULL, cancellation_reason = NULL WHERE id = $2 AND store_id = $3",
    [now, orderId, storeId]
  );
  const revived = (await orderEngine.getOrderById(orderId))!;
  realtimeService.emit(storeId, { type: 'ORDER_UPDATED', order: revived, previousStatus: 'CANCELLED' });
  return revived;
}

/**
 * The owner's phone saw a "money received" alert from their UPI app. Match it
 * to exactly one QR order by amount (unique to the paisa) and, when the alert
 * carries it, the FLOQ-<token> note. A waiting order wins; failing that, one
 * that expired in the last 2 hours (the alert was late or queued offline). An
 * order placed after the alert can't be what it paid for. Each alert counts
 * once (reference). No match or two matches: nothing happens, and the owner
 * confirms by hand.
 */
export async function matchUpiAlert(
  storeId: string,
  alert: { amount: number; note?: string; reference?: string; receivedAt?: string; actorId?: string }
) {
  if (alert.reference) {
    const seen = await queryOne(
      'SELECT p.id FROM payments p JOIN orders o ON o.id = p.order_id WHERE o.store_id = $1 AND p.provider_reference = $2 LIMIT 1',
      [storeId, alert.reference]
    );
    if (seen) return { matched: false as const, duplicate: true, candidates: 0 };
  }

  const now = Date.now();
  let at = alert.receivedAt ? new Date(alert.receivedAt).getTime() : now;
  if (!isFinite(at) || at > now) at = now;
  // Phone and server clocks differ a little: allow 2 minutes.
  const placedBy = new Date(at + 2 * 60000).toISOString();
  const cents = Math.round(alert.amount * 100);
  const token = /FLOQ-?\s*([A-Za-z0-9]+)/i.exec(alert.note || '')?.[1];

  const pick = (rows: any[]) => {
    let hits = rows.filter((r: any) => Math.round(Number(r.qr_expected_amount) * 100) === cents && r.created_at <= placedBy);
    if (token && hits.length > 1) hits = hits.filter((r: any) => bareToken(r.ticket_number).toUpperCase() === token.toUpperCase());
    return hits;
  };

  const waiting = await query(
    `SELECT id, ticket_number, qr_expected_amount, created_at FROM orders
      WHERE store_id = $1 AND source = 'CUSTOMER_QR' AND status = 'NEW' AND payment_status = 'PENDING'
        AND qr_pay_mode = 'UPI' AND qr_expected_amount IS NOT NULL`,
    [storeId]
  );
  let hits = pick(waiting);
  if (hits.length === 0) {
    const lapsed = await query(
      `SELECT id, ticket_number, qr_expected_amount, created_at FROM orders
        WHERE store_id = $1 AND source = 'CUSTOMER_QR' AND status = 'CANCELLED' AND cancellation_reason = 'QR_EXPIRED'
          AND qr_pay_mode = 'UPI' AND qr_expected_amount IS NOT NULL AND cancelled_at >= $2`,
      [storeId, new Date(now - QR_REVIVE_WINDOW_MS).toISOString()]
    );
    hits = pick(lapsed);
  }
  if (hits.length !== 1) return { matched: false as const, candidates: hits.length };
  const order = await markQrPaid(hits[0].id, storeId, { actorId: alert.actorId, method: 'UPI', reference: alert.reference, auto: true });
  return { matched: true as const, order };
}

/** Cancel QR orders that were never paid or accepted in time. */
export async function expireStaleQrOrders(now = new Date()): Promise<number> {
  const rows = await query(
    `SELECT id, store_id FROM orders
      WHERE source = 'CUSTOMER_QR' AND status = 'NEW' AND payment_status <> 'SUCCESS'
        AND expires_at IS NOT NULL AND expires_at < $1`,
    [now.toISOString()]
  );
  for (const r of rows) {
    try {
      await query("UPDATE payments SET status = 'FAILED', updated_at = $1 WHERE order_id = $2 AND status = 'PENDING'", [now.toISOString(), r.id]);
      await orderEngine.updateOrderStatus(r.id, r.store_id, 'CANCELLED', 'QR_EXPIRED');
    } catch (err) {
      console.error('[FLOQ qr expiry]', r.id, err);
    }
  }
  return rows.length;
}

/** Menu stamps: the week's bestseller and what's selling in the last hour. */
export async function menuTags(storeId: string): Promise<Record<string, 'BESTSELLER' | 'HOT'>> {
  const tally = async (since: Date, min: number) => {
    const rows = await query(
      `SELECT oi.product_id, SUM(oi.quantity) AS q FROM order_items oi JOIN orders o ON o.id = oi.order_id
        WHERE o.store_id = $1 AND o.created_at >= $2 AND o.status <> 'CANCELLED'
        GROUP BY oi.product_id ORDER BY q DESC LIMIT 1`,
      [storeId, since.toISOString()]
    );
    return rows[0] && Number(rows[0].q) >= min ? String(rows[0].product_id) : null;
  };
  const tags: Record<string, 'BESTSELLER' | 'HOT'> = {};
  const best = await tally(new Date(Date.now() - 7 * 86400000), 10);
  const hot = await tally(new Date(Date.now() - 3600000), 4);
  if (best) tags[best] = 'BESTSELLER';
  if (hot && hot !== best) tags[hot] = 'HOT';
  return tags;
}

/**
 * The menu's live ticker, built only from the shop's own activity: orders this
 * hour (when more than 5), the last item handed out, the wait, the bestseller,
 * and the owner's own line. No customer names or amounts.
 */
export async function tickerLines(storeId: string): Promise<string[]> {
  const s = await getQrSettings(storeId);
  const lines: string[] = [];
  if (s.tickerLine) lines.push(s.tickerLine);
  const hourAgo = new Date(Date.now() - 3600000).toISOString();
  const thisHour = await count("SELECT COUNT(*) AS n FROM orders WHERE store_id = $1 AND created_at >= $2 AND status <> 'CANCELLED'", [storeId, hourAgo]);
  if (thisHour > 5) lines.push(`${thisHour} orders this hour`);
  const last = await queryOne(
    `SELECT oi.product_name_snapshot AS name FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE o.store_id = $1 AND o.ready_at IS NOT NULL AND o.ready_at >= $2 ORDER BY o.ready_at DESC LIMIT 1`,
    [storeId, hourAgo]
  );
  if (last?.name) lines.push(`${last.name} just went out`);
  lines.push(`Wait about ${await storeWait(storeId, s)} min`);
  const tags = await menuTags(storeId);
  const bestId = Object.keys(tags).find((k) => tags[k] === 'BESTSELLER');
  if (bestId) {
    const p = await queryOne('SELECT name FROM products WHERE id = $1', [bestId]);
    if (p?.name) lines.push(`Bestseller: ${p.name}`);
  }
  return lines;
}

let sweeper: NodeJS.Timeout | null = null;
/** Run the expiry sweep every minute, and clear old visitor codes on start and daily (server process only). */
export function startQrExpirySweeper(): void {
  if (sweeper) return;
  sweeper = setInterval(() => {
    expireStaleQrOrders().catch((err) => console.error('[FLOQ qr expiry]', err));
  }, 60 * 1000);
  sweeper.unref();
  const forget = () => forgetOldQrDevices().catch((err) => console.error('[FLOQ qr visitor]', err));
  forget();
  setInterval(forget, 86400000).unref();
}
