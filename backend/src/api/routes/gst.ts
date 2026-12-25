import { Router, Response } from 'express';
import { z } from 'zod';
import { GST_RATES } from '@floq/utils';
import { AuthenticatedRequest, requireRole } from '../middleware/auth';
import { HttpError } from '../middleware/errorHandler';
import { checkStandard } from '../middleware/plan';
import { placeholders, query } from '../../db';
import { signLink } from '../../services/billService';
import { checkProductGst, gstStatus, invoiceForReturn, issuePending, makeCreditNote, saveGstSetup } from '../../services/gstService';
import { PERIOD_RE, reportFor } from '../../services/gstReport';

// GST invoices: setup, HSN and rates, returns, and the month's report.
const router = Router();
const manager = requireRole('OWNER', 'MANAGER');

router.get('/', manager, async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    res.json({ gst: await gstStatus(req.storeId!) });
  } catch (err) {
    next(err);
  }
});

const SetupSchema = z.object({
  on: z.boolean(),
  scheme: z.enum(['REGULAR', 'COMPOSITION']).optional(),
  legalName: z.string().max(120).optional(),
  wholesaleExtra: z.boolean().optional(),
  prefix: z.string().max(10).optional(),
  next: z.number().optional(),
});

router.put('/', requireRole('OWNER'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const setup = SetupSchema.parse(req.body);
    // Only turning it on needs Standard: a shop that moves to Basic must not stop issuing the invoices its buyers need.
    if (setup.on && !(await gstStatus(req.storeId!)).on) await checkStandard(req.storeId!, 'Making GST invoices');
    res.json({ gst: await saveGstSetup(req.storeId!, setup) });
  } catch (err) {
    next(err);
  }
});

// PUT /api/gst/products — the same HSN and rate for one product or many.
const ProductsSchema = z.object({ ids: z.array(z.string().max(100)).min(1).max(1000), hsn: z.string().max(12), rate: z.number().nullable().optional() });
router.put('/products', manager, async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const b = ProductsSchema.parse(req.body);
    const { hsn, rate } = checkProductGst(b.hsn, b.rate, GST_RATES);
    if (!hsn) throw new HttpError(400, 'BAD_HSN', 'Enter the HSN code. It has 4, 6 or 8 digits.');
    await query(`UPDATE products SET hsn = $1, gst_rate = $2, updated_at = $3 WHERE store_id = $4 AND id IN (${placeholders(b.ids.length, 5)})`, [hsn, rate, new Date().toISOString(), req.storeId, ...b.ids]);
    await issuePending(req.storeId!);
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

router.get('/invoices/:orderId', manager, async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const { notes, ...invoice } = await invoiceForReturn(req.storeId!, req.params.orderId);
    res.json({ invoice: { ...invoice, notes: notes.map((n) => ({ ...n, path: `/c/${signLink('c', n.id)}` })) } });
  } catch (err) {
    next(err);
  }
});

const ReturnSchema = z.object({
  id: z.string().min(8).max(100),
  lines: z.array(z.object({ itemId: z.string().max(100), qty: z.number().nonnegative() })).min(1).max(200),
  reason: z.string().trim().max(120).optional(),
  restock: z.boolean(),
  refund: z.enum(['CASH', 'UPI']),
});
router.post('/invoices/:orderId/return', manager, async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const note = await makeCreditNote(req.storeId!, req.params.orderId, ReturnSchema.parse(req.body), req.userId);
    res.status(201).json({ note: { ...note, path: `/c/${signLink('c', note.id)}` } });
  } catch (err) {
    next(err);
  }
});

// GET /api/gst/report?period=2026-12 (a month) or 2026-12q (the quarter ending then).
router.get('/report', manager, async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const period = String(req.query.period || '');
    if (!PERIOD_RE.test(period)) throw new HttpError(400, 'BAD_PERIOD', 'Pick a month.');
    res.json({ report: await reportFor(req.storeId!, period) });
  } catch (err) {
    next(err);
  }
});

export default router;
