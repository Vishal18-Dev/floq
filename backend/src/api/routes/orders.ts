import { Router, Response } from 'express';
import { AuthenticatedRequest } from '../middleware/auth';
import { orderEngine } from '../../services/orderEngine';
import { checkStandard } from '../middleware/plan';
import { subscriptionService } from '../../services/subscriptionService';
import { CreateOrderSchema, UpdateOrderStatusSchema } from '@floq/validation';
import { z } from 'zod';
import { markQrPaid, matchUpiAlert } from '../../services/qrOrdering';
import { addMoreTime, kitchenBehind, noteReadyTap } from '../../services/kitchenLine';

const router = Router();

// GET /api/orders - List orders for authenticated store
router.get('/', async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const status = req.query.status as any;
    const limit = Math.min(Math.max(parseInt(String(req.query.limit), 10) || 50, 1), 200);
    const orders = await orderEngine.listOrders(req.storeId!, { status, limit });
    res.json({ orders });
  } catch (err) {
    next(err);
  }
});

// GET /api/orders/:id - Get specific order details
router.get('/:id', async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const order = await orderEngine.getOrderById(req.params.id);
    if (!order || order.storeId !== req.storeId) {
      res.status(404).json({ error: 'Order not found' });
      return;
    }
    res.json({ order });
  } catch (err) {
    next(err);
  }
});

// POST /api/orders - Create staff or digital order
router.post('/', async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    // Paywall: when the trial/subscription has lapsed, block NEW sales. Reads
    // (catalog, past orders, analytics) stay open so data is never held hostage.
    if (!(await subscriptionService.canSell(req.storeId!))) {
      res.status(402).json({
        error: 'SUBSCRIPTION_REQUIRED',
        message: 'Your FLOQ subscription has ended. Subscribe to keep making sales.',
      });
      return;
    }

    const input = CreateOrderSchema.parse({
      ...req.body,
      storeId: req.storeId,
    });

    // Credit (khata) and wholesale shop orders are manager decisions.
    if ((input.paymentMethod === 'CREDIT' || input.isWholesale) && req.userRole === 'STAFF') {
      res.status(403).json({ error: 'FORBIDDEN_ROLE', message: 'Ask the owner or a manager to give credit or make shop orders' });
      return;
    }
    if (input.isWholesale) await checkStandard(req.storeId!, 'Selling by the case to other shops');

    const order = await orderEngine.createOrder({
      id: input.id,
      storeId: req.storeId!,
      customerId: input.customerId,
      customerName: input.customerName,
      customerPhone: input.customerPhone,
      source: input.source,
      items: input.items,
      discount: input.discount,
      notes: input.notes,
      paymentMethod: input.paymentMethod,
      immediatePayment: input.immediatePayment,
      status: input.status,
      isWholesale: input.isWholesale,
      creditCustomerId: input.creditCustomerId,
      buyerId: input.buyerId,
      cashTendered: input.cashTendered,
      actorId: req.userId,
    });

    res.status(201).json({ order });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/orders/:id/status - Transition order status (state machine protected)
router.patch('/:id/status', async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const input = UpdateOrderStatusSchema.parse(req.body);
    // A Ready from the owner's own tap: tell the customer it really is ready,
    // and learn the item's real cooking time from it.
    if (input.status === 'READY') await noteReadyTap(req.params.id, req.storeId!);
    const updated = await orderEngine.updateOrderStatus(
      req.params.id,
      req.storeId!,
      input.status,
      input.reason
    );
    res.json({ order: updated });
  } catch (err) {
    next(err);
  }
});

// POST /api/orders/:id/qr-paid - The owner saw a QR order's money (UPI alert,
// soundbox, or cash at the counter): confirm it and send it to the kitchen.
const QrPaidSchema = z.object({ method: z.enum(['UPI', 'CASH']).default('UPI'), reference: z.string().max(80).optional() });
router.post('/:id/qr-paid', async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const input = QrPaidSchema.parse(req.body || {});
    const order = await markQrPaid(req.params.id, req.storeId!, { actorId: req.userId, method: input.method, reference: input.reference });
    res.json({ order });
  } catch (err) {
    next(err);
  }
});

// POST /api/orders/upi-alert - The owner's phone read a "money received" alert
// from their UPI app. Confirms the one waiting QR order it matches, if any.
const UpiAlertSchema = z.object({
  amount: z.number().positive().max(1000000),
  note: z.string().max(200).optional(),
  reference: z.string().max(80).optional(),
  // When the phone saw the alert (it may reach us late, after an offline spell).
  receivedAt: z.string().datetime().optional(),
});
router.post('/upi-alert', async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const input = UpiAlertSchema.parse(req.body);
    const result = await matchUpiAlert(req.storeId!, { ...input, actorId: req.userId });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// POST /api/orders/kitchen-behind - The whole kitchen is running slow: push
// every waiting order's ready time back (autopilot).
const MinutesSchema = z.object({ minutes: z.number().int().min(1).max(30) });
router.post('/kitchen-behind', async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const input = MinutesSchema.partial().parse(req.body || {});
    const moved = await kitchenBehind(req.storeId!, input.minutes ?? 5);
    res.json({ moved });
  } catch (err) {
    next(err);
  }
});

// POST /api/orders/:id/more-time - This order needs a few more minutes.
router.post('/:id/more-time', async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const input = MinutesSchema.partial().parse(req.body || {});
    const order = await addMoreTime(req.params.id, req.storeId!, input.minutes ?? 3);
    res.json({ order });
  } catch (err) {
    next(err);
  }
});

export default router;
