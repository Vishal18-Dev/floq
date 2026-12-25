import { GST_B2CL_OVER, GST_STATES } from '@floq/utils';
import { placeholders, query, queryOne } from '../db';
import { esc, signLink } from './billService';
import { GstDocument, mapDocument } from './gstService';

// What the shop's accountant needs for GSTR-1: a page with the totals, the JSON
// in the GST portal's offline-tool layout, and a sales register for Excel.
// floq files nothing itself.

const r2 = (n: number) => Math.round(n * 100) / 100;
const TAX = ['taxable', 'cgst', 'sgst', 'igst'] as const;
type Sums = { [K in (typeof TAX)[number]]: number };
const zero = (): Sums => ({ taxable: 0, cgst: 0, sgst: 0, igst: 0 });
const add = (t: Sums, l: Sums, sign: number) => { for (const k of TAX) t[k] = r2(t[k] + sign * l[k]); };
const dmy = (d: string) => `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`;

/** "2026-12" is a month; "2026-12q" is the quarter ending that month. */
export const PERIOD_RE = /^\d{4}-(?:(?:0[1-9]|1[0-2])|(?:03|06|09|12)q)$/;

function rangeOf(period: string): { from: string; before: string; label: string } {
  const [y, m] = [Number(period.slice(0, 4)), Number(period.slice(5, 7))];
  const first = (add: number) => new Date(Date.UTC(y, m - 1 + add, 1)).toISOString().slice(0, 10);
  const name = (d: string, year = true) => new Date(`${d}T12:00:00Z`).toLocaleString('en-IN', { month: 'long', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' });
  return period.endsWith('q')
    ? { from: first(-2), before: first(1), label: `${name(first(-2), false)} to ${name(first(0))}` }
    : { from: first(0), before: first(1), label: name(first(0)) };
}

async function load(id: string) {
  const [storeId, period] = id.split('|');
  const { from, before, label } = rangeOf(period);
  const store = await queryOne('SELECT name, gstin FROM stores WHERE id = $1', [storeId]);
  const rows = await query('SELECT * FROM gst_documents WHERE store_id = $1 AND doc_date >= $2 AND doc_date < $3 ORDER BY kind DESC, fy ASC, seq ASC', [storeId, from, before]);
  const docs = rows.map((r: any) => ({ ...mapDocument(r), fy: r.fy as string, seq: Number(r.seq) }));
  const against = [...new Set(docs.map((d) => d.originalId).filter(Boolean))];
  const originals = against.length
    ? (await query(`SELECT * FROM gst_documents WHERE store_id = $1 AND id IN (${placeholders(against.length, 2)})`, [storeId, ...against])).map(mapDocument)
    : [];
  const pending = await queryOne("SELECT COUNT(*) AS n FROM orders WHERE store_id = $1 AND gst_pending = true AND status <> 'CANCELLED'", [storeId]);
  return { store, period, label, docs, originals, live: docs.filter((d) => !d.cancelled), pending: Number(pending?.n || 0) };
}

type Loaded = Awaited<ReturnType<typeof load>>;
const inter = (d: GstDocument) => d.placeOfSupply !== d.seller.state;
/** A big sale to an unregistered buyer in another state is listed on its own. */
const isLarge = (d: GstDocument) => !d.buyer.gstin && inter(d) && d.total > GST_B2CL_OVER;
const sign = (d: GstDocument) => (d.kind === 'CREDIT_NOTE' ? -1 : 1);

/** Taxed lines of a document added up by rate. 0% lines are reported separately. */
function ratesOf(d: GstDocument): [number, Sums][] {
  const m = new Map<number, Sums>();
  for (const l of d.lines) if (l.rate > 0) { const t = m.get(l.rate) || zero(); add(t, l, 1); m.set(l.rate, t); }
  return [...m].sort((a, b) => a[0] - b[0]);
}

function group<T>(items: T[], key: (t: T) => string): [string, T[]][] {
  const m = new Map<string, T[]>();
  for (const i of items) m.set(key(i), [...(m.get(key(i)) || []), i]);
  return [...m];
}

/** GSTR-1 in the offline tool's JSON layout. */
export function gstr1({ store, period, docs, live, originals }: Loaded) {
  const tax = (d: GstDocument, t: Sums) => (inter(d) ? { iamt: t.igst } : { camt: t.cgst, samt: t.sgst });
  const itms = (d: GstDocument) => ratesOf(d).map(([rt, t]) => ({ num: Math.round(rt * 100) + 1, itm_det: { rt, txval: t.taxable, ...tax(d, t), csamt: 0 } }));
  const taxed = live.filter((d) => ratesOf(d).length);
  const inv = taxed.filter((d) => d.kind === 'INVOICE');
  const notes = taxed.filter((d) => d.kind === 'CREDIT_NOTE');
  const originalLarge = (d: GstDocument) => isLarge(originals.find((o) => o.id === d.originalId) || d);

  const b2cs = new Map<string, { d: GstDocument; rt: number; t: Sums }>();
  for (const d of taxed.filter((x) => !x.buyer.gstin && !(x.kind === 'INVOICE' ? isLarge(x) : originalLarge(x)))) {
    for (const [rt, l] of ratesOf(d)) {
      const k = `${d.placeOfSupply}|${rt}`;
      const e = b2cs.get(k) || { d, rt, t: zero() };
      add(e.t, l, sign(d));
      b2cs.set(k, e);
    }
  }

  const nil = new Map<string, number>();
  const hsn = { b2b: new Map<string, any>(), b2c: new Map<string, any>() };
  for (const d of live) {
    const reg = !!d.buyer.gstin;
    for (const l of d.lines) {
      if (l.rate === 0) {
        const k = `INTR${inter(d) ? '' : 'A'}${reg ? 'B2B' : 'B2C'}`;
        nil.set(k, r2((nil.get(k) || 0) + sign(d) * l.taxable));
      }
      const into = reg ? hsn.b2b : hsn.b2c;
      const k = `${l.hsn}|${l.rate}|${l.unit}`;
      const h = into.get(k) || { hsn_sc: l.hsn, uqc: l.unit, qty: 0, rt: l.rate, t: zero() };
      h.qty = Math.round((h.qty + sign(d) * l.qty) * 1000) / 1000;
      add(h.t, l, sign(d));
      into.set(k, h);
    }
  }
  const hsnRows = (m: Map<string, any>) =>
    [...m.values()].map(({ t, ...h }, i) => ({ num: i + 1, ...h, txval: t.taxable, iamt: t.igst, camt: t.cgst, samt: t.sgst, csamt: 0 }));

  // Every number handed out, cancelled ones included, one run per series.
  const issued = (kind: string, doc_num: number) => {
    const runs = group(docs.filter((d) => d.kind === kind), (d) => d.number.slice(0, d.number.lastIndexOf('/')));
    return runs.length
      ? [{ doc_num, docs: runs.map(([, ds], i) => {
          const cancel = ds.filter((d) => d.cancelled).length;
          return { num: i + 1, from: ds[0].number, to: ds[ds.length - 1].number, totnum: ds.length, cancel, net_issue: ds.length - cancel };
        }) }]
      : [];
  };

  return {
    gstin: store.gstin,
    fp: `${period.slice(5, 7)}${period.slice(0, 4)}`,
    b2b: group(inv.filter((d) => d.buyer.gstin), (d) => d.buyer.gstin!).map(([ctin, ds]) => ({
      ctin,
      inv: ds.map((d) => ({ inum: d.number, idt: dmy(d.date), val: d.total, pos: d.placeOfSupply, rchrg: 'N', inv_typ: 'R', itms: itms(d) })),
    })),
    b2cl: group(inv.filter(isLarge), (d) => d.placeOfSupply).map(([pos, ds]) => ({
      pos,
      inv: ds.map((d) => ({ inum: d.number, idt: dmy(d.date), val: d.total, itms: itms(d) })),
    })),
    b2cs: [...b2cs.values()].map(({ d, rt, t }) => ({ sply_ty: inter(d) ? 'INTER' : 'INTRA', pos: d.placeOfSupply, typ: 'OE', rt, txval: t.taxable, ...tax(d, t), csamt: 0 })),
    cdnr: group(notes.filter((d) => d.buyer.gstin), (d) => d.buyer.gstin!).map(([ctin, ds]) => ({
      ctin,
      nt: ds.map((d) => ({ ntty: 'C', nt_num: d.number, nt_dt: dmy(d.date), val: d.total, pos: d.placeOfSupply, rchrg: 'N', inv_typ: 'R', itms: itms(d) })),
    })),
    cdnur: notes.filter((d) => !d.buyer.gstin && originalLarge(d)).map((d) => ({ typ: 'B2CL', ntty: 'C', nt_num: d.number, nt_dt: dmy(d.date), val: d.total, pos: d.placeOfSupply, itms: itms(d) })),
    nil: { inv: [...nil].map(([sply_ty, nil_amt]) => ({ sply_ty, nil_amt, expt_amt: 0, ngsup_amt: 0 })) },
    hsn: { hsn_b2b: hsnRows(hsn.b2b), hsn_b2c: hsnRows(hsn.b2c) },
    doc_issue: { doc_det: [...issued('INVOICE', 1), ...issued('CREDIT_NOTE', 5)] },
  };
}

/** Spreadsheets run a cell that starts like a formula, and names are typed by people. */
const cell = (v: string | number) => {
  const s = typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** One row per GST rate on each document. Credit notes are negative and cancelled ones are zero. */
export function salesRegister({ docs, originals }: Loaded): string {
  const out: (string | number)[][] = [
    ['Document', 'Number', 'Date', 'Status', 'Buyer', 'Buyer GSTIN', 'Place of supply', 'GST rate %', 'Taxable value', 'CGST', 'SGST/UTGST', 'IGST', 'Round off', 'Document total', 'Against invoice'],
  ];
  for (const d of docs) {
    const s = d.cancelled ? 0 : sign(d);
    const m = new Map<number, Sums>();
    for (const l of d.lines) { const t = m.get(l.rate) || zero(); add(t, l, 1); m.set(l.rate, t); }
    [...m].forEach(([rate, t], i) => {
      out.push([
        d.kind === 'INVOICE' ? 'Invoice' : 'Credit note', d.number, dmy(d.date), d.cancelled ? 'Cancelled' : 'Issued', d.buyer.name || '', d.buyer.gstin || '',
        `${d.placeOfSupply}-${GST_STATES[d.placeOfSupply] || ''}`, rate, ...TAX.map((k) => r2(s * t[k]) || 0),
        // Once per document, so the columns add up.
        i ? 0 : r2(s * d.roundOff) || 0, i ? 0 : r2(s * d.total) || 0,
        originals.find((o) => o.id === d.originalId)?.number || '',
      ]);
    });
  }
  return '\uFEFF' + out.map((r) => r.map(cell).join(',')).join('\r\n');
}

export function reportTotals({ live, docs, label, pending }: Loaded) {
  const t = zero();
  let total = 0;
  for (const d of live) { for (const l of d.lines) add(t, l, sign(d)); total = r2(total + sign(d) * d.total); }
  const count = (kind: string, ds: GstDocument[]) => ds.filter((d) => d.kind === kind).length;
  return {
    label,
    invoices: count('INVOICE', live),
    toBusinesses: live.filter((d) => d.kind === 'INVOICE' && d.buyer.gstin).length,
    creditNotes: count('CREDIT_NOTE', live),
    cancelled: docs.length - live.length,
    ...t,
    tax: r2(t.cgst + t.sgst + t.igst),
    total,
    pending,
  };
}

export async function reportFor(storeId: string, period: string) {
  const id = `${storeId}|${period}`;
  return { ...reportTotals(await load(id)), path: `/g/${signLink('g', id)}` };
}

export async function renderReport(id: string, token: string): Promise<string> {
  const data = await load(id);
  const t = reportTotals(data);
  const composition = data.live.length > 0 && data.live.every((d) => d.scheme === 'COMPOSITION');
  const m = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const row = (a: string, b: string | number) => `<tr><td>${a}</td><td class="r">${b}</td></tr>`;
  const table = (title: string, rows: any[]) => rows.length
    ? `<h2>${title}</h2><div class="scroll"><table><thead><tr><th>HSN</th><th>Unit</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">Taxable</th><th class="r">CGST</th><th class="r">SGST</th><th class="r">IGST</th></tr></thead><tbody>${rows
        .map((h) => `<tr><td>${esc(h.hsn_sc)}</td><td>${h.uqc}</td><td class="r">${h.qty}</td><td class="r">${h.rt}%</td><td class="r">${m(h.txval)}</td><td class="r">${m(h.camt)}</td><td class="r">${m(h.samt)}</td><td class="r">${m(h.iamt)}</td></tr>`)
        .join('')}</tbody></table></div>`
    : '';
  const g = gstr1(data);
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>GST sales, ${esc(t.label)} · ${esc(data.store?.name)}</title><style>
*{box-sizing:border-box}body{margin:0;background:#F4F5F1;color:#101317;font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}main{max-width:820px;margin:16px auto;background:#fff;padding:24px;border-radius:18px}
h1{font-size:22px;margin:0}h2{font-size:16px;margin:24px 0 4px}.muted{color:#5B6169;font-size:14px;margin:4px 0}table{width:100%;border-collapse:collapse;font-size:14px}th{text-align:left;font-size:12px;color:#5B6169}td,th{padding:7px 4px;border-bottom:1px solid #EEF0EB}.r{text-align:right;white-space:nowrap}
.btn{display:inline-block;background:#101317;color:#fff;text-decoration:none;padding:11px 16px;border-radius:12px;font-weight:700;margin:6px 8px 0 0}.warn{background:#FFF1D6;color:#8A5A00;padding:10px 14px;border-radius:12px}.scroll{overflow-x:auto}
</style></head><body><main><h1>${esc(data.store?.name)}</h1><p class="muted">GSTIN ${esc(data.store?.gstin || '')} · Sales for ${esc(t.label)}</p>
${t.pending ? `<p class="warn">${t.pending} ${t.pending === 1 ? 'sale has' : 'sales have'} no invoice yet, because an item has no HSN code or GST rate. Ask the shop to add it before filing.</p>` : ''}
<p>${composition ? '' : `<a class="btn" href="/g/${esc(token)}/gstr1.json">GSTR-1 file (JSON)</a>`}<a class="btn" href="/g/${esc(token)}/sales.csv">Sales register (Excel)</a></p>
<p class="muted">Please check the figures before filing. floq prepares them from the shop’s bills and does not file returns.</p>
<table><tbody>${row('Invoices', t.invoices)}${row('of which to GST-registered buyers', t.toBusinesses)}${row('Credit notes', t.creditNotes)}${row('Cancelled', t.cancelled)}
${row('Taxable value', m(t.taxable))}${row('CGST', m(t.cgst))}${row('SGST / UTGST', m(t.sgst))}${row('IGST', m(t.igst))}${row('<b>Total with GST</b>', `<b>${m(t.total)}</b>`)}</tbody></table>
<p class="muted">Credit notes are already taken off these totals.</p>
${table('HSN summary, sales to businesses', g.hsn.hsn_b2b)}${table('HSN summary, other sales', g.hsn.hsn_b2c)}</main></body></html>`;
}

export async function reportFile(id: string, file: string): Promise<{ name: string; type: string; body: string } | null> {
  const data = await load(id);
  const stem = `${data.store?.gstin || 'gst'}-${data.period}`;
  if (file === 'gstr1.json') return { name: `GSTR1-${stem}.json`, type: 'application/json', body: JSON.stringify(gstr1(data)) };
  if (file === 'sales.csv') return { name: `sales-${stem}.csv`, type: 'text/csv; charset=utf-8', body: salesRegister(data) };
  return null;
}
