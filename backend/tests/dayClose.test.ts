import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { businessDate, businessDayRange, shiftDate } from '@floq/utils';
import { createServer } from '../src/server';
import { seedDatabase } from '../src/db/seed';
import { query, queryOne } from '../src/db';
import { nextOpening } from '../src/services/dayCloseService';
import { getTestAuthHeader } from './helpers';

const S1 = 'store_sharma_01';
const RETAIL = 'store_nila_03';

describe('closing the day', () => {
  const app = createServer();
  const owner = getTestAuthHeader('merchant_sharma_01', S1);
  const other = getTestAuthHeader('merchant_chaipoint_02', 'store_chaipoint_02');
  let item: any;

  const get = async (path: string, as = owner) => (await request(app).get(`/api/analytics/${path}`).set(as).expect(200)).body;
  const post = async (path: string, body: any = {}, code = 200, as = owner) =>
    (await request(app).post(`/api/analytics/${path}`).set(as).send(body).expect(code)).body;
  const sale = async (method: 'CASH' | 'UPI', quantity = 1) =>
    (await request(app).post('/api/orders').set(owner).send({ items: [{ productId: item.id, quantity }], paymentMethod: method, immediatePayment: true }).expect(201)).body.order;
  /** Move an order to `days` ago, at noon. */
  const backdate = async (id: string, days: number) => {
    const date = shiftDate(businessDate(), -days);
    const at = new Date(Date.parse(businessDayRange(date).start) + 8 * 3600000).toISOString();
    await query('UPDATE orders SET created_at = $1, business_date = $2 WHERE id = $3', [at, date, id]);
    await query('UPDATE payments SET created_at = $1 WHERE order_id = $2', [at, id]);
    return date;
  };

  beforeEach(async () => {
    await seedDatabase();
    await query('DELETE FROM queue_tickets WHERE store_id = $1', [S1]);
    await query('DELETE FROM payments WHERE order_id IN (SELECT id FROM orders WHERE store_id = $1)', [S1]);
    await query('DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE store_id = $1)', [S1]);
    await query('DELETE FROM orders WHERE store_id = $1', [S1]);
    item = await queryOne('SELECT id, price FROM products WHERE store_id = $1 AND is_available = true ORDER BY sort_order LIMIT 1', [S1]);
    item.price = Number(item.price);
  });

  it('past days fill themselves: a day nobody closed is still there', async () => {
    const a = await sale('CASH', 2);
    const b = await sale('UPI');
    const date = await backdate(a.id, 1);
    await backdate(b.id, 1);
    const days = (await get('history')).days;
    expect(days).toHaveLength(1);
    expect(days[0]).toMatchObject({ businessDate: date, orders: 2, revenue: item.price * 3, cashRevenue: item.price * 2, upiRevenue: item.price });
    expect(days[0].closedAt).toBeUndefined();
    // The past day and the daily summary agree.
    const daily = await get(`daily?date=${date}`);
    expect(daily).toMatchObject({ orders: 2, revenue: item.price * 3, cashRevenue: item.price * 2 });
  });

  it('counts the cash: start of day + cash sales - taken out, and shows short or extra', async () => {
    await sale('CASH', 3);
    await sale('UPI', 5);
    const out = await post('cash-out', { amount: 20, reason: 'Milk' }, 201);
    expect(out.cash).toMatchObject({ opening: 0, sales: item.price * 3, dues: 0, takenOut: 20, expected: item.price * 3 - 20 });
    const wrong = await post('cash-out', { amount: 500, reason: 'typo' }, 201);
    const id = wrong.cashOuts.find((c: any) => c.reason === 'typo').id;
    await request(app).delete(`/api/analytics/cash-out/${id}`).set(other).expect(404);
    await request(app).delete(`/api/analytics/cash-out/${id}`).set(owner).expect(200);

    const expected = 100 + item.price * 3 - 20;
    const { status } = await post('close-day', { openingCash: 100, countedCash: expected - 10, keptForTomorrow: 150 });
    expect(status).toMatchObject({ closed: true, closure: { expectedCash: expected, countedCash: expected - 10, keptForTomorrow: 150, ordersSince: 0 } });
    expect((await get('history')).days[0]).toMatchObject({ businessDate: businessDate(), expectedCash: expected, countedCash: expected - 10 });
  });

  it('what stays in the box is the next day\'s starting cash', async () => {
    await post('close-day', { countedCash: 0, keptForTomorrow: 300 });
    await query('UPDATE day_closures SET business_date = $1 WHERE store_id = $2', [shiftDate(businessDate(), -1), S1]);
    expect((await get('day-status')).cash).toMatchObject({ opening: 300, expected: 300 });
  });

  it('a sale after closing is counted and flagged, and reopening works', async () => {
    await sale('CASH');
    await post('close-day', { openingCash: 50, countedCash: 50 + item.price });
    await sale('CASH', 2);
    const s = await get('day-status');
    expect(s.closure).toMatchObject({ ordersSince: 1, revenueSince: item.price * 2 });
    expect((await get('history')).days[0].revenue).toBe(item.price * 3);

    expect(await post('reopen-day')).toMatchObject({ closed: false, closure: null, cash: { opening: 50 } });
    expect((await get('history')).days).toHaveLength(0);
    const again = await post('close-day', { countedCash: 50 + item.price * 3 });
    expect(again.status.closure).toMatchObject({ expectedCash: 50 + item.price * 3, ordersSince: 0 });
  });

  it('older apps that send {} still close the day and never wipe a count', async () => {
    await post('close-day', { openingCash: 10, countedCash: 10 });
    const r = await post('close-day', {});
    expect(r.success).toBe(true);
    expect(r.summary).toBeDefined();
    expect(r.status.closure).toMatchObject({ countedCash: 10, expectedCash: 10 });
  });

  it('finishes open tokens, including ones left from earlier days, but not another shop\'s', async () => {
    const a = await sale('CASH');
    const b = await sale('UPI');
    await backdate(a.id, 2);
    const before = await get('day-status');
    expect(before.carriedOverTokens).toBe(1);
    expect(before.openTokens.map((t: any) => [t.id, t.carried])).toEqual([[a.id, true], [b.id, false]]);
    expect(before.openTokens[0].items).toMatch(/^1 /);
    await post('finish-tokens', {}, 200, other);
    expect((await get('day-status')).openTokens).toHaveLength(2);
    expect((await post('finish-tokens')).openTokens).toHaveLength(0);
    expect((await queryOne('SELECT status FROM orders WHERE id = $1', [b.id])).status).toBe('COMPLETED');
  });

  it('pauses QR orders until the shop opens; the switch and Reopen bring them back early', async () => {
    await request(app).patch('/api/stores/settings').set(owner).send({ qrEnabled: true }).expect(200);
    const settings = async () => (await request(app).get('/api/stores/current').set(owner)).body.settings;
    const { status } = await post('close-day', { pauseQr: true });
    expect(status.qr).toMatchObject({ enabled: true, paused: true });
    expect(await settings()).toMatchObject({ qrPaused: true, qrPausedUntil: status.qr.resumesAt });
    const page = await request(app).get('/api/public/stores/sharma-breakfast-corner');
    expect(JSON.stringify(page.body)).toContain('PAUSED');

    const on = await request(app).patch('/api/stores/settings').set(owner).send({ qrPaused: false }).expect(200);
    expect(on.body.settings.qrPaused).toBe(false);

    await post('close-day', { pauseQr: true });
    expect((await post('reopen-day')).qr.paused).toBe(false);

    // Morning comes: nobody has to switch it on.
    await post('close-day', { pauseQr: true });
    await query('UPDATE store_settings SET qr_paused_until = $1 WHERE store_id = $2', [new Date(Date.now() - 1000).toISOString(), S1]);
    expect((await settings()).qrPaused).toBe(false);
  });

  it('compares with the same weekday last week only when there were sales', async () => {
    expect((await get('day-status')).lastWeek).toBeNull();
    const a = await sale('CASH', 4);
    const date = await backdate(a.id, 7);
    expect((await get('day-status')).lastWeek).toEqual({ businessDate: date, revenue: item.price * 4, orders: 1 });
  });

  it('dues paid in cash go in the box, dues paid by UPI do not', async () => {
    const nila = getTestAuthHeader('merchant_nila_03', RETAIL);
    const before = (await get('day-status', nila)).cash;
    const customers = (await request(app).get('/api/retail/customers').set(nila)).body.customers.filter((c: any) => c.owes > 20);
    await request(app).post(`/api/retail/customers/${customers[0].id}/paid`).set(nila).send({ amount: 10, method: 'CASH' }).expect(200);
    await request(app).post(`/api/retail/customers/${customers[0].id}/paid`).set(nila).send({ amount: 5, method: 'UPI' }).expect(200);
    const after = (await get('day-status', nila)).cash;
    expect(after.dues - before.dues).toBe(10);
    expect(after.expected - before.expected).toBe(10);
  });

  it('rejects nonsense amounts', async () => {
    await post('cash-out', { amount: 0 }, 400);
    await post('close-day', { countedCash: -5 }, 400);
  });

  it('opening time tomorrow, never before 4 am', () => {
    expect(nextOpening('2026-12-22', '07:30')).toBe('2026-12-23T02:00:00.000Z');
    expect(nextOpening('2026-12-22', '00:00')).toBe('2026-12-22T22:30:00.000Z');
    expect(nextOpening('2026-12-22', null)).toBe('2026-12-22T22:30:00.000Z');
  });
});
