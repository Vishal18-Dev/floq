/**
 * Retail economics — the shop brain, ported from the floq Retail design's
 * reference logic. Pure functions over the catalogue (products with packs or
 * loose goods) and the credit book, shared by the Sell, Dues, Stock, Shop-order
 * and Day screens. No React, no stores — just numbers in, numbers out.
 */
import { Product, ProductPack, CreditCustomer, SellUnit } from '@floq/types';
import { formatINR, gstBreakup } from '@floq/utils';
import { useStoreStore } from '../store/useStoreStore';

/** Money as it is billed: ₹1,234, with paise only when there are some (₹199.50). */
export const INR = (n: number): string => formatINR(paisa(n || 0));
export const paisa = (n: number): number => Math.round(n * 100) / 100;

/** A typed number: "1,200", "₹1 200" and "162.25" all read as meant. NaN if it isn't one. */
export function num(v: string): number {
  const t = v.replace(/[₹,\s]/g, '');
  return /^\d*\.?\d*$/.test(t) && /\d/.test(t) ? Number(t) : NaN;
}

/** Weight label for loose goods: grams under 1 kg, kg above. */
export const fmtG = (g: number): string =>
  g >= 1000 ? `${(g / 1000).toLocaleString('en-IN')} kg` : `${g} g`;

/**
 * A sellable SKU: a pack of a packed product, or a loose product as a whole.
 * `stock`/`daily` are in units for packs and in grams for loose goods, so
 * days-left is always `stock / daily`.
 */
export interface Entry {
  key: string; // pack id, or product id for loose
  product: Product;
  pack?: ProductPack;
  loose: boolean;
  name: string;
  stock: number;
  daily: number;
}

/** Flatten the catalogue into sellable SKUs. */
export function entries(products: Product[]): Entry[] {
  const out: Entry[] = [];
  for (const p of products) {
    if (p.isLoose) {
      out.push({ key: p.id, product: p, loose: true, name: p.name, stock: p.stockGrams ?? 0, daily: p.dailyGrams ?? 0 });
    } else {
      for (const k of p.packs ?? []) {
        out.push({ key: k.id, product: p, pack: k, loose: false, name: `${p.name} ${k.size}`, stock: k.stock, daily: k.dailyRate });
      }
    }
  }
  return out;
}

export function entryByKey(products: Product[], key: string): Entry | undefined {
  return entries(products).find((e) => e.key === key);
}

/** Whole days of cover left at the recent sales pace (0 if we have no rate). */
export function daysLeft(e: Entry): number {
  if (e.stock <= 0) return 0;
  if (!e.daily || e.daily <= 0) return 999;
  return Math.floor(e.stock / e.daily);
}

export type Cart = Record<string, number>; // key -> qty (units for packs, grams for loose)

export interface CartLine {
  key: string;
  entry: Entry;
  qty: number;
  qtyLabel: string;
  label: string;
  amount: number;
}

/** Resolve the cart into priced lines. `wholesale` prices packs at their
 *  wholesale price (shop orders); walk-in bills pass false. */
export function cartLines(products: Product[], cart: Cart, wholesale = false): CartLine[] {
  const all = entries(products);
  return Object.keys(cart)
    .filter((k) => cart[k] > 0)
    .map((key) => {
      const e = all.find((x) => x.key === key)!;
      const q = cart[key];
      if (!e) return null;
      if (e.loose) {
        const amount = Math.round(((e.product.perKg ?? 0) * q) / 1000);
        return { key, entry: e, qty: q, qtyLabel: fmtG(q), label: e.product.name.replace(' (loose)', ''), amount };
      }
      const k = e.pack!;
      const unit = wholesale ? k.wholesalePrice ?? k.price : k.price;
      return { key, entry: e, qty: q, qtyLabel: `${q}×`, label: e.name, amount: paisa(unit * q) };
    })
    .filter(Boolean) as CartLine[];
}

export const cartTotal = (lines: CartLine[]): number => paisa(lines.reduce((s, l) => s + l.amount, 0));
/** GST a shop order adds on top of its lines, with the round-off, for a shop that
 *  quotes prices plus GST. Undefined when GST is off or already in the price. */
export function gstOnTop(lines: CartLine[], buyer?: CreditCustomer | null): number | undefined {
  const { settings, store } = useStoreStore.getState();
  if (!settings?.gst?.wholesaleExtra) return undefined;
  const { total } = gstBreakup(lines.map((l) => ({ amount: l.amount, rate: l.entry.product.gstRate || 0 })), {
    extra: true,
    interState: !!buyer?.stateCode && buyer.stateCode !== store?.gstin?.slice(0, 2),
  });
  return paisa(total - cartTotal(lines));
}

export const cartCount = (cart: Cart): number => Object.keys(cart).filter((k) => cart[k] > 0).length;

/** Cash tender suggestions: exact, then round up to ₹100 / ₹500 / a note. */
export function tenderOptions(total: number): number[] {
  const out: number[] = [];
  [total, Math.ceil(total / 100) * 100, Math.ceil(total / 500) * 500, 2000].forEach((v) => {
    if (v >= total && v > 0 && !out.includes(v) && out.length < 4) out.push(v);
  });
  while (out.length < 4 && total > 0) out.push(Math.ceil((out[out.length - 1] + 500) / 500) * 500);
  return out;
}

/** Reorder suggestion to refill ~2 weeks of cover, in cases (packs) or kg (loose). */
export function reorderSuggest(e: Entry): { n: number; unit: 'case' | 'kg' } {
  if (e.loose) return { n: Math.max(5, Math.ceil((e.daily * 14 - e.stock) / 1000)), unit: 'kg' };
  const caseQty = e.pack?.caseQty ?? 1;
  return { n: Math.max(1, Math.ceil((e.daily * 14 - e.stock) / caseQty)), unit: 'case' };
}

/** Age in whole days of a customer's oldest unpaid charge. */
export function customerDays(c: CreditCustomer): number {
  if (c.owes <= 0 || !c.oldestDueAt) return 0;
  return Math.max(0, Math.floor((Date.now() - new Date(c.oldestDueAt).getTime()) / 86400000));
}

/** Merchant-set thresholds from Settings (5g), with the design's defaults. */
export function retailPrefs(): { lowDays: number; termDays: number } {
  const p = useStoreStore.getState().settings?.servicePrefs;
  return { lowDays: p?.lowStockDays ?? 5, termDays: p?.creditTermDays ?? 30 };
}

export const isOverdue = (c: CreditCustomer): boolean => c.owes > 0 && customerDays(c) > retailPrefs().termDays;

// ---- Charging a bill ----

export interface RetailChargeItem {
  key: string;
  productId?: string;
  packId?: string;
  sellUnit: SellUnit;
  quantity: number;
  loose: boolean;
}

export interface RetailCharge {
  items: RetailChargeItem[];
  method: 'CASH' | 'UPI' | 'CREDIT';
  creditCustomerId?: string;
  /** The shop an order is for, also when paid on the spot (GST invoices). */
  buyerId?: string;
  /** Who a paid shop order is billed to. */
  customerName?: string;
  isWholesale?: boolean;
  cashTendered?: number;
  /** The estimate this bill was made from. */
  estimateId?: string;
}

/** Turn a cart into order-line inputs the API/order engine understands. */
export function chargeItemsFromCart(products: Product[], cart: Cart): RetailChargeItem[] {
  const all = entries(products);
  return Object.keys(cart)
    .filter((k) => cart[k] > 0)
    .flatMap((key): RetailChargeItem[] => {
      const e = all.find((x) => x.key === key);
      if (!e) return []; // deleted while it was in the bill; the total already leaves it out
      if (e.loose) return [{ key, productId: e.product.id, sellUnit: 'GRAM' as SellUnit, quantity: cart[key], loose: true }];
      return [{ key, packId: key, productId: e.product.id, sellUnit: 'UNIT' as SellUnit, quantity: cart[key], loose: false }];
    });
}
