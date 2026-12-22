import { describe, it, expect, beforeAll, vi } from 'vitest';
import request from 'supertest';
import { createServer } from '../src/server';
import { runMigrations } from '../src/db/migrate';
import { query, queryOne } from '../src/db';
import { realtimeService } from '../src/services/realtimeService';

vi.mock('../src/services/firebaseAuth', () => ({
  verifyFirebaseIdToken: async (t: string) => ({ uid: t, phoneNumber: `+91${t.replace('otp:', '')}` }),
}));

const auth = (s: any) => ({ Authorization: `Bearer ${s.token}`, 'x-store-id': s.storeIds[0] });

describe('owner manages who can open the store', () => {
  const app = createServer();
  let owner: any;
  const api = (as: any) => ({
    get: (p: string) => request(app).get(`/api${p}`).set(auth(as)),
    post: (p: string, b: any = {}) => request(app).post(`/api${p}`).set(auth(as)).send(b),
    patch: (p: string, b: any) => request(app).patch(`/api${p}`).set(auth(as)).send(b),
    del: (p: string) => request(app).delete(`/api${p}`).set(auth(as)),
  });
  const signup = async (phone: string) =>
    (await request(app).post('/api/signup').send({ idToken: `otp:${phone}`, storeName: `Shop ${phone}`, mode: 'RETAIL' }).expect(201)).body;
  const join = async (phone: string, role: 'STAFF' | 'MANAGER' = 'STAFF') => {
    const { invite } = (await api(owner).post('/team/invites', { phone, role }).expect(201)).body;
    return (await request(app).post(`/api/invites/${invite.code}/accept`).send({ idToken: `otp:${phone}` }).expect(201)).body;
  };

  beforeAll(async () => {
    await runMigrations();
    owner = await signup('9866600001');
  });

  it('staff can sell but not see totals, dues or the team; a role change counts at once', async () => {
    const staff = await join('9866600002');
    const closed = ['/analytics/daily', '/analytics/day-status', '/analytics/history', '/analytics/week', '/retail/customers', '/bills', '/team/members', '/team/invites'];
    for (const p of closed) expect((await api(staff).get(p)).status, p).toBe(403);
    await api(staff).post('/analytics/close-day').expect(403);
    await api(staff).get('/products').expect(200);
    await api(staff).get('/orders').expect(200);
    await api(staff).patch(`/team/members/${staff.userId}`, { role: 'MANAGER' }).expect(403);

    // Same token, new role.
    const changed = await api(owner).patch(`/team/members/${staff.userId}`, { role: 'MANAGER' }).expect(200);
    expect(changed.body.member.role).toBe('MANAGER');
    for (const p of closed) expect((await api(staff).get(p)).status, p).toBe(200);
    expect((await api(staff).get('/auth/me')).body.role).toBe('MANAGER');
    await api(owner).patch(`/team/members/${staff.userId}`, { role: 'STAFF' }).expect(200);
    await api(staff).get('/analytics/daily').expect(403);
  });

  it("cannot change the owner, another shop's people, or hand out ownership", async () => {
    const manager = await join('9866600003', 'MANAGER');
    const stranger = await signup('9866600004');
    await api(owner).patch(`/team/members/${owner.userId}`, { role: 'STAFF' }).expect(404);
    await api(stranger).patch(`/team/members/${manager.userId}`, { role: 'STAFF' }).expect(404);
    await api(stranger).del(`/team/members/${manager.userId}`).expect(404);
    await api(manager).patch(`/team/members/${manager.userId}`, { role: 'STAFF' }).expect(403);
    await api(owner).patch(`/team/members/${manager.userId}`, { role: 'OWNER' }).expect(400);
  });

  it('shows when each person last used floq', async () => {
    const person = await join('9866600005');
    const seen = async () => (await api(owner).get('/team/members')).body.members.find((m: any) => m.id === person.userId).lastActiveAt;
    expect(await seen()).toBeUndefined();
    await api(person).get('/products').expect(200);
    const first = await seen();
    expect(Date.now() - Date.parse(first)).toBeLessThan(60000);
    await api(person).get('/products').expect(200);
    expect(await seen()).toBe(first); // not written on every request
    await query('UPDATE users SET last_active_at = $1 WHERE id = $2', ['2026-01-01T00:00:00.000Z', person.userId]);
    await api(person).get('/products').expect(200);
    expect(await seen()).not.toBe('2026-01-01T00:00:00.000Z');
  });

  it('removing someone ends their session and stream, keeps their sales, and they can be invited again', async () => {
    const person = await join('9866600006');
    const sale = await api(person).post('/orders', { items: [{ name: 'Tea', unitPrice: 10, quantity: 1 }], paymentMethod: 'CASH', immediatePayment: true }).expect(201);
    const stream: any = { write: vi.fn(), on: vi.fn(), end: vi.fn() };
    const others: any = { write: vi.fn(), on: vi.fn(), end: vi.fn() };
    realtimeService.subscribe(person.storeIds[0], stream, person.userId);
    realtimeService.subscribe(person.storeIds[0], others, owner.userId);

    await api(owner).del(`/team/members/${person.userId}`).expect(200);
    expect(stream.end).toHaveBeenCalled();
    expect(others.end).not.toHaveBeenCalled();
    const after = await api(person).get('/products');
    expect(after.status).toBe(401);
    expect(after.body.error).toBe('ACCOUNT_INACTIVE');
    expect((await queryOne('SELECT actor_id FROM orders WHERE id = $1', [sale.body.order.id])).actor_id).toBe(person.userId);
    expect((await queryOne('SELECT status FROM staff WHERE phone = $1', ['9866600006'])).status).toBe('REMOVED');
    for (const res of [stream, others]) res.on.mock.calls.find((c: any) => c[0] === 'close')[1]();

    await join('9866600006', 'MANAGER');
    expect((await api(owner).get('/team/members')).body.members.find((m: any) => m.phone === '9866600006').role).toBe('MANAGER');
  });

  it('inviting again: a live invite keeps its code and takes the new role, an expired one is replaced', async () => {
    const phone = '9866600007';
    const first = (await api(owner).post('/team/invites', { phone, role: 'STAFF' }).expect(201)).body.invite;
    const again = (await api(owner).post('/team/invites', { phone, role: 'MANAGER' }).expect(200)).body.invite;
    expect(again).toMatchObject({ id: first.id, code: first.code, role: 'MANAGER', title: 'Manager' });
    expect((await request(app).get(`/api/invites/${first.code}`)).body.role).toBe('MANAGER');

    await query('UPDATE staff_invites SET expires_at = $1 WHERE id = $2', ['2026-01-01T00:00:00.000Z', first.id]);
    const listed = (await api(owner).get('/team/invites')).body.invites.filter((i: any) => i.invitedPhone === phone);
    expect(listed.map((i: any) => i.status)).toEqual(['EXPIRED']);

    const fresh = (await api(owner).post('/team/invites', { phone, role: 'STAFF' }).expect(201)).body.invite;
    expect(fresh.code).not.toBe(first.code);
    expect((await request(app).get(`/api/invites/${fresh.code}`)).body.valid).toBe(true);
    const now = (await api(owner).get('/team/invites')).body.invites.filter((i: any) => i.invitedPhone === phone);
    expect(now.map((i: any) => i.id)).toEqual([fresh.id]);

    await api(owner).del(`/team/invites/${fresh.id}`).expect(200);
    expect((await request(app).get(`/api/invites/${fresh.code}`)).status).toBe(410);
  });
});
