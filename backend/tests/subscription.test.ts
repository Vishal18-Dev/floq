import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import { createServer } from '../src/server';
import { runMigrations } from '../src/db/migrate';
import { seedDatabase } from '../src/db/seed';
import { execute } from '../src/db';
import { config } from '../src/config';

const ADMIN = config.adminKey;

async function newStore(app: any) {
  const ob = await request(app).post(`/api/admin/onboard-merchant`).set('x-admin-key', ADMIN).send({
    phone: '9333300000',
    pin: '4321',
    storeName: 'Paywall Test Store',
    mode: 'RETAIL',
    secondaryLanguage: 'hi',
    items: [{ name: 'Honey', nameLocal: 'शहद', price: 100, category: 'Products' }],
  });
  const token = (await request(app).post('/api/auth/login').send({ phone: '9333300000', pin: '4321' })).body.token;
  return { storeId: ob.body.storeId as string, token: token as string };
}

const auth = (app: any, method: 'get' | 'post', path: string, token: string, storeId: string) =>
  (request(app) as any)[method](path).set('Authorization', `Bearer ${token}`).set('x-store-id', storeId);

describe('Subscription paywall', () => {
  let app: any;
  beforeAll(async () => {
    app = createServer();
    await runMigrations();
  });
  beforeEach(async () => {
    await seedDatabase(true);
  });

  it('gates new sales on subscription status across the full lifecycle', async () => {
    const { storeId, token } = await newStore(app);
    const productId = (await auth(app, 'get', '/api/products', token, storeId)).body.products[0].id;
    const makeSale = () =>
      auth(app, 'post', '/api/orders', token, storeId).send({
        items: [{ productId, quantity: 1 }],
        paymentMethod: 'CASH',
        immediatePayment: true,
      });

    // New store starts on a trial and can sell.
    let status = await auth(app, 'get', '/api/subscription', token, storeId);
    expect(status.body.status).toBe('trial');
    expect(status.body.canSell).toBe(true);
    expect(status.body.prices.monthly).toBe(99);
    expect((await makeSale()).status).toBe(201);

    // Force the trial to have ended → sales blocked, reads still work.
    await execute('UPDATE subscriptions SET trial_ends_at = $1 WHERE store_id = $2', [
      new Date(Date.now() - 86400000).toISOString(),
      storeId,
    ]);
    status = await auth(app, 'get', '/api/subscription', token, storeId);
    expect(status.body.status).toBe('expired');
    expect(status.body.canSell).toBe(false);
    expect((await auth(app, 'get', '/api/products', token, storeId)).status).toBe(200); // reads open
    const blocked = await makeSale();
    expect(blocked.status).toBe(402);
    expect(blocked.body.error).toBe('SUBSCRIPTION_REQUIRED');

    // Merchant submits a manual UPI payment; admin verifies it → active again.
    const submit = await auth(app, 'post', '/api/subscription/submit', token, storeId).send({
      plan: 'monthly',
      upiReference: 'UTR123456',
    });
    expect(submit.status).toBe(201);
    const paymentId = submit.body.payment.id;

    const verify = await request(app)
      .post(`/api/admin/verify-subscription`).set('x-admin-key', ADMIN)
      .send({ paymentId });
    expect(verify.status).toBe(200);
    expect(verify.body.success).toBe(true);

    status = await auth(app, 'get', '/api/subscription', token, storeId);
    expect(status.body.status).toBe('active');
    expect(status.body.plan).toBe('monthly');
    expect(status.body.daysLeft).toBeGreaterThan(27);
    expect((await makeSale()).status).toBe(201);
  });
});

describe('Plans by business type', () => {
  let app: any;
  beforeAll(async () => { app = createServer(); await runMigrations(); });
  beforeEach(async () => { await seedDatabase(true); });

  const submit = (token: string, storeId: string, body: object) => auth(app, 'post', '/api/subscription/submit', token, storeId).send(body);

  it('shows the plans for the shop\'s own business type, with Premium not for sale', async () => {
    const { storeId, token } = await newStore(app);
    const shop = (await auth(app, 'get', '/api/subscription', token, storeId)).body;
    expect(shop.business).toBe('RETAIL');
    expect(shop.plans.map((p: any) => [p.tier, p.prices?.monthly, p.prices?.annual])).toEqual([
      ['basic', 99, 999], ['standard', 249, 2499], ['premium', undefined, undefined],
    ]);
    expect(shop.plans[0].features.join()).toContain('Dues book');

    await execute("UPDATE stores SET mode = 'FOOD' WHERE id = $1", [storeId]);
    const food = (await auth(app, 'get', '/api/subscription', token, storeId)).body;
    expect(food.business).toBe('FOOD');
    expect(food.plans[1].features.join()).toContain('QR ordering');
  });

  it('charges the server\'s price for the plan and records it once approved', async () => {
    const { storeId, token } = await newStore(app);
    const paid = await submit(token, storeId, { plan: 'annual', tier: 'standard', amount: 1 });
    expect(paid.body.payment).toMatchObject({ tier: 'standard', plan: 'annual', amount: 2499 });
    await request(app).post('/api/admin/verify-subscription').set('x-admin-key', ADMIN).send({ paymentId: paid.body.payment.id });
    expect((await auth(app, 'get', '/api/subscription', token, storeId)).body).toMatchObject({ status: 'active', tier: 'standard', plan: 'annual' });

    expect((await submit(token, storeId, { plan: 'monthly', tier: 'premium' })).status).toBe(400);
    expect((await submit(token, storeId, { plan: 'monthly', tier: 'early' })).status).toBe(400); // new shops can't take the old price
    expect((await submit(token, storeId, { plan: 'monthly' })).body.payment).toMatchObject({ tier: 'basic', amount: 99 }); // older app
  });

  it('keeps the old price for shops from before the plans', async () => {
    const { storeId, token } = await newStore(app);
    await execute('UPDATE stores SET early_price = true WHERE id = $1', [storeId]);
    const s = (await auth(app, 'get', '/api/subscription', token, storeId)).body;
    expect(s.prices).toEqual({ monthly: 49, annual: 499 });
    expect(s.plans[0]).toMatchObject({ tier: 'early', prices: { monthly: 49, annual: 499 } });
    expect((await submit(token, storeId, { plan: 'monthly' })).body.payment).toMatchObject({ tier: 'early', amount: 49 });
    expect((await submit(token, storeId, { plan: 'monthly', tier: 'standard' })).body.payment.amount).toBe(249);
  });
});

describe('Standard features on Basic', () => {
  let app: any;
  beforeAll(async () => { app = createServer(); await runMigrations(); });
  beforeEach(async () => { await execute('DELETE FROM staff_invites'); await seedDatabase(true); });

  const buy = async (token: string, storeId: string, tier: string, plan = 'monthly') => {
    const { body } = await auth(app, 'post', '/api/subscription/submit', token, storeId).send({ plan, tier });
    await request(app).post('/api/admin/verify-subscription').set('x-admin-key', ADMIN).send({ paymentId: body.payment.id });
    return (await auth(app, 'get', '/api/subscription', token, storeId)).body;
  };
  const endTrial = (storeId: string) =>
    execute('UPDATE subscriptions SET trial_ends_at = $1 WHERE store_id = $2', [new Date(Date.now() - 86400000).toISOString(), storeId]);
  /** What each locked door answers: month, QR ordering, autopilot, a statement, an invite after the first. */
  const doors = async (token: string, storeId: string) => {
    const patch = (body: object) => request(app).patch('/api/stores/settings').set('Authorization', `Bearer ${token}`).set('x-store-id', storeId).send(body);
    const invite = (phone: string) => auth(app, 'post', '/api/team/invites', token, storeId).send({ phone, role: 'STAFF' });
    const first = await invite('9333300011');
    const out = [
      (await auth(app, 'get', '/api/analytics/month', token, storeId)).status,
      (await patch({ qrEnabled: true })).status,
      (await patch({ kitchenAuto: true })).status,
      (await auth(app, 'post', '/api/bills/statements', token, storeId).send({ customerId: 'nobody', period: 'unpaid' })).status,
      (await invite('9333300012')).status,
    ];
    expect(first.status).toBeLessThan(300); // one helper is part of Basic
    return out;
  };
  const OPEN = [200, 200, 200, 404, 201];

  it('opens everything on the trial, locks on Basic, opens again on Standard', async () => {
    const { storeId, token } = await newStore(app);
    expect(await doors(token, storeId)).toEqual(OPEN);
    await execute('DELETE FROM staff_invites WHERE store_id = $1', [storeId]);

    // Paid for Basic early: the free days that are left still have everything.
    expect((await buy(token, storeId, 'basic')).hasStandard).toBe(true);
    await endTrial(storeId);
    expect((await auth(app, 'get', '/api/subscription', token, storeId)).body.hasStandard).toBe(false);
    expect(await doors(token, storeId)).toEqual([402, 402, 402, 402, 402]);
    const productId = (await auth(app, 'get', '/api/products', token, storeId)).body.products[0].id;
    const sell = (isWholesale: boolean) =>
      auth(app, 'post', '/api/orders', token, storeId).send({ items: [{ productId, quantity: 1 }], paymentMethod: 'CASH', immediatePayment: true, isWholesale });
    expect((await sell(true)).body.error).toBe('STANDARD_ONLY');
    expect((await sell(false)).status).toBe(201); // the counter never locks
    // Dues reminders are part of Basic, and so is their pay link.
    const customer = (await auth(app, 'post', '/api/retail/customers', token, storeId).send({ name: 'Meena', kind: 'REGULAR', owes: 50 })).body;
    expect((await auth(app, 'post', '/api/bills/pay-links', token, storeId).send({ customerId: (customer.customer || customer).id })).status).toBe(200);

    await execute('DELETE FROM staff_invites WHERE store_id = $1', [storeId]);
    expect((await buy(token, storeId, 'standard')).hasStandard).toBe(true);
    expect(await doors(token, storeId)).toEqual(OPEN);
  });

  it('closes the QR page on Basic without losing the shop\'s setting', async () => {
    const { storeId, token } = await newStore(app);
    await execute("UPDATE stores SET mode = 'FOOD' WHERE id = $1", [storeId]);
    await execute('UPDATE store_settings SET qr_enabled = true WHERE store_id = $1', [storeId]);
    const slug = (await auth(app, 'get', '/api/stores/current', token, storeId)).body.store.slug;
    const state = async () => (await request(app).get(`/api/public/stores/${slug}`)).body.qr.state;
    expect(await state()).toBe('OPEN');
    await buy(token, storeId, 'basic');
    await endTrial(storeId);
    expect(await state()).toBe('OFF');
    await buy(token, storeId, 'standard');
    expect(await state()).toBe('OPEN');
  });

  it('never locks a shop from before the plans', async () => {
    const { storeId, token } = await newStore(app);
    await execute('UPDATE stores SET early_price = true WHERE id = $1', [storeId]);
    await endTrial(storeId);
    expect((await buy(token, storeId, 'early')).hasStandard).toBe(true);
    expect((await buy(token, storeId, 'basic')).hasStandard).toBe(true);
    expect(await doors(token, storeId)).toEqual(OPEN);
  });

  it('keeps the value of the days left when the plan changes', async () => {
    const { storeId, token } = await newStore(app);
    await auth(app, 'get', '/api/subscription', token, storeId); // starts the trial that ends next
    await endTrial(storeId);
    expect((await buy(token, storeId, 'basic', 'annual')).daysLeft).toBe(365);
    // 365 Basic days at 99 are worth 145 Standard days at 249, plus the 30 just paid for.
    expect((await buy(token, storeId, 'standard')).daysLeft).toBe(176);
    expect((await buy(token, storeId, 'standard')).daysLeft).toBe(206); // same plan: days simply add up
  });
});
