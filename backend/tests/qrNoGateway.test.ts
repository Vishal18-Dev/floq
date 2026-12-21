import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';

// Production runs with ALLOW_MOCK_PAYMENTS=false and no gateway, so every
// paymentEngine call throws there. QR ordering must never depend on it.
vi.mock('../src/services/paymentEngine', () => {
  const boom = () => {
    throw new Error('Production Payment Provider not configured.');
  };
  return { paymentEngine: { createPayment: boom, confirmPayment: boom, getPaymentStatus: boom, failPayment: boom, refundPayment: boom } };
});

import { createServer } from '../src/server';
import { seedDatabase } from '../src/db/seed';
import { query } from '../src/db';
import { getTestAuthHeader } from './helpers';

const SLUG = 'sharma-breakfast-corner';
const S1 = 'store_sharma_01';
const M1 = 'merchant_sharma_01';

describe('QR ordering with no payment gateway (as in production)', () => {
  const app = createServer();
  const owner = getTestAuthHeader(M1, S1);
  let productId = '';

  beforeEach(async () => {
    await seedDatabase();
    await query("UPDATE store_settings SET qr_enabled = true, upi_id = 'sharma@okaxis' WHERE store_id = $1", [S1]);
    productId = (await query('SELECT id FROM products WHERE store_id = $1 AND is_available = true ORDER BY sort_order LIMIT 1', [S1]))[0].id;
  });

  const place = (payMode: 'UPI' | 'COUNTER') =>
    request(app).post(`/api/public/stores/${SLUG}/orders`).send({ items: [{ productId, quantity: 1 }], payMode });

  it('pay at counter: Got cash and Got UPI send the order to the kitchen', async () => {
    for (const method of ['CASH', 'UPI'] as const) {
      const r = await place('COUNTER');
      expect(r.status).toBe(201);
      const paid = await request(app).post(`/api/orders/${r.body.order.id}/qr-paid`).set(owner).send({ method });
      expect(paid.status).toBe(200);
      expect(paid.body.order).toMatchObject({ status: 'ACCEPTED', paymentStatus: 'SUCCESS', payMethod: method });
    }
  });

  it('UPI order: placed, then confirmed by the alert match', async () => {
    const r = await place('UPI');
    expect(r.status).toBe(201);
    expect(r.body.upiUri).toContain('upi://pay');
    const hit = await request(app).post('/api/orders/upi-alert').set(owner).send({ amount: r.body.order.upiAmount, note: 'Received' });
    expect(hit.body.matched).toBe(true);
    expect(hit.body.order).toMatchObject({ status: 'ACCEPTED', paymentStatus: 'SUCCESS' });
  });

  it('UPI order paid in cash at the counter instead', async () => {
    const r = await place('UPI');
    const paid = await request(app).post(`/api/orders/${r.body.order.id}/qr-paid`).set(owner).send({ method: 'CASH' });
    expect(paid.status).toBe(200);
    expect(paid.body.order).toMatchObject({ status: 'ACCEPTED', paymentStatus: 'SUCCESS', payMethod: 'CASH' });
  });
});
