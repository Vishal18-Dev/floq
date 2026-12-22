import { Router, Request, Response, NextFunction } from 'express';
import { queryOne } from '../../db';
import { config } from '../../config';
import crypto from 'crypto';
import { onboardMerchant } from '../../services/onboarding';

const router = Router();

// Middleware to protect admin routes using the configured ADMIN_KEY.
export function adminAuthMiddleware(req: Request, res: Response, next: NextFunction) {
  const key = String(req.headers['x-admin-key'] || '');
  const a = Buffer.from(key);
  const b = Buffer.from(config.adminKey);

  if (!key || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    res.status(403).json({ error: 'FORBIDDEN', message: 'Invalid or missing admin security key' });
    return;
  }
  next();
}

router.use(adminAuthMiddleware);

// POST /api/admin/onboard-merchant — white-glove onboarding for pilot merchants.
// Creates merchant + store (mode, language) + settings (UPI) + owner user with
// a hashed PIN + catalogue (bilingual). Idempotent on phone number.
router.post('/onboard-merchant', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await onboardMerchant(req.body);
    res.status(result.alreadyExisted ? 200 : 201).json(result);
  } catch (err) {
    next(err);
  }
});

// POST /api/admin/reset-pin — set/rotate a merchant's PIN by phone.
router.post('/reset-pin', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const phone = String(req.body?.phone || '').replace(/\D/g, '').slice(-10);
    const pin = String(req.body?.pin || '');
    if (phone.length < 10) {
      res.status(400).json({ error: 'INVALID_PHONE', message: 'Valid 10-digit phone required' });
      return;
    }
    if (!/^\d{4,6}$/.test(pin)) {
      res.status(400).json({ error: 'INVALID_PIN', message: 'PIN must be 4 to 6 digits' });
      return;
    }
    const user = await queryOne('SELECT id FROM users WHERE phone = $1 OR phone = $2 OR phone LIKE $3', [
      phone,
      `+91${phone}`,
      `%${phone}`,
    ]);
    if (!user) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'No merchant with that phone' });
      return;
    }
    const { authService } = await import('../../services/authService');
    await authService.setUserPin(user.id, pin);
    res.json({ success: true, message: `PIN reset for ${phone}` });
  } catch (err) {
    next(err);
  }
});

// GET /api/admin/pending-subscriptions — manual-UPI payments awaiting verification.
router.get('/pending-subscriptions', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const { subscriptionService } = await import('../../services/subscriptionService');
    res.json({ pending: await subscriptionService.listPending() });
  } catch (err) {
    next(err);
  }
});

// POST /api/admin/verify-subscription — confirm a UPI payment, activate + extend.
router.post('/verify-subscription', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const paymentId = String(req.body?.paymentId || '');
    if (!paymentId) {
      res.status(400).json({ error: 'INVALID_INPUT', message: 'paymentId is required' });
      return;
    }
    const { subscriptionService } = await import('../../services/subscriptionService');
    const result = await subscriptionService.verifyPayment(paymentId);
    if (!result.ok) {
      res.status(404).json({ error: result.error });
      return;
    }
    res.json({ success: true, ...result });
  } catch (err) {
    next(err);
  }
});

export default router;
