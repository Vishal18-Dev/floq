import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { businessDate, shiftDate } from '@floq/utils';
import { createServer } from '../src/server';
import { runMigrations } from '../src/db/migrate';
import { seedDatabase } from '../src/db/seed';
import { execute, query, queryOne } from '../src/db';
import { config } from '../src/config';
import { getMetrics } from '../src/services/metricsService';

const DAY = 86400000;
const iso = (days: number) => new Date(Date.now() + days * DAY).toISOString();

describe('Dashboard: shops, people and metrics', () => {
  let app: any;
  const saved = config.dashboard.emails;
  const cookie = () => `floq_admin=${jwt.sign({ email: 'me@example.com' }, config.jwtSecret, { audience: 'floq-dashboard' })}`;
  const call = (method: 'get' | 'post' | 'patch' | 'delete', path: string, body?: object) =>
    (request(app) as any)[method](`/api/dashboard${path}`).set('Cookie', cookie()).send(body);
  const login = (phone: string, pin: string) => request(app).post('/api/auth/login').send({ phone, pin });
  const shop = { storeName: 'Asha Bakery', ownerName: 'Asha', phone: '98111 00001', pin: '4321', mode: 'FOOD', city: 'Pune' };
  const make = async (over: object = {}) => (await call('post', '/shops', { ...shop, ...over }).expect(200)).body.id as string;
  const read = async (id: string) => (await call('get', `/shops/${id}`).expect(200)).body;

  beforeAll(async () => {
    config.dashboard.emails = ['me@example.com'];
    app = createServer();
    await runMigrations();
  });
  afterAll(() => { config.dashboard.emails = saved; });
  beforeEach(async () => {
    await seedDatabase(true);
    await execute('DELETE FROM deleted_shops');
    await execute('DELETE FROM subscription_payments');
    await execute('DELETE FROM subscriptions');
    await execute('UPDATE stores SET is_test = true'); // the seeded demo shops
  });

  it('every new route needs the sign-in', async () => {
    for (const [m, p] of [['get', '/metrics'], ['post', '/shops'], ['get', '/shops/x'], ['patch', '/shops/x'], ['delete', '/shops/x'], ['post', '/shops/x/free-days'], ['post', '/shops/x/people'], ['patch', '/people/x'], ['delete', '/people/x']] as const) {
      expect((await (request(app) as any)[m](`/api/dashboard${p}`).send({})).status, `${m} ${p}`).toBe(401);
    }
  });

  it('adds a shop its owner can log in to, and edits it', async () => {
    const id = await make();
    expect((await login('9811100001', '4321')).status).toBe(200);
    expect(await read(id)).toMatchObject({ name: 'Asha Bakery', city: 'Pune', phone: '9811100001', subscription: null, isTest: false });
    expect((await call('post', '/shops', { ...shop, storeName: 'Again' })).status).toBe(409);
    expect((await call('post', '/shops', { ...shop, phone: '123' })).status).toBe(400);

    await call('patch', `/shops/${id}`, { name: 'Asha Cakes', city: '', isTest: true }).expect(200);
    expect(await read(id)).toMatchObject({ name: 'Asha Cakes', city: '', isTest: true });
    expect((await call('patch', `/shops/${id}`, { name: '' })).status).toBe(400);
    expect((await call('get', '/shops/nope')).status).toBe(404);
  });

  it('manages the people: add, edit, new PIN, block, remove', async () => {
    const id = await make();
    await call('post', `/shops/${id}/people`, { name: 'Ravi', phone: '9811100002', role: 'STAFF', pin: '1111' }).expect(200);
    expect((await call('post', `/shops/${id}/people`, { name: 'X', phone: '9811100001', role: 'STAFF', pin: '1111' })).status).toBe(409);
    const session = (await login('9811100002', '1111')).body;
    const open = () => request(app).get('/api/products').set('Authorization', `Bearer ${session.token}`).set('x-store-id', id);
    expect((await open()).status).toBe(200);

    const [owner, ravi] = (await read(id)).people;
    await call('patch', `/people/${ravi.id}`, { name: 'Ravi K', phone: '9811100003', role: 'MANAGER', pin: '2222' }).expect(200);
    expect((await login('9811100002', '1111')).status).not.toBe(200);
    expect((await login('9811100003', '2222')).body).toMatchObject({ name: 'Ravi K', role: 'MANAGER' });
    // The number Ravi gave up can be used for someone new.
    await call('post', `/shops/${id}/people`, { name: 'Meena', phone: '9811100002', role: 'STAFF', pin: '3333' }).expect(200);
    expect((await login('9811100002', '3333')).body.name).toBe('Meena');

    await call('patch', `/people/${ravi.id}`, { blocked: true }).expect(200);
    expect((await open()).status).toBe(401);
    expect((await login('9811100003', '2222')).status).not.toBe(200);
    await call('patch', `/people/${ravi.id}`, { blocked: false }).expect(200);
    expect((await open()).status).toBe(200);

    expect((await call('patch', `/people/${owner.id}`, { role: 'STAFF' })).status).toBe(400);
    expect((await call('delete', `/people/${owner.id}`)).status).toBe(400);
    await call('delete', `/people/${ravi.id}`).expect(200);
    expect((await open()).status).toBe(401);
  });

  it('gives free days without counting them as revenue', async () => {
    const id = await make();
    await call('post', `/shops/${id}/free-days`, { days: 7 }).expect(200);
    expect((await read(id)).subscription).toMatchObject({ status: 'trial', daysLeft: 14 });
    await execute('UPDATE subscriptions SET trial_ends_at = $1 WHERE store_id = $2', [iso(-5), id]);
    await call('post', `/shops/${id}/free-days`, { days: 3 }).expect(200);
    expect((await read(id)).subscription).toMatchObject({ status: 'trial', daysLeft: 3 });
    expect((await call('post', `/shops/${id}/free-days`, { days: 0 })).status).toBe(400);
    expect((await getMetrics()).revenue).toMatchObject({ mrr: 0, payingShops: 0 });
  });

  it('deletes a shop only when its name is typed, and keeps nameless totals', async () => {
    const id = await make();
    await execute(`INSERT INTO subscription_payments (id, store_id, plan, amount, status, submitted_at, verified_at, period_end) VALUES ('p', $1, 'monthly', 49, 'verified', $2, $2, $3)`, [id, iso(-1), iso(29)]);
    expect((await call('delete', `/shops/${id}`, { confirm: 'asha' })).status).toBe(400);
    await call('delete', `/shops/${id}`, { confirm: 'Asha Bakery' }).expect(200);
    expect((await call('get', `/shops/${id}`)).status).toBe(404);
    expect((await login('9811100001', '4321')).status).not.toBe(200);

    const kept = await query('SELECT * FROM deleted_shops');
    expect(kept.length).toBe(1);
    expect(JSON.stringify(kept)).not.toMatch(/asha|98111/i);
    const m = await getMetrics();
    expect(m.revenue.collectedTotal).toBe(49);
    expect(m.usage).toMatchObject({ shops: 0, deletedShops: 1 });
  });

  it('works out revenue, churn, conversion and retention, without test shops', async () => {
    const history = async (n: number, joined: number, billDays: number[], trialEnds: number) => {
      const id = await make({ storeName: `Shop ${n}`, phone: `981110010${n}` });
      await execute('UPDATE stores SET created_at = $1 WHERE id = $2', [iso(joined), id]);
      await execute(`INSERT INTO subscriptions (store_id, status, trial_ends_at, updated_at) VALUES ($1, 'trial', $2, $2)`, [id, iso(trialEnds)]);
      for (const d of billDays) {
        await execute(
          `INSERT INTO orders (id, store_id, business_date, source, status, payment_status, ticket_number, subtotal, total, created_at) VALUES ($1, $2, $3, 'COUNTER', 'COMPLETED', 'PAID', '#1', 100, 100, $4)`,
          [`${id}${d}`, id, shiftDate(businessDate(), d), iso(d)]
        );
      }
      return id;
    };
    const paid = (id: string, plan: string, amount: number, from: number, days: number) =>
      execute(`INSERT INTO subscription_payments (id, store_id, plan, amount, status, submitted_at, verified_at, period_end) VALUES ($1, $2, $3, $4, 'verified', $5, $5, $6)`, [
        `${id}${from}`, id, plan, amount, iso(from), iso(from + days),
      ]);
    const a = await history(1, -70, [-65, -3, -2], -63);
    const b = await history(2, -70, [-60], -63);
    await history(3, -3, [-1], 4); // still on trial: not counted for conversion
    const c = await history(4, -40, [], -33);
    const test = await history(5, -70, [-1], -63);
    await call('patch', `/shops/${test}`, { isTest: true });
    await paid(a, 'annual', 600, -60, 365);
    await paid(b, 'monthly', 49, -60, 30); // stopped paying
    await paid(test, 'monthly', 49, -5, 30);
    expect(c).toBeTruthy();

    const m = await getMetrics();
    expect(m.revenue).toMatchObject({ mrr: 50, arr: 600, payingShops: 1, perPayingShop: 50, collectedTotal: 649, trialToPaid: { part: 2, of: 3 } });
    expect(m.usage).toMatchObject({ shops: 4, activeWeek: 2, sales30: 300, averageBill: 100, stillBilling30: { part: 1, of: 3 } });
    expect(m.months.reduce((n: number, x: any) => n + x.stoppedPaying, 0)).toBe(1);
    expect(m.months.reduce((n: number, x: any) => n + x.collected, 0)).toBe(649);
    expect(m.months[m.months.length - 1]).toMatchObject({ month: businessDate().slice(0, 7), mrr: 50, payingShops: 1 });
    expect(m.cohorts[0]).toMatchObject({ shops: 2 });
    expect(m.testShops).toBeGreaterThan(0);

    // The Today page leaves the test shop out too.
    const dash = (await call('get', '').expect(200)).body;
    expect(dash.numbers).toMatchObject({ totalShops: 4, payingShops: 1 });
    expect(dash.calls.some((x: any) => x.shopId === test)).toBe(false);
    expect(await queryOne('SELECT id FROM stores WHERE id = $1', [test])).toBeTruthy();
  });
});
