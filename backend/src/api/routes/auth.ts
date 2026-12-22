import { Router, Response } from 'express';
import { authService } from '../../services/authService';
import { verifyFirebaseIdToken } from '../../services/firebaseAuth';
import { PinLoginSchema, UpdateMeSchema } from '@floq/validation';
import { authMiddleware, AuthenticatedRequest } from '../middleware/auth';
import { execute, queryOne } from '../../db';
import { deleteAccount } from '../../services/accountService';
import { sendCode, verifyCode, OtpError } from '../../services/smsOtp';

const router = Router();

// POST /api/auth/firebase — log in with a Firebase phone-OTP ID token.
// Verified-phone login (no PIN). A number with no account returns 404
// NEEDS_ONBOARDING so the client can route into self-serve signup.
router.post('/firebase', async (req, res, next) => {
  try {
    const idToken = String(req.body?.idToken || '');
    if (!idToken) {
      res.status(400).json({ error: 'INVALID_INPUT', message: 'idToken is required' });
      return;
    }
    let identity;
    try {
      identity = await verifyFirebaseIdToken(idToken);
    } catch (e: any) {
      res.status(401).json({ error: 'INVALID_TOKEN', message: e?.message || 'Could not verify OTP token' });
      return;
    }
    if (!identity.phoneNumber) {
      res.status(400).json({ error: 'NO_PHONE', message: 'OTP token has no phone number' });
      return;
    }
    const session = await authService.loginWithVerifiedPhone(identity.phoneNumber);
    if (!session) {
      res.status(404).json({ error: 'NEEDS_ONBOARDING', phone: identity.phoneNumber });
      return;
    }
    res.json(session);
  } catch (err: any) {
    next(err);
  }
});

const tenDigits = (v: unknown) => {
  const d = String(v || '').replace(/\D/g, '').slice(-10);
  return /^[6-9]\d{9}$/.test(d) ? d : null;
};
const otpFail = (res: Response, e: any, next: (e: any) => void) =>
  e instanceof OtpError ? res.status(e.status).json({ error: e.code, message: e.message }) : next(e);

// POST /api/auth/otp/send — SMS a 6-digit code to { phone } (10-digit Indian mobile).
router.post('/otp/send', async (req, res, next) => {
  const phone = tenDigits(req.body?.phone);
  if (!phone) return void res.status(400).json({ error: 'INVALID_PHONE', message: 'That mobile number doesn’t look right. Check the 10 digits.' });
  try {
    await sendCode(phone);
    res.json({ sent: true });
  } catch (e) { otpFail(res, e, next); }
});

// POST /api/auth/otp/verify — { phone, code } -> { idToken }, a 15-minute proof
// accepted wherever a Firebase ID token is (auth/firebase, signup, invites).
router.post('/otp/verify', async (req, res, next) => {
  const phone = tenDigits(req.body?.phone);
  const code = String(req.body?.code || '');
  if (!phone || !/^\d{4,6}$/.test(code)) return void res.status(400).json({ error: 'INVALID_INPUT', message: 'Enter all 6 digits.' });
  try {
    res.json({ idToken: await verifyCode(phone, code) });
  } catch (e) { otpFail(res, e, next); }
});

// POST /api/auth/login — phone + fixed PIN
router.post('/login', async (req, res, next) => {
  try {
    const input = PinLoginSchema.parse(req.body);
    const session = await authService.login(input.phone, input.pin);
    res.json(session);
  } catch (err: any) {
    // Auth failures are 401, not 500, so the client shows a clean message.
    if (err?.name === 'ZodError') return next(err);
    res.status(401).json({ error: 'AUTH_FAILED', message: err?.message || 'Login failed' });
  }
});

// POST /api/auth/set-pin (Authenticated) — set/rotate the caller's own PIN.
// Used after self-serve onboarding so the quick-unlock PIN also works as a
// phone + PIN login on another device.
router.post('/set-pin', authMiddleware, async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const pin = String(req.body?.pin || '');
    if (!/^\d{4,6}$/.test(pin)) {
      res.status(400).json({ error: 'INVALID_PIN', message: 'PIN must be 4 to 6 digits' });
      return;
    }
    await authService.setUserPin(req.userId!, pin);
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

// GET /api/auth/me (Authenticated)
router.get('/me', authMiddleware, async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const user = await queryOne('SELECT id, phone, name, role, merchant_id, store_ids_json FROM users WHERE id = $1', [req.userId]);
    if (!user) {
      res.status(404).json({ error: 'USER_NOT_FOUND', message: 'User profile not found' });
      return;
    }

    const storeIds = typeof user.store_ids_json === 'string' ? JSON.parse(user.store_ids_json) : (user.store_ids_json || []);
    res.json({
      userId: user.id,
      phone: user.phone,
      name: user.name,
      merchantId: user.merchant_id,
      storeIds,
      role: user.role,
    });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/auth/me (Authenticated) — change your own name.
router.patch('/me', authMiddleware, async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const { name } = UpdateMeSchema.parse(req.body);
    const now = new Date().toISOString();
    await execute('UPDATE users SET name = $1, updated_at = $2 WHERE id = $3', [name, now, req.userId]);
    if (req.userRole === 'OWNER') {
      await execute('UPDATE merchants SET name = $1, updated_at = $2 WHERE id = $3', [name, now, req.merchantId]);
    }
    res.json({ name });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/auth/me (Authenticated) — delete the caller's account.
// OWNER deletes the whole shop and every team login; others delete only themselves.
router.delete('/me', authMiddleware, async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    if (req.body?.confirm !== 'DELETE') {
      res.status(400).json({ error: 'CONFIRMATION_REQUIRED', message: 'Send { "confirm": "DELETE" } to delete this account.' });
      return;
    }
    const result = await deleteAccount(req.userId!);
    res.json({ success: true, ...result });
  } catch (err) {
    next(err);
  }
});

export default router;
