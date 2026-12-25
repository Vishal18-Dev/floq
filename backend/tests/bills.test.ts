import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { createServer } from '../src/server';
import { seedDatabase } from '../src/db/seed';
import { queryOne } from '../src/db';
import { getTestAuthHeader } from './helpers';

// Nila Naturals — the seeded RETAIL store.
const headers = getTestAuthHeader('merchant_nila_03', 'store_nila_03');

describe('Bills — numbering, shared pages, payments, estimates, statements', () => {
  const app = createServer();
  beforeEach(async () => {
    await seedDatabase();
  });

  const sale = (body: any) =>
    request(app).post('/api/orders').set(headers).send({ source: 'STAFF_POS', ...body });

  it('numbers a counter sale only when shared, remembers the contact, and serves the page', async () => {
    const o = (await sale({ paymentMethod: 'UPI', immediatePayment: true, items: [{ packId: 'nprod_vco_0', sellUnit: 'UNIT', quantity: 2 }] })).body.order;
    expect(o.invoiceNumber).toBeUndefined();

    const s1 = await request(app).post(`/api/bills/${o.id}/share`).set(headers).send({ name: 'Priya S · Infosys', phone: '+91 98220 33114', email: 'p@x.in', via: 'BOTH' });
    expect(s1.status).toBe(200);
    const s2 = await request(app).post(`/api/bills/${o.id}/share`).set(headers).send({});
    expect(s2.body.number).toBe(s1.body.number); // same number on resend

    const c = await request(app).get('/api/bills/contacts/9822033114').set(headers);
    expect(c.body.contact).toEqual({ name: 'Priya S · Infosys', email: 'p@x.in', via: 'BOTH' });

    const page = await request(app).get(s1.body.path);
    expect(page.status).toBe(200);
    expect(page.text).toContain('Priya S · Infosys');
    expect(page.text).toContain(`No. ${s1.body.number}`);
    expect(page.text).toContain('Paid · UPI');

    const forged = await request(app).get(s1.body.path.slice(0, -2) + 'xx');
    expect(forged.status).toBe(404);
    // A bill token can't open a statement.
    expect((await request(app).get(s1.body.path.replace('/b/', '/s/'))).status).toBe(404);
  });

  it('records a part payment on a credit bill and keeps Dues in step', async () => {
    const before = Number((await queryOne('SELECT owes FROM credit_customers WHERE id = $1', ['ncust_4'])).owes);
    const o = (await sale({ paymentMethod: 'CREDIT', creditCustomerId: 'ncust_4', items: [{ packId: 'nprod_vco_0', sellUnit: 'UNIT', quantity: 2 }] })).body.order; // 640

    const tooMuch = await request(app).post(`/api/bills/${o.id}/payments`).set(headers).send({ amount: 700, method: 'UPI' });
    expect(tooMuch.status).toBe(400);

    const part = await request(app).post(`/api/bills/${o.id}/payments`).set(headers).send({ amount: 400, method: 'UPI' });
    expect(part.body).toEqual({ due: 240, customerOwes: before + 240 });

    await request(app).post(`/api/bills/${o.id}/share`).set(headers).send({});
    const list = (await request(app).get('/api/bills').set(headers)).body.bills;
    expect(list.find((b: any) => b.id === o.id)).toMatchObject({ kind: 'BILL', total: 640, due: 240 });

    // "Got paid" on Dues settles the rest of the account, bill included.
    await request(app).post('/api/retail/customers/ncust_4/paid').set(headers).send({});
    const after = await queryOne('SELECT amount_paid FROM orders WHERE id = $1', [o.id]);
    expect(Number(after.amount_paid)).toBe(640);
  });

  it('refuses a payment on a bill already paid at the counter', async () => {
    const o = (await sale({ paymentMethod: 'CASH', immediatePayment: true, items: [{ packId: 'nprod_vco_0', sellUnit: 'UNIT', quantity: 1 }] })).body.order;
    const r = await request(app).post(`/api/bills/${o.id}/payments`).set(headers).send({ amount: 10 });
    expect(r.status).toBe(400);
  });

  it('only moves bill numbering forward once a bill has gone out', async () => {
    const ok = await request(app).put('/api/bills/numbering').set(headers).send({ next: 1001 });
    expect(ok.body.nextNumber).toBe(1001);
    const o = (await sale({ paymentMethod: 'CASH', immediatePayment: true, items: [{ packId: 'nprod_vco_0', sellUnit: 'UNIT', quantity: 1 }] })).body.order;
    const s = await request(app).post(`/api/bills/${o.id}/share`).set(headers).send({});
    expect(s.body.number).toBe('1001');
    const back = await request(app).put('/api/bills/numbering').set(headers).send({ next: 5 });
    expect(back.status).toBe(400);
  });

  it('saves an estimate without touching stock and marks it billed later', async () => {
    const stock = Number((await queryOne('SELECT stock FROM product_packs WHERE id = $1', ['nprod_vco_0'])).stock);
    const e = await request(app).post('/api/bills/estimates').set(headers).send({
      lines: [{ name: 'Coconut oil 500 ml', qty: '10', rate: 320, amount: 3200 }],
      cart: { nprod_vco_0: 10 },
      total: 3200,
      customerName: 'Party order',
    });
    expect(e.status).toBe(201);
    expect(e.body.number).toBe('E-1');
    expect(Number((await queryOne('SELECT stock FROM product_packs WHERE id = $1', ['nprod_vco_0'])).stock)).toBe(stock);
    const page = await request(app).get(e.body.path);
    expect(page.text).toContain('Estimate');
    await request(app).post(`/api/bills/estimates/${e.body.id}/converted`).set(headers).send({ orderId: 'x' });
    const list = (await request(app).get('/api/bills').set(headers)).body.bills;
    expect(list.find((b: any) => b.id === e.body.id).status).toBe('BILLED');
  });

  it('builds a month statement and an unpaid statement with the balance to pay', async () => {
    await sale({ paymentMethod: 'CREDIT', creditCustomerId: 'ncust_4', items: [{ packId: 'nprod_vco_0', sellUnit: 'UNIT', quantity: 1 }] });
    const owes = Number((await queryOne('SELECT owes FROM credit_customers WHERE id = $1', ['ncust_4'])).owes);
    const month = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Kolkata' }).slice(0, 7);
    for (const period of [month, 'unpaid']) {
      const s = await request(app).post('/api/bills/statements').set(headers).send({ customerId: 'ncust_4', period });
      const page = await request(app).get(s.body.path);
      expect(page.status).toBe(200);
      expect(page.text).toContain('₹' + owes.toLocaleString('en-IN'));
    }
    const bad = await request(app).post('/api/bills/statements').set(headers).send({ customerId: 'ncust_4', period: '2026-13' });
    expect(bad.status).toBe(400);
  });

  it('opens a dues reminder link on a UPI pay button for what is owed right now', async () => {
    const owes = async () => Number((await queryOne('SELECT owes FROM credit_customers WHERE id = $1', ['ncust_4'])).owes);
    const buttons = (html: string) => html.match(/href="upi:[^"]*"/g) || [];
    await sale({ paymentMethod: 'CREDIT', creditCustomerId: 'ncust_4', items: [{ packId: 'nprod_vco_0', sellUnit: 'UNIT', quantity: 1 }] });
    await request(app).patch('/api/stores/settings').set(headers).send({ upiId: 'nila@upi' });
    const { path } = (await request(app).post('/api/bills/statements').set(headers).send({ customerId: 'ncust_4', period: 'unpaid' })).body;

    const first = (await request(app).get(path)).text;
    expect(buttons(first)).toHaveLength(2); // above the bills and below them
    for (const b of buttons(first)) {
      expect(b).toContain('pa=nila%40upi');
      expect(b).toContain(`am=${(await owes()).toFixed(2)}`);
    }

    // Same link after a part payment asks for the rest, and for nothing once cleared.
    await request(app).post('/api/retail/customers/ncust_4/paid').set(headers).send({ amount: 100, method: 'UPI' });
    expect(buttons((await request(app).get(path)).text)[0]).toContain(`am=${(await owes()).toFixed(2)}`);
    await request(app).post('/api/retail/customers/ncust_4/paid').set(headers).send({ method: 'UPI' });
    expect(buttons((await request(app).get(path)).text)).toHaveLength(0);
  });
});
