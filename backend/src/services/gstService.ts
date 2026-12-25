import crypto from 'crypto';
import { businessDate, financialYear, gstBreakup, gstinValid, GST_NAME_BUYER_FROM, GST_STATES, hsnValid, indiaDate } from '@floq/utils';
import { placeholders, query, queryOne, transaction } from '../db';
import { HttpError } from '../api/middleware/errorHandler';
import { settleDues } from './billService';

export type GstScheme = 'REGULAR' | 'COMPOSITION';
type DocKind = 'INVOICE' | 'CREDIT_NOTE';

interface Party {
  name?: string;
  legalName?: string;
  address?: string;
  city?: string;
  phone?: string;
  gstin?: string;
  state: string;
}

export interface GstDocLine {
  itemId: string;
  productId: string;
  packId: string | null;
  name: string;
  hsn: string;
  rate: number;
  unit: 'NOS' | 'KGS';
  /** Pieces, or kilograms for loose goods. */
  qty: number;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
}

export interface GstDocument {
  id: string;
  storeId: string;
  kind: DocKind;
  number: string;
  date: string;
  orderId: string;
  originalId?: string;
  scheme: GstScheme;
  seller: Party;
  buyer: Party;
  placeOfSupply: string;
  dueDate?: string;
  lines: GstDocLine[];
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  roundOff: number;
  total: number;
  reason?: string;
  cancelled: boolean;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const sumOf = (lines: GstDocLine[], k: 'taxable' | 'cgst' | 'sgst' | 'igst') => r2(lines.reduce((a, l) => a + l[k], 0));

export function mapDocument(d: any): GstDocument {
  return {
    id: d.id,
    storeId: d.store_id,
    kind: d.kind,
    number: d.number,
    date: d.doc_date,
    orderId: d.order_id,
    originalId: d.original_id || undefined,
    scheme: d.scheme,
    seller: JSON.parse(d.seller_json),
    buyer: JSON.parse(d.buyer_json),
    placeOfSupply: d.place_of_supply,
    dueDate: d.due_date || undefined,
    lines: JSON.parse(d.lines_json),
    taxable: Number(d.taxable),
    cgst: Number(d.cgst),
    sgst: Number(d.sgst),
    igst: Number(d.igst),
    roundOff: Number(d.round_off),
    total: Number(d.total),
    reason: d.reason || undefined,
    cancelled: !!d.cancelled_at,
  };
}

/* ---------- Setup ---------- */

interface GstSetup {
  scheme: GstScheme;
  wholesaleExtra: boolean;
  prefix: string;
  termDays: number;
  seller: Party;
}

async function setupOf(store: any): Promise<GstSetup | null> {
  if (store.mode !== 'RETAIL') return null;
  const s = await queryOne('SELECT gst_scheme, gst_legal_name, gst_wholesale_extra, gst_prefix, service_prefs_json FROM store_settings WHERE store_id = $1', [store.id]);
  if (!s?.gst_scheme || !store.gstin) return null;
  let termDays = 30;
  try { termDays = Number(JSON.parse(s.service_prefs_json || '{}')?.creditTermDays) || 30; } catch {}
  return {
    scheme: s.gst_scheme,
    // A composition shop charges no GST, so there is nothing to add on top.
    wholesaleExtra: s.gst_scheme === 'REGULAR' && Boolean(s.gst_wholesale_extra),
    prefix: s.gst_prefix || 'INV',
    termDays,
    seller: {
      name: store.name,
      legalName: s.gst_legal_name || undefined,
      address: store.address || undefined,
      city: store.city || undefined,
      phone: store.phone || undefined,
      gstin: store.gstin,
      state: store.gstin.slice(0, 2),
    },
  };
}

/** Products that can't go on an invoice yet. */
async function productsMissing(storeId: string, scheme: GstScheme): Promise<{ id: string; name: string }[]> {
  const rows = await query('SELECT id, name, hsn, gst_rate FROM products WHERE store_id = $1 ORDER BY sort_order ASC, name ASC', [storeId]);
  return rows.filter((p: any) => !p.hsn || (scheme === 'REGULAR' && p.gst_rate == null)).map((p: any) => ({ id: p.id, name: p.name }));
}

const issuedThisYear = (storeId: string, fy: string) =>
  queryOne("SELECT id FROM gst_documents WHERE store_id = $1 AND kind = 'INVOICE' AND fy = $2 LIMIT 1", [storeId, fy]);

export async function gstStatus(storeId: string) {
  const store = await queryOne('SELECT * FROM stores WHERE id = $1', [storeId]);
  const s = await queryOne('SELECT gst_scheme, gst_legal_name, gst_wholesale_extra, gst_prefix FROM store_settings WHERE store_id = $1', [storeId]);
  const fy = financialYear(indiaDate());
  const series = await queryOne("SELECT last_number FROM gst_series WHERE store_id = $1 AND kind = 'INVOICE' AND fy = $2", [storeId, fy]);
  const next = Number(series?.last_number || 0) + 1;
  const pending = await queryOne("SELECT COUNT(*) AS n FROM orders WHERE store_id = $1 AND gst_pending = true AND status <> 'CANCELLED'", [storeId]);
  const prefix = s?.gst_prefix || 'INV';
  return {
    on: Boolean(s?.gst_scheme),
    scheme: (s?.gst_scheme || 'REGULAR') as GstScheme,
    gstin: store?.gstin || undefined,
    address: store?.address || undefined,
    legalName: s?.gst_legal_name || undefined,
    wholesaleExtra: Boolean(s?.gst_wholesale_extra),
    prefix,
    next,
    nextNumber: numberOf(prefix, fy, next),
    /** The series can only be changed until its first invoice of the year. */
    seriesLocked: Boolean(await issuedThisYear(storeId, fy)),
    pending: Number(pending?.n || 0),
  };
}

export interface GstSetupInput {
  on: boolean;
  scheme?: GstScheme;
  legalName?: string;
  wholesaleExtra?: boolean;
  prefix?: string;
  next?: number;
}

export async function saveGstSetup(storeId: string, input: GstSetupInput) {
  const store = await queryOne('SELECT * FROM stores WHERE id = $1', [storeId]);
  if (store?.mode !== 'RETAIL') throw new HttpError(400, 'NOT_RETAIL', 'GST invoices are for shops, not food counters.');
  if (!input.on) {
    await transaction(async (client) => {
      await client.query('UPDATE store_settings SET gst_scheme = NULL WHERE store_id = $1', [storeId]);
      // Sales still waiting for an invoice become plain bills, so they can be shared.
      await client.query('UPDATE orders SET gst_pending = false WHERE store_id = $1 AND gst_pending = true', [storeId]);
    });
    return gstStatus(storeId);
  }
  const now = await gstStatus(storeId);
  const scheme = input.scheme || now.scheme;
  const prefix = (input.prefix ?? now.prefix).trim().toUpperCase();
  const next = input.next ?? now.next;
  if (!store.gstin || !gstinValid(store.gstin)) {
    throw new HttpError(400, 'GSTIN_NEEDED', store.gstin ? 'Your GSTIN has a mistake in it. Check it against your GST certificate.' : 'Add your GSTIN first, in Shop details.');
  }
  if (!store.address) throw new HttpError(400, 'ADDRESS_NEEDED', 'Add your shop address first. It has to be on every GST invoice.');
  if (!/^[A-Z0-9]{1,3}$/.test(prefix) || prefix === 'CN') throw new HttpError(400, 'BAD_PREFIX', 'Use 1 to 3 letters or numbers before the invoice number, like INV. CN is kept for credit notes.');
  if (!Number.isInteger(next) || next < 1 || next > 900000) throw new HttpError(400, 'BAD_NUMBER', 'The next invoice number has to be a whole number, like 1.');
  if (now.seriesLocked && (prefix !== now.prefix || next !== now.next)) {
    throw new HttpError(409, 'SERIES_LOCKED', 'Invoices were already made this year, so the numbering can only change on 1 April.');
  }
  const missing = await productsMissing(storeId, scheme);
  if (missing.length) {
    throw new HttpError(400, 'GST_DETAILS_MISSING', `Add the HSN code${scheme === 'REGULAR' ? ' and GST rate' : ''} for ${named(missing.map((m) => m.name))} first.`);
  }
  await transaction(async (client) => {
    await client.query('UPDATE store_settings SET gst_scheme = $1, gst_legal_name = $2, gst_wholesale_extra = $3, gst_prefix = $4 WHERE store_id = $5', [
      scheme,
      (input.legalName ?? now.legalName ?? '').trim() || null,
      input.wholesaleExtra ?? now.wholesaleExtra,
      prefix,
      storeId,
    ]);
    if (!now.seriesLocked) {
      await client.query(
        `INSERT INTO gst_series (store_id, kind, fy, last_number) VALUES ($1, 'INVOICE', $2, $3)
         ON CONFLICT (store_id, kind, fy) DO UPDATE SET last_number = EXCLUDED.last_number`,
        [storeId, financialYear(indiaDate()), next - 1]
      );
    }
  });
  await issuePending(storeId);
  return gstStatus(storeId);
}

export function checkProductGst(hsn: unknown, rate: unknown, rates: readonly number[]): { hsn: string | null; rate: number | null } {
  const code = String(hsn ?? '').replace(/\s/g, '');
  if (code && !hsnValid(code)) throw new HttpError(400, 'BAD_HSN', 'An HSN code has 4, 6 or 8 digits.');
  const r = rate === undefined || rate === null || rate === '' ? null : Number(rate);
  if (r !== null && !rates.includes(r)) throw new HttpError(400, 'BAD_RATE', `Pick a GST rate: ${rates.join('%, ')}%.`);
  return { hsn: code || null, rate: r };
}

/** GST details typed for a customer. A registered buyer's state comes from the GSTIN. */
export function checkBuyerGst(b: { gstin?: unknown; address?: unknown; stateCode?: unknown }): { gstin: string | null; address: string | null; stateCode: string | null } {
  const gstin = String(b.gstin ?? '').toUpperCase().replace(/\s/g, '') || null;
  const address = String(b.address ?? '').trim().slice(0, 200) || null;
  if (gstin && !gstinValid(gstin)) throw new HttpError(400, 'BAD_GSTIN', 'This GSTIN has a mistake in it. Check the 15 characters with the customer.');
  if (gstin && !address) throw new HttpError(400, 'ADDRESS_NEEDED', 'Add the customer’s address too. A GST invoice to a business needs it.');
  const state = gstin ? gstin.slice(0, 2) : String(b.stateCode ?? '') || null;
  if (state && !GST_STATES[state]) throw new HttpError(400, 'BAD_STATE', 'Pick the customer’s state from the list.');
  return { gstin, address, stateCode: state };
}

const named = (names: string[]) => (names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', '));

/* ---------- Issuing ---------- */

const numberOf = (prefix: string, fy: string, seq: number) => `${prefix}/${fy}/${seq}`;

export interface SaleItem {
  id: string;
  productId: string;
  packId: string | null;
  sellUnit: string;
  productName: string;
  quantity: number;
  itemSubtotal: number;
}

export interface GstSale {
  setup: GstSetup;
  buyer: Party;
  /** Null when an item still has no HSN or rate. */
  lines: GstDocLine[] | null;
  roundOff: number;
  total: number;
  /** GST and round-off to add to the bill. 0 when prices include GST. */
  taxAdded: number;
}

/**
 * Work out the GST on a sale. Null when the shop has GST off. A sale being made
 * now is refused if its invoice would be incomplete; one already made offline
 * is not, because the goods have left.
 */
export async function gstOnSale(
  store: any,
  items: SaleItem[],
  o: { discount: number; wholesale: boolean; buyerId?: string | null; buyerName?: string | null; offline: boolean }
): Promise<GstSale | null> {
  const setup = await setupOf(store);
  if (!setup) return null;

  const c = o.buyerId ? await queryOne('SELECT * FROM credit_customers WHERE id = $1 AND store_id = $2', [o.buyerId, store.id]) : null;
  const buyer: Party = c
    ? { name: c.name, gstin: c.gstin || undefined, address: c.address || undefined, phone: c.phone || undefined, state: c.gstin?.slice(0, 2) || c.state_code || setup.seller.state }
    : { name: o.buyerName || undefined, state: setup.seller.state };

  const products = await query(`SELECT id, hsn, gst_rate FROM products WHERE store_id = $1 AND id IN (${placeholders(items.length, 2)})`, [store.id, ...items.map((i) => i.productId)]);
  const regular = setup.scheme === 'REGULAR';
  const details = items.map((i) => {
    const p: any = products.find((x: any) => x.id === i.productId);
    return p?.hsn && (!regular || p.gst_rate != null) ? { hsn: p.hsn as string, rate: regular ? Number(p.gst_rate) : 0 } : null;
  });
  if (details.includes(null)) {
    if (!o.offline) {
      const names = [...new Set(items.filter((_, i) => !details[i]).map((i) => i.productName))];
      throw new HttpError(400, 'GST_DETAILS_MISSING', `${named(names)} has no HSN code${regular ? ' or GST rate' : ''} yet. The owner can add it in Settings, GST invoices.`);
    }
    return { setup, buyer, lines: null, roundOff: 0, total: 0, taxAdded: 0 };
  }

  const extra = setup.wholesaleExtra && o.wholesale;
  const b = gstBreakup(items.map((i, n) => ({ amount: i.itemSubtotal, rate: details[n]!.rate })), {
    extra,
    interState: buyer.state !== setup.seller.state,
    discount: o.discount,
  });
  if (!o.offline) {
    if (buyer.gstin && !buyer.address) throw new HttpError(400, 'BUYER_DETAILS', `Add ${buyer.name}’s address first: Dues, then Edit. A GST invoice to a business needs it.`);
    if (!buyer.gstin && b.taxable >= GST_NAME_BUYER_FROM && !(buyer.name && buyer.address)) {
      throw new HttpError(400, 'BUYER_DETAILS', c
        ? `A GST invoice of ₹50,000 or more needs the buyer’s address. Add it for ${buyer.name} in Dues, then Edit.`
        : 'A GST invoice of ₹50,000 or more needs the buyer’s name and address. Add them as a customer in Dues, then bill it as a shop order or on credit.');
    }
  }
  return {
    setup,
    buyer,
    lines: items.map((i, n) => {
      const kg = i.sellUnit === 'GRAM';
      return {
        itemId: i.id,
        productId: i.productId,
        packId: i.packId,
        name: i.productName,
        ...details[n]!,
        unit: kg ? ('KGS' as const) : ('NOS' as const),
        qty: kg ? i.quantity / 1000 : i.quantity,
        ...b.lines[n],
      };
    }),
    roundOff: b.roundOff,
    total: b.total,
    taxAdded: extra ? r2(b.cgst + b.sgst + b.igst + b.roundOff) : 0,
  };
}

async function insertDocument(client: any, prefix: string, d: Omit<GstDocument, 'number' | 'cancelled' | 'taxable' | 'cgst' | 'sgst' | 'igst'>): Promise<string> {
  const fy = financialYear(d.date);
  // Taking the number updates one row, so two phones wait for each other, and a
  // sale that fails afterwards gives its number back.
  const s = await client.query(
    `INSERT INTO gst_series (store_id, kind, fy, last_number) VALUES ($1, $2, $3, 1)
     ON CONFLICT (store_id, kind, fy) DO UPDATE SET last_number = gst_series.last_number + 1 RETURNING last_number`,
    [d.storeId, d.kind, fy]
  );
  const seq = Number(s.rows[0].last_number);
  const number = numberOf(prefix, fy, seq);
  await client.query(
    `INSERT INTO gst_documents (id, store_id, kind, fy, seq, number, doc_date, due_date, order_id, original_id, scheme, seller_json, buyer_json, place_of_supply,
       lines_json, taxable, cgst, sgst, igst, round_off, total, reason, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23)`,
    [
      d.id, d.storeId, d.kind, fy, seq, number, d.date, d.dueDate || null, d.orderId, d.originalId || null, d.scheme,
      JSON.stringify(d.seller), JSON.stringify(d.buyer), d.placeOfSupply, JSON.stringify(d.lines),
      sumOf(d.lines, 'taxable'), sumOf(d.lines, 'cgst'), sumOf(d.lines, 'sgst'), sumOf(d.lines, 'igst'),
      d.roundOff, d.total, d.reason || null, new Date().toISOString(),
    ]
  );
  return number;
}

/** Issue the invoice for a sale, inside the transaction that saves it. */
export async function issueInvoice(client: any, orderId: string, storeId: string, soldAt: string, credit: boolean, sale: GstSale): Promise<string> {
  const date = indiaDate(new Date(soldAt));
  return insertDocument(client, sale.setup.prefix, {
    id: crypto.randomUUID(),
    storeId,
    kind: 'INVOICE',
    date,
    dueDate: credit ? indiaDate(new Date(Date.parse(soldAt) + sale.setup.termDays * 86400000)) : undefined,
    orderId,
    scheme: sale.setup.scheme,
    seller: sale.setup.seller,
    buyer: sale.buyer,
    placeOfSupply: sale.buyer.state,
    lines: sale.lines!,
    roundOff: sale.roundOff,
    total: sale.total,
  });
}

/** Offline sales that were waiting for an item's HSN or rate get their invoice now. */
export async function issuePending(storeId: string): Promise<void> {
  const waiting = await query("SELECT id FROM orders WHERE store_id = $1 AND gst_pending = true AND status <> 'CANCELLED' ORDER BY created_at ASC", [storeId]);
  if (!waiting.length) return;
  const store = await queryOne('SELECT * FROM stores WHERE id = $1', [storeId]);
  for (const { id } of waiting as any[]) {
    const o = await queryOne('SELECT * FROM orders WHERE id = $1', [id]);
    const items = await query('SELECT * FROM order_items WHERE order_id = $1', [id]);
    const sale = await gstOnSale(
      store,
      items.map((i: any) => ({
        id: i.id, productId: i.product_id, packId: i.pack_id, sellUnit: i.sell_unit,
        productName: i.product_name_snapshot, quantity: Number(i.quantity), itemSubtotal: Number(i.subtotal),
      })),
      // The customer already paid this total, so GST is inside it.
      { discount: Number(o.discount || 0), wholesale: false, buyerId: o.buyer_id, buyerName: o.customer_name, offline: true }
    );
    if (!sale?.lines) continue;
    await transaction(async (client) => {
      const again = (await client.query('SELECT gst_pending, status FROM orders WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!again.gst_pending || again.status === 'CANCELLED') return;
      const number = await issueInvoice(client, id, storeId, o.created_at, o.pay_method === 'CREDIT', sale);
      await client.query('UPDATE orders SET invoice_number = $1, gst_pending = false WHERE id = $2', [number, id]);
    });
  }
}

/* ---------- Corrections ---------- */

const invoiceOf = async (client: any, orderId: string) =>
  (await client.query("SELECT * FROM gst_documents WHERE order_id = $1 AND kind = 'INVOICE'", [orderId])).rows[0];

/** Cancel the invoice along with its sale. Only in its own month: after that it may be in a filed return. */
export async function cancelInvoice(client: any, orderId: string, now: string): Promise<void> {
  const doc = await invoiceOf(client, orderId);
  if (!doc) return;
  if (doc.doc_date.slice(0, 7) !== indiaDate(new Date(now)).slice(0, 7)) {
    throw new HttpError(409, 'INVOICE_MONTH_OVER', 'This invoice is from an earlier month, so it may already be in your GST return. Use “Return goods” to make a credit note instead.');
  }
  const note = (await client.query("SELECT id FROM gst_documents WHERE original_id = $1 LIMIT 1", [doc.id])).rows[0];
  if (note) throw new HttpError(409, 'HAS_CREDIT_NOTE', 'Goods were already returned on this invoice, so it can’t be cancelled.');
  await client.query('UPDATE gst_documents SET cancelled_at = $1 WHERE id = $2', [now, doc.id]);
}

const KEYS = ['taxable', 'cgst', 'sgst', 'igst'] as const;

/** An invoice with what can still be returned on each line. */
export async function invoiceForReturn(storeId: string, orderId: string) {
  const row = await queryOne("SELECT * FROM gst_documents WHERE order_id = $1 AND store_id = $2 AND kind = 'INVOICE'", [orderId, storeId]);
  if (!row) throw new HttpError(404, 'INVOICE_NOT_FOUND', 'This sale has no GST invoice.');
  const notes = (await query('SELECT * FROM gst_documents WHERE original_id = $1 ORDER BY seq ASC', [row.id])).map(mapDocument);
  const doc = mapDocument(row);
  return {
    number: doc.number,
    cancelled: doc.cancelled,
    lines: doc.lines.map((l) => ({ itemId: l.itemId, name: l.name, unit: l.unit, qty: l.qty, returned: returnedQty(notes, l.itemId), amount: r2(l.taxable + l.cgst + l.sgst + l.igst) })),
    notes: notes.map((n) => ({ id: n.id, number: n.number, date: n.date, total: n.total })),
  };
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const returnedQty = (notes: GstDocument[], itemId: string) => r3(notes.reduce((a, n) => a + (n.lines.find((l) => l.itemId === itemId)?.qty || 0), 0));

export interface CreditNoteInput {
  /** Made on the phone, so a retry never makes a second credit note. */
  id: string;
  lines: { itemId: string; qty: number }[];
  reason?: string;
  /** Goods go back on the shelf. False for damaged goods. */
  restock: boolean;
  /** How money that was already paid goes back. */
  refund: 'CASH' | 'UPI';
}

/** Goods came back: a credit note against the invoice, stock, dues and the refund. */
export async function makeCreditNote(storeId: string, orderId: string, input: CreditNoteInput, actorId?: string) {
  return transaction(async (client) => {
    const peek = (await client.query('SELECT credit_customer_id FROM orders WHERE id = $1 AND store_id = $2', [orderId, storeId])).rows[0];
    if (!peek) throw new HttpError(404, 'SALE_NOT_FOUND', 'This sale was not found. Go back and refresh.');
    // Account first, then the bill: the same order payments and cancelling lock them in.
    const cust = peek.credit_customer_id
      ? (await client.query('SELECT * FROM credit_customers WHERE id = $1 AND store_id = $2 FOR UPDATE', [peek.credit_customer_id, storeId])).rows[0]
      : null;
    const order = (await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId])).rows[0];
    const row = await invoiceOf(client, orderId);
    if (!row) throw new HttpError(404, 'INVOICE_NOT_FOUND', 'This sale has no GST invoice.');
    const notes: GstDocument[] = (await client.query('SELECT * FROM gst_documents WHERE original_id = $1', [row.id])).rows.map(mapDocument);
    const saved = notes.find((n) => n.id === input.id);
    if (saved) return { id: saved.id, number: saved.number, total: saved.total, offDues: 0, refund: 0, repeated: true };

    const inv = mapDocument(row);
    if (inv.cancelled) throw new HttpError(409, 'INVOICE_CANCELLED', 'This invoice is cancelled, so there is nothing to return.');
    const today = indiaDate();
    // Section 34: by 30 November after the financial year of the invoice.
    if (today > `20${financialYear(inv.date).slice(3)}-11-30`) {
      throw new HttpError(409, 'TOO_LATE', 'The last date for a GST credit note on this invoice has passed (30 November after its financial year). Ask your CA what to do.');
    }

    const lines: GstDocLine[] = [];
    let allBack = true;
    for (const l of inv.lines) {
      const before = returnedQty(notes, l.itemId);
      const qty = r3(Number(input.lines.find((x) => x.itemId === l.itemId)?.qty) || 0);
      if (qty < 0 || (l.unit === 'NOS' && !Number.isInteger(qty))) throw new HttpError(400, 'BAD_QTY', `Check how many ${l.name} came back.`);
      const after = r3(before + qty);
      if (after > l.qty) throw new HttpError(400, 'BAD_QTY', `Only ${r3(l.qty - before)}${l.unit === 'KGS' ? ' kg' : ''} of ${l.name} can still come back on this invoice.`);
      if (after < l.qty) allBack = false;
      if (!qty) continue;
      // Worked out from the running total, so returning in parts adds up to exactly the invoice.
      const part = (v: number) => r2(r2((v * after) / l.qty) - r2((v * before) / l.qty));
      lines.push({ ...l, qty, taxable: part(l.taxable), cgst: part(l.cgst), sgst: part(l.sgst), igst: part(l.igst) });
    }
    if (!lines.length) throw new HttpError(400, 'NOTHING_RETURNED', 'Enter how many came back.');
    const roundOff = allBack ? inv.roundOff : 0;
    const total = r2(lines.reduce((a, l) => a + KEYS.reduce((s, k) => s + l[k], 0), 0) + roundOff);

    const number = await insertDocument(client, 'CN', {
      id: input.id, storeId, kind: 'CREDIT_NOTE', date: today, orderId, originalId: inv.id, scheme: inv.scheme,
      seller: inv.seller, buyer: inv.buyer, placeOfSupply: inv.placeOfSupply, lines, roundOff, total, reason: input.reason,
    });

    if (input.restock) {
      for (const l of lines) {
        if (l.packId) await client.query('UPDATE product_packs SET stock = stock + $1::int WHERE id = $2 AND store_id = $3', [l.qty, l.packId, storeId]);
        else if (l.unit === 'KGS') await client.query('UPDATE products SET stock_grams = COALESCE(stock_grams, 0) + $1::numeric WHERE id = $2 AND store_id = $3', [Math.round(l.qty * 1000), l.productId, storeId]);
      }
    }

    // Credit bills: off what they owe first, this bill before older ones. Anything beyond that was paid, so it goes back.
    const offDues = cust && order.pay_method === 'CREDIT' ? Math.min(total, Number(cust.owes)) : 0;
    if (offDues > 0) await settleDues(client, storeId, cust, offDues, { kind: 'RETURN', orderId, note: number });
    const refund = r2(total - offDues);
    if (refund > 0 && input.refund === 'CASH') {
      await client.query('INSERT INTO cash_outs (id, store_id, business_date, amount, reason, created_by, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)', [
        crypto.randomUUID(), storeId, businessDate(), refund, `Refund ${number}`, actorId || null, new Date().toISOString(),
      ]);
    }
    return { id: input.id, number, total, offDues, refund, repeated: false };
  });
}
