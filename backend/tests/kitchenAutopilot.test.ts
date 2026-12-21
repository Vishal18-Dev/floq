import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { createServer } from '../src/server';
import { seedDatabase } from '../src/db/seed';
import { query, queryOne } from '../src/db';
import { getTestAuthHeader } from './helpers';
import { orderPrepMinutes, planLine, runKitchen } from '../src/services/kitchenLine';

const S1 = 'store_sharma_01';
const M1 = 'merchant_sharma_01';
const SLUG = 'sharma-breakfast-corner';
const MIN = 60000;

describe('kitchen line: the plan', () => {
  it('an order takes its slowest item, plus half a minute per extra piece, at most double', () => {
    const prep = (id?: string | null) => (id === 'chai' ? 2 : id === 'maggi' ? 6 : 5);
    expect(orderPrepMinutes([{ productId: 'chai', quantity: 1 }], prep)).toBe(2);
    expect(orderPrepMinutes([{ productId: 'chai', quantity: 3 }], prep)).toBe(3);
    expect(orderPrepMinutes([{ productId: 'chai', quantity: 1 }, { productId: 'maggi', quantity: 1 }], prep)).toBe(6.5);
    expect(orderPrepMinutes([{ productId: 'chai', quantity: 20 }], prep)).toBe(4);
  });

  it('in a rush, orders wait for a free slot, so later tokens get honest, later times', () => {
    const now = 1_000_000;
    const o = (id: string, i: number) => ({ id, status: 'ACCEPTED' as const, queuedAt: now + i, prepMs: 5 * MIN });
    const { plan, freeAt } = planLine([o('a', 0), o('b', 1), o('c', 2), o('d', 3), o('e', 4)], 2, now);
    expect(plan.get('a')).toEqual({ start: now, eta: now + 5 * MIN });
    expect(plan.get('b')).toEqual({ start: now, eta: now + 5 * MIN });
    expect(plan.get('c')!.eta).toBe(now + 10 * MIN);
    expect(plan.get('d')!.eta).toBe(now + 10 * MIN);
    expect(plan.get('e')!.eta).toBe(now + 15 * MIN);
    expect(freeAt).toEqual([now + 10 * MIN, now + 15 * MIN]);
  });

  it('orders already cooking keep their slot and their own start time', () => {
    const now = 1_000_000;
    const { plan } = planLine(
      [
        { id: 'late', status: 'ACCEPTED', queuedAt: now, prepMs: 4 * MIN },
        { id: 'cooking', status: 'PREPARING', queuedAt: now - 9 * MIN, startedAt: now - 3 * MIN, prepMs: 5 * MIN },
      ],
      1,
      now
    );
    expect(plan.get('cooking')!.eta).toBe(now + 2 * MIN);
    expect(plan.get('late')).toEqual({ start: now + 2 * MIN, eta: now + 6 * MIN });
  });
});

describe('kitchen autopilot: orders start, turn ready and clear themselves', () => {
  const app = createServer();
  const owner = getTestAuthHeader(M1, S1);
  let chai: string;

  beforeEach(async () => {
    await seedDatabase();
    chai = (await queryOne('SELECT id FROM products WHERE store_id = $1 AND is_available = true ORDER BY sort_order LIMIT 1', [S1])).id;
    await request(app).patch(`/api/products/${chai}`).set(owner).send({ prepMinutes: 2 }).expect(200);
    await request(app).patch('/api/stores/settings').set(owner).send({ kitchenAuto: true, kitchenSlots: 1, kitchenClearMinutes: 10 }).expect(200);
  });

  const sale = async () => {
    const r = await request(app).post('/api/orders').set(owner).send({ items: [{ productId: chai, quantity: 1 }], paymentMethod: 'CASH', immediatePayment: true });
    expect(r.status).toBe(201);
    expect(r.body.order.status).toBe('ACCEPTED');
    return r.body.order.id as string;
  };
  const get = async (id: string) => (await request(app).get(`/api/orders/${id}`).set(owner)).body.order;

  it('settings and the item cooking time are saved and come back', async () => {
    const s = (await request(app).get('/api/stores/current').set(owner)).body.settings;
    expect(s).toMatchObject({ kitchenAuto: true, kitchenSlots: 1, kitchenClearMinutes: 10 });
    const p = (await request(app).get('/api/products').set(owner)).body.products.find((x: any) => x.id === chai);
    expect(p.prepMinutes).toBe(2);
  });

  it('one slot: the first order cooks, the rest wait their turn, then each is called ready on time', async () => {
    const t0 = Date.now();
    const [a, b, c] = [await sale(), await sale(), await sale()];

    const step1 = await runKitchen(S1, new Date(t0));
    expect(step1.started).toBe(1);
    expect((await get(a)).status).toBe('PREPARING');
    expect((await get(b)).status).toBe('ACCEPTED');
    const etaA = new Date((await get(a)).readyEta).getTime();
    const etaC = new Date((await get(c)).readyEta).getTime();
    expect(etaA - t0).toBeGreaterThan(1.5 * MIN);
    expect(etaA - t0).toBeLessThan(2.5 * MIN);
    expect(etaC - t0).toBeGreaterThan(5.5 * MIN); // third in line: ~6 min, not 2

    const step2 = await runKitchen(S1, new Date(t0 + 2.2 * MIN));
    expect(step2.ready).toBe(1);
    const readyA = await get(a);
    expect(readyA.status).toBe('READY');
    expect(readyA.readyBy).toBe('AUTO');
    expect((await get(b)).status).toBe('PREPARING');

    // Handed out a while ago: off the queue.
    await query('UPDATE orders SET ready_at = $1 WHERE id = $2', [new Date(Date.now() - 11 * MIN).toISOString(), a]);
    const step3 = await runKitchen(S1, new Date(t0 + 2.3 * MIN));
    expect(step3.cleared).toBe(1);
    expect((await get(a)).status).toBe('COMPLETED');
  });

  it('+3 min on one order, and "kitchen behind" pushes everyone back', async () => {
    const t0 = Date.now();
    const a = await sale();
    const b = await sale();
    await runKitchen(S1, new Date(t0));
    const before = new Date((await get(b)).readyEta).getTime();

    const more = await request(app).post(`/api/orders/${a}/more-time`).set(owner).send({ minutes: 3 });
    expect(more.status).toBe(200);
    expect(more.body.order.extraMinutes).toBe(3);
    const afterMore = new Date((await get(b)).readyEta).getTime();
    expect(afterMore - before).toBeGreaterThan(2.5 * MIN); // b waits behind a

    const behind = await request(app).post('/api/orders/kitchen-behind').set(owner).send({ minutes: 5 });
    expect(behind.status).toBe(200);
    expect(behind.body.moved).toBe(1);
    const afterBehind = new Date((await get(b)).readyEta).getTime();
    expect(afterBehind - afterMore).toBeGreaterThan(4.5 * MIN);
  });

  it("the owner's Ready tap is a real Ready, and teaches the item's cooking time", async () => {
    const a = await sale();
    await runKitchen(S1);
    expect((await get(a)).status).toBe('PREPARING');
    // Cooked in 1 minute, not the 2 the owner guessed.
    await query('UPDATE orders SET preparing_at = $1 WHERE id = $2', [new Date(Date.now() - 1 * MIN).toISOString(), a]);
    const r = await request(app).patch(`/api/orders/${a}/status`).set(owner).send({ status: 'READY' });
    expect(r.status).toBe(200);
    expect(r.body.order.readyBy).toBe('TAP');
    const learned = Number((await queryOne('SELECT learned_prep_minutes FROM products WHERE id = $1', [chai])).learned_prep_minutes);
    expect(learned).toBeCloseTo(1.7, 1); // 2 * 0.7 + 1 * 0.3

    // Saving the item again with the same time (the app sends it all back) keeps the lesson.
    await request(app).patch(`/api/products/${chai}`).set(owner).send({ prepMinutes: 2, price: 15 }).expect(200);
    expect(Number((await queryOne('SELECT learned_prep_minutes FROM products WHERE id = $1', [chai])).learned_prep_minutes)).toBeCloseTo(1.7, 1);

    // A new usual time from the owner replaces what was learned.
    await request(app).patch(`/api/products/${chai}`).set(owner).send({ prepMinutes: 3 }).expect(200);
    expect((await queryOne('SELECT learned_prep_minutes FROM products WHERE id = $1', [chai])).learned_prep_minutes).toBeNull();
  });

  it('switched off: nothing moves on its own (the old taps stay in charge)', async () => {
    await request(app).patch('/api/stores/settings').set(owner).send({ kitchenAuto: false }).expect(200);
    const a = await sale();
    const step = await runKitchen(S1, new Date(Date.now() + 30 * MIN));
    expect(step).toEqual({ started: 0, ready: 0, cleared: 0, moved: 0 });
    expect((await get(a)).status).toBe('ACCEPTED');
  });

  it("customer page: shows the line's wait, the ready time, and an honest 'should be ready'", async () => {
    await query('UPDATE store_settings SET qr_enabled = true WHERE store_id = $1', [S1]);
    const t0 = Date.now();
    await sale();
    await sale();
    await runKitchen(S1, new Date(t0));
    const store = (await request(app).get(`/api/public/stores/${SLUG}`)).body;
    // Two orders of ~2 min on one stove, then the usual time for a new one.
    expect(store.qr.waitMinutes).toBeGreaterThanOrEqual(9);

    const placed = await request(app).post(`/api/public/stores/${SLUG}/orders`).send({ items: [{ productId: chai, quantity: 1 }], payMode: 'COUNTER' });
    expect(placed.status).toBe(201);
    const id = placed.body.order.id;
    await request(app).post(`/api/orders/${id}/qr-paid`).set(owner).send({ method: 'CASH' }).expect(200);
    await runKitchen(S1, new Date(t0));
    const view = (await request(app).get(`/api/public/orders/${id}`)).body;
    expect(view.order.readyEta).toBeTruthy();
    expect(new Date(view.order.readyEta).getTime() - t0).toBeGreaterThan(5 * MIN);

    await query("UPDATE orders SET status = 'PREPARING', preparing_at = $1 WHERE id = $2", [new Date(t0 - 3 * MIN).toISOString(), id]);
    await query("UPDATE orders SET status = 'COMPLETED' WHERE store_id = $1 AND id <> $2 AND status IN ('ACCEPTED','PREPARING')", [S1, id]);
    await runKitchen(S1);
    const done = (await request(app).get(`/api/public/orders/${id}`)).body;
    expect(done.order.status).toBe('READY');
    expect(done.order.readyBy).toBe('AUTO');
  });
});
