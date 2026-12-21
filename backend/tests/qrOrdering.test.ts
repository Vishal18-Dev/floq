import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import http from 'http';
import { AddressInfo } from 'net';
import { createServer } from '../src/server';
import { seedDatabase } from '../src/db/seed';
import { query, queryOne } from '../src/db';
import { getTestAuthHeader } from './helpers';
import { expireStaleQrOrders } from '../src/services/qrOrdering';
import { parseUpiAlert } from '@floq/utils';

const SLUG = 'sharma-breakfast-corner';
const S1 = 'store_sharma_01';
const M1 = 'merchant_sharma_01';

describe('QR ordering: customer page + owner queue', () => {
  const app = createServer();
  const owner = getTestAuthHeader(M1, S1);

  let products: { id: string; price: number }[] = [];
  beforeEach(async () => {
    await seedDatabase();
    await query('UPDATE store_settings SET qr_enabled = true WHERE store_id = $1', [S1]);
    products = (await query('SELECT id, price FROM products WHERE store_id = $1 AND is_available = true ORDER BY sort_order', [S1])).map((p: any) => ({
      id: p.id,
      price: Number(p.price),
    }));
  });

  const place = (body: any) => request(app).post(`/api/public/stores/${SLUG}/orders`).send(body);

  it('the page itself is served at /o/<slug>', async () => {
    const r = await request(app).get(`/o/${SLUG}`);
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toMatch(/text\/html/);
    expect(r.text).toContain("const API = '/api/public'");
  });

  it('store says whether the page may take orders: off, open, paused, full', async () => {
    await query('UPDATE store_settings SET qr_enabled = false WHERE store_id = $1', [S1]);
    expect((await request(app).get(`/api/public/stores/${SLUG}`)).body.qr.state).toBe('OFF');
    expect((await place({ items: [{ productId: products[0].id, quantity: 1 }] })).status).toBe(409);

    await query('UPDATE store_settings SET qr_enabled = true WHERE store_id = $1', [S1]);
    const open = await request(app).get(`/api/public/stores/${SLUG}`);
    expect(open.body.qr).toMatchObject({ state: 'OPEN', payByUpi: true, payAtCounter: true });
    expect(open.body.qr.waitMinutes).toBeGreaterThan(0);

    await request(app).patch('/api/stores/settings').set(owner).send({ qrPaused: true }).expect(200);
    expect((await request(app).get(`/api/public/stores/${SLUG}`)).body.qr.state).toBe('PAUSED');
    const refused = await place({ items: [{ productId: products[0].id, quantity: 1 }] });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('QR_PAUSED');

    await request(app).patch('/api/stores/settings').set(owner).send({ qrPaused: false, qrMaxOpenOrders: 1 }).expect(200);
    expect((await place({ items: [{ productId: products[0].id, quantity: 1 }] })).status).toBe(201);
    expect((await request(app).get(`/api/public/stores/${SLUG}`)).body.qr.state).toBe('FULL');
  });

  it('the QR on/off switch is saved on the server and comes back when the app opens', async () => {
    await request(app).patch('/api/stores/settings').set(owner).send({ qrEnabled: false }).expect(200);
    expect((await request(app).get('/api/stores/current').set(owner)).body.settings.qrEnabled).toBe(false);
    const on = await request(app).patch('/api/stores/settings').set(owner).send({ qrEnabled: true }).expect(200);
    expect(on.body.settings.qrEnabled).toBe(true);
    expect((await request(app).get('/api/stores/current').set(owner)).body.settings.qrEnabled).toBe(true);
    // Saving something else leaves it on.
    await request(app).patch('/api/stores/settings').set(owner).send({ qrPaused: true }).expect(200);
    expect((await request(app).get('/api/stores/current').set(owner)).body.settings).toMatchObject({ qrEnabled: true, qrPaused: true });
  });

  it('UPI order: unique paise, waits outside the kitchen, then the alert match sends it in', async () => {
    const item = products[0];
    const a = await place({ items: [{ productId: item.id, quantity: 1 }], customerName: '  Priya  ', payMode: 'UPI' });
    const b = await place({ items: [{ productId: item.id, quantity: 1 }], payMode: 'UPI' });
    expect(a.status).toBe(201);
    expect(a.body.order.status).toBe('NEW');
    expect(a.body.order.customerName).toBe('Priya');
    const amtA = a.body.order.upiAmount;
    const amtB = b.body.order.upiAmount;
    expect(amtA).toBeGreaterThan(item.price);
    expect(amtA).toBeLessThan(item.price + 1);
    expect(amtA).not.toBe(amtB);
    expect(a.body.upiUri).toContain(`am=${amtA.toFixed(2)}`);
    expect(a.body.upiUri).toContain(`tn=FLOQ-${a.body.order.ticketNumber.replace(/\D/g, '')}`);

    // The owner app sees it with its pay mode and amount.
    const list = await request(app).get('/api/orders?status=NEW').set(owner);
    const seen = list.body.orders.find((o: any) => o.id === a.body.order.id);
    expect(seen).toMatchObject({ source: 'CUSTOMER_QR', qrPayMode: 'UPI', qrExpectedAmount: amtA, customerName: 'Priya' });

    // A round-rupee alert (a walk-in paying by UPI) matches nothing.
    const miss = await request(app).post('/api/orders/upi-alert').set(owner).send({ amount: item.price });
    expect(miss.body.matched).toBe(false);

    const hit = await request(app).post('/api/orders/upi-alert').set(owner).send({ amount: amtA, note: 'Received from PRIYA' });
    expect(hit.body.matched).toBe(true);
    expect(hit.body.order.status).toBe('ACCEPTED');
    expect(hit.body.order.paymentStatus).toBe('SUCCESS');

    const view = await request(app).get(`/api/public/orders/${a.body.order.id}`);
    expect(view.body.order).toMatchObject({ status: 'ACCEPTED', paymentStatus: 'SUCCESS' });
    expect(view.body.order.upiUri).toBeUndefined();

    // Second customer's order is still waiting, and sees the first one ahead once paid.
    await request(app).post(`/api/orders/${b.body.order.id}/qr-paid`).set(owner).send({ method: 'UPI' }).expect(200);
    const vb = await request(app).get(`/api/public/orders/${b.body.order.id}`);
    expect(vb.body.order.ahead).toContain(a.body.order.ticketNumber);
    // Never another customer's name or amount.
    expect(JSON.stringify(vb.body)).not.toContain('Priya');
  });

  it('pay-at-counter order: owner takes cash and it goes to the kitchen', async () => {
    const r = await place({ items: [{ productId: products[0].id, quantity: 2 }], payMode: 'COUNTER' });
    expect(r.status).toBe(201);
    expect(r.body.order.payMode).toBe('COUNTER');
    expect(r.body.order.upiAmount).toBeUndefined();
    expect(r.body.upiUri).toBeUndefined();

    const paid = await request(app).post(`/api/orders/${r.body.order.id}/qr-paid`).set(owner).send({ method: 'CASH' });
    expect(paid.status).toBe(200);
    expect(paid.body.order).toMatchObject({ status: 'ACCEPTED', paymentStatus: 'SUCCESS', payMethod: 'CASH' });
  });

  it('counter option can be switched off', async () => {
    await request(app).patch('/api/stores/settings').set(owner).send({ qrPayAtCounter: false }).expect(200);
    expect((await place({ items: [{ productId: products[0].id, quantity: 1 }], payMode: 'COUNTER' })).status).toBe(400);
  });

  it('sold-out items show as Khatam and cannot be ordered', async () => {
    await query('UPDATE products SET is_available = false WHERE id = $1', [products[0].id]);
    const menu = await request(app).get(`/api/public/stores/${SLUG}/products`);
    const all = menu.body.menu.flatMap((m: any) => m.products);
    expect(all.find((p: any) => p.id === products[0].id).soldOut).toBe(true);
    const r = await place({ items: [{ productId: products[0].id, quantity: 1 }] });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('ITEM_SOLD_OUT');
  });

  it('another shop\'s item cannot be ordered here', async () => {
    const other = await queryOne("SELECT id FROM products WHERE store_id <> $1 LIMIT 1", [S1]);
    expect((await place({ items: [{ productId: other.id, quantity: 1 }] })).status).toBe(400);
  });

  it('unpaid orders expire; paid ones never do', async () => {
    const unpaid = await place({ items: [{ productId: products[0].id, quantity: 1 }] });
    const paid = await place({ items: [{ productId: products[0].id, quantity: 1 }] });
    await request(app).post(`/api/orders/${paid.body.order.id}/qr-paid`).set(owner).send({}).expect(200);

    const later = new Date(Date.now() + 11 * 60000);
    expect(await expireStaleQrOrders(later)).toBe(1);
    const v = await request(app).get(`/api/public/orders/${unpaid.body.order.id}`);
    expect(v.body.order).toMatchObject({ status: 'CANCELLED', cancelReason: 'EXPIRED' });
    expect((await request(app).get(`/api/public/orders/${paid.body.order.id}`)).body.order.status).toBe('ACCEPTED');

    // The customer shows "money left my account" at the counter; the owner checks
    // the soundbox and marks it paid: the expired order comes back into the kitchen.
    const late = await request(app).post(`/api/orders/${unpaid.body.order.id}/qr-paid`).set(owner).send({});
    expect(late.status).toBe(200);
    expect(late.body.order).toMatchObject({ status: 'ACCEPTED', paymentStatus: 'SUCCESS' });
  });

  it('a shop-cancelled order is never revived by a payment', async () => {
    const r = await place({ items: [{ productId: products[0].id, quantity: 1 }] });
    await request(app).patch(`/api/orders/${r.body.order.id}/status`).set(owner).send({ status: 'CANCELLED' }).expect(200);
    expect((await request(app).post(`/api/orders/${r.body.order.id}/qr-paid`).set(owner).send({})).status).toBe(409);
    const alert = await request(app).post('/api/orders/upi-alert').set(owner).send({ amount: r.body.order.upiAmount });
    expect(alert.body.matched).toBe(false);
  });

  describe('offline: alerts that reach the server late', () => {
    it('an alert queued while the shop was offline revives the order that expired meanwhile', async () => {
      const r = await place({ items: [{ productId: products[0].id, quantity: 1 }] });
      const paidAt = new Date(Date.now() + 60000).toISOString(); // customer paid a minute in
      await expireStaleQrOrders(new Date(Date.now() + 11 * 60000));
      expect((await request(app).get(`/api/public/orders/${r.body.order.id}`)).body.order.status).toBe('CANCELLED');

      // The phone comes back online and sends the alert it kept.
      const sent = await request(app)
        .post('/api/orders/upi-alert')
        .set(owner)
        .send({ amount: r.body.order.upiAmount, reference: 'com.phonepe.app.business:7:1', receivedAt: paidAt });
      expect(sent.body.matched).toBe(true);
      expect(sent.body.order.status).toBe('ACCEPTED');
      const view = await request(app).get(`/api/public/orders/${r.body.order.id}`);
      expect(view.body.order).toMatchObject({ status: 'ACCEPTED', paymentStatus: 'SUCCESS' });
      expect(view.body.order.cancelReason).toBeUndefined();

      // The same alert sent again (retry after a timeout) counts once.
      const again = await request(app)
        .post('/api/orders/upi-alert')
        .set(owner)
        .send({ amount: r.body.order.upiAmount, reference: 'com.phonepe.app.business:7:1', receivedAt: paidAt });
      expect(again.body).toMatchObject({ matched: false, duplicate: true });
    });

    it('an old alert never pays for an order placed after it', async () => {
      const before = new Date(Date.now() - 10 * 60000).toISOString();
      const r = await place({ items: [{ productId: products[0].id, quantity: 1 }] });
      const sent = await request(app).post('/api/orders/upi-alert').set(owner).send({ amount: r.body.order.upiAmount, receivedAt: before });
      expect(sent.body.matched).toBe(false);
    });

    it('a waiting order is preferred, and recently expired amounts are not reused', async () => {
      const a = await place({ items: [{ productId: products[0].id, quantity: 1 }] });
      await expireStaleQrOrders(new Date(Date.now() + 11 * 60000));
      const b = await place({ items: [{ productId: products[0].id, quantity: 1 }] });
      expect(b.body.order.upiAmount).not.toBe(a.body.order.upiAmount);
    });
  });

  it('reads UPI alerts: money in only', () => {
    expect(parseUpiAlert('PhonePe Business', 'Received ₹55.02 from PRIYA S')).toEqual({ amount: 55.02 });
    expect(parseUpiAlert('₹70 received', 'in your Paytm for Business account')).toEqual({ amount: 70 });
    expect(parseUpiAlert('Payment received', 'Payment of Rs. 1,250.00 received from 98xxxx')).toEqual({ amount: 1250 });
    expect(parseUpiAlert('BharatPe', 'PRIYA paid you ₹15.01 · FLOQ-23')).toEqual({ amount: 15.01, note: 'FLOQ-23' });
    expect(parseUpiAlert('Paid', 'You paid ₹55 to Raju Snacks')).toBeNull();
    expect(parseUpiAlert('Debit', 'Rs 55.00 debited from A/c XX12')).toBeNull();
    expect(parseUpiAlert('Request', 'Raju requested ₹55')).toBeNull();
    expect(parseUpiAlert('Cashback', 'You received ₹5 cashback')).toBeNull();
    expect(parseUpiAlert('Settlement', 'Your shop settlement is ready')).toBeNull();
  });

  it('ticker carries the owner line and the wait, nothing personal', async () => {
    await request(app).patch('/api/stores/settings').set(owner).send({ qrTickerLine: 'Fresh jalebi at 6' }).expect(200);
    const r = await request(app).get(`/api/public/stores/${SLUG}/ticker`);
    expect(r.status).toBe(200);
    expect(r.body.lines[0]).toBe('Fresh jalebi at 6');
    expect(r.body.lines.some((l: string) => /^Wait about \d+ min$/.test(l))).toBe(true);
  });

  it('only the owner store can confirm its QR orders', async () => {
    const r = await place({ items: [{ productId: products[0].id, quantity: 1 }] });
    const other = getTestAuthHeader('merchant_chaipoint_02', 'store_chaipoint_02');
    expect((await request(app).post(`/api/orders/${r.body.order.id}/qr-paid`).set(other).send({})).status).toBe(404);
    const alert = await request(app).post('/api/orders/upi-alert').set(other).send({ amount: r.body.order.upiAmount });
    expect(alert.body.matched).toBe(false);
  });

  it('the live stream pushes the paid status to the customer', async () => {
    const r = await place({ items: [{ productId: products[0].id, quantity: 1 }] });
    const server = http.createServer(app).listen(0);
    const port = (server.address() as AddressInfo).port;
    try {
      const events: any[] = [];
      await new Promise<void>((resolve, reject) => {
        const req = http.get(`http://127.0.0.1:${port}/api/public/orders/${r.body.order.id}/stream`, (res) => {
          let buf = '';
          res.on('data', async (chunk) => {
            buf += chunk.toString();
            const parts = buf.split('\n\n');
            buf = parts.pop() || '';
            for (const p of parts) {
              if (!p.startsWith('data: ')) continue;
              events.push(JSON.parse(p.slice(6)));
              if (events.length === 1) {
                await request(app).post(`/api/orders/${r.body.order.id}/qr-paid`).set(owner).send({});
              } else if (events[events.length - 1].order.status === 'ACCEPTED') {
                req.destroy();
                resolve();
              }
            }
          });
        });
        req.on('error', (e: any) => (e.code === 'ECONNRESET' ? resolve() : reject(e)));
        setTimeout(() => reject(new Error('no live update')), 5000);
      });
      expect(events[0].order.status).toBe('NEW');
      expect(events[events.length - 1].order.status).toBe('ACCEPTED');
    } finally {
      server.close();
    }
  });
});
