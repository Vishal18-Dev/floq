import { describe, it, expect, beforeAll, vi } from 'vitest';
import request from 'supertest';

vi.mock('../src/services/firebaseAuth', () => ({
  verifyFirebaseIdToken: async (token: string) => ({ phoneNumber: `+91${String(token).replace('otp:', '')}` }),
}));

import { createServer } from '../src/server';
import { seedDatabase } from '../src/db/seed';
import { queryOne } from '../src/db';
import { getTestAuthHeader, getTeamAuthHeader } from './helpers';

// Nila Naturals, the seeded RETAIL store.
const headers = getTestAuthHeader('merchant_nila_03', 'store_nila_03');

describe('Editing the shop and owner profile', () => {
  const app = createServer();
  beforeAll(async () => {
    await seedDatabase();
  });

  const signup = (phone: string, storeName: string) =>
    request(app).post('/api/signup').send({ idToken: `otp:${phone}`, storeName, ownerName: 'Asha', mode: 'RETAIL' });
  const authOf = (res: any) => ({ Authorization: `Bearer ${res.body.token}`, 'x-store-id': res.body.storeIds[0] });

  const newBill = async () => {
    const o = (await request(app).post('/api/orders').set(headers).send({
      source: 'STAFF_POS', paymentMethod: 'UPI', immediatePayment: true, items: [{ packId: 'nprod_vco_0', sellUnit: 'UNIT', quantity: 1 }],
    })).body.order;
    return (await request(app).post(`/api/bills/${o.id}/share`).set(headers).send({})).body.path as string;
  };
  const pageOf = async (path: string) => (await request(app).get(path)).text;

  it('keeps issued bills and estimates as they were, through more than one edit', async () => {
    const oldName = (await queryOne('SELECT name FROM stores WHERE id = $1', ['store_nila_03'])).name;
    const first = await newBill();
    const est = await request(app).post('/api/bills/estimates').set(headers).send({ lines: [{ name: 'Oil', qty: '1', amount: 100 }], total: 100 });
    expect(est.status).toBe(201);

    const edit = await request(app).patch('/api/stores/current').set(headers).send({ name: 'Nila Organics', address: '12 MG Road', city: 'Pune' });
    expect(edit.status).toBe(200);
    expect(edit.body.store).toMatchObject({ name: 'Nila Organics', address: '12 MG Road', city: 'Pune' });
    const second = await newBill();

    await request(app).patch('/api/stores/current').set(headers).send({ name: 'Nila Third' });

    for (const path of [first, est.body.path]) {
      const page = await pageOf(path);
      expect(page).toContain(`<h1>${oldName}</h1>`);
      expect(page).not.toContain('12 MG Road');
    }
    expect(await pageOf(second)).toContain('<h1>Nila Organics</h1>');
    expect(await pageOf(second)).toContain('12 MG Road, Pune');
    expect(await pageOf(await newBill())).toContain('<h1>Nila Third</h1>');
  });

  it('renames the UPI payee with the shop, but keeps the QR link', async () => {
    const s = await signup('9833300011', 'Asha Stores');
    const h = authOf(s);
    const before = (await request(app).get('/api/stores/current').set(h)).body;
    const res = await request(app).patch('/api/stores/current').set(h).send({ name: '  Asha Super Stores ' });
    expect(res.body.store.name).toBe('Asha Super Stores');
    expect(res.body.store.slug).toBe(before.store.slug);
    expect(res.body.settings.upiName).toBe('Asha Super Stores');

    // A payee name set on purpose is left alone.
    await request(app).patch('/api/stores/settings').set(h).send({ upiName: 'Asha Rao' });
    const again = await request(app).patch('/api/stores/current').set(h).send({ name: 'Asha Mart' });
    expect(again.body.settings.upiName).toBe('Asha Rao');
  });

  it('checks the fields, clears optional ones, and is for the owner only', async () => {
    const h = authOf(await signup('9833300012', 'Check Stores'));
    const patch = (body: any, as: any = h) => request(app).patch('/api/stores/current').set(as).send(body);
    expect((await patch({ name: '   ' })).status).toBe(400);
    expect((await patch({ gstin: '123' })).status).toBe(400);
    expect((await patch({ phone: '12' })).status).toBe(400);
    expect((await patch({ gstin: '29ABCDE1234F1Z5' })).body.store.gstin).toBe('29ABCDE1234F1Z5');
    expect((await patch({ gstin: '' })).body.store.gstin).toBeUndefined();

    const staff = await getTeamAuthHeader('merchant_nila_03', 'store_nila_03', 'STAFF');
    expect((await patch({ name: 'Hacked' }, staff)).status).toBe(403);
  });

  it('changes your own name', async () => {
    const h = authOf(await signup('9833300013', 'Name Stores'));
    expect((await request(app).patch('/api/auth/me').set(h).send({ name: 'Asha Kulkarni' })).body).toEqual({ name: 'Asha Kulkarni' });
    expect((await request(app).get('/api/auth/me').set(h)).body.name).toBe('Asha Kulkarni');
    expect((await request(app).patch('/api/auth/me').set(h).send({ name: ' ' })).status).toBe(400);
  });

  it('really removes the UPI ID when it is cleared', async () => {
    const h = authOf(await signup('9833300014', 'Upi Stores'));
    await request(app).patch('/api/stores/settings').set(h).send({ upiId: 'asha@okaxis' });
    const res = await request(app).patch('/api/stores/settings').set(h).send({ upiId: '' });
    expect(res.body.settings.upiId).toBeFalsy();
  });

  it('lets two shops with the same name sign up, each with its own link', async () => {
    const a = await signup('9833300015', 'Sharma Tea Stall');
    const b = await signup('9833300016', 'Sharma Tea Stall');
    expect([a.status, b.status]).toEqual([201, 201]);
    const slug = async (r: any) => (await request(app).get('/api/stores/current').set(authOf(r))).body.store.slug;
    expect(await slug(a)).toBe('sharma-tea-stall');
    expect(await slug(b)).toMatch(/^sharma-tea-stall-[0-9a-f]{6}$/);
  });
});
