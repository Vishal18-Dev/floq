import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { financialYear, gstBreakup, gstinValid, rupeesInWords } from '@floq/utils';
import { createServer } from '../src/server';
import { seedDatabase } from '../src/db/seed';
import { execute, query, queryOne } from '../src/db';
import { orderEngine } from '../src/services/orderEngine';
import { getTestAuthHeader } from './helpers';

const STORE = 'store_nila_03';
const headers = getTestAuthHeader('merchant_nila_03', STORE);
const KA = '29AAGCB7383J1Z4';
const MH = '27AAPFU0939F1ZV';

describe('GST arithmetic', () => {
  it('checks the last character of a GSTIN', () => {
    expect(gstinValid(MH)).toBe(true);
    expect(gstinValid(KA)).toBe(true);
    expect(gstinValid('27AAPFU0939F1ZW')).toBe(false);
    expect(gstinValid('27AAPFU0993F1ZV')).toBe(false); // two digits swapped
  });
  it('starts a new financial year on 1 April', () => {
    expect(financialYear('2027-03-31')).toBe('26-27');
    expect(financialYear('2027-04-01')).toBe('27-28');
  });
  it('takes GST out of a price that includes it, with equal halves', () => {
    const b = gstBreakup([{ amount: 105, rate: 5 }, { amount: 99.99, rate: 18 }], { extra: false, interState: false });
    expect(b.total).toBe(204.99);
    expect(b.cgst).toBe(b.sgst);
    expect(b.lines[0]).toEqual({ taxable: 100, cgst: 2.5, sgst: 2.5, igst: 0 });
  });
  it('adds GST on top, after the discount, and rounds to the rupee', () => {
    const b = gstBreakup([{ amount: 1000, rate: 18 }, { amount: 500, rate: 5 }], { extra: true, interState: true, discount: 100 });
    expect(b.taxable).toBe(1400);
    expect(Number.isInteger(b.total)).toBe(true);
    expect(Math.round((b.taxable + b.igst + b.roundOff) * 100) / 100).toBe(b.total);
  });
  it('lines always add up to the total', () => {
    for (let i = 1; i < 400; i++) {
      const items = [{ amount: i * 1.37, rate: 5 }, { amount: i * 0.91, rate: 18 }, { amount: i * 3.03, rate: 0.25 }];
      const charged = items.reduce((a, x) => a + Math.round(x.amount * 100), 0) - 33;
      const b = gstBreakup(items, { extra: false, interState: i % 2 === 0, discount: 0.33 });
      expect(Math.round(b.total * 100)).toBe(charged);
      const lines = b.lines.reduce((a, l) => a + Math.round((l.taxable + l.cgst + l.sgst + l.igst) * 100), 0);
      expect(lines).toBe(charged);
    }
  });
  it('writes the amount in words', () => {
    expect(rupeesInWords(123456.5)).toBe('Rupees One Lakh Twenty Three Thousand Four Hundred Fifty Six and Fifty Paise only');
    expect(rupeesInWords(40)).toBe('Rupees Forty only');
  });
});

describe('GST invoices', () => {
  const app = createServer();
  const get = (p: string, h = headers) => request(app).get(p).set(h);
  const put = (p: string, b: object, h = headers) => request(app).put(p).set(h).send(b);
  const post = (p: string, b: object, h = headers) => request(app).post(p).set(h).send(b);
  const pack = (quantity: number, packId = 'nprod_vco_0') => ({ packId, sellUnit: 'UNIT', quantity });
  const sale = async (b: any) => {
    const r = await post('/api/orders', { source: 'STAFF_POS', immediatePayment: b.paymentMethod !== 'CREDIT', paymentMethod: 'CASH', ...b });
    return { status: r.status, error: r.body.message || r.body.error?.message || JSON.stringify(r.body), order: r.body.order };
  };
  const num = async (sql: string, p: any[]) => Number(Object.values((await queryOne(sql, p)) as any)[0]);
  const month = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 7);
  const fy = financialYear(`${month}-15`);

  const turnOn = async (extra: object = {}) => {
    await execute("UPDATE stores SET gstin = $1, address = '12 Mill Road' WHERE id = $2", [KA, STORE]);
    const ids = (await query('SELECT id FROM products WHERE store_id = $1', [STORE])).map((p: any) => p.id);
    expect((await put('/api/gst/products', { ids, hsn: '1513', rate: 5 })).status).toBe(200);
    const r = await put('/api/gst', { on: true, legalName: 'Nila Traders LLP', ...extra });
    if (r.status !== 200) throw new Error(JSON.stringify(r.body));
    expect(r.status).toBe(200);
    return r.body.gst;
  };
  const business = async (gstin = KA) =>
    (await post('/api/retail/customers', { name: 'Asha Stores', phone: '9822033114', kind: 'SHOP', gstin, address: '4 Market Street' })).body.customer;

  beforeEach(async () => { await seedDatabase(); });

  it('needs a GSTIN, an address and HSN codes before it turns on, and only the owner can', async () => {
    await execute('UPDATE stores SET gstin = NULL WHERE id = $1', [STORE]);
    expect((await put('/api/gst', { on: true })).status).toBe(400);
    await execute("UPDATE stores SET gstin = $1, address = '12 Mill Road' WHERE id = $2", [KA, STORE]);
    expect(JSON.stringify((await put('/api/gst', { on: true })).body)).toContain('HSN code and GST rate');
    expect((await put('/api/gst', { on: true }, getTestAuthHeader('merchant_nila_03', STORE, 'MANAGER'))).status).toBeGreaterThanOrEqual(401);
    expect((await turnOn()).nextNumber).toBe(`INV/${fy}/1`);
    // Neither can be cleared while invoices need them.
    expect((await get('/api/stores')).status).toBeLessThan(500);
  });

  it('is part of Standard, but a shop that moves to Basic keeps making its invoices', async () => {
    await turnOn();
    const o = (await sale({ items: [pack(1)] })).order;
    const past = new Date(Date.now() - 86400000).toISOString();
    const ahead = new Date(Date.now() + 86400000 * 20).toISOString();
    await get('/api/subscription');
    await execute('UPDATE stores SET early_price = false WHERE id = $1', [STORE]);
    await execute("UPDATE subscriptions SET tier = 'basic', status = 'active', trial_ends_at = $1, current_period_end = $2 WHERE store_id = $3", [past, ahead, STORE]);

    expect((await sale({ items: [pack(1)] })).order.invoiceNumber).toBe(`INV/${fy}/2`);
    expect((await put('/api/gst', { on: true, legalName: 'Nila LLP' })).status).toBe(200);
    expect((await get(`/api/gst/invoices/${o.id}`)).status).toBe(200);
    expect((await get(`/api/gst/report?period=${month}`)).status).toBe(200);

    expect((await put('/api/gst', { on: false })).status).toBe(200);
    const again = await put('/api/gst', { on: true });
    expect(again.status).toBe(402);
    expect(JSON.stringify(again.body)).toContain('Making GST invoices is part of the Standard plan');
  });

  it('leaves shops without GST exactly as they were', async () => {
    const o = (await sale({ items: [pack(1)] })).order;
    expect(o.invoiceNumber).toBeUndefined();
    expect(await num('SELECT COUNT(*) FROM gst_documents', [])).toBe(0);
  });

  it('gives every sale an invoice, numbered in a row', async () => {
    await turnOn();
    const a = (await sale({ items: [pack(2)] })).order;
    const b = (await sale({ items: [pack(1)] })).order;
    expect([a.invoiceNumber, b.invoiceNumber]).toEqual([`INV/${fy}/1`, `INV/${fy}/2`]);
    expect(a.total).toBe(640); // the price is unchanged
    const doc = await queryOne('SELECT * FROM gst_documents WHERE order_id = $1', [a.id]);
    expect([doc.taxable, doc.cgst, doc.sgst].map(Number)).toEqual([609.52, 15.24, 15.24]);

    const path = (await post(`/api/bills/${a.id}/share`, {})).body.path;
    const page = (await request(app).get(path)).text;
    for (const s of ['Tax invoice', `INV/${fy}/1`, KA, 'Nila Traders LLP', '1513', 'CGST', 'SGST', '609.52', 'Reverse charge', 'Karnataka (29)', 'Six Hundred Forty']) expect(page).toContain(s);
    expect((await put('/api/gst', { on: true, prefix: 'AB' })).status).toBe(409);
  });

  it('adds GST on top of shop orders, and charges IGST to another state', async () => {
    await turnOn({ wholesaleExtra: true });
    const c = await business(MH);
    expect(c).toMatchObject({ gstin: MH, stateCode: '27' });
    const counter = (await sale({ items: [pack(1)] })).order;
    expect(counter.total).toBe(320);
    const before = await num('SELECT owes FROM credit_customers WHERE id = $1', [c.id]);
    const o = (await sale({ paymentMethod: 'CREDIT', creditCustomerId: c.id, isWholesale: true, items: [pack(20)] })).order;
    const doc = await queryOne('SELECT * FROM gst_documents WHERE order_id = $1', [o.id]);
    expect(Number(doc.taxable)).toBe(o.subtotal);
    expect(Number(doc.cgst)).toBe(0);
    expect(Number(doc.igst)).toBe(Math.round(o.subtotal * 5) / 100);
    expect(o.total).toBe(Math.round(o.subtotal * 1.05));
    expect(await num('SELECT owes FROM credit_customers WHERE id = $1', [c.id])).toBe(before + o.total);
    const page = (await request(app).get((await post(`/api/bills/${o.id}/share`, {})).body.path)).text;
    for (const s of ['IGST', 'Maharashtra (27)', MH, '4 Market Street', 'Due by']) expect(page).toContain(s);
    expect(page).not.toContain('CGST');
  });

  it('refuses a mistyped GSTIN and a large sale with no buyer', async () => {
    await turnOn();
    expect((await post('/api/retail/customers', { name: 'X', gstin: '27AAPFU0939F1ZW', address: 'Y' })).status).toBe(400);
    expect((await post('/api/retail/customers', { name: 'X', gstin: MH })).status).toBe(400);
    const big = await sale({ items: [pack(200)] });
    expect(big.status).toBe(400);
    expect(big.error).toContain('50,000');
  });

  it('keeps an offline sale whose item has no HSN, and invoices it later', async () => {
    await turnOn();
    await execute('UPDATE products SET hsn = NULL WHERE id = $1', ['nprod_vco']);
    expect((await sale({ items: [pack(1)] })).status).toBe(400);
    // createdAt marks a sale that was already made without internet.
    await orderEngine.createOrder({ storeId: STORE, source: 'STAFF_POS', immediatePayment: true, paymentMethod: 'CASH', items: [pack(1)] as any, createdAt: new Date().toISOString() });
    const o = await queryOne('SELECT * FROM orders WHERE store_id = $1 AND gst_pending = true', [STORE]);
    expect(o).toBeTruthy();
    expect((await post(`/api/bills/${o.id}/share`, {})).status).toBe(409);
    expect((await get('/api/gst')).body.gst.pending).toBe(1);
    await put('/api/gst/products', { ids: ['nprod_vco'], hsn: '1513', rate: 5 });
    expect((await queryOne('SELECT invoice_number FROM orders WHERE id = $1', [o.id])).invoice_number).toBe(`INV/${fy}/1`);
  });

  it('cancels an invoice in its own month only, and keeps its number', async () => {
    await turnOn();
    const a = (await sale({ items: [pack(1)] })).order;
    await post(`/api/bills/${a.id}/cancel`, {});
    const b = (await sale({ items: [pack(1)] })).order;
    expect(b.invoiceNumber).toBe(`INV/${fy}/2`);
    await execute("UPDATE gst_documents SET doc_date = '2026-05-02' WHERE order_id = $1", [b.id]);
    const r = await post(`/api/bills/${b.id}/cancel`, {});
    expect(r.status).toBe(409);
    expect(JSON.stringify(r.body)).toContain('credit note');
    expect((await queryOne('SELECT status FROM orders WHERE id = $1', [b.id])).status).toBe('COMPLETED');
  });

  it('takes returns in parts that add up to the invoice, off dues first', async () => {
    await turnOn();
    const c = await business();
    const o = (await sale({ paymentMethod: 'CREDIT', creditCustomerId: c.id, items: [pack(3)] })).order; // 960
    await post(`/api/bills/${o.id}/payments`, { amount: 500, method: 'UPI' });
    const line = (await get(`/api/gst/invoices/${o.id}`)).body.invoice.lines[0];
    const s0 = await num('SELECT stock FROM product_packs WHERE id = $1', ['nprod_vco_0']);

    const back = (id: string, qty: number, more: object = {}) => post(`/api/gst/invoices/${o.id}/return`, { id, lines: [{ itemId: line.itemId, qty }], restock: true, refund: 'CASH', ...more });
    const one = await back('credit-note-1', 1);
    expect(one.body.note).toMatchObject({ number: `CN/${fy}/1`, total: 320, offDues: 320, refund: 0 });
    const again = await back('credit-note-1', 1); // a retry
    expect(again.body.note).toMatchObject({ number: `CN/${fy}/1`, repeated: true });
    expect(await num('SELECT owes FROM credit_customers WHERE id = $1', [c.id])).toBe(140);
    expect(await num('SELECT stock FROM product_packs WHERE id = $1', ['nprod_vco_0'])).toBe(s0 + 1);

    expect((await back('credit-note-2', 3)).status).toBe(400);
    const two = await back('credit-note-3', 2, { restock: false });
    expect(two.body.note).toMatchObject({ total: 640, offDues: 140, refund: 500 });
    expect(await num('SELECT stock FROM product_packs WHERE id = $1', ['nprod_vco_0'])).toBe(s0 + 1);
    expect(await num('SELECT amount FROM cash_outs WHERE store_id = $1 AND reason = $2', [STORE, `Refund CN/${fy}/2`])).toBe(500);
    const sums = await queryOne("SELECT SUM(taxable) AS t, SUM(cgst) AS c FROM gst_documents WHERE kind = 'CREDIT_NOTE'", []);
    const inv = await queryOne("SELECT taxable, cgst FROM gst_documents WHERE kind = 'INVOICE'", []);
    expect([Number(sums.t), Number(sums.c)]).toEqual([Number(inv.taxable), Number(inv.cgst)]);

    const page = (await request(app).get(one.body.note.path)).text;
    for (const s of ['Credit note', `CN/${fy}/1`, 'Against invoice', `INV/${fy}/1`]) expect(page).toContain(s);
    expect((await post(`/api/bills/${o.id}/cancel`, {})).status).toBe(409);
  });

  it('prints a bill of supply for a composition shop', async () => {
    await turnOn({ scheme: 'COMPOSITION' });
    const o = (await sale({ items: [pack(1)] })).order;
    const page = (await request(app).get((await post(`/api/bills/${o.id}/share`, {})).body.path)).text;
    expect(page).toContain('Bill of supply');
    expect(page).toContain('not eligible to collect tax on supplies');
    expect(page).not.toContain('CGST');
  });

  it('gives the accountant figures that agree with the invoices', async () => {
    await turnOn();
    const c = await business(MH);
    await execute('UPDATE products SET gst_rate = 0 WHERE id = $1', ['nprod_vco']);
    await sale({ items: [pack(1)] }); // 0%: nil rated
    await execute('UPDATE products SET gst_rate = 5 WHERE id = $1', ['nprod_vco']);
    await sale({ items: [pack(2)] });
    const cancelled = (await sale({ items: [pack(1)] })).order;
    await post(`/api/bills/${cancelled.id}/cancel`, {});
    const b2b = (await sale({ paymentMethod: 'CREDIT', creditCustomerId: c.id, items: [pack(3)] })).order;
    const line = (await get(`/api/gst/invoices/${b2b.id}`)).body.invoice.lines[0];
    await post(`/api/gst/invoices/${b2b.id}/return`, { id: 'credit-note-9', lines: [{ itemId: line.itemId, qty: 1 }], restock: true, refund: 'CASH' });

    const { report } = (await get(`/api/gst/report?period=${month}`)).body;
    expect(report).toMatchObject({ invoices: 3, toBusinesses: 1, creditNotes: 1, cancelled: 1, total: 320 + 640 + 960 - 320 });
    expect(Math.round((report.taxable + report.tax) * 100) / 100).toBe(report.total);
    const page = await request(app).get(report.path);
    expect(page.text).toContain('GSTR-1 file');
    const file = await request(app).get(`${report.path}/gstr1.json`);
    const g = JSON.parse(file.text);
    expect(g).toMatchObject({ gstin: KA, fp: month.slice(5) + month.slice(0, 4) });
    expect(g.b2b).toHaveLength(1);
    expect(g.b2b[0].inv[0]).toMatchObject({ val: 960, pos: '27', itms: [{ itm_det: { rt: 5, txval: 914.29, iamt: 45.71 } }] });
    expect(g.b2cs).toEqual([{ sply_ty: 'INTRA', pos: '29', typ: 'OE', rt: 5, txval: 609.52, camt: 15.24, samt: 15.24, csamt: 0 }]);
    expect(g.cdnr[0].nt[0]).toMatchObject({ ntty: 'C', val: 320 });
    expect(g.nil.inv).toEqual([{ sply_ty: 'INTRAB2C', nil_amt: 320, expt_amt: 0, ngsup_amt: 0 }]);
    expect(g.hsn.hsn_b2b[0]).toMatchObject({ hsn_sc: '1513', qty: 2 });
    expect(g.doc_issue.doc_det[0].docs[0]).toMatchObject({ totnum: 4, cancel: 1, net_issue: 3 });

    await execute("UPDATE gst_documents SET buyer_json = $1 WHERE order_id = $2", [JSON.stringify({ name: '=HYPERLINK("x")', state: '27', gstin: MH }), b2b.id]);
    const csv = (await request(app).get(`${report.path}/sales.csv`)).text;
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect((await request(app).get(`${report.path}x/gstr1.json`)).status).toBe(404);
    expect((await get('/api/gst/report?period=2026-13')).status).toBe(400);
    expect((await get('/api/gst/report?period=2026-05')).body.report.invoices).toBe(0);
  });

  it('keeps an issued invoice as it was when the shop changes', async () => {
    await turnOn();
    const o = (await sale({ items: [pack(1)] })).order;
    const path = (await post(`/api/bills/${o.id}/share`, {})).body.path;
    await execute("UPDATE stores SET name = 'New name', address = 'Elsewhere' WHERE id = $1", [STORE]);
    await execute("UPDATE products SET name = 'Renamed', gst_rate = 18 WHERE id = 'nprod_vco'", []);
    const page = (await request(app).get(path)).text;
    expect(page).toContain('12 Mill Road');
    expect(page).not.toContain('Renamed');
    expect(page).not.toContain('Elsewhere');
  });
});
