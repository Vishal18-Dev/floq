import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';

vi.mock('../src/services/firebaseAuth', () => ({
  verifyFirebaseIdToken: async (token: string) => ({ phoneNumber: `+91${String(token).replace('otp:', '')}` }),
}));

import { createServer } from '../src/server';
import { seedDatabase } from '../src/db/seed';
import { execute, queryOne } from '../src/db';
import { getTestAuthHeader } from './helpers';

const STORE = 'store_nila_03';
const headers = getTestAuthHeader('merchant_nila_03', STORE);

describe('Retail: undoing mistakes and keeping the credit book right', () => {
  const app = createServer();
  beforeEach(async () => { await seedDatabase(); });

  const sale = (b: object) => request(app).post('/api/orders').set(headers).send({ source: 'STAFF_POS', immediatePayment: true, ...b });
  const cancel = (id: string) => request(app).post(`/api/bills/${id}/cancel`).set(headers);
  const owes = async (id: string) => Number((await queryOne('SELECT owes FROM credit_customers WHERE id = $1', [id])).owes);
  const stock = async (id: string) => Number((await queryOne('SELECT stock FROM product_packs WHERE id = $1', [id])).stock);
  const pack = (packId: string, quantity: number) => ({ packId, sellUnit: 'UNIT', quantity });

  it('cancelling a credit bill returns stock and clears it from dues, once', async () => {
    const [s0, o0] = [await stock('nprod_vco_0'), await owes('ncust_4')];
    const o = (await sale({ paymentMethod: 'CREDIT', creditCustomerId: 'ncust_4', immediatePayment: false, items: [pack('nprod_vco_0', 2)] })).body.order;
    expect(o.invoiceNumber).toMatch(/^\d+$/); // a credit sale always has a bill to collect against
    expect(await owes('ncust_4')).toBe(o0 + 640);

    expect((await cancel(o.id)).body.order.status).toBe('CANCELLED');
    await cancel(o.id); // second tap
    expect(await owes('ncust_4')).toBe(o0);
    expect(await stock('nprod_vco_0')).toBe(s0);

    const row = (await request(app).get('/api/bills').set(headers)).body.bills.find((b: any) => b.id === o.id);
    expect(row).toMatchObject({ status: 'CANCELLED', due: 0 });
    expect((await request(app).post(`/api/bills/${o.id}/payments`).set(headers).send({ amount: 10 })).status).toBe(400);
    expect((await request(app).get(row.path)).text).toContain('Cancelled');
  });

  it('cancelling an oversold line puts back only what was on the shelf', async () => {
    const s0 = await stock('nprod_vco_0');
    const o = (await sale({ paymentMethod: 'CASH', items: [pack('nprod_vco_0', s0 + 50)] })).body.order;
    expect(await stock('nprod_vco_0')).toBe(0);
    await cancel(o.id);
    expect(await stock('nprod_vco_0')).toBe(s0);
    expect((await request(app).get('/api/analytics/daily').set(headers)).body.revenue).toBe(0);
  });

  it('keeps bills that have money against them, and counted days', async () => {
    const credit = (await sale({ paymentMethod: 'CREDIT', creditCustomerId: 'ncust_1', items: [pack('nprod_vco_0', 1)] })).body.order;
    await request(app).post(`/api/bills/${credit.id}/payments`).set(headers).send({ amount: 5, method: 'CASH' });
    expect((await cancel(credit.id)).status).toBe(409);

    const cash = (await sale({ paymentMethod: 'CASH', items: [pack('nprod_vco_0', 1)] })).body.order;
    await execute("UPDATE orders SET business_date = '2020-01-01' WHERE id = $1", [cash.id]);
    expect((await cancel(cash.id)).status).toBe(409);
  });

  it('staff cannot cancel and another shop cannot see the bill', async () => {
    const o = (await sale({ paymentMethod: 'CASH', items: [pack('nprod_vco_0', 1)] })).body.order;
    expect((await request(app).post(`/api/bills/${o.id}/cancel`).set(getTestAuthHeader())).status).toBe(404);
  });

  it('refuses credit with no account, and an account from another shop', async () => {
    const res = await sale({ paymentMethod: 'CREDIT', items: [pack('nprod_vco_0', 1)] });
    expect(res.status).toBe(400);
    expect((await sale({ paymentMethod: 'CREDIT', creditCustomerId: 'nobody', items: [pack('nprod_vco_0', 1)] })).status).toBe(400);
  });

  it('paise stay exact through a sale and its payment', async () => {
    await execute('UPDATE product_packs SET price = 199.10 WHERE id = $1', ['nprod_vco_0']);
    const o = (await sale({ paymentMethod: 'CREDIT', creditCustomerId: 'ncust_1', items: [pack('nprod_vco_0', 3)] })).body.order;
    expect(o.total).toBe(597.3);
    const r = await request(app).post(`/api/bills/${o.id}/payments`).set(headers).send({ amount: 597.3, method: 'UPI' });
    expect(r.body.due).toBe(0);
  });

  it('adds a customer with old dues, edits the limit, and deletes only unused accounts', async () => {
    const add = await request(app).post('/api/retail/customers').set(headers).send({ name: 'Bala', kind: 'SHOP', owes: 1250.5, creditLimit: 5000 });
    expect(add.body.customer).toMatchObject({ owes: 1250.5, creditLimit: 5000 });
    const id = add.body.customer.id;
    const patch = await request(app).patch(`/api/retail/customers/${id}`).set(headers).send({ name: 'Bala Traders', creditLimit: 0 });
    expect(patch.body.customer).toMatchObject({ name: 'Bala Traders', creditLimit: 0, owes: 1250.5 });

    expect((await request(app).post(`/api/retail/customers/${id}/paid`).set(headers).send({ amount: 9999 })).status).toBe(400);
    expect((await request(app).post(`/api/retail/customers/${id}/paid`).set(headers).send({ amount: 250.5, method: 'CASH' })).body.customer.owes).toBe(1000);
    expect((await request(app).delete(`/api/retail/customers/${id}`).set(headers)).status).toBe(409);

    const spare = (await request(app).post('/api/retail/customers').set(headers).send({ name: 'Typo' })).body.customer.id;
    expect((await request(app).delete(`/api/retail/customers/${spare}`).set(headers)).status).toBe(200);
  });

  it('refuses a product without a price, and sets a counted stock', async () => {
    const cat = (await request(app).get('/api/products').set(headers)).body.categories[0].id;
    const bad = await request(app).post('/api/retail/products').set(headers).send({ name: 'Oil', categoryId: cat, pack: { size: '1 L', price: 0, stock: 5 } });
    expect(bad.status).toBe(400);
    await request(app).post('/api/retail/stock/count').set(headers).send({ lines: [{ packId: 'nprod_vco_0', qty: 3 }] });
    expect(await stock('nprod_vco_0')).toBe(3);
  });

  it('works out the selling pace from real sales', async () => {
    await sale({ paymentMethod: 'CASH', items: [pack('nprod_vco_0', 14)] });
    const p = (await request(app).get('/api/products').set(headers)).body.products.flatMap((x: any) => x.packs).find((k: any) => k.id === 'nprod_vco_0');
    expect(p.dailyRate).toBe(2); // 14 over a week
  });
});

describe('Bill numbers for a new shop', () => {
  const app = createServer();
  beforeEach(async () => { await seedDatabase(); });

  it('can start anywhere before the first bill, then only go forward', async () => {
    const set = (next: number) => request(app).put('/api/bills/numbering').set(headers).send({ next });
    expect((await set(500)).body.nextNumber).toBe(500);
    expect((await set(12)).body.nextNumber).toBe(12);
    expect((await set(0)).status).toBe(400);
    const o = await request(app).post('/api/orders').set(headers).send({ source: 'STAFF_POS', paymentMethod: 'CREDIT', creditCustomerId: 'ncust_1', items: [{ packId: 'nprod_vco_0', sellUnit: 'UNIT', quantity: 1 }] });
    expect(o.body.order.invoiceNumber).toBe('12');
    expect((await set(12)).status).toBe(400);
  });
});

describe('A shop set up on app 1.2.0', () => {
  const app = createServer();
  beforeEach(async () => { await seedDatabase(); });

  it('bills one case as one case, on bill number 1', async () => {
    const signup = await request(app).post('/api/signup').send({ idToken: 'otp:9811100077', storeName: 'Case Shop', mode: 'RETAIL' });
    const auth = { Authorization: `Bearer ${signup.body.token}`, 'x-store-id': signup.body.storeIds[0] };
    await request(app).post('/api/stores/seed').set(auth).send({
      creditEnabled: true,
      items: [{ name: 'Banana chips', packs: [{ size: 'Case of 24', price: 1680, stock: 6, caseQty: 24 }] }],
      customers: [{ name: 'Anand Stores', kind: 'SHOP', creditLimit: 0, owes: 0 }],
    });
    const item = (await request(app).get('/api/products').set(auth)).body.products[0].packs[0];
    expect(item.caseQty).toBeUndefined();
    const shop = (await request(app).get('/api/retail/customers').set(auth)).body.customers[0];
    const o = await request(app).post('/api/orders').set(auth).send({ source: 'STAFF_POS', paymentMethod: 'CREDIT', creditCustomerId: shop.id, items: [{ packId: item.id, sellUnit: 'UNIT', quantity: 1 }] });
    expect(o.body.order.total).toBe(1680);
    expect(o.body.order.invoiceNumber).toBe('1');
  });
});
