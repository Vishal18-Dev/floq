import { describe, it, expect, beforeEach } from 'vitest';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { businessDate, businessDayRange } from '@floq/utils';
import { createServer } from '../src/server';
import { seedDatabase } from '../src/db/seed';
import { config } from '../src/config';
import { query, queryOne } from '../src/db';
import { getMonth, shiftMonth } from '../src/services/monthService';
import { analyticsService } from '../src/services/analyticsService';
import { getTestAuthHeader } from './helpers';

const S = 'store_nila_03';
const OIL = 'nprod_vco_0'; // 500 ml: sells 320, costs 240
const TURMERIC = 'nprod_tur'; // loose, 280 a kg
const owner = getTestAuthHeader('merchant_nila_03', S);
// Wednesday 16 Dec 2026, 3 pm IST.
const NOW = new Date('2026-12-16T09:30:00.000Z');

type Line = { product: string; pack?: string; qty: number; subtotal: number; cost?: number };

describe("the owner's month", () => {
  const app = createServer();

  const bill = async (date: string, hour: number, lines: Line[], o: { status?: string; total?: number } = {}) => {
    const id = crypto.randomUUID();
    const total = o.total ?? lines.reduce((n, l) => n + l.subtotal, 0);
    const at = new Date(Date.parse(businessDayRange(date).start) + ((hour + 20) % 24) * 3600000).toISOString();
    await query(
      `INSERT INTO orders (id, store_id, business_date, source, status, payment_status, ticket_number, subtotal, discount, total, created_at)
       VALUES ($1,$2,$3,'STAFF_POS',$4,'PAID',$5,$6,0,$6,$7)`,
      [id, S, date, o.status || 'COMPLETED', id.slice(0, 8), total, at]
    );
    for (const l of lines) {
      await query(
        `INSERT INTO order_items (id, order_id, product_id, pack_id, sell_unit, product_name_snapshot, unit_price_snapshot, quantity, subtotal, cost_snapshot)
         VALUES ($1,$2,$3,$4,$5,$6,1,$7,$8,$9)`,
        [crypto.randomUUID(), id, l.product, l.pack || null, l.pack || l.product === 'CUSTOM' ? 'UNIT' : 'GRAM', l.pack || l.product, l.qty, l.subtotal, l.cost ?? null]
      );
    }
  };
  const oil = (qty: number, cost?: number): Line => ({ product: 'nprod_vco', pack: OIL, qty, subtotal: qty * 320, cost });
  const turmeric = (grams: number, cost?: number): Line => ({ product: TURMERIC, qty: grams, subtotal: (grams * 280) / 1000, cost });

  beforeEach(async () => {
    await seedDatabase();
    await query('DELETE FROM queue_tickets WHERE store_id = $1', [S]);
    await query('DELETE FROM dues_entries WHERE store_id = $1', [S]);
    await query('DELETE FROM payments WHERE order_id IN (SELECT id FROM orders WHERE store_id = $1)', [S]);
    await query('DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE store_id = $1)', [S]);
    await query('DELETE FROM orders WHERE store_id = $1', [S]);
    await query("UPDATE products SET created_at = '2026-01-01T00:00:00.000Z' WHERE store_id = $1", [S]);
  });

  it('steps over year ends', () => {
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
  });

  it('compares with the same days of last month, up to the same time', async () => {
    await bill('2026-11-01', 5, [], { total: 100 });
    await bill('2026-11-16', 14, [], { total: 50 });
    await bill('2026-11-16', 18, [], { total: 900 }); // later than now
    await bill('2026-12-02', 10, [], { total: 120 });
    await bill('2026-12-02', 11, [], { total: 999, status: 'CANCELLED' });
    const m = await getMonth(S, undefined, NOW);
    expect(m).toMatchObject({ month: '2026-12', current: true, revenue: 120, orders: 1, end: '2026-12-31' });
    expect(m.previous).toEqual({ revenue: 150, orders: 2, end: '2026-11-16' });
    expect(m.days).toHaveLength(31);
    expect(m.days[1].revenue).toBe(120);
    const nov = await getMonth(S, '2026-11', NOW);
    expect(nov).toMatchObject({ current: false, revenue: 1050, hasEarlier: false, previous: null });
    expect(nov.slow).toBeUndefined();
  });

  it('does not compare a shop that started midway through last month', async () => {
    await bill('2026-11-05', 10, [], { total: 100 });
    await bill('2026-12-02', 10, [], { total: 100 });
    expect((await getMonth(S, undefined, NOW)).previous).toBeNull();
  });

  it('opens on the month that ended when today is the 1st', async () => {
    const first = new Date('2027-01-01T06:00:00.000Z');
    expect((await getMonth(S, undefined, first)).month).toBe('2026-12');
    expect((await getMonth(S, '2027-01', first)).month).toBe('2027-01');
  });

  it('stays inside last month on the 31st after a shorter month', async () => {
    await bill('2027-02-01', 10, [], { total: 100 });
    await bill('2027-02-28', 10, [], { total: 100 });
    await bill('2027-03-02', 10, [], { total: 70 });
    const m = await getMonth(S, undefined, new Date('2027-03-31T09:30:00.000Z'));
    expect(m.previous).toEqual({ revenue: 200, orders: 2, end: '2027-02-28' });
    expect(m.revenue).toBe(70);
  });

  it('counts profit only on items with a buying price, and loose goods by weight', async () => {
    await bill('2026-12-02', 10, [oil(2, 250), turmeric(500), { product: 'CUSTOM', qty: 1, subtotal: 40 }]);
    let m = await getMonth(S, undefined, NOW);
    expect(m.profit).toEqual({ profit: 140, onSales: 640, missing: [{ id: TURMERIC, name: 'Turmeric powder (loose)', loose: true, sold: 140 }] });

    // Adding the price fills in what was already sold: half a kilo at 200 costs 100.
    await request(app).put('/api/retail/buying-price').set(owner).send({ id: TURMERIC, loose: true, cost: 200 }).expect(200);
    m = await getMonth(S, undefined, NOW);
    expect(m.profit).toEqual({ profit: 180, onSales: 780, missing: [] });
  });

  it('keeps the buying price a bill was made with', async () => {
    await bill('2026-12-02', 10, [oil(1, 240)]);
    await request(app).put('/api/retail/buying-price').set(owner).send({ id: OIL, loose: false, cost: 300 }).expect(200);
    expect((await getMonth(S, undefined, NOW)).profit!.profit).toBe(80);
  });

  it('shows no profit when nothing sold has a buying price', async () => {
    await bill('2026-12-02', 10, [turmeric(1000)]);
    const m = await getMonth(S, undefined, NOW);
    expect(m.profit!.profit).toBeNull();
    expect(m.profit!.missing).toHaveLength(1);
  });

  it('adds up dues for the month', async () => {
    const who = (await queryOne('SELECT id FROM credit_customers WHERE store_id = $1', [S])).id;
    for (const [kind, amount, date] of [['CHARGE', 500, '2026-12-03'], ['CHARGE', 200, '2026-12-05'], ['PAYMENT', -300, '2026-12-06'], ['CHARGE', 999, '2026-11-30']]) {
      await query('INSERT INTO dues_entries (id, store_id, customer_id, kind, amount, business_date, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)', [crypto.randomUUID(), S, who, kind, amount, date, `${date}T06:00:00.000Z`]);
    }
    expect((await getMonth(S, undefined, NOW)).dues).toMatchObject({ given: 700, collected: 300 });
  });

  it('finds stock nobody bought for 30 days', async () => {
    await bill('2026-10-01', 10, [oil(1)]);
    await bill('2026-12-10', 10, [turmeric(100)]);
    const { slow } = await getMonth(S, undefined, NOW);
    const names = slow!.items.map((i) => i.name);
    expect(names).toContain('Virgin coconut oil 500 ml'); // last sold in October
    expect(names).not.toContain('Turmeric powder (loose)');
    expect(slow!.items.find((i) => i.id === OIL)!.value).toBe(34 * 240);
    expect(slow!.value).toBeGreaterThan(0);
  });

  it('says nothing about slow stock in a shop that has just started', async () => {
    await bill('2026-12-10', 10, [oil(1)]);
    expect((await getMonth(S, undefined, NOW)).slow).toBeUndefined();
  });

  it("ranks today's best sellers by money, not grams, and leaves unpriced items out of today's profit", async () => {
    const today = businessDate();
    await bill(today, 5, [turmeric(900), oil(2, 240)]);
    const sum = await analyticsService.getDailySummary(S, today);
    expect(sum.topProducts.map((t) => t.name)).toEqual([OIL, TURMERIC]);
    expect(sum).toMatchObject({ grossProfit: 160, itemsWithoutCost: 1 });
  });

  it('saves the real buying price on a loose sale', async () => {
    const sell = async () => {
      const res = await request(app).post('/api/orders').set(owner).send({ source: 'STAFF_POS', payMethod: 'CASH', items: [{ productId: TURMERIC, sellUnit: 'GRAM', quantity: 500 }] }).expect(201);
      return (await queryOne('SELECT cost_snapshot FROM order_items WHERE order_id = $1', [res.body.order.id])).cost_snapshot;
    };
    expect(await sell()).toBeNull();
    await request(app).put('/api/retail/buying-price').set(owner).send({ id: TURMERIC, loose: true, cost: 200 }).expect(200);
    expect(Number(await sell())).toBe(200);
  });

  it('gives food shops their sales, without profit or stock', async () => {
    const m = await getMonth('store_sharma_01');
    expect(m.profit).toBeUndefined();
    expect(m.dues).toBeUndefined();
  });

  it('is for owners and managers, and so are buying prices', async () => {
    // A real staff login, so this holds whether the role is read from the token or the database.
    await query(
      `INSERT INTO users (id, phone, name, role, merchant_id, store_ids_json, status, created_at)
       VALUES ('month_staff', '9000000001', 'Staff', 'STAFF', 'merchant_nila_03', $1, 'ACTIVE', $2)`,
      [JSON.stringify([S]), new Date().toISOString()]
    );
    const token = jwt.sign({ userId: 'month_staff', phone: '9000000001', merchantId: 'merchant_nila_03', storeIds: [S], role: 'STAFF' }, config.jwtSecret);
    const staff = { Authorization: `Bearer ${token}`, 'x-store-id': S };
    await request(app).get('/api/analytics/month').set(staff).expect(403);
    await request(app).put('/api/retail/buying-price').set(staff).send({ id: OIL, loose: false, cost: 1 }).expect(403);
    await request(app).put('/api/retail/buying-price').set(owner).send({ id: OIL, loose: false, cost: 0 }).expect(400);
    // Another shop's item.
    await request(app).put('/api/retail/buying-price').set(getTestAuthHeader()).send({ id: OIL, loose: false, cost: 1 }).expect(404);
    await request(app).get('/api/analytics/month?month=2026-13').set(owner).expect(400);
    const costs = (body: any) => body.products.flatMap((p: any) => p.packs).filter((k: any) => k.costPrice);
    expect(costs((await request(app).get('/api/products').set(owner)).body).length).toBeGreaterThan(0);
    expect(costs((await request(app).get('/api/products').set(staff)).body)).toHaveLength(0);
  });
});
