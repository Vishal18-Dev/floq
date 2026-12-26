import { Router, Response } from 'express';
import { z } from 'zod';
import { AuthenticatedRequest, requireRole } from '../middleware/auth';
import { requireStandard } from '../middleware/plan';
import { HttpError } from '../middleware/errorHandler';
import { listRegulars, lookUp, mobile, noteMessage, removeRegular, saveVisit, updateRegular } from '../../services/regulars';

const router = Router();
router.use(requireStandard('Your regulars list'));

const parse = <T>(schema: z.ZodType<T>, body: unknown): T => {
  const r = schema.safeParse(body || {});
  if (!r.success) throw new HttpError(400, 'BAD_DETAILS', 'Check the name and number.');
  return r.data;
};

// GET /api/regulars — everyone who buys here, and how the win-back messages did.
router.get('/', requireRole('OWNER', 'MANAGER'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    res.json(await listRegulars(req.storeId!));
  } catch (err) {
    next(err);
  }
});

// GET /api/regulars/lookup/:phone — is this number known? For the counter, staff too.
router.get('/lookup/:phone', async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const phone = mobile(req.params.phone);
    res.json({ customer: phone ? await lookUp(req.storeId!, phone) : null });
  } catch (err) {
    next(err);
  }
});

const VisitSchema = z.object({
  orderId: z.string().min(1).max(100),
  phone: z.string().max(20),
  name: z.string().max(60).optional(),
  offersOk: z.boolean().optional(),
});

// POST /api/regulars/visits — this sale was for this phone number.
router.post('/visits', async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    res.json({ customer: await saveVisit(req.storeId!, parse(VisitSchema, req.body)) });
  } catch (err) {
    next(err);
  }
});

const UpdateSchema = z.object({ name: z.string().max(60).optional(), offersOk: z.boolean().optional() });

router.patch('/:id', requireRole('OWNER', 'MANAGER'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    await updateRegular(req.storeId!, req.params.id, parse(UpdateSchema, req.body));
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

// POST /api/regulars/:id/messages — the owner is writing to them on WhatsApp.
router.post('/:id/messages', requireRole('OWNER', 'MANAGER'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    res.status(201).json(await noteMessage(req.storeId!, req.params.id));
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', requireRole('OWNER', 'MANAGER'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    await removeRegular(req.storeId!, req.params.id);
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

export default router;
