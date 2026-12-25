import crypto from 'crypto';
import QRCode from 'qrcode';
import { businessDate as istBusinessDate } from '@floq/utils';
import { config } from '../config';
import { query, queryOne, transaction } from '../db';
import { HttpError } from '../api/middleware/errorHandler';
import { parseSnapshot } from './storeProfile';

/* ---------- Share links ----------
 * A bill link carries what it points at (b = bill, e = estimate, s = statement,
 * c = GST credit note, g = GST report for a period) plus an HMAC, so links can't be guessed or walked by changing an id.
 * ponytail: keyed off JWT_SECRET; rotating that secret breaks old links. Give
 * links their own env secret if rotation ever happens. */

type LinkKind = 'b' | 'e' | 's' | 'c' | 'g';

const mac = (raw: string) =>
  crypto.createHmac('sha256', `${config.jwtSecret}:bill-link`).update(raw).digest('base64url').slice(0, 16);

export function signLink(kind: LinkKind, id: string): string {
  const raw = Buffer.from(`${kind}:${id}`).toString('base64url');
  return `${raw}.${mac(raw)}`;
}

export function readLink(token: string, kind: LinkKind): string | null {
  const [raw, sig] = String(token || '').split('.');
  if (!raw || !sig) return null;
  const want = mac(raw);
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
  const s = Buffer.from(raw, 'base64url').toString();
  return s.startsWith(`${kind}:`) ? s.slice(2) : null;
}

/* ---------- Numbers ---------- */

/** Next bill number from the store's one counter (shop orders and counter bills share it). */
export async function nextBillNumber(client: any, storeId: string): Promise<string> {
  const r = await client.query(
    'UPDATE stores SET last_invoice_number = last_invoice_number + 1 WHERE id = $1 RETURNING last_invoice_number',
    [storeId]
  );
  return String(r.rows[0].last_invoice_number);
}

/** Give an order a bill number if it has none yet. Safe to call twice. */
export async function ensureBillNumber(storeId: string, orderId: string): Promise<string | null> {
  return transaction(async (client) => {
    const o = (await client.query('SELECT invoice_number, gst_pending FROM orders WHERE id = $1 AND store_id = $2', [orderId, storeId])).rows[0];
    if (!o) return null;
    // Its number has to come from the GST series, once the item's details are in.
    if (o.gst_pending) throw new HttpError(409, 'GST_DETAILS_MISSING', 'An item on this bill has no HSN code or GST rate yet. Add it in Settings, GST invoices, and the invoice is made.');
    if (o.invoice_number) return o.invoice_number as string;
    const no = await nextBillNumber(client, storeId);
    await client.query('UPDATE orders SET invoice_number = $1 WHERE id = $2', [no, orderId]);
    return no;
  });
}

/* ---------- Payments ---------- */

const paisa = (n: number) => Math.round(n * 100) / 100;

/** What is still owed on a bill. Cash/UPI bills are paid at the counter. */
export function billDue(o: { pay_method?: string; status?: string; total: any; amount_paid?: any }): number {
  if (o.pay_method !== 'CREDIT' || o.status === 'CANCELLED') return 0;
  return Math.max(0, paisa(Number(o.total) - Number(o.amount_paid || 0)));
}

/**
 * Record money received from a credit customer. Writes the dues ledger, lowers
 * the balance and marks bills paid: the named bill first, then oldest first.
 * Both "Got paid" on Dues and "Record payment" on a bill come through here.
 */
export async function applyPayment(
  storeId: string,
  customerId: string,
  amountIn: number | null,
  opts: { orderId?: string; method?: string; note?: string } = {}
) {
  return transaction(async (client) => {
    // Locked, so a double tap or two phones can't take the same money twice.
    const cust = (await client.query('SELECT * FROM credit_customers WHERE id = $1 AND store_id = $2 FOR UPDATE', [customerId, storeId])).rows[0];
    if (!cust) return null;
    const owes = Number(cust.owes);
    const amount = amountIn == null ? owes : Math.min(Number(amountIn), owes);
    if (!(amount > 0)) return cust;

    await settleDues(client, storeId, cust, amount, {
      kind: 'PAYMENT',
      orderId: opts.orderId,
      method: opts.method,
      note: [opts.method, opts.note].filter(Boolean).join(' · ') || undefined,
    });
    return (await client.query('SELECT * FROM credit_customers WHERE id = $1', [customerId])).rows[0];
  });
}

/**
 * Take `amount` off a customer's account, whose row the caller has locked: the
 * ledger, the balance and the bills, the named one first and then the oldest.
 * RETURN is goods sent back on a credit note, which is not money collected.
 */
export async function settleDues(
  client: any,
  storeId: string,
  cust: any,
  amount: number,
  opts: { kind: 'PAYMENT' | 'RETURN'; orderId?: string; method?: string; note?: string }
): Promise<void> {
  await client.query(
    `INSERT INTO dues_entries (id, store_id, customer_id, order_id, kind, amount, note, method, business_date, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [crypto.randomUUID(), storeId, cust.id, opts.orderId || null, opts.kind, -amount, opts.note || null, opts.method || null, istBusinessDate(), new Date().toISOString()]
  );

  const open = (
    await client.query(
      `SELECT id, total, amount_paid, created_at FROM orders
       WHERE store_id = $1 AND credit_customer_id = $2 AND pay_method = 'CREDIT' AND status <> 'CANCELLED' AND amount_paid < total
       ORDER BY created_at ASC`,
      [storeId, cust.id]
    )
  ).rows as any[];
  const target = open.findIndex((o) => o.id === opts.orderId);
  if (target > 0) open.unshift(...open.splice(target, 1));

  let left = amount;
  let firstUnpaid: string | null = null;
  for (const o of open) {
    const due = paisa(Number(o.total) - Number(o.amount_paid));
    const take = Math.min(left, due);
    if (take > 0) {
      await client.query('UPDATE orders SET amount_paid = $1 WHERE id = $2', [paisa(Number(o.amount_paid) + take), o.id]);
      left = paisa(left - take);
    }
    if (take < due && (!firstUnpaid || o.created_at < firstUnpaid)) firstUnpaid = o.created_at;
  }

  const newOwes = paisa(Number(cust.owes) - amount);
  await client.query('UPDATE credit_customers SET owes = $1, oldest_due_at = $2 WHERE id = $3', [
    newOwes,
    newOwes <= 0 ? null : firstUnpaid || cust.oldest_due_at,
    cust.id,
  ]);
}

/* ---------- Page rendering ---------- */

const LABELS = {
  en: {
    bill: 'Bill', estimate: 'Estimate', statement: 'Statement', no: 'No.', billTo: 'Bill to', item: 'Item', qty: 'Qty',
    rate: 'Rate', amount: 'Amount', total: 'Total', paid: 'Paid', due: 'To pay', date: 'Date', what: 'What',
    scan: 'Scan to pay', pay: 'Pay', opening: 'Balance before', cancelled: 'Cancelled', creditNote: 'Credit note', save: 'Save as PDF', estNote: 'This is an estimate, not a bill.',
  },
  hi: {
    bill: 'बिल', estimate: 'अनुमान', statement: 'खाते का विवरण', no: 'क्र.', billTo: 'ग्राहक', item: 'सामान', qty: 'मात्रा',
    rate: 'दर', amount: 'राशि', total: 'कुल', paid: 'भुगतान हुआ', due: 'बाकी', date: 'तारीख', what: 'विवरण',
    scan: 'स्कैन करके भुगतान करें', pay: 'भुगतान करें', opening: 'पिछला बाकी', cancelled: 'रद्द', creditNote: 'क्रेडिट नोट', save: 'PDF सेव करें', estNote: 'यह अनुमान है, बिल नहीं।',
  },
};
type LabelKey = keyof typeof LABELS.en;

export const esc = (v: any) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export const inr = (n: number) => {
  const v = Math.round(Number(n) * 100) / 100;
  const s = Math.abs(v).toLocaleString('en-IN', { maximumFractionDigits: Number.isInteger(v) ? 0 : 2, minimumFractionDigits: Number.isInteger(v) ? 0 : 2 });
  return `${v < 0 ? '−' : ''}₹${s}`;
};

export const istDate = (iso: string, withTime = true) =>
  new Date(iso).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric',
    ...(withTime ? { hour: 'numeric', minute: '2-digit' } : {}),
  });
const dayMonth = (iso: string) => new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' });

export interface Shop {
  name: string;
  nameLocal?: string;
  address?: string;
  phone?: string;
  logoUrl?: string;
  upiId?: string;
  upiName?: string;
  layout: { paper: 'phone' | '80' | '58'; lang: 'en' | 'hi' | 'both'; showLogo: boolean; showQr: boolean; floqLine: boolean; thanks: string };
}

/** `snapshot` holds the details an older bill was issued with. How to pay and the
 *  layout stay current, so an unpaid bill never points at an old UPI ID. */
export async function loadShop(storeId: string, snapshot?: string | null): Promise<Shop | null> {
  const st = await queryOne('SELECT * FROM stores WHERE id = $1', [storeId]);
  if (!st) return null;
  const d = parseSnapshot(snapshot) || { name: st.name, nameLocal: st.name_local, address: st.address, city: st.city, phone: st.phone };
  const s = await queryOne('SELECT upi_id, upi_name, service_prefs_json FROM store_settings WHERE store_id = $1', [storeId]);
  const sub = await queryOne('SELECT plan FROM subscriptions WHERE store_id = $1', [storeId]);
  let prefs: any = {};
  try { prefs = JSON.parse(s?.service_prefs_json || '{}') || {}; } catch {}
  const b = prefs.bill || {};
  return {
    name: d.name,
    nameLocal: d.nameLocal || undefined,
    address: [d.address, d.city].filter(Boolean).join(', ') || undefined,
    phone: d.phone || undefined,
    logoUrl: st.image_url || undefined,
    upiId: s?.upi_id || undefined,
    upiName: s?.upi_name || st.name,
    layout: {
      paper: b.paper || 'phone',
      lang: b.lang || 'en',
      showLogo: b.showLogo !== false,
      showQr: b.showQr !== false,
      // Only the yearly plan may drop the "Made with floq" line.
      floqLine: b.floqLine !== false || sub?.plan !== 'annual',
      thanks: b.thanks ?? 'Thank you, visit again!',
    },
  };
}

export function labeler(lang: Shop['layout']['lang']) {
  return (k: LabelKey) => (lang === 'both' ? `${LABELS.en[k]} / ${LABELS.hi[k]}` : LABELS[lang][k]);
}

export async function payBlock(shop: Shop, due: number, note: string, L: (k: LabelKey) => string) {
  if (!shop.upiId || due <= 0) return shop.upiId ? `<p class="muted">UPI: ${esc(shop.upiId)}</p>` : '';
  const upi = `upi://pay?pa=${encodeURIComponent(shop.upiId)}&pn=${encodeURIComponent(shop.upiName || shop.name)}&am=${due.toFixed(2)}&cu=INR&tn=${encodeURIComponent(note)}`;
  const qr = shop.layout.showQr ? await QRCode.toString(upi, { type: 'svg', margin: 0 }) : '';
  return `<div class="pay">
    ${qr ? `<div class="qr">${qr}</div>` : ''}
    <div><p><b>${L('scan')}</b><br><span class="muted">${esc(shop.upiId)}</span></p>
    <a class="btn noprint" href="${esc(upi)}">${L('pay')} ${inr(due)}</a></div>
  </div>`;
}

export function page(shop: Shop, title: string, body: string, L: (k: LabelKey) => string) {
  const width = shop.layout.paper === '58' ? '48mm' : shop.layout.paper === '80' ? '72mm' : '720px';
  const roll = shop.layout.paper !== 'phone';
  const logo = shop.layout.showLogo
    ? shop.logoUrl
      ? `<img class="logo" src="${esc(shop.logoUrl)}" alt="">`
      : `<div class="logo initial">${esc(shop.name.trim().charAt(0).toUpperCase())}</div>`
    : '';
  return `<!DOCTYPE html><html lang="${shop.layout.lang === 'hi' ? 'hi' : 'en'}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(title)} · ${esc(shop.name)}</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#F4F5F1;color:#101317;font:15px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans Devanagari","Noto Sans Kannada",sans-serif}
.sheet{max-width:${width};margin:16px auto;background:#fff;padding:${roll ? '10px' : '28px'};border-radius:${roll ? '0' : '18px'}}
header{display:flex;gap:12px;align-items:center;${roll ? 'flex-direction:column;text-align:center' : ''}}
.logo{width:48px;height:48px;border-radius:12px;object-fit:cover}.initial{background:#C9F158;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:24px}
h1{font-size:${roll ? '16px' : '20px'};margin:0}h2{font-size:15px;margin:16px 0 4px;text-transform:uppercase;letter-spacing:.06em}
.muted{color:#5B6169;font-size:13px;margin:2px 0}table{width:100%;border-collapse:collapse;margin-top:10px;font-size:${roll ? '12px' : '14px'}}
th{text-align:left;font-size:12px;color:#5B6169;border-bottom:1px solid #DDE0DA;padding:6px 4px}td{padding:6px 4px;border-bottom:1px solid #EEF0EB;vertical-align:top}
.r{text-align:right;white-space:nowrap}.tot td{font-weight:800;font-size:${roll ? '14px' : '17px'};border-bottom:0}
.chip{display:inline-block;padding:3px 10px;border-radius:8px;font-weight:700;font-size:13px}.ok{background:#E3F6EC;color:#13794B}.owe{background:#FFF1D6;color:#8A5A00}
.pay{display:flex;gap:14px;align-items:center;margin-top:16px;${roll ? 'flex-direction:column;text-align:center' : ''}}.qr svg{width:${roll ? '120px' : '132px'};height:auto}
.btn{display:inline-block;background:#101317;color:#fff;text-decoration:none;padding:10px 16px;border-radius:12px;font-weight:700;margin-top:6px;border:0;font-size:15px;cursor:pointer}
footer{margin-top:18px;text-align:center}.actions{text-align:center;margin:0 0 24px}
@media print{body{background:#fff}.sheet{margin:0;max-width:none;width:${roll ? width : 'auto'}}.noprint{display:none}}
@page{size:${roll ? `${width} auto` : 'A4'};margin:${roll ? '2mm' : '12mm'}}
</style></head><body><main class="sheet">
<header>${logo}<div><h1>${esc(shop.name)}</h1>${shop.nameLocal && shop.layout.lang !== 'en' ? `<p class="muted">${esc(shop.nameLocal)}</p>` : ''}
<p class="muted">${[shop.address, shop.phone].filter(Boolean).map(esc).join(' · ')}</p></div></header>
${body}
<footer>${shop.layout.thanks ? `<p>${esc(shop.layout.thanks)}</p>` : ''}${shop.layout.floqLine ? '<p class="muted">Made with floq · floqapp.in</p>' : ''}</footer>
</main><p class="actions noprint"><button class="btn" onclick="print()">${L('save')}</button></p></body></html>`;
}

interface Line { name: string; qty: string; rate?: number; amount: number }

function linesTable(lines: Line[], total: number, L: (k: LabelKey) => string) {
  const rows = lines
    .map((l) => `<tr><td>${esc(l.name)}</td><td class="r">${esc(l.qty)}</td><td class="r">${l.rate != null ? inr(l.rate) : ''}</td><td class="r">${inr(l.amount)}</td></tr>`)
    .join('');
  return `<table><thead><tr><th>${L('item')}</th><th class="r">${L('qty')}</th><th class="r">${L('rate')}</th><th class="r">${L('amount')}</th></tr></thead>
<tbody>${rows}<tr class="tot"><td colspan="3">${L('total')}</td><td class="r">${inr(total)}</td></tr></tbody></table>`;
}

export async function renderBill(orderId: string): Promise<string | null> {
  const o = await queryOne('SELECT * FROM orders WHERE id = $1', [orderId]);
  if (!o || !o.invoice_number) return null;
  const shop = await loadShop(o.store_id, o.shop_snapshot_json);
  if (!shop) return null;
  const L = labeler(shop.layout.lang);
  const items = await query('SELECT * FROM order_items WHERE order_id = $1', [orderId]);
  const cust = o.credit_customer_id ? await queryOne('SELECT name FROM credit_customers WHERE id = $1', [o.credit_customer_id]) : null;
  const lines: Line[] = items.map((i: any) =>
    i.sell_unit === 'GRAM'
      ? { name: i.product_name_snapshot, qty: Number(i.quantity) >= 1000 ? `${Number(i.quantity) / 1000} kg` : `${Number(i.quantity)} g`, rate: Number(i.unit_price_snapshot), amount: Number(i.subtotal) }
      : { name: i.product_name_snapshot, qty: String(Number(i.quantity)), rate: Number(i.unit_price_snapshot), amount: Number(i.subtotal) }
  );
  const total = Number(o.total);
  const due = billDue(o);
  const method = o.pay_method === 'UPI' ? 'UPI' : o.pay_method === 'CASH' ? 'Cash' : '';
  const cancelled = o.status === 'CANCELLED';
  const status = cancelled
    ? `<span class="chip owe">${L('cancelled')}</span>`
    : due > 0
    ? `<span class="chip owe">${L('due')} ${inr(due)}</span>`
    : `<span class="chip ok">${L('paid')}${method ? ` · ${method}` : ''}</span>`;
  const billTo = o.bill_to_name || cust?.name || o.customer_name;
  const discount = Number(o.discount) > 0 ? `<p class="muted">Discount ${inr(Number(o.discount))}</p>` : '';
  const body = `<h2>${L('bill')}</h2><p class="muted">${L('no')} ${esc(o.invoice_number)} · ${istDate(o.created_at)}</p>
${billTo ? `<p><span class="muted">${L('billTo')}</span><br><b>${esc(billTo)}</b></p>` : ''}
${linesTable(lines, total, L)}${discount}<p>${status}</p>${cancelled ? '' : await payBlock(shop, due, `Bill ${o.invoice_number}`, L)}`;
  return page(shop, `${LABELS.en.bill} ${o.invoice_number}`, body, L);
}

export async function renderEstimate(id: string): Promise<string | null> {
  const e = await queryOne('SELECT * FROM estimates WHERE id = $1', [id]);
  if (!e) return null;
  const shop = await loadShop(e.store_id, e.shop_snapshot_json);
  if (!shop) return null;
  const L = labeler(shop.layout.lang);
  let lines: Line[] = [];
  try { lines = JSON.parse(e.lines_json); } catch {}
  const body = `<h2>${L('estimate')}</h2><p class="muted">${L('no')} E-${esc(e.number)} · ${istDate(e.created_at, false)}</p>
${e.customer_name ? `<p><span class="muted">${L('billTo')}</span><br><b>${esc(e.customer_name)}</b></p>` : ''}
${linesTable(lines, Number(e.total), L)}<p class="muted">${L('estNote')}</p>`;
  return page(shop, `${LABELS.en.estimate} E-${e.number}`, body, L);
}

/** Statement id = "<customerId>|<YYYY-MM>" for a month, "<customerId>|unpaid" for every
 *  unpaid bill, or "<customerId>|pay" for the page a dues reminder links to. */
export async function renderStatement(id: string): Promise<string | null> {
  const [customerId, period] = id.split('|');
  const cust = await queryOne('SELECT * FROM credit_customers WHERE id = $1', [customerId]);
  if (!cust) return null;
  const shop = await loadShop(cust.store_id);
  if (!shop) return null;
  const L = labeler(shop.layout.lang);

  type Row = { date: string; what: string; charge?: number; paid?: number };
  let rows: Row[] = [];
  let opening = 0;
  let heading = '';
  const toPay = Math.max(0, Number(cust.owes));

  // Just the balance and how to pay it. Listing the bills is the account statement, a Standard feature.
  if (period === 'pay') {
    const body = `<p class="muted" style="margin-top:18px">${esc(cust.name)}</p>
<p style="margin:0;font-size:30px;font-weight:800">${toPay > 0 ? `${L('due')} ${inr(toPay)}` : `<span class="chip ok">${L('paid')}</span>`}</p>
${toPay > 0 ? await payBlock(shop, toPay, `Dues ${cust.name}`, L) : ''}`;
    return page(shop, LABELS.en.due, body, L);
  }

  if (period === 'unpaid') {
    const open = await query(
      `SELECT invoice_number, total, amount_paid, created_at FROM orders
       WHERE store_id = $1 AND credit_customer_id = $2 AND pay_method = 'CREDIT' AND status <> 'CANCELLED' AND amount_paid < total ORDER BY created_at ASC`,
      [cust.store_id, customerId]
    );
    const billsDue = open.reduce((s: number, o: any) => s + Number(o.total) - Number(o.amount_paid), 0);
    opening = Math.max(0, toPay - billsDue); // balances carried in from before floq
    rows = open.map((o: any) => ({
      date: dayMonth(o.created_at),
      what: `${L('bill')} ${o.invoice_number || ''}`.trim(),
      charge: Number(o.total) - Number(o.amount_paid),
    }));
    heading = 'All unpaid bills';
  } else {
    const [y, m] = period.split('-').map(Number);
    const from = `${period}-01`;
    const to = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
    const before = await queryOne(
      'SELECT COALESCE(SUM(amount), 0) AS bal FROM dues_entries WHERE customer_id = $1 AND business_date < $2',
      [customerId, from]
    );
    // Seeded opening balances have no ledger rows; anything unexplained by the
    // ledger is shown as carried in.
    const all = await queryOne('SELECT COALESCE(SUM(amount), 0) AS bal FROM dues_entries WHERE customer_id = $1', [customerId]);
    opening = Number(before?.bal || 0) + (Number(cust.owes) - Number(all?.bal || 0));
    const entries = await query(
      `SELECT d.kind, d.amount, d.business_date, d.note, o.invoice_number FROM dues_entries d
       LEFT JOIN orders o ON o.id = d.order_id
       WHERE d.customer_id = $1 AND d.business_date >= $2 AND d.business_date < $3 ORDER BY d.created_at ASC`,
      [customerId, from, to]
    );
    rows = entries.map((d: any) => ({
      date: dayMonth(`${d.business_date}T12:00:00+05:30`),
      what: d.kind === 'CHARGE' ? `${L('bill')} ${d.invoice_number || d.note || ''}${Number(d.amount) < 0 ? ` · ${L('cancelled')}` : ''}`.trim() : `${L('paid')}${d.note ? ` · ${d.note}` : ''}`,
      ...(Number(d.amount) >= 0 ? { charge: Number(d.amount) } : { paid: -Number(d.amount) }),
    }));
    heading = new Date(`${from}T12:00:00+05:30`).toLocaleString('en-IN', { month: 'long', year: 'numeric' });
  }

  const body = `<h2>${L('statement')} · ${esc(heading)}</h2><p class="muted">${esc(cust.name)}${cust.phone ? ` · ${esc(cust.phone)}` : ''}</p>
<table><thead><tr><th>${L('date')}</th><th>${L('what')}</th><th class="r">${L('bill')}</th><th class="r">${L('paid')}</th></tr></thead><tbody>
${opening ? `<tr><td></td><td>${L('opening')}</td><td class="r">${inr(opening)}</td><td></td></tr>` : ''}
${rows.map((r) => `<tr><td>${esc(r.date)}</td><td>${esc(r.what)}</td><td class="r">${r.charge != null ? inr(r.charge) : ''}</td><td class="r">${r.paid != null ? inr(r.paid) : ''}</td></tr>`).join('')}
<tr class="tot"><td colspan="3">${L('due')}</td><td class="r">${inr(toPay)}</td></tr></tbody></table>
${await payBlock(shop, toPay, `Dues ${cust.name}`, L)}`;
  return page(shop, `${LABELS.en.statement} ${cust.name}`, body, L);
}
