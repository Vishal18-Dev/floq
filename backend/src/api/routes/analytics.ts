import { Router, Response } from 'express';
import { z } from 'zod';
import { AuthenticatedRequest, requireRole } from '../middleware/auth';
import { requireStandard } from '../middleware/plan';
import { subscriptionService } from '../../services/subscriptionService';
import { analyticsService } from '../../services/analyticsService';
import { addCashOut, closeDay, finishOpenTokens, getDayStatus, getHistory, removeCashOut, reopenDay } from '../../services/dayCloseService';
import { getWeek } from '../../services/weekService';
import { getMonth } from '../../services/monthService';

const router = Router();

// Sales totals and closing the day are for the people who run the shop. Staff
// sell, take payments and run the queue.
router.use(requireRole('OWNER', 'MANAGER'));

// GET /api/analytics/daily - Get daily sales summary
router.get('/daily', async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const dateStr = req.query.date as string | undefined;
    const summary = await analyticsService.getDailySummary(req.storeId!, dateStr);
    res.json(summary);
  } catch (err) {
    next(err);
  }
});

// GET /api/analytics/day-status - what the Day screen and the wrap-up need
router.get('/day-status', async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    res.json(await getDayStatus(req.storeId!));
  } catch (err) {
    next(err);
  }
});

// GET /api/analytics/history - past days from the orders (most recent first)
router.get('/history', async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    res.json({ days: await getHistory(req.storeId!) });
  } catch (err) {
    next(err);
  }
});

const WeekQuery = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(d)), 'Not a date').optional() });

// GET /api/analytics/week?date= - the week holding that date (default: now).
router.get('/week', async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const week = await getWeek(req.storeId!, WeekQuery.parse(req.query).date);
    res.json((await subscriptionService.hasStandard(req.storeId!)) ? week : { ...week, returning: null });
  } catch (err) {
    next(err);
  }
});

const MonthQuery = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional() });

// GET /api/analytics/month?month=YYYY-MM - one month (default: now).
router.get('/month', requireRole('OWNER', 'MANAGER'), requireStandard('The month view'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    res.json(await getMonth(req.storeId!, MonthQuery.parse(req.query).month));
  } catch (err) {
    next(err);
  }
});

const Money = z.number().min(0).max(99999999);
const CloseDaySchema = z.object({
  openingCash: Money.optional(),
  countedCash: Money.optional(),
  keptForTomorrow: Money.optional(),
  pauseQr: z.boolean().optional(),
});

// POST /api/analytics/close-day - save the wrap-up. Older apps send {}.
router.post('/close-day', async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    res.json(await closeDay(req.storeId!, CloseDaySchema.parse(req.body || {}), req.userId));
  } catch (err) {
    next(err);
  }
});

// POST /api/analytics/reopen-day - carry on selling; QR orders come back too
router.post('/reopen-day', async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    res.json(await reopenDay(req.storeId!, req.userId));
  } catch (err) {
    next(err);
  }
});

// POST /api/analytics/finish-tokens - hand over everything still in the queue
router.post('/finish-tokens', async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    res.json(await finishOpenTokens(req.storeId!, req.userId));
  } catch (err) {
    next(err);
  }
});

const CashOutSchema = z.object({ amount: Money.refine((n) => n > 0, 'Enter the amount taken out'), reason: z.string().max(60).optional() });

// POST /api/analytics/cash-out - money taken out of the box (milk, gas)
router.post('/cash-out', async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const { amount, reason } = CashOutSchema.parse(req.body);
    res.status(201).json(await addCashOut(req.storeId!, amount, reason, req.userId));
  } catch (err) {
    next(err);
  }
});

router.delete('/cash-out/:id', async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    res.json(await removeCashOut(req.storeId!, req.params.id));
  } catch (err) {
    next(err);
  }
});

export default router;
