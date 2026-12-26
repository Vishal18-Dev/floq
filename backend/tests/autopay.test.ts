import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import crypto from 'crypto';
import request from 'supertest';
import { createServer } from '../src/server';
import { runMigrations } from '../src/db/migrate';
import { seedDatabase } from '../src/db/seed';
import { execute, query, queryOne } from '../src/db';
import { config } from '../src/config';
import { getTestAuthHeader } from './helpers';

const STORE = 'store_sharma_01';
const DAY = 86400000;
const sec = (ms: number) => Math.floor(ms / 1000);

describe('Automatic renewal', () => {
  let app: any;
  let calls: { method: string; path: string; body: any }[];
  let remote: Record<string, string>; // subscription id -> status, as Razorpay holds it
  let down: boolean;
  let clock = 1000;
  const saved = { ...config.razorpay };

  const status = async () => (await request(app).get('/api/subscription').set(getTestAuthHeader()).expect(200)).body;
  const start = (plan = 'monthly', tier?: string) => request(app).post('/api/subscription/autopay').set(getTestAuthHeader()).send({ plan, tier });
  const send = (body: object, secret = 'hook') => {
    const raw = JSON.stringify(body);
    return request(app).post('/api/webhooks/razorpay').set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', crypto.createHmac('sha256', secret).update(raw).digest('hex')).send(raw);
  };
  const event = (name: string, sub: object, payment?: object, created_at = ++clock) => ({
    event: `subscription.${name}`, created_at,
    payload: { subscription: { entity: { id: 'sub_1', ...sub } }, ...(payment ? { payment: { entity: payment } } : {}) },
  });
  const charge = (id: string, from: number, to: number) =>
    event('charged', { status: 'active', current_start: sec(from), current_end: sec(to) }, { id, amount: 9900 });
  const setSub = (row: { status: string; trial?: number; end?: number }) =>
    execute('UPDATE subscriptions SET status=$1, trial_ends_at=$2, current_period_end=$3 WHERE store_id=$4', [
      row.status,
      row.trial === undefined ? null : new Date(row.trial).toISOString(),
      row.end === undefined ? null : new Date(row.end).toISOString(),
      STORE,
    ]);

  beforeAll(async () => {
    vi.stubGlobal('fetch', async (url: string, init: any) => {
      if (down) throw new Error('network');
      const path = String(url).replace('https://api.razorpay.com/v1', '');
      calls.push({ method: init.method, path, body: init.body ? JSON.parse(init.body) : undefined });
      const reply = (body: object, code = 200) => new Response(JSON.stringify(body), { status: code });
      if (path === '/plans') return reply({ id: `plan_${calls.length}` });
      if (path === '/subscriptions') {
        const id = `sub_${Object.keys(remote).length + 1}`;
        remote[id] = 'created';
        return reply({ id, status: 'created', short_url: `https://rzp.io/i/${id}` });
      }
      const [, , id, action] = path.split('/');
      if (action === 'cancel') {
        if (remote[id] === 'cancelled') return reply({ error: { description: 'Subscription is not cancellable in cancelled status.' } }, 400);
        remote[id] = 'cancelled';
      }
      return reply({ id, status: remote[id] });
    });
    app = createServer();
    await runMigrations();
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    Object.assign(config.razorpay, saved);
  });
  beforeEach(async () => {
    Object.assign(config.razorpay, { keyId: 'key', keySecret: 'secret', webhookSecret: 'hook', allShops: true });
    calls = [];
    remote = {};
    down = false;
    await seedDatabase(true);
    await execute('DELETE FROM autopay_mandates', []);
    await execute('DELETE FROM autopay_plans', []);
    await execute('DELETE FROM subscription_payments', []);
    await execute('DELETE FROM subscriptions', []);
    await status(); // makes the shop's 7-day trial
  });

  it('is off, and refuses every webhook, until the Razorpay keys are set', async () => {
    config.razorpay.webhookSecret = '';
    expect((await status()).autopay).toMatchObject({ available: false, on: false });
    expect((await start()).status).toBe(503);
    expect((await send(event('activated', { status: 'active' }), '')).status).toBe(401);
    expect(calls).toEqual([]);
  });

  it('is offered only to test shops until it is opened to all', async () => {
    config.razorpay.allShops = false;
    expect((await status()).autopay.available).toBe(false);
    await start().expect(503);
    expect(calls).toHaveLength(0);
    await execute('UPDATE stores SET is_test = true WHERE id = $1', [STORE]);
    expect((await status()).autopay.available).toBe(true);
    await start().expect(201);
  });

  it('first debit waits for the trial to end, and a second tap opens the same link', async () => {
    const trialEnd = Date.now() + 5 * DAY;
    await setSub({ status: 'trial', trial: trialEnd });
    const first = await start();
    expect(first.body).toEqual({ link: 'https://rzp.io/i/sub_1' });
    expect(calls[0]).toMatchObject({ path: '/plans', body: { period: 'monthly', item: { amount: 9900, currency: 'INR' } } });
    expect(calls[1].body.start_at).toBe(sec(trialEnd));
    expect((await start()).body).toEqual(first.body);
    expect(calls.length).toBe(2);
    expect((await status()).autopay.on).toBe(false); // not approved yet

    // Another plan: the first link must die, or both could take money.
    expect((await start('annual', 'standard')).body.link).toBe('https://rzp.io/i/sub_2');
    expect(calls.find((c) => c.path === '/plans' && c.body.period === 'yearly')!.body.item).toMatchObject({ name: 'floq Standard yearly plan', amount: 249900 });
    expect(remote.sub_1).toBe('cancelled');
  });

  it('a debit renews the plan once, by the calendar, and keeps leftover days', async () => {
    await start();
    expect((await send(event('authenticated', { status: 'authenticated' }))).status).toBe(200);
    expect((await status()).autopay).toMatchObject({ on: true, plan: 'monthly', amount: 99 });
    expect((await start()).status).toBe(409);

    const from = Date.now() + 3 * DAY;
    await setSub({ status: 'trial', trial: from });
    const paid = charge('pay_1', from, from + 31 * DAY);
    await send(paid);
    await send(paid);
    const sub = await status();
    expect(sub).toMatchObject({ status: 'active', plan: 'monthly', tier: 'basic', daysLeft: 34 });
    const rows = await query('SELECT * FROM subscription_payments');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'verified', period_end: sub.currentPeriodEnd });
    expect(Number(rows[0].amount)).toBe(99);
  });

  it('changing plan is paid now, and the days left keep their value', async () => {
    await setSub({ status: 'active', end: Date.now() + 100 * DAY });
    await execute(`UPDATE subscriptions SET tier='basic' WHERE store_id=$1`, [STORE]);
    await start('monthly', 'standard');
    expect(calls[1].body.start_at).toBeUndefined();
    await send(charge('pay_1', Date.now(), Date.now() + 30 * DAY));
    const sub = await status();
    expect(sub.tier).toBe('standard');
    expect(sub.daysLeft).toBeGreaterThanOrEqual(69); // 100 Basic days = 39.8 Standard days, plus 30
    expect(sub.daysLeft).toBeLessThanOrEqual(70);
  });

  it('sells only plans this shop can buy', async () => {
    expect((await start('monthly', 'premium')).status).toBe(400);
    expect((await start('monthly', 'early')).status).toBe(400); // joined after the new plans
    expect(calls).toEqual([]);
  });

  it('rejects a webhook that Razorpay did not sign', async () => {
    await start();
    expect((await send(charge('pay_x', Date.now(), Date.now() + 30 * DAY), 'wrong')).status).toBe(401);
    expect(await query('SELECT * FROM subscription_payments')).toEqual([]);
  });

  it('keeps the shop selling while a debit is retried, and stops once it has failed for good', async () => {
    await start();
    await send(event('activated', { status: 'active' }));
    await setSub({ status: 'active', end: Date.now() - 2 * DAY });
    await send(event('pending', { status: 'pending' }));
    expect(await status()).toMatchObject({ canSell: true, daysLeft: 0, autopay: { on: true, problem: 'RETRYING' } });
    await send(event('halted', { status: 'halted' }));
    expect(await status()).toMatchObject({ canSell: false, status: 'expired', autopay: { on: false, problem: 'FAILED' } });
    // An older event that arrives late changes nothing.
    await send(event('activated', { status: 'active' }, undefined, 1));
    expect((await status()).autopay.on).toBe(false);

    await send(event('activated', { status: 'active' }));
    await setSub({ status: 'active', end: Date.now() - 6 * DAY }); // no money for too long
    expect((await status()).canSell).toBe(false);
  });

  it('the owner can turn it off and keeps the paid days', async () => {
    await start();
    await send(charge('pay_1', Date.now(), Date.now() + 30 * DAY));
    const off = () => request(app).delete('/api/subscription/autopay').set(getTestAuthHeader());
    down = true;
    expect((await off()).status).toBe(503);
    expect((await status()).autopay.on).toBe(true);
    down = false;
    expect((await off()).status).toBe(200);
    expect(remote.sub_1).toBe('cancelled');
    expect(await status()).toMatchObject({ canSell: true, status: 'active', autopay: { on: false } });
  });

  it('deleting the account stops the debits first', async () => {
    await start();
    await send(event('activated', { status: 'active' }));
    const remove = () => request(app).delete('/api/auth/me').set(getTestAuthHeader()).send({ confirm: 'DELETE' });
    down = true;
    expect((await remove()).status).toBe(503);
    expect(await queryOne('SELECT id FROM stores WHERE id=$1', [STORE])).toBeTruthy();
    down = false;
    expect((await remove()).status).toBe(200);
    expect(remote.sub_1).toBe('cancelled');
    expect(await query('SELECT * FROM autopay_mandates')).toEqual([]);
  });
});
