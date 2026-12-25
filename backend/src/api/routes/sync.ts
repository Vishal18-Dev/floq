import { Router, Response } from 'express';
import { AuthenticatedRequest } from '../middleware/auth';
import { execute, queryOne } from '../../db';
import { orderEngine } from '../../services/orderEngine';
import { SyncPayloadSchema } from '@floq/validation';
import { subscriptionService } from '../../services/subscriptionService';

const router = Router();

const SYNC_BACKDATE_MAX_MS = 7 * 24 * 3600 * 1000;
/** The phone's sale time, if it is believable: not in the future, not over a week old. */
function saleTime(clientTimestamp: string): string | undefined {
  const t = Date.parse(clientTimestamp);
  const now = Date.now();
  if (!Number.isFinite(t) || t > now + 5 * 60 * 1000 || t < now - SYNC_BACKDATE_MAX_MS) return undefined;
  return new Date(Math.min(t, now)).toISOString();
}

/** The estimate a bill was made from. The app couldn't mark it billed offline. */
async function markEstimate(storeId: string, estimateId: unknown, orderId: string) {
  if (typeof estimateId !== 'string') return;
  await execute("UPDATE estimates SET status = 'BILLED', order_id = $1 WHERE id = $2 AND store_id = $3 AND order_id IS NULL", [orderId, estimateId, storeId]);
}

// /api/sync/retail is the same thing under a second name. A shop's app sends
// its bills there, so a server from before shop bills could sync answers 404
// and the bills wait on the phone, instead of being saved without stock or dues.
// POST /api/sync - Reconcile offline created orders and payments (Idempotent, preserves ticket numbers & clientOrderId)
router.post(['/', '/retail'], async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const input = SyncPayloadSchema.parse(req.body);
    const syncedOrderIds: string[] = [];
    const failedOrderIds: { id: string; reason: string }[] = [];

    // Paywall: sales made offline while access was still on still sync; sales
    // stamped after the trial or plan ended don't.
    // ponytail: clientTimestamp is phone-supplied, so a backdated clock slips through; fine for a ₹49 plan.
    let accessEnd: string | null = null;
    const canSell = await subscriptionService.canSell(req.storeId!);
    if (!canSell) {
      const sub = await subscriptionService.getStatus(req.storeId!);
      accessEnd = [sub.trialEndsAt, sub.currentPeriodEnd].filter(Boolean).sort().pop() || '';
    }

    for (const record of input.records) {
      if (!canSell && !(record.clientTimestamp <= (accessEnd as string))) {
        failedOrderIds.push({ id: record.order.id, reason: 'SUBSCRIPTION_REQUIRED' });
        continue;
      }
      try {
        const storeId = req.storeId || record.storeId || input.storeId;
        const clientOrderId = record.clientOrderId || record.order?.clientOrderId || record.order?.id || record.id;
        // Only this store's own orders count as already-synced; an id held by
        // another store falls through to createOrder, which rejects the clash.
        const existing = await queryOne(
          'SELECT id FROM orders WHERE store_id = $2 AND (id = $1 OR client_order_id = $3)',
          [record.order.id, storeId, clientOrderId]
        );

        const order = record.order as any; // retail fields pass through the schema untyped
        const credit = record.payment?.method === 'CREDIT';

        if (existing) {
          // Idempotent: Order already processed by server
          await markEstimate(storeId, order.estimateId, existing.id);
          syncedOrderIds.push(record.order.id);
          continue;
        }

        // Same rule as POST /api/orders. The bill stays on the phone until the
        // owner or a manager is logged in there.
        if ((credit || order.isWholesale) && req.userRole === 'STAFF') {
          failedOrderIds.push({ id: record.order.id, reason: 'MANAGER_REQUIRED' });
          continue;
        }

        // A shop order is not refused for being on Basic: the app locks that
        // screen offline too, so this one was sold while the shop had Standard,
        // and the goods and the money have already changed hands.

        // Insert new order via order engine preserving offline ticket number and clientOrderId
        // Offline quick-charge lines are queued as productId 'CUSTOM'; replay them
        // as ad-hoc lines from their name/price snapshot.
        const items = (record.order.items || []).map((it: any) => {
          const productId = it.productId || it.product_id;
          // A shop's pack or loose good: moves stock, at the price already charged.
          if (it.packId || it.sellUnit === 'GRAM') {
            const price = Number(it.unitPriceSnapshot);
            return {
              productId,
              packId: it.packId || undefined,
              sellUnit: it.packId ? ('UNIT' as const) : ('GRAM' as const),
              name: it.productNameSnapshot,
              quantity: it.quantity,
              soldPrice: it.unitPriceSnapshot != null && Number.isFinite(price) && price >= 0 ? price : undefined,
            };
          }
          return !productId || productId === 'CUSTOM'
            ? { name: it.productNameSnapshot || it.name, unitPrice: Number(it.unitPriceSnapshot ?? it.unitPrice), quantity: it.quantity }
            : { productId, quantity: it.quantity, modifiers: it.modifiers };
        });

        const saved = await orderEngine.createOrder({
          id: record.order.id,
          clientOrderId,
          storeId,
          source: record.order.source || 'STAFF_POS',
          items,
          discount: record.order.discount || 0,
          notes: record.order.notes,
          paymentMethod: record.payment?.method || 'CASH',
          immediatePayment: !credit,
          isWholesale: !!order.isWholesale,
          creditCustomerId: credit ? order.creditCustomerId : undefined,
          buyerId: typeof order.buyerId === 'string' ? order.buyerId : undefined,
          account: typeof order.account?.name === 'string' ? order.account : undefined,
          soldTaxAdded: Number.isFinite(order.taxAdded) ? order.taxAdded : undefined,
          customerName: typeof order.customerName === 'string' ? order.customerName : undefined,
          cashTendered: Number.isFinite(order.cashTendered) ? order.cashTendered : undefined,
          status: record.order.status || 'COMPLETED',
          ticketNumber: record.order.ticketNumber,
          actorId: req.userId || 'system_sync',
          // Always set: it also tells createOrder this sale already happened.
          createdAt: saleTime(record.clientTimestamp) ?? new Date().toISOString(),
        });
        await markEstimate(storeId, order.estimateId, saved.id);

        syncedOrderIds.push(record.order.id);
      } catch (err: any) {
        failedOrderIds.push({
          id: record.order.id,
          reason: err.message || 'Unknown sync error',
        });
      }
    }

    res.json({
      syncedOrderIds,
      failedOrderIds,
      serverTimestamp: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

export default router;
