import { describe, it, expect, beforeEach } from 'vitest';
import crypto from 'crypto';
import request from 'supertest';
import { businessDate, businessDayRange, shiftDate } from '@floq/utils';
import { createServer } from '../src/server';
import { seedDatabase } from '../src/db/seed';
import { query, queryOne } from '../src/db';
import { forgetOldRegulars, goneQuiet, listRegulars, mobile } from '../src/services/regulars';
import { getTestAuthHeader } from './helpers';

const S1 = 'store_sharma_01';
const S2 = 'store_chaipoint_02';
const PHONE = '9811122233';

describe('regulars', () => {
  const app = createServer();
  const owner = getTestAuthHeader('merchant_sharma_01', S1);
  const other = getTestAuthHeader('merchant_chaipoint_02', S2);
  const today = businessDate();
  let n = 0;

  beforeEach(async () => { await seedDatabase(); });

  /** A paid bill `ago` days back, with items. */
  const sale = async (ago: number, items: string[] = ['Masala Chai'], extra: Record<string, string> = {}, store = S1) => {
    const id = crypto.randomUUID();
    const date = shiftDate(today, -ago);
    // Just after the day opens, so today's is never in the future.
    const at = new Date(Date.parse(businessDayRange(date).start) + 1000 * ++n).toISOString();
    await query(
      `INSERT INTO orders (id, store_id, business_date, source, status, payment_status, ticket_number, subtotal, discount, total, created_at, regular_id, credit_customer_id)
       VALUES ($1,$2,$3,'STAFF_POS',$4,'SUCCESS',$5,40,0,40,$6,$7,$8)`,
      [id, store, date, extra.status || 'COMPLETED', `r${n}`, at, extra.regular || null, extra.account || null]
    );
    for (const name of items) {
      await query(
        `INSERT INTO order_items (id, order_id, product_id, product_name_snapshot, unit_price_snapshot, quantity, subtotal) VALUES ($1,$2,$3,$4,20,1,20)`,
        [crypto.randomUUID(), id, name === 'Quick sale' ? 'CUSTOM' : 'p', name]
      );
    }
    return id;
  };
  const save = (orderId: string, body: object = {}, auth = owner) => request(app).post('/api/regulars/visits').set(auth).send({ orderId, phone: PHONE, ...body });
  const list = async () => (await request(app).get('/api/regulars').set(owner).expect(200)).body;
  const account = async (id: string, name: string, phone: string | null) =>
    query("INSERT INTO credit_customers (id, store_id, name, kind, phone, credit_limit, owes, created_at) VALUES ($1,$2,$3,'REGULAR',$4,0,0,$5)", [id, S1, name, phone, new Date().toISOString()]);

  it('remembers who a sale was for: visits by day, and what they usually have', async () => {
    const first = await save(await sale(5, ['Masala Chai', 'Samosa']), { name: ' Priya  K ' }).expect(200);
    expect(first.body.customer).toMatchObject({ name: 'Priya K', phone: PHONE, visits: 1, usual: [], regular: false, offersOk: false });
    await save(await sale(3, ['Masala Chai']));
    await save(await sale(3, ['Masala Chai'])); // twice in one day is one visit
    const r = await save(await sale(0, ['Bun', 'Quick sale']), { phone: `+91 ${PHONE}` }).expect(200);
    expect(r.body.customer).toMatchObject({ name: 'Priya K', visits: 3, usual: ['Masala Chai'], regular: true, quiet: false, daysSince: 0 });
    const known = await request(app).get(`/api/regulars/lookup/${PHONE}`).set(owner);
    expect(known.body.customer.name).toBe('Priya K');
    expect(known.body.customer.spent).toBeUndefined();
    const { customers } = await list();
    expect(customers).toHaveLength(1);
    expect(customers[0]).toMatchObject({ visits: 3, spent: 160, lastVisit: today });
  });

  it('refuses a bad number, a missing or cancelled sale, and another shop’s sale', async () => {
    const id = await sale(0);
    await save(id, { phone: '12345' }).expect(400);
    await save('nope').expect(404);
    await save(id, {}, other).expect(404);
    await save(await sale(0, [], { status: 'CANCELLED' })).expect(409);
    expect((await queryOne('SELECT COUNT(*) AS n FROM regulars')).n).toBe(0);
    expect([mobile('09811122233'), mobile('919811122233'), mobile('2212345678'), mobile('98111222334')]).toEqual([PHONE, PHONE, null, null]);
  });

  it('a cancelled bill is no longer a visit', async () => {
    const a = await sale(4);
    await save(a);
    await save(await sale(2));
    await query("UPDATE orders SET status = 'CANCELLED' WHERE id = $1", [a]);
    expect((await list()).customers[0].visits).toBe(1);
  });

  it('gone quiet follows each person’s own rhythm', () => {
    const at = (...ago: number[]) => ago.map((d) => shiftDate(today, -d));
    expect(goneQuiet(at(13, 12, 11, 9), today)).toBe(false); // daily, away 9 days
    expect(goneQuiet(at(13, 12, 11, 10), today)).toBe(true); // daily, away 10
    expect(goneQuiet(at(27, 20, 13), today)).toBe(false); // weekly, away 13
    expect(goneQuiet(at(28, 21, 14), today)).toBe(true); // weekly, away 14
    expect(goneQuiet(at(119, 89, 59), today)).toBe(false); // monthly
    expect(goneQuiet(at(120, 90, 60), today)).toBe(true);
    expect(goneQuiet(at(90, 80), today)).toBe(false); // twice isn't a regular
  });

  it('Dues accounts are in the list without typing anything, and one phone is one person', async () => {
    await account('c1', 'Imran Stores', `+91${PHONE}`);
    await account('c2', 'No Phone', null);
    await account('c3', 'Never Bought', '9800000001');
    for (const d of [60, 53, 46]) await sale(d, ['Chai'], { account: 'c1' });
    await sale(1, ['Chai'], { account: 'c2' });
    let { customers } = await list();
    expect(customers.map((c: any) => [c.id, c.name, c.visits, c.quiet, c.phone])).toEqual([
      ['acct_c1', 'Imran Stores', 3, true, PHONE],
      ['acct_c2', 'No Phone', 1, false, undefined],
    ]);
    await save(await sale(0));
    ({ customers } = await list());
    expect(customers).toHaveLength(2);
    expect(customers[0]).toMatchObject({ name: 'Imran Stores', visits: 4, account: true, quiet: false });
    // An account without a number can't be written to.
    await request(app).patch('/api/regulars/acct_c2').set(owner).send({ offersOk: true }).expect(400);
  });

  it('no message without a yes; then counts who came back', async () => {
    await account('c1', 'Priya', PHONE);
    for (const d of [60, 53, 46]) await sale(d, ['Chai'], { account: 'c1' });
    await request(app).post('/api/regulars/acct_c1/messages').set(owner).expect(403);
    await request(app).patch('/api/regulars/acct_c1').set(owner).send({ offersOk: true }).expect(200);
    const [c] = (await list()).customers;
    expect(c).toMatchObject({ offersOk: true, quiet: true });
    // Somebody else's shop can't touch them.
    await request(app).patch(`/api/regulars/${c.id}`).set(other).send({ offersOk: false }).expect(404);
    await request(app).post(`/api/regulars/${c.id}/messages`).set(other).expect(404);
    await request(app).post(`/api/regulars/${c.id}/messages`).set(owner).expect(201);
    let r = await list();
    expect(r.winBack).toEqual({ messaged: 1, cameBack: 0 });
    expect(r.customers[0].messagedAt).toBeTruthy();
    // They come back ten days later.
    await query("UPDATE regular_messages SET sent_at = $1", [new Date(Date.now() - 10 * 86400000).toISOString()]);
    await sale(0, ['Chai'], { account: 'c1' });
    r = await list();
    expect(r.winBack).toEqual({ messaged: 1, cameBack: 1 });
    // A later save that doesn't mention messages keeps their yes; an explicit no ends it.
    await save(await sale(0));
    expect((await list()).customers[0].offersOk).toBe(true);
    await save(await sale(0), { offersOk: false });
    await request(app).post(`/api/regulars/${c.id}/messages`).set(owner).expect(403);
  });

  it('removing somebody keeps the sales and forgets the number', async () => {
    const id = await sale(0);
    const { customer } = (await save(id, { offersOk: true })).body;
    await request(app).post(`/api/regulars/${customer.id}/messages`).set(owner).expect(201);
    await request(app).delete(`/api/regulars/${customer.id}`).set(other).expect(404);
    await request(app).delete(`/api/regulars/${customer.id}`).set(owner).expect(200);
    expect(await queryOne('SELECT regular_id, total FROM orders WHERE id = $1', [id])).toMatchObject({ regular_id: null });
    expect((await list()).customers).toEqual([]);
  });

  it('staff can save a number at the counter but not open the list', async () => {
    const staff = getTestAuthHeader('merchant_sharma_01', S1, 'STAFF');
    const r = await save(await sale(0), {}, staff);
    expect(r.status).toBe(200);
    expect(r.body.customer.spent).toBeUndefined();
    await request(app).get('/api/regulars').set(staff).expect(403);
  });

  it('is part of Standard', async () => {
    await query("UPDATE stores SET early_price = false WHERE id = $1", [S1]);
    await query('DELETE FROM subscriptions WHERE store_id = $1', [S1]);
    const now = Date.now();
    await query(
      "INSERT INTO subscriptions (store_id, status, plan, tier, trial_ends_at, current_period_end, updated_at) VALUES ($1,'active','monthly','basic',$2,$3,$2)",
      [S1, new Date(now - 86400000).toISOString(), new Date(now + 9 * 86400000).toISOString()]
    );
    expect((await request(app).get('/api/regulars').set(owner)).body.error).toBe('STANDARD_ONLY');
  });

  it('forgets a number after a year without a visit', async () => {
    for (const [id, phone, ago] of [['old', '9800000001', 400], ['seen', '9800000002', 30]] as const) {
      await query('INSERT INTO regulars (id, store_id, phone, created_at) VALUES ($1,$2,$3,$4)', [id, S1, phone, new Date(Date.now() - 500 * 86400000).toISOString()]);
      await sale(ago, ['Chai'], { regular: id });
    }
    expect(await forgetOldRegulars()).toBe(1);
    expect((await listRegulars(S1)).customers.map((c) => c.id)).toEqual(['seen']);
  });
});
