import { GST_STATES, isUtgst, rupeesInWords } from '@floq/utils';
import { query, queryOne } from '../db';
import { billDue, esc, inr, labeler, loadShop, page, payBlock, Shop } from './billService';
import { GstDocument, mapDocument } from './gstService';

// The GST invoice, bill of supply and credit note a customer opens or gets as a
// PDF. Titles and tax words stay in English, as they are on the GST portal.

const money = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dmy = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
const state = (code: string) => `${GST_STATES[code] || code} (${code})`;
const pct = (n: number) => `${Number(n.toFixed(3))}%`;

/** What the law calls this document. */
export function titleOf(d: GstDocument): string {
  if (d.kind === 'CREDIT_NOTE') return 'Credit note';
  const taxed = d.lines.some((l) => l.rate > 0);
  if (d.scheme === 'COMPOSITION' || !taxed) return 'Bill of supply';
  // One document may carry taxed and exempt goods only for an unregistered buyer (rule 46A).
  return !d.buyer.gstin && d.lines.some((l) => l.rate === 0) ? 'Invoice-cum-bill of supply' : 'Tax invoice';
}

function body(d: GstDocument, shop: Shop, o: { buyerName?: string; discount: number; against?: GstDocument; after: string }): string {
  const roll = shop.layout.paper !== 'phone';
  const inter = d.placeOfSupply !== d.seller.state;
  const taxed = d.scheme === 'REGULAR' && d.lines.some((l) => l.rate > 0);
  const sg = isUtgst(d.placeOfSupply) ? 'UTGST' : 'SGST';
  const buyer = [
    `<b>${esc(o.buyerName || 'Walk-in customer')}</b>`,
    d.buyer.address ? esc(d.buyer.address) : '',
    d.buyer.phone ? esc(d.buyer.phone) : '',
    d.buyer.gstin ? `GSTIN ${esc(d.buyer.gstin)}` : '',
    d.buyer.gstin || d.buyer.address ? `State: ${esc(state(d.buyer.state))}` : '',
  ].filter(Boolean).join('<br>');
  const unit = (l: GstDocument['lines'][number]) => `${l.qty} ${l.unit === 'KGS' ? 'kg' : 'nos'}`;

  const slimRows = d.lines
    .map((l) => `<tr><td>${esc(l.name)}<br><span class="muted">HSN ${esc(l.hsn)}${taxed ? ` · GST ${pct(l.rate)}` : ''} · ${money(l.taxable / l.qty)} each</span></td><td class="r">${unit(l)}</td><td class="r">${money(l.taxable)}</td></tr>`)
    .join('');
  const slim = `<table><thead><tr><th>Item</th><th class="r">Qty</th><th class="r">${taxed ? 'Before GST' : 'Amount'}</th></tr></thead><tbody>${slimRows}</tbody></table>`;
  const rows = d.lines
    .map((l, i) => `<tr><td>${i + 1}</td><td>${esc(l.name)}</td><td>${esc(l.hsn)}</td><td class="r">${unit(l)}</td><td class="r">${money(l.taxable / l.qty)}</td><td class="r">${money(l.taxable)}</td>${
      !taxed ? '' : inter
        ? `<td class="r">${money(l.igst)}<br><span class="muted">${pct(l.rate)}</span></td>`
        : `<td class="r">${money(l.cgst)}<br><span class="muted">${pct(l.rate / 2)}</span></td><td class="r">${money(l.sgst)}<br><span class="muted">${pct(l.rate / 2)}</span></td>`
    }<td class="r">${money(l.taxable + l.cgst + l.sgst + l.igst)}</td></tr>`)
    .join('');
  const wide = `<table><thead><tr><th>#</th><th>Item</th><th>HSN</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">${taxed ? 'Taxable' : 'Value'}</th>${
    !taxed ? '' : inter ? '<th class="r">IGST</th>' : `<th class="r">CGST</th><th class="r">${sg}</th>`
  }<th class="r">Total</th></tr></thead><tbody>${rows}</tbody></table>`;

  // Tax by rate: needed on the narrow roll, handy for the buyer's accountant on A4.
  const byRate = new Map<number, { taxable: number; cgst: number; sgst: number; igst: number }>();
  for (const l of d.lines) {
    const t = byRate.get(l.rate) || { taxable: 0, cgst: 0, sgst: 0, igst: 0 };
    byRate.set(l.rate, { taxable: t.taxable + l.taxable, cgst: t.cgst + l.cgst, sgst: t.sgst + l.sgst, igst: t.igst + l.igst });
  }
  const summary = !taxed ? '' : `<table><thead><tr><th>GST rate</th><th class="r">Taxable</th>${inter ? '<th class="r">IGST</th>' : `<th class="r">CGST</th><th class="r">${sg}</th>`}</tr></thead><tbody>${[...byRate]
    .sort((a, b) => a[0] - b[0])
    .map(([rate, t]) => `<tr><td>${rate ? pct(rate) : 'Exempt or 0%'}</td><td class="r">${money(t.taxable)}</td>${inter ? `<td class="r">${money(t.igst)}</td>` : `<td class="r">${money(t.cgst)}</td><td class="r">${money(t.sgst)}</td>`}</tr>`)
    .join('')}</tbody></table>`;

  const sum = (label: string, n: number) => `<tr><td>${label}</td><td class="r">${money(n)}</td></tr>`;
  const totals = `<table class="sums"><tbody>${taxed ? sum('Taxable value', d.taxable) + (inter ? sum('IGST', d.igst) : sum('CGST', d.cgst) + sum(sg, d.sgst)) : ''}${d.roundOff ? sum('Round off', d.roundOff) : ''}
<tr class="tot"><td>Total</td><td class="r">₹${money(d.total)}</td></tr></tbody></table>`;

  return `<style>.cols{display:flex;flex-wrap:wrap;gap:8px 32px;margin-top:10px}.cols>div{flex:1 1 ${roll ? '100%' : '220px'}}.sums{max-width:${roll ? 'none' : '320px'};margin-left:auto}.sign{text-align:right}.foot{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-end;gap:12px 24px}.foot>.sign{margin-left:auto}
tr{break-inside:avoid}.slim{display:none}@media(max-width:640px){.wide{display:none}.slim{display:block}}</style>
<h2>${titleOf(d)}</h2>${d.kind === 'INVOICE' ? '<p class="muted">Original for recipient</p>' : ''}
${d.cancelled ? '<p><span class="chip owe">Cancelled</span></p>' : ''}
<p class="muted">${d.seller.legalName ? `${esc(d.seller.legalName)}<br>` : ''}GSTIN ${esc(d.seller.gstin)} · ${esc(state(d.seller.state))}</p>
<div class="cols"><div><span class="muted">${d.kind === 'INVOICE' ? 'Invoice' : 'Credit note'} no.</span> <b>${esc(d.number)}</b><br><span class="muted">Date</span> ${dmy(d.date)}
${d.dueDate ? `<br><span class="muted">Due by</span> ${dmy(d.dueDate)}` : ''}${o.against ? `<br><span class="muted">Against invoice</span> ${esc(o.against.number)}, ${dmy(o.against.date)}` : ''}
<br><span class="muted">Place of supply</span> ${esc(state(d.placeOfSupply))}<br><span class="muted">Reverse charge</span> No</div>
<div><span class="muted">Bill to</span><br>${buyer}</div></div>
${d.scheme === 'COMPOSITION' ? '<p class="muted">Composition taxable person, not eligible to collect tax on supplies</p>' : ''}
${roll ? slim : `<div class="wide">${wide}</div><div class="slim">${slim}</div>`}
${o.discount ? `<p class="muted">Values are after a discount of ${inr(o.discount)}.</p>` : ''}
${totals}<p class="muted">${esc(rupeesInWords(d.total))}</p>${roll || byRate.size > 1 ? summary : `<div class="slim">${summary}</div>`}
${d.reason ? `<p class="muted">Reason: ${esc(d.reason)}</p>` : ''}
<div class="foot"><div>${o.after}</div><p class="sign">For ${esc(d.seller.legalName || d.seller.name)}<br><br><br><span class="muted">Authorised signatory</span></p></div>`;
}

/** The GST invoice for a sale, or null when it has a plain bill. */
export async function renderGstInvoice(orderId: string): Promise<string | null> {
  const row = await queryOne("SELECT * FROM gst_documents WHERE order_id = $1 AND kind = 'INVOICE'", [orderId]);
  if (!row) return null;
  const d = mapDocument(row);
  const o = await queryOne('SELECT * FROM orders WHERE id = $1', [orderId]);
  const shop = await loadShop(d.storeId, JSON.stringify(d.seller));
  if (!o || !shop) return null;
  const due = billDue(o);
  const L = labeler(shop.layout.lang);
  const notes = await query('SELECT number, total FROM gst_documents WHERE original_id = $1 ORDER BY seq ASC', [d.id]);
  const after = d.cancelled
    ? ''
    : `${notes.map((n: any) => `<p class="muted">Credit note ${esc(n.number)}: ${inr(Number(n.total))}</p>`).join('')}<p>${
        due > 0
          ? `<span class="chip owe">${L('due')} ${inr(due)}</span>`
          : `<span class="chip ok">${L('paid')}${o.pay_method === 'UPI' ? ' · UPI' : o.pay_method === 'CASH' ? ' · Cash' : ''}</span>`
      }</p>${await payBlock(shop, due, `Invoice ${d.number}`, L)}`;
  // A walk-in's name can be added when the invoice is sent; a named buyer is frozen.
  return page(shop, `Invoice ${d.number}`, body(d, shop, { buyerName: d.buyer.name || o.bill_to_name, discount: Number(o.discount || 0), after }), L);
}

export async function renderCreditNote(id: string): Promise<string | null> {
  const row = await queryOne("SELECT * FROM gst_documents WHERE id = $1 AND kind = 'CREDIT_NOTE'", [id]);
  if (!row) return null;
  const d = mapDocument(row);
  const against = await queryOne('SELECT * FROM gst_documents WHERE id = $1', [d.originalId]);
  const o = await queryOne('SELECT bill_to_name FROM orders WHERE id = $1', [d.orderId]);
  const shop = await loadShop(d.storeId, JSON.stringify(d.seller));
  if (!shop) return null;
  return page(shop, `Credit note ${d.number}`, body(d, shop, { buyerName: d.buyer.name || o?.bill_to_name, discount: 0, against: against && mapDocument(against), after: '' }), labeler(shop.layout.lang));
}
