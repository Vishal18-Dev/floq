import { Router, Response } from 'express';
import { AuthenticatedRequest, requireRole } from '../middleware/auth';
import { subscriptionService, Plan } from '../../services/subscriptionService';
import { autopay } from '../../services/autopay';
import type { Tier } from '../../services/plans';

const router = Router();

const knownTier = (tier: unknown) => tier === undefined || ['basic', 'standard', 'early'].includes(tier as string);

// GET /api/subscription - current status (drives the paywall + banner in the app)
router.get('/', async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    res.json(await subscriptionService.getStatus(req.storeId!));
  } catch (err) {
    next(err);
  }
});

// POST /api/subscription/submit - merchant reports a manual UPI payment.
// Creates a pending record for an admin to verify; does not activate on its own.
router.post('/submit', requireRole('OWNER', 'MANAGER'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const plan = req.body?.plan as Plan;
    if (plan !== 'monthly' && plan !== 'annual') {
      res.status(400).json({ error: 'INVALID_PLAN', message: 'plan must be "monthly" or "annual"' });
      return;
    }
    const tier = req.body?.tier as Tier | undefined; // absent from an app older than the plans
    if (!knownTier(tier)) {
      res.status(400).json({ error: 'INVALID_TIER', message: 'Pick Basic or Standard.' });
      return;
    }
    const upiReference = typeof req.body?.upiReference === 'string' ? req.body.upiReference.trim() : undefined;
    const payment = await subscriptionService.submitPayment(req.storeId!, plan, upiReference, tier);
    if (!payment) {
      res.status(400).json({ error: 'INVALID_TIER', message: 'This plan is not open to your shop. Pick Basic or Standard.' });
      return;
    }
    res.status(201).json({ payment, message: 'Payment submitted. Activation after verification.' });
  } catch (err) {
    next(err);
  }
});

// POST /api/subscription/autopay - the page where the owner approves automatic renewal.
router.post('/autopay', requireRole('OWNER'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const plan = req.body?.plan as Plan;
    if (plan !== 'monthly' && plan !== 'annual') {
      res.status(400).json({ error: 'INVALID_PLAN', message: 'plan must be "monthly" or "annual"' });
      return;
    }
    if (!knownTier(req.body?.tier)) {
      res.status(400).json({ error: 'INVALID_TIER', message: 'Pick Basic or Standard.' });
      return;
    }
    res.status(201).json(await autopay.start(req.storeId!, plan, req.body?.tier));
  } catch (err) {
    next(err);
  }
});

// DELETE /api/subscription/autopay - stop future payments; days already paid for stay.
router.delete('/autopay', requireRole('OWNER'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    await autopay.cancel(req.storeId!);
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

export default router;
