import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';

vi.hoisted(() => {
  process.env.TWOFACTOR_API_KEY = 'test-key';
  process.env.OTP_TEST_PHONE = '9000000001';
  process.env.OTP_TEST_CODE = '112233';
});

import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createServer } from '../src/server';
import { runMigrations } from '../src/db/migrate';
import { seedDatabase } from '../src/db/seed';
import { config } from '../src/config';

// Fake 2Factor: remembers the last code per phone, like the real one.
const sent = new Map<string, string>();
const calls: string[] = [];
vi.stubGlobal('fetch', vi.fn(async (url: string) => {
  calls.push(url);
  const send = url.match(/\/SMS\/(\d{10})\/AUTOGEN/);
  if (send) { sent.set(send[1], '424242'); return Response.json({ Status: 'Success', Details: 'session-id' }); }
  const ver = url.match(/\/SMS\/VERIFY3\/(\d{10})\/(\d+)/);
  if (ver) {
    return Response.json(sent.get(ver[1]) === ver[2]
      ? { Status: 'Success', Details: 'OTP Matched' }
      : { Status: 'Error', Details: 'OTP Mismatch' });
  }
  return Response.json({ Status: 'Error', Details: 'unexpected' }, { status: 400 });
}));

const signupBody = (idToken: string) => ({
  idToken, storeName: 'SMS Shop', mode: 'RETAIL', storeType: 'GROCERY', pin: '4455',
});

describe('SMS OTP (2Factor)', () => {
  let app: any;
  beforeAll(async () => { await runMigrations(); });
  beforeEach(async () => {
    app = createServer(); // fresh rate-limit counters
    sent.clear(); calls.length = 0;
    await seedDatabase(true);
  });

  it('sends, verifies, then the proof signs up and logs in that phone', async () => {
    expect((await request(app).post('/api/auth/otp/send').send({ phone: '+91 98450 12345' })).status).toBe(200);
    expect(calls[0]).toContain('/test-key/SMS/9845012345/AUTOGEN');

    const v = await request(app).post('/api/auth/otp/verify').send({ phone: '9845012345', code: '424242' });
    expect(v.status).toBe(200);

    // A verified number with no account is routed to onboarding.
    const login = await request(app).post('/api/auth/firebase').send({ idToken: v.body.idToken });
    expect(login.status).toBe(404);
    expect(login.body).toMatchObject({ error: 'NEEDS_ONBOARDING', phone: '+919845012345' });

    const signup = await request(app).post('/api/signup').send(signupBody(v.body.idToken));
    expect(signup.status).toBe(201);

    const again = await request(app).post('/api/auth/firebase').send({ idToken: v.body.idToken });
    expect(again.status).toBe(200);
    expect(again.body.token.length).toBeGreaterThan(20);
  });

  it('rejects a wrong code and gives no proof', async () => {
    await request(app).post('/api/auth/otp/send').send({ phone: '9845012345' });
    const v = await request(app).post('/api/auth/otp/verify').send({ phone: '9845012345', code: '111111' });
    expect(v.status).toBe(401);
    expect(v.body.error).toBe('OTP_MISMATCH');
    expect(v.body.idToken).toBeUndefined();
  });

  it('refuses forged proofs and session tokens as proofs', async () => {
    const forged = jwt.sign({ typ: 'phone_otp', phone: '+919845012345' }, 'wrong-secret');
    expect((await request(app).post('/api/auth/firebase').send({ idToken: forged })).status).toBe(401);
    const session = jwt.sign({ typ: 'phone_otp', phone: '+919845012345' }, config.jwtSecret);
    expect((await request(app).post('/api/auth/firebase').send({ idToken: session })).status).toBe(401);
  });

  it('reviewer test number takes the fixed code and sends no SMS', async () => {
    expect((await request(app).post('/api/auth/otp/send').send({ phone: '9000000001' })).status).toBe(200);
    expect(calls).toHaveLength(0);
    expect((await request(app).post('/api/auth/otp/verify').send({ phone: '9000000001', code: '000000' })).status).toBe(401);
    expect((await request(app).post('/api/auth/otp/verify').send({ phone: '9000000001', code: '112233' })).status).toBe(200);
  });

  it('rejects bad numbers and caps sends per number', async () => {
    expect((await request(app).post('/api/auth/otp/send').send({ phone: '12345' })).status).toBe(400);
    for (let i = 0; i < 5; i++) {
      expect((await request(app).post('/api/auth/otp/send').send({ phone: '9845012345' })).status).toBe(200);
    }
    expect((await request(app).post('/api/auth/otp/send').send({ phone: '9845012345' })).status).toBe(429);
  });
});
