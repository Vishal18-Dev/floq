import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { createServer } from '../src/server';
import { seedDatabase } from '../src/db/seed';
import { execute, query, queryOne } from '../src/db';
import { getTestAuthHeader } from './helpers';
import { businessDate } from '@floq/utils';
import { lessPendingStock, makeQueuedBill, pendingToday, plusPendingDues, QueuedBill, waitingText } from '../../apps/vendor/src/services/offlineBills';

// Nila Naturals, the seeded shop. Bills are built by the app's own code, then synced.
const STORE = 'store_nila_03';
const headers = getTestAuthHeader('merchant_nila_03', STORE);
const VCO = 'nprod_vco_0'; // ₹320, wholesale ₹280, 34 in stock

describe('Shop bills made without internet', () => {
  const app = createServer();
  let products: any[];
  let customers: any[];
  let n = 0;

  beforeEach(async () => {
    await seedDatabase();
    products = (await request(app).get('/api/products').set(headers)).body.products;
    customers = (await request(app).get('/api/retail/customers').set(headers)).body.customers;
  });

  const line = (key: string, qty: number, wholesale = false): any => {
    for (const product of products) {
      if (product.isLoose && product.id === key) return { key, entry: { product, loose: true }, qty, label: product.name, amount: Math.round((product.perKg * qty) / 1000) };
      const pack = (product.packs || []).find((k: any) => k.id === key);
      if (pack) return { key, entry: { product, pack, loose: false }, qty, label: `${product.name} ${pack.size}`, amount: (wholesale ? pack.wholesalePrice ?? pack.price : pack.price) * qty };
    }
    throw new Error(key);
  };
  const bill = (charge: any, lines: any[], now = new Date().toISOString()): QueuedBill =>
    makeQueuedBill({
      id: `sale_off_${++n}`, storeId: STORE, ticketNumber: `#K-${100 + n}`, now, lines,
      charge: { items: [], ...charge }, customer: customers.find((c) => c.id === charge.creditCustomerId),
    });
  const record = (order: QueuedBill) => ({ id: order.id, clientOrderId: order.id, storeId: STORE, order, payment: { method: order.payMethod }, clientTimestamp: order.createdAt });
  const sync = (orders: QueuedBill[], h = headers) => request(app).post('/api/sync/retail').set(h).send(JSON.parse(JSON.stringify({ storeId: STORE, records: orders.map(record) })));
  const stock = async (id = VCO) => Number((await queryOne('SELECT stock FROM product_packs WHERE id = $1', [id])).stock);
  const owes = async (id: string) => Number((await queryOne('SELECT owes FROM credit_customers WHERE id = $1', [id])).owes);

  it('a cash bill lands once, with stock, however often it is sent', async () => {
    const b = bill({ method: 'CASH', cashTendered: 1000 }, [line(VCO, 2), line('nprod_tur', 500)]);
    expect((await sync([b])).body).toMatchObject({ syncedOrderIds: [b.id], failedOrderIds: [] });
    expect((await sync([b])).body.syncedOrderIds).toEqual([b.id]);

    expect(await stock()).toBe(32);
    const o = await queryOne('SELECT * FROM orders WHERE id = $1', [b.id]);
    expect(Number(o.total)).toBe(b.total);
    expect(o).toMatchObject({ pay_method: 'CASH', payment_status: 'SUCCESS', status: 'COMPLETED', invoice_number: null });
    expect(Number(o.cash_tendered)).toBe(1000);
    const items = await query('SELECT pack_id, sell_unit, cost_snapshot FROM order_items WHERE order_id = $1', [b.id]);
    expect(items).toHaveLength(2);
    expect(items.map((i: any) => i.sell_unit).sort()).toEqual(['GRAM', 'UNIT']);
  });

  it('a bill that did reach the server before the signal dropped is not billed twice', async () => {
    const b = bill({ method: 'CREDIT', creditCustomerId: 'ncust_4' }, [line(VCO, 1)]);
    const before = await owes('ncust_4');
    const first = await request(app).post('/api/orders').set(headers).send({
      id: b.id, source: 'STAFF_POS', paymentMethod: 'CREDIT', creditCustomerId: 'ncust_4', items: [{ packId: VCO, sellUnit: 'UNIT', quantity: 1 }],
    });
    expect(first.status).toBe(201);
    expect((await sync([b])).body.syncedOrderIds).toEqual([b.id]);
    expect(await stock()).toBe(33);
    expect(await owes('ncust_4')).toBe(before + 320);
  });

  it('the first try and the sync arriving together still make one bill', async () => {
    const b = bill({ method: 'CREDIT', creditCustomerId: 'ncust_4' }, [line(VCO, 1)]);
    const before = await owes('ncust_4');
    const res = await Promise.all([sync([b]), sync([b])]);
    for (const r of res) expect(r.body.syncedOrderIds).toEqual([b.id]);
    expect(await stock()).toBe(33);
    expect(await owes('ncust_4')).toBe(before + 320);
  });

  it('a credit bill goes on the account, dated when it was sold, and gets the next number', async () => {
    const soldAt = new Date(Date.now() - 2 * 86400000).toISOString();
    await execute('UPDATE credit_customers SET oldest_due_at = $1 WHERE id = $2', [new Date().toISOString(), 'ncust_4']);
    const before = await owes('ncust_4');
    const b = bill({ method: 'CREDIT', creditCustomerId: 'ncust_4' }, [line(VCO, 1)], soldAt);
    await sync([b]);

    expect(await owes('ncust_4')).toBe(before + 320);
    const due = await queryOne('SELECT * FROM dues_entries WHERE order_id = $1', [b.id]);
    expect(due.business_date).toBe(businessDate(new Date(soldAt)));
    const o = await queryOne('SELECT * FROM orders WHERE id = $1', [b.id]);
    expect(o.payment_status).toBe('PENDING');
    expect(o.invoice_number).toMatch(/^\d+$/);
    // The debt is as old as the sale, not as the sync.
    expect((await queryOne('SELECT oldest_due_at FROM credit_customers WHERE id = $1', ['ncust_4'])).oldest_due_at).toBe(soldAt);
  });

  it('a wholesale order keeps the wholesale price and the shop it was for', async () => {
    const b = bill({ method: 'UPI', isWholesale: true, customerName: 'Ravi Stores' }, [line(VCO, 12, true)]);
    expect(b.total).toBe(280 * 12);
    await sync([b]);
    const o = await queryOne('SELECT * FROM orders WHERE id = $1', [b.id]);
    expect(Number(o.total)).toBe(280 * 12);
    expect(!!o.is_wholesale).toBe(true);
    expect(o.customer_name).toBe('Ravi Stores');
    expect(o.invoice_number).toMatch(/^\d+$/);
  });

  it('a shop order sold before the shop moved to Basic is still saved', async () => {
    await request(app).get('/api/subscription').set(headers).expect(200); // makes the row
    await execute("UPDATE stores SET early_price = false WHERE id = $1", [STORE]);
    await execute("UPDATE subscriptions SET tier = 'basic', status = 'active', trial_ends_at = NULL, current_period_end = $1 WHERE store_id = $2", [new Date(Date.now() + 86400000).toISOString(), STORE]);
    const live = await request(app).post('/api/orders').set(headers).send({ source: 'STAFF_POS', isWholesale: true, paymentMethod: 'CASH', items: [{ packId: VCO, sellUnit: 'UNIT', quantity: 1 }] });
    expect(live.body.error).toBe('STANDARD_ONLY');
    const b = bill({ method: 'CASH', isWholesale: true }, [line(VCO, 12, true)]);
    expect((await sync([b])).body.syncedOrderIds).toEqual([b.id]);
  });

  it('keeps the price the customer paid when the price changed meanwhile', async () => {
    const b = bill({ method: 'CASH' }, [line(VCO, 2), line('nprod_tur', 500)]);
    await execute('UPDATE product_packs SET price = 999 WHERE id = $1', [VCO]);
    await execute('UPDATE products SET per_kg = 999 WHERE id = $1', ['nprod_tur']);
    await sync([b]);
    expect(Number((await queryOne('SELECT total FROM orders WHERE id = $1', [b.id])).total)).toBe(b.total);
  });

  it('does not lose the money when the product or the account was deleted meanwhile', async () => {
    const made = (await request(app).post('/api/retail/customers').set(headers).send({ name: 'Meena', kind: 'REGULAR' })).body.customer;
    customers.push(made);
    const b = bill({ method: 'CREDIT', creditCustomerId: made.id }, [line(VCO, 1), line('nprod_tur', 500)]);
    await request(app).delete(`/api/retail/customers/${made.id}`).set(headers).expect(200);
    await execute('DELETE FROM product_packs WHERE id = $1', [VCO]);
    await request(app).delete('/api/products/nprod_tur').set(headers).expect(200);

    expect((await sync([b])).body.failedOrderIds).toEqual([]);
    expect(await owes(made.id)).toBe(b.total);
    expect((await queryOne('SELECT name FROM credit_customers WHERE id = $1', [made.id])).name).toBe('Meena');
  });

  it('a staff login cannot send credit or shop orders, and other bills still go', async () => {
    const credit = bill({ method: 'CREDIT', creditCustomerId: 'ncust_4' }, [line(VCO, 1)]);
    const shop = bill({ method: 'CASH', isWholesale: true }, [line(VCO, 1, true)]);
    const cash = bill({ method: 'CASH' }, [line(VCO, 1)]);
    await execute("UPDATE users SET role = 'STAFF' WHERE id = 'user_nila_owner'");
    const res = await sync([credit, shop, cash]);
    expect(res.body.syncedOrderIds).toEqual([cash.id]);
    expect(res.body.failedOrderIds).toEqual([credit, shop].map((b) => ({ id: b.id, reason: 'MANAGER_REQUIRED' })));
  });

  it('marks the estimate it was made from as billed', async () => {
    const e = (await request(app).post('/api/bills/estimates').set(headers).send({ lines: [{ name: 'Oil', qty: '1', amount: 320 }], cart: { [VCO]: 1 }, total: 320 })).body;
    const b = bill({ method: 'CASH', estimateId: e.id }, [line(VCO, 1)]);
    await sync([b]);
    expect(await queryOne('SELECT status, order_id FROM estimates WHERE id = $1', [e.id])).toMatchObject({ status: 'BILLED', order_id: b.id });
  });

  it('what the phone shows while waiting equals what the server says after', async () => {
    const orders = [
      bill({ method: 'CREDIT', creditCustomerId: 'ncust_4' }, [line(VCO, 3), line('nprod_tur', 250)]),
      bill({ method: 'CASH' }, [line(VCO, 40)]), // more than the shelf holds: stops at zero
    ];
    const pending: any[] = orders.map(record);
    const shelf = lessPendingStock(products, pending);
    const book = plusPendingDues(customers, pending);
    expect(pendingToday(pending)).toBe(orders[0].total + orders[1].total);
    await sync(orders);
    const after = (await request(app).get('/api/products').set(headers)).body.products;
    const shape = (ps: any[]) => ps.map((p) => [p.id, p.stockGrams, (p.packs || []).map((k: any) => k.stock)]);
    expect(shape(shelf)).toEqual(shape(after));
    const afterBook = (await request(app).get('/api/retail/customers').set(headers)).body.customers;
    expect(book.map((c: any) => [c.id, c.owes, c.oldestDueAt])).toEqual(afterBook.map((c: any) => [c.id, c.owes, c.oldestDueAt]));
  });

  it('tells the owner in plain words why bills are waiting', () => {
    expect(waitingText(1, false)).toBe('1 bill is saved on this phone. It goes to floq when the internet is back.');
    expect(waitingText(2, true, 'MANAGER_REQUIRED')).toContain('owner or a manager logs in');
  });
});
