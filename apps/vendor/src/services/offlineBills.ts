/**
 * Shop bills made without internet. Pure functions: a cart in, a bill to queue
 * out, and what the queued bills mean for the shelf, the dues and today's total
 * until the server has them. No React Native here, so the backend tests run them.
 */
import { CreditCustomer, Order, Product } from '@floq/types';
import { businessDate } from '@floq/utils';
import type { CartLine, RetailCharge } from './retail';
import type { PendingSyncItem } from './storage';

/** A bill waiting on this phone. The extra fields travel to the server with it. */
export type QueuedBill = Order & {
  /** Only on this phone so far: no bill number, no link to send yet. */
  queued: true;
  estimateId?: string;
  /** Who it is for, in case the account is removed on another phone meanwhile. */
  account?: Pick<CreditCustomer, 'name' | 'kind' | 'phone' | 'gstin' | 'address' | 'stateCode'>;
};

export const isQueued = (o: Order): boolean => !!(o as QueuedBill).queued;

const paisa = (n: number) => Math.round(n * 100) / 100;

/** `lines` are the priced lines the customer saw; those prices are what gets saved. */
export function makeQueuedBill(p: {
  id: string;
  storeId: string;
  ticketNumber: string;
  charge: RetailCharge;
  lines: CartLine[];
  account?: CreditCustomer;
  /** GST charged on top of the lines. Undefined when prices are what the customer pays. */
  taxAdded?: number;
  now: string;
}): QueuedBill {
  const { items: _items, method, ...extra } = p.charge;
  const items = p.lines.map((l, i) => ({
    id: `${p.id}_${i}`,
    orderId: p.id,
    productId: l.entry.product.id,
    packId: l.entry.pack?.id,
    sellUnit: l.entry.loose ? ('GRAM' as const) : ('UNIT' as const),
    productNameSnapshot: l.label,
    unitPriceSnapshot: l.entry.loose
      ? l.entry.product.perKg ?? 0
      : p.charge.isWholesale
      ? l.entry.pack!.wholesalePrice ?? l.entry.pack!.price
      : l.entry.pack!.price,
    quantity: l.qty,
    subtotal: l.amount,
  }));
  const subtotal = paisa(items.reduce((s, i) => s + i.subtotal, 0));
  const total = paisa(subtotal + (p.taxAdded || 0));
  const a = p.account;
  return {
    // Everything on the charge goes along, so a field added there later is not lost offline.
    ...extra,
    queued: true,
    id: p.id,
    clientOrderId: p.id,
    storeId: p.storeId,
    ticketNumber: p.ticketNumber,
    source: 'STAFF_POS',
    status: 'COMPLETED',
    paymentStatus: method === 'CREDIT' ? 'PENDING' : 'SUCCESS',
    payMethod: method,
    account: a && { name: a.name, kind: a.kind, phone: a.phone, gstin: a.gstin, address: a.address, stateCode: a.stateCode },
    subtotal,
    discount: 0,
    taxAdded: p.taxAdded,
    total,
    items,
    createdAt: p.now,
    acceptedAt: p.now,
    completedAt: p.now,
  };
}

/** Needs a server that knows shop bills (stock, dues, wholesale). */
export const isShopBill = (o: Order): boolean =>
  !!o.isWholesale || o.payMethod === 'CREDIT' || (o.items || []).some((i) => i.packId || i.sellUnit === 'GRAM');

export interface StockMove { key: string; qty: number; loose: boolean }

/** Move stock on the shelf: `sign` is -1 to sell, +1 to receive. Never below zero. */
export function mutateStock(products: Product[], items: StockMove[], sign: 1 | -1): Product[] {
  if (!items.length) return products;
  const packs = new Map<string, number>();
  const loose = new Map<string, number>();
  for (const i of items) {
    const m = i.loose ? loose : packs;
    m.set(i.key, (m.get(i.key) || 0) + i.qty);
  }
  return products.map((p) => {
    const grams = loose.get(p.id);
    if (grams) return { ...p, stockGrams: Math.max(0, (p.stockGrams ?? 0) + sign * grams) };
    if (!p.packs?.some((k) => packs.has(k.id))) return p;
    return { ...p, packs: p.packs.map((k) => (packs.has(k.id) ? { ...k, stock: Math.max(0, k.stock + sign * packs.get(k.id)!) } : k)) };
  });
}

/** The catalogue as the server has it, less what is sold in bills still on this phone. */
export function lessPendingStock(products: Product[], pending: PendingSyncItem[]): Product[] {
  const moves = pending.flatMap(({ order }) =>
    (order.items || []).flatMap((i): StockMove[] =>
      i.packId ? [{ key: i.packId, qty: i.quantity, loose: false }] : i.sellUnit === 'GRAM' ? [{ key: i.productId, qty: i.quantity, loose: true }] : []
    )
  );
  return mutateStock(products, moves, -1);
}

export function chargeAccount(customers: CreditCustomer[], id: string, amount: number, at: string): CreditCustomer[] {
  return customers.map((c) =>
    c.id === id
      ? { ...c, owes: paisa(c.owes + amount), oldestDueAt: c.owes > 0 && c.oldestDueAt && c.oldestDueAt < at ? c.oldestDueAt : at }
      : c
  );
}

/** The credit book as the server has it, plus credit bills still on this phone. */
export function plusPendingDues(customers: CreditCustomer[], pending: PendingSyncItem[]): CreditCustomer[] {
  return pending.reduce(
    (list, { order }) => (order.payMethod === 'CREDIT' && order.creditCustomerId ? chargeAccount(list, order.creditCustomerId, order.total, order.createdAt) : list),
    customers
  );
}

/** Today's sales still on this phone. */
export function pendingToday(pending: PendingSyncItem[], now = new Date()): number {
  const today = businessDate(now);
  return paisa(pending.filter((i) => businessDate(new Date(i.clientTimestamp)) === today).reduce((s, i) => s + (i.order.total || 0), 0));
}

/** Why bills are still here, in words for the owner. `reason` is the server's code, if it refused one. */
export function waitingText(count: number, online: boolean, reason?: string | null): string {
  const n = `${count} ${count === 1 ? 'bill is' : 'bills are'} saved on this phone.`;
  const they = count === 1 ? 'It goes' : 'They go';
  if (online && reason === 'SUBSCRIPTION_REQUIRED') return `${n} ${they} to floq once your plan is active.`;
  if (online && reason === 'MANAGER_REQUIRED') return `${n} ${they} to floq when the owner or a manager logs in on this phone.`;
  if (online && reason) return `${n} floq could not save ${count === 1 ? 'it' : 'them'} yet and keeps trying. Please tell floq support.`;
  return online ? `${n} Sending to floq…` : `${n} ${they} to floq when the internet is back.`;
}
