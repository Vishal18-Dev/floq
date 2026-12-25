import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import crypto from 'crypto';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { businessDate, shiftDate } from '@floq/utils';
import { createServer } from '../src/server';
import { runMigrations } from '../src/db/migrate';
import { seedDatabase } from '../src/db/seed';
import { execute, query, queryOne } from '../src/db';
import { config } from '../src/config';
import { getTestAuthHeader } from './helpers';

const OWNER = 'owner@example.com';
const CLIENT = 'test-client.apps.googleusercontent.com';
const STORE = 'store_sharma_01';
const DAY = 86400000;
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = (k: crypto.KeyObject, type: 'spki' | 'pkcs8') => k.export({ type, format: 'pem' } as any).toString();

/** A Google-style sign-in token; the test's key stands in for Google's. */
const googleToken = (over: Record<string, unknown> = {}, key = privateKey) =>
  jwt.sign(
    { email: OWNER, email_verified: true, aud: CLIENT, iss: 'https://accounts.google.com', ...over },
    pem(key, 'pkcs8'),
    { algorithm: 'RS256', keyid: 'k1', expiresIn: '1h' }
  );

describe('Owner dashboard', () => {
  let app: any;
  let cookie: string;
  const saved = { ...config.dashboard };

  const signIn = (credential: string) => request(app).post('/api/dashboard/session').send({ credential });
  const dash = async () => (await request(app).get('/api/dashboard').set('Cookie', cookie).expect(200)).body;
  const act = (id: string, action: string) => request(app).post(`/api/dashboard/payments/${id}/${action}`).set('Cookie', cookie);
  const pay = async (plan = 'monthly', upiReference?: string) =>
    (await request(app).post('/api/subscription/submit').set(getTestAuthHeader()).send({ plan, upiReference })).body.payment.id as string;
  const periodEnd = async () => (await queryOne('SELECT current_period_end FROM subscriptions WHERE store_id=$1', [STORE])).current_period_end;
  const callFor = async (id = STORE) => (await dash()).calls.find((c: any) => c.shopId === id);
  const setTrial = (days: number) =>
    execute(`UPDATE subscriptions SET status='trial', plan=NULL, current_period_end=NULL, trial_ends_at=$1 WHERE store_id=$2`, [
      new Date(Date.now() + days * DAY).toISOString(),
      STORE,
    ]);

  beforeAll(async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ k1: pem(publicKey, 'spki') })));
    config.dashboard.googleClientId = CLIENT;
    config.dashboard.emails = [OWNER];
    app = createServer();
    await runMigrations();
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    Object.assign(config.dashboard, saved);
  });
  beforeEach(async () => {
    await seedDatabase(true);
    await execute('DELETE FROM subscription_payments', []);
    await execute('DELETE FROM subscriptions', []);
    // A row per shop, as if its owner had opened the app.
    await request(app).get('/api/subscription').set(getTestAuthHeader()).expect(200);
    config.dashboard.emails = [OWNER];
    const res = await signIn(googleToken());
    expect(res.status).toBe(200);
    cookie = String(res.headers['set-cookie']).split(';')[0];
    expect(String(res.headers['set-cookie'])).toMatch(/HttpOnly.*SameSite=Strict/);
  });

  it('lets in only the listed, verified Google account', async () => {
    const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    expect((await signIn(googleToken({ email: 'someone@example.com' }))).status).toBe(403);
    expect((await signIn(googleToken({ email_verified: false }))).status).toBe(403);
    expect((await signIn(googleToken({ aud: 'another-app' }))).status).toBe(401);
    expect((await signIn(googleToken({ iss: 'https://evil.example' }))).status).toBe(401);
    expect((await signIn(googleToken({}, other))).status).toBe(401);
    expect((await signIn('rubbish')).status).toBe(401);
  });

  it('keeps data and approvals behind the sign-in, and shop logins out', async () => {
    const id = await pay();
    expect((await request(app).get('/api/dashboard')).status).toBe(401);
    expect((await request(app).post(`/api/dashboard/payments/${id}/approve`)).status).toBe(401);
    const shopToken = getTestAuthHeader().Authorization.slice(7);
    expect((await request(app).get('/api/dashboard').set('Cookie', `floq_admin=${shopToken}`)).status).toBe(401);
    // The dashboard session is no shop login either.
    const session = cookie.split('=')[1];
    expect((await request(app).get('/api/products').set('Authorization', `Bearer ${session}`).set('x-store-id', STORE)).status).toBe(401);
    // Taking the email off the list locks out a session that is still running.
    config.dashboard.emails = [];
    expect((await request(app).get('/api/dashboard').set('Cookie', cookie)).status).toBe(401);
  });

  it('approves a payment once, even when tapped twice', async () => {
    const id = await pay('monthly', 'UTR123');
    expect((await dash()).pending[0]).toMatchObject({ id, amount: 99, tier: 'basic', upiReference: 'UTR123', plan: 'monthly', sameShop: 1 });

    expect((await act(id, 'approve')).body.periodEnd).toBeTruthy();
    const end = await periodEnd();
    const again = await act(id, 'approve');
    expect(again.status).toBe(200);
    expect(again.body.periodEnd).toBeUndefined();
    expect(await periodEnd()).toBe(end);
    expect((await act(id, 'reject')).status).toBe(409);

    const after = await dash();
    expect(after.pending).toEqual([]);
    expect(after.numbers).toMatchObject({ payingShops: 1, collectedThisMonth: 99 });
    expect(after.shops.find((s: any) => s.id === STORE)).toMatchObject({ status: 'active', paid: true, daysLeft: 37 }); // 7 trial days + 30
    expect((await query(`SELECT * FROM audit_logs WHERE action='SUBSCRIPTION_APPROVED'`)).length).toBe(1);
  });

  it('keeps the unused trial days when a shop pays early', async () => {
    await setTrial(5);
    await act(await pay(), 'approve');
    expect((await dash()).shops.find((s: any) => s.id === STORE)).toMatchObject({ status: 'active', daysLeft: 35 });

    // Nothing left of the trial: the plan runs from the day it is approved.
    await setTrial(-2);
    await act(await pay(), 'approve');
    expect((await dash()).shops.find((s: any) => s.id === STORE)).toMatchObject({ status: 'active', daysLeft: 30 });
  });

  it('a second payment from the same shop adds to the first', async () => {
    const [a, b] = [await pay(), await pay()];
    expect((await dash()).pending.map((p: any) => p.sameShop)).toEqual([2, 2]);
    await act(a, 'approve');
    const first = Date.parse(await periodEnd());
    await act(b, 'approve');
    expect(Date.parse(await periodEnd()) - first).toBe(30 * DAY);
  });

  it('a payment that never came moves to the call list and can still be approved', async () => {
    const id = await pay();
    expect((await act(id, 'reject')).status).toBe(200);
    expect((await dash()).pending).toEqual([]);
    expect(await callFor()).toMatchObject({ reason: 'NOT_RECEIVED', paymentId: id, amount: 99 });
    expect((await act(id, 'approve')).status).toBe(200);
    expect((await callFor())?.reason).not.toBe('NOT_RECEIVED');
    expect((await act('nope', 'approve')).status).toBe(404);
  });

  it('puts shops on the call list for the right reason', async () => {
    const setBill = async (daysAgo: number) => {
      await execute('DELETE FROM orders WHERE store_id=$1', [STORE]);
      const res = await request(app).get('/api/products').set(getTestAuthHeader());
      await request(app).post('/api/orders').set(getTestAuthHeader())
        .send({ items: [{ productId: res.body.products[0].id, quantity: 1 }], paymentMethod: 'CASH', immediatePayment: true }).expect(201);
      await execute('UPDATE orders SET business_date=$1 WHERE store_id=$2', [shiftDate(businessDate(), -daysAgo), STORE]);
    };
    await setTrial(6);
    await setBill(0);
    expect(await callFor()).toBeUndefined();
    expect((await dash()).shops.find((s: any) => s.id === STORE).billsThisWeek).toBe(1);

    await setTrial(2.5);
    expect(await callFor()).toMatchObject({ reason: 'ENDING', days: 3 });
    // They already say they paid: that waits on us, so no call.
    await pay();
    expect(await callFor()).toBeUndefined();
    await execute('DELETE FROM subscription_payments', []);

    await setTrial(6);
    await setBill(4);
    expect(await callFor()).toMatchObject({ reason: 'QUIET', days: 4 });
    await setTrial(-2.5);
    expect(await callFor()).toMatchObject({ reason: 'ENDED', days: 2 });
    await setTrial(-9);
    expect(await callFor()).toBeUndefined();

    await setTrial(6);
    await execute('DELETE FROM orders WHERE store_id=$1', [STORE]);
    await execute('UPDATE stores SET created_at=$1 WHERE id=$2', [new Date(Date.now() - 2.5 * DAY).toISOString(), STORE]);
    expect(await callFor()).toMatchObject({ reason: 'NO_BILLS', days: 2 });
  });

  it('serves the page without data and refuses to be framed', async () => {
    const res = await request(app).get('/admin').expect(200);
    expect(res.text).toContain('floq admin');
    expect(res.headers['x-frame-options']).toBe('DENY');
  });
});
