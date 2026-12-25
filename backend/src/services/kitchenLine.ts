import { query, queryOne } from '../db';
import { businessDate as istBusinessDate } from '@floq/utils';
import { Order } from '@floq/types';
import { orderEngine } from './orderEngine';
import { realtimeService } from './realtimeService';
import { subscriptionService } from './subscriptionService';
import { HttpError } from '../api/middleware/errorHandler';

/**
 * Kitchen autopilot. The kitchen is one line with a few slots (stoves, cooks,
 * the coffee machine): `kitchen_slots` orders cook at the same time. Paid
 * orders wait their turn; when a slot frees up the next one starts cooking on
 * its own, and when its usual cooking time is up it is called ready. Ready
 * orders leave the queue after `kitchen_clear_minutes`.
 *
 * The owner can still tap Ready early (and each such tap teaches floq that
 * item's real cooking time), ask for more time on one order, or tell floq the
 * whole kitchen is behind. Off by default; the old four-tap queue is unchanged
 * for shops that leave it off.
 */

export interface KitchenSettings {
  auto: boolean;
  slots: number;
  clearMinutes: number;
  typicalPrepMinutes: number;
}

export async function getKitchenSettings(storeId: string): Promise<KitchenSettings> {
  const s = await queryOne('SELECT kitchen_auto, kitchen_slots, kitchen_clear_minutes, typical_prep_time_minutes FROM store_settings WHERE store_id = $1', [storeId]);
  return {
    auto: Boolean(s?.kitchen_auto) && (await subscriptionService.hasStandard(storeId)),
    slots: Math.max(1, Number(s?.kitchen_slots) || 2),
    clearMinutes: Math.max(2, Number(s?.kitchen_clear_minutes) || 10),
    typicalPrepMinutes: Number(s?.typical_prep_time_minutes) || 6,
  };
}

/**
 * Minutes one order takes: its slowest item (items cook side by side), plus
 * half a minute for each extra piece, never more than double the slowest.
 */
export function orderPrepMinutes(items: { productId?: string | null; quantity: number }[], prepOf: (productId?: string | null) => number): number {
  if (items.length === 0) return 0;
  let slowest = 0;
  let pieces = 0;
  for (const i of items) {
    slowest = Math.max(slowest, prepOf(i.productId));
    pieces += Math.max(1, Math.ceil(Number(i.quantity) || 1));
  }
  return Math.min(slowest * 2, slowest + Math.max(0, pieces - 1) * 0.5);
}

export interface LineOrder {
  id: string;
  status: 'ACCEPTED' | 'PREPARING';
  /** When it joined the line (paid / accepted), ms. */
  queuedAt: number;
  /** When it started cooking, ms (PREPARING only). */
  startedAt?: number;
  /** Cooking time including any extra minutes asked for, ms. */
  prepMs: number;
}

export interface LinePlan {
  /** Per order: when it starts cooking and when it should be ready, ms. */
  plan: Map<string, { start: number; eta: number }>;
  /** When each slot is next free, ms, earliest first. */
  freeAt: number[];
}

/**
 * Lay the orders on the line. Orders already cooking hold their slots; the
 * rest wait, first paid first served, for the earliest free slot.
 */
export function planLine(orders: LineOrder[], slots: number, now: number): LinePlan {
  const lanes: number[] = Array(Math.max(1, slots)).fill(now);
  const plan = new Map<string, { start: number; eta: number }>();
  const cooking = orders.filter((o) => o.status === 'PREPARING').sort((a, b) => (a.startedAt ?? now) - (b.startedAt ?? now));
  const waiting = orders.filter((o) => o.status === 'ACCEPTED').sort((a, b) => a.queuedAt - b.queuedAt || a.id.localeCompare(b.id));
  for (const o of cooking) {
    const start = o.startedAt ?? now;
    const eta = start + o.prepMs;
    lanes.sort((a, b) => a - b);
    lanes[0] = Math.max(lanes[0], eta);
    plan.set(o.id, { start, eta });
  }
  for (const o of waiting) {
    lanes.sort((a, b) => a - b);
    const start = Math.max(now, lanes[0]);
    const eta = start + o.prepMs;
    lanes[0] = eta;
    plan.set(o.id, { start, eta });
  }
  lanes.sort((a, b) => a - b);
  return { plan, freeAt: lanes };
}

const ms = (v: any): number | undefined => (v ? new Date(v).getTime() : undefined);

async function prepLookup(storeId: string, typical: number) {
  const rows = await query('SELECT id, prep_minutes, learned_prep_minutes FROM products WHERE store_id = $1', [storeId]);
  const byId = new Map<string, number>();
  for (const r of rows) {
    const m = r.learned_prep_minutes != null ? Number(r.learned_prep_minutes) : r.prep_minutes != null ? Number(r.prep_minutes) : NaN;
    if (isFinite(m) && m > 0) byId.set(r.id, m);
  }
  return (productId?: string | null) => (productId && byId.get(productId)) || typical;
}

/** Today's kitchen orders laid on the line. */
async function currentLine(storeId: string, k: KitchenSettings, now: number) {
  const rows = await query(
    `SELECT id, status, created_at, accepted_at, preparing_at, ready_eta, extra_minutes FROM orders
      WHERE store_id = $1 AND business_date = $2 AND status IN ('ACCEPTED','PREPARING')`,
    [storeId, istBusinessDate(new Date(now))]
  );
  const ids = rows.map((r: any) => r.id);
  const items = ids.length ? await query('SELECT order_id, product_id, quantity FROM order_items WHERE order_id = ANY($1::varchar[])', [ids]) : [];
  const prepOf = await prepLookup(storeId, k.typicalPrepMinutes);
  const line: LineOrder[] = rows.map((r: any) => {
    const mine = items.filter((i: any) => i.order_id === r.id).map((i: any) => ({ productId: i.product_id, quantity: Number(i.quantity) }));
    const minutes = orderPrepMinutes(mine, prepOf) + Number(r.extra_minutes || 0);
    return {
      id: r.id,
      status: r.status,
      queuedAt: ms(r.accepted_at) ?? ms(r.created_at) ?? now,
      startedAt: r.status === 'PREPARING' ? ms(r.preparing_at) ?? now : undefined,
      prepMs: Math.round(minutes * 60000),
    };
  });
  return { rows, ...planLine(line, k.slots, now) };
}

/**
 * Minutes a new order would wait right now: until a slot frees up, plus the
 * usual cooking time. Null when the autopilot is off (callers fall back to the
 * old rough estimate).
 */
export async function kitchenWaitMinutes(storeId: string, now = Date.now()): Promise<number | null> {
  const k = await getKitchenSettings(storeId);
  if (!k.auto) return null;
  const { freeAt } = await currentLine(storeId, k, now);
  return Math.min(90, Math.max(1, Math.ceil((freeAt[0] - now) / 60000 + k.typicalPrepMinutes)));
}

/** An ETA moves on the screens only when it shifts by this much. */
const ETA_NOTICE_MS = 45000;

/**
 * One autopilot step for a store: start orders whose turn has come, call
 * ready the ones whose time is up, clear old ready ones, and keep every
 * order's ready time current. Returns what changed (for tests and logs).
 */
export async function runKitchen(storeId: string, nowDate = new Date()): Promise<{ started: number; ready: number; cleared: number; moved: number }> {
  const done = { started: 0, ready: 0, cleared: 0, moved: 0 };
  const k = await getKitchenSettings(storeId);
  if (!k.auto) return done;
  const now = nowDate.getTime();
  const { rows, plan } = await currentLine(storeId, k, now);

  const moved: string[] = [];
  for (const r of rows) {
    const p = plan.get(r.id);
    if (!p) continue;
    const old = ms(r.ready_eta);
    if (old === undefined || Math.abs(old - p.eta) >= ETA_NOTICE_MS) {
      await query('UPDATE orders SET ready_eta = $1 WHERE id = $2', [new Date(p.eta).toISOString(), r.id]);
      moved.push(r.id);
    }
  }

  const changed = new Set<string>();
  for (const r of rows) {
    const p = plan.get(r.id)!;
    try {
      if (r.status === 'ACCEPTED' && p.start <= now + 1000) {
        const started = await orderEngine.updateOrderStatus(r.id, storeId, 'PREPARING');
        done.started++;
        changed.add(r.id);
        // Started this instant: if it's also due (zero-minute items), call it.
        if (p.eta <= now) {
          await callReady(started.id, storeId);
          done.ready++;
        }
      } else if (r.status === 'PREPARING' && p.eta <= now) {
        await callReady(r.id, storeId);
        done.ready++;
        changed.add(r.id);
      }
    } catch (err) {
      // Someone tapped at the same moment; the next step sees the new state.
      console.error('[FLOQ kitchen]', r.id, (err as Error).message);
    }
  }

  for (const id of moved) {
    if (changed.has(id)) continue;
    const order = await orderEngine.getOrderById(id);
    if (order) realtimeService.emit(storeId, { type: 'ORDER_UPDATED', order, previousStatus: order.status });
    done.moved++;
  }

  // Ready orders handed out long enough ago leave the queue (any day's).
  const stale = await query(
    `SELECT id FROM orders WHERE store_id = $1 AND status = 'READY' AND ready_at IS NOT NULL AND ready_at < $2`,
    [storeId, new Date(now - k.clearMinutes * 60000).toISOString()]
  );
  for (const r of stale) {
    try {
      await orderEngine.updateOrderStatus(r.id, storeId, 'COMPLETED');
      done.cleared++;
    } catch (err) {
      console.error('[FLOQ kitchen]', r.id, (err as Error).message);
    }
  }
  return done;
}

async function callReady(orderId: string, storeId: string): Promise<Order> {
  await query("UPDATE orders SET ready_by = 'AUTO' WHERE id = $1", [orderId]);
  return orderEngine.updateOrderStatus(orderId, storeId, 'READY');
}

/**
 * The owner tapped Ready. Mark it as a real Ready (the customer is told "your
 * order is ready", not "should be ready"), and learn from it: for an order of
 * one item, how long it really took becomes part of that item's usual time.
 */
export async function noteReadyTap(orderId: string, storeId: string, nowDate = new Date()): Promise<void> {
  await query("UPDATE orders SET ready_by = 'TAP' WHERE id = $1 AND store_id = $2", [orderId, storeId]);
  const k = await getKitchenSettings(storeId);
  if (!k.auto) return;
  const o = await queryOne('SELECT status, preparing_at FROM orders WHERE id = $1', [orderId]);
  if (!o || o.status !== 'PREPARING' || !o.preparing_at) return;
  const items = await query('SELECT product_id, quantity FROM order_items WHERE order_id = $1', [orderId]);
  const productIds = [...new Set(items.map((i: any) => i.product_id).filter(Boolean))];
  if (productIds.length !== 1) return; // mixed orders don't say which item was slow
  const pieces = items.reduce((n: number, i: any) => n + Math.max(1, Math.ceil(Number(i.quantity) || 1)), 0);
  const took = (nowDate.getTime() - new Date(o.preparing_at).getTime()) / 60000 - Math.max(0, pieces - 1) * 0.5;
  const p = await queryOne('SELECT prep_minutes, learned_prep_minutes FROM products WHERE id = $1 AND store_id = $2', [productIds[0], storeId]);
  if (!p) return;
  const usual = p.learned_prep_minutes != null ? Number(p.learned_prep_minutes) : p.prep_minutes != null ? Number(p.prep_minutes) : k.typicalPrepMinutes;
  // A tap long after the food was done (forgot to tap) or a split second
  // after starting says little: keep each lesson within a third and triple.
  const sample = Math.min(usual * 3, Math.max(usual / 3, took, 0.5));
  const learned = Math.round((usual * 0.7 + sample * 0.3) * 100) / 100;
  await query('UPDATE products SET learned_prep_minutes = $1 WHERE id = $2', [learned, productIds[0]]);
}

/** "Needs more time" on one order: push its ready time back. */
export async function addMoreTime(orderId: string, storeId: string, minutes: number): Promise<Order> {
  const o = await queryOne('SELECT status FROM orders WHERE id = $1 AND store_id = $2', [orderId, storeId]);
  if (!o) throw new HttpError(404, 'ORDER_NOT_FOUND', 'Order not found');
  if (o.status === 'ACCEPTED' || o.status === 'PREPARING') {
    await query('UPDATE orders SET extra_minutes = COALESCE(extra_minutes, 0) + $1 WHERE id = $2', [minutes, orderId]);
    await runKitchen(storeId);
  }
  return (await orderEngine.getOrderById(orderId))!;
}

/**
 * "Kitchen is behind": everything cooking takes this much longer, so every
 * order behind it moves back too. With nothing cooking yet, the first orders
 * in line take the delay instead.
 */
export async function kitchenBehind(storeId: string, minutes: number): Promise<number> {
  const k = await getKitchenSettings(storeId);
  const today = istBusinessDate(new Date());
  let rows = await query(`SELECT id FROM orders WHERE store_id = $1 AND business_date = $2 AND status = 'PREPARING'`, [storeId, today]);
  if (rows.length === 0) {
    rows = (
      await query(`SELECT id, accepted_at FROM orders WHERE store_id = $1 AND business_date = $2 AND status = 'ACCEPTED' ORDER BY accepted_at ASC`, [storeId, today])
    ).slice(0, k.slots);
  }
  for (const r of rows) await query('UPDATE orders SET extra_minutes = COALESCE(extra_minutes, 0) + $1 WHERE id = $2', [minutes, r.id]);
  await runKitchen(storeId);
  return rows.length;
}

// ── Running it ──────────────────────────────────────────────────────────────

const pending = new Map<string, NodeJS.Timeout>();
const running = new Set<string>();

/** Run the store's autopilot step soon (coalesces bursts of events). */
export function pokeKitchen(storeId: string): void {
  if (pending.has(storeId)) return;
  const t = setTimeout(async () => {
    pending.delete(storeId);
    if (running.has(storeId)) return pokeKitchen(storeId);
    running.add(storeId);
    try {
      await runKitchen(storeId);
    } catch (err) {
      console.error('[FLOQ kitchen]', storeId, err);
    } finally {
      running.delete(storeId);
    }
  }, 400);
  t.unref();
  pending.set(storeId, t);
}

let ticker: NodeJS.Timeout | null = null;
/**
 * Server process only: step every autopilot kitchen every 15 s, and right
 * after any order change in a store (a payment, a tap, a new order).
 */
export function startKitchenAutopilot(): void {
  if (ticker) return;
  realtimeService.listenAll((storeId, type) => {
    if (type === 'ORDER_CREATED' || type === 'ORDER_UPDATED') pokeKitchen(storeId);
  });
  ticker = setInterval(async () => {
    try {
      const stores = await query('SELECT store_id FROM store_settings WHERE kitchen_auto = true');
      for (const s of stores) pokeKitchen(s.store_id);
    } catch (err) {
      console.error('[FLOQ kitchen]', err);
    }
  }, 15000);
  ticker.unref();
}
