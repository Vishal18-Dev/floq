import { describe, it, expect, beforeEach } from 'vitest';
import crypto from 'crypto';
import request from 'supertest';
import { businessDate, businessDayRange, shiftDate } from '@floq/utils';
import { createServer } from '../src/server';
import { seedDatabase } from '../src/db/seed';
import { query, queryOne } from '../src/db';
import { forgetOldQrDevices, returningCustomers } from '../src/services/qrVisitors';
import { getTestAuthHeader } from './helpers';

const S1 = 'store_sharma_01';
const S2 = 'store_chaipoint_02';
const MON = '2026-12-14';
const SUN = '2026-12-20';

describe('returning QR customers', () => {
  const app = createServer();
  let n = 0;

  beforeEach(async () => {
    await seedDatabase();
    await query('UPDATE store_settings SET qr_enabled = true, qr_pay_at_counter = true');
    await query("INSERT INTO categories (id, store_id, name) VALUES ('c2', $1, 'Tea')", [S2]);
    await query("INSERT INTO products (id, store_id, category_id, name, price, is_available) VALUES ('p2', $1, 'c2', 'Chai', 15, true)", [S2]);
  });

  const place = async (store: string, headers: Record<string, string> = {}) => {
    const { slug } = await queryOne('SELECT slug FROM stores WHERE id = $1', [store]);
    const p = await queryOne('SELECT id FROM products WHERE store_id = $1 AND is_available = true LIMIT 1', [store]);
    const r = await request(app).post(`/api/public/stores/${slug}/orders`).set(headers).send({ items: [{ productId: p.id, quantity: 1 }], payMode: 'COUNTER' }).expect(201);
    const { qr_device } = await queryOne('SELECT qr_device FROM orders WHERE id = $1', [r.body.order.id]);
    return { r, device: qr_device as string | null, cookie: r.headers['set-cookie']?.[0] };
  };

  const past = async (device: string, date: string, status = 'COMPLETED') => {
    const at = new Date(Date.parse(businessDayRange(date).start) + 6 * 3600000).toISOString();
    await query(
      `INSERT INTO orders (id, store_id, business_date, source, status, payment_status, ticket_number, subtotal, discount, total, created_at, qr_device)
       VALUES ($1,$2,$3,'CUSTOMER_QR',$4,'SUCCESS',$5,10,0,10,$6,$7)`,
      [crypto.randomUUID(), S1, date, status, `v${++n}`, at, device]
    );
  };

  it('knows a phone that orders again, and keeps the code out of every answer', async () => {
    const a = await place(S1);
    expect(a.cookie).toMatch(/^floq_visitor=[0-9a-f]{32}; .*Path=\/api\/public;.*HttpOnly/);
    const cookie = a.cookie!.split(';')[0];
    const again = await place(S1, { cookie });
    expect(again.device).toBe(a.device);
    expect(again.cookie).toContain(cookie);
    expect((await place(S1)).device).not.toBe(a.device);
    // Not linked between shops, and the cookie itself is never stored.
    expect((await place(S2, { cookie })).device).not.toBe(a.device);
    expect(a.device).not.toBe(cookie.split('=')[1]);
    const list = await request(app).get('/api/orders').set(getTestAuthHeader('merchant_sharma_01', S1));
    expect(JSON.stringify([a.r.body, list.body])).not.toContain(a.device!);
  });

  it('sets nothing for a menu visit, or a browser that asks not to be tracked', async () => {
    expect((await request(app).get('/o/sharma-breakfast-corner')).headers['set-cookie']).toBeUndefined();
    expect((await request(app).get('/api/public/stores/sharma-breakfast-corner/products')).headers['set-cookie']).toBeUndefined();
    for (const h of [{ 'sec-gpc': '1' }, { dnt: '1' }]) {
      const r = await place(S1, h as any);
      expect([r.device, r.cookie]).toEqual([null, undefined]);
    }
    // A made-up cookie is replaced, not stored.
    expect((await place(S1, { cookie: 'floq_visitor=hello' })).cookie).toMatch(/^floq_visitor=[0-9a-f]{32};/);
  });

  it('counts who came back this week, and regulars who stopped', async () => {
    await past('back', shiftDate(MON, -20)); await past('back', MON);
    await past('sameweek', MON); await past('sameweek', SUN);
    await past('twiceaday', MON); await past('twiceaday', MON);
    await past('unpaid', shiftDate(MON, -10), 'CANCELLED'); await past('unpaid', MON);
    await past('new', SUN);
    for (const k of [-60, -50, -40]) await past('regular', shiftDate(MON, k));
    await past('once', shiftDate(MON, -60));
    // Later orders don't change a past week.
    await past('new', shiftDate(SUN, 1));
    expect(await returningCustomers(S1, MON, SUN)).toEqual({ ready: true, customers: 5, returned: 2, missingRegulars: 1 });
    expect(await returningCustomers(S2, MON, SUN)).toBeNull();
  });

  it('waits two weeks, and says nothing about a handful of customers', async () => {
    for (const d of ['a', 'b', 'c', 'd', 'e']) await past(d, MON);
    expect(await returningCustomers(S1, MON, SUN)).toEqual({ ready: false, readyOn: shiftDate(MON, 14) });
    await past('a', shiftDate(MON, 15));
    expect(await returningCustomers(S1, shiftDate(MON, 14), shiftDate(MON, 20))).toBeNull();
  });

  it('forgets codes after 180 days', async () => {
    const today = businessDate();
    await past('old', shiftDate(today, -182));
    await past('kept', shiftDate(today, -170));
    expect(await forgetOldQrDevices()).toBe(1);
    expect((await query("SELECT qr_device FROM orders WHERE qr_device IN ('old','kept')")).map((r: any) => r.qr_device)).toEqual(['kept']);
  });
});
