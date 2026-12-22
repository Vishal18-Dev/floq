import { Router, Request, Response, NextFunction } from 'express';
import { config } from '../../config';
import { HttpError } from '../middleware/errorHandler';
import { auditLogger } from '../../services/auditLogger';
import { endSession, requireDashboardUser, startSession, verifyGoogleSignIn } from '../../services/dashboardAuth';
import { getDashboard } from '../../services/dashboardService';
import { subscriptionService } from '../../services/subscriptionService';

const router = Router();

// What the sign-in button needs. The client id is public by design.
router.get('/config', (_req: Request, res: Response) => {
  res.json({ googleClientId: config.dashboard.emails.length ? config.dashboard.googleClientId : '' });
});

router.post('/session', async (req: Request, res: Response, next: NextFunction) => {
  try {
    startSession(res, await verifyGoogleSignIn(String(req.body?.credential || '')));
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

router.delete('/session', (_req: Request, res: Response) => {
  endSession(res);
  res.json({ success: true });
});

router.use(requireDashboardUser);

router.get('/', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await getDashboard());
  } catch (err) {
    next(err);
  }
});

const decide = (action: 'approve' | 'reject') => async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = req.params.id;
    const result = action === 'approve' ? await subscriptionService.verifyPayment(id) : await subscriptionService.rejectPayment(id);
    if (!result.ok) {
      throw result.error === 'NOT_PENDING'
        ? new HttpError(409, 'NOT_PENDING', 'This payment was already handled.')
        : new HttpError(404, 'PAYMENT_NOT_FOUND', 'This payment no longer exists.');
    }
    if (!('alreadyVerified' in result)) {
      await auditLogger.log({
        actorId: 'FLOQ_ADMIN',
        storeId: result.storeId,
        action: action === 'approve' ? 'SUBSCRIPTION_APPROVED' : 'SUBSCRIPTION_NOT_RECEIVED',
        entityType: 'subscription_payment',
        entityId: id,
      });
    }
    res.json({ success: true, periodEnd: 'periodEnd' in result ? result.periodEnd : undefined });
  } catch (err) {
    next(err);
  }
};
router.post('/payments/:id/approve', decide('approve'));
router.post('/payments/:id/reject', decide('reject'));

export default router;
