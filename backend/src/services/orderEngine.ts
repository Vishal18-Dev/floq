import crypto from 'crypto';
import { businessDate as istBusinessDate } from '@floq/utils';
import { query, queryOne, transaction } from '../db';
import {
  Order,
  OrderStatus,
  OrderSource,
  PaymentStatus,
  PaymentMethod,
} from '@floq/types';
import { ALLOWED_ORDER_TRANSITIONS } from '@floq/constants';
import { queueEngine } from './queueEngine';
import { realtimeService } from './realtimeService';
import { auditLogger } from './auditLogger';
import { HttpError } from '../api/middleware/errorHandler';
import { nextBillNumber } from './billService';
import { cancelInvoice, gstOnSale, issueInvoice } from './gstService';
import { pickQrUpiAmount } from './qrAmount';

export interface CreateOrderParams {
  id?: string;
  clientOrderId?: string;
  storeId: string;
  customerId?: string | null;
  customerName?: string;
  customerPhone?: string;
  source: OrderSource;
  items: {
    productId?: string;
    packId?: string;
    sellUnit?: 'UNIT' | 'GRAM';
    name?: string;
    unitPrice?: number;
    quantity: number;
    modifiers?: { name: string; priceDelta: number }[];
    /** Offline sync only: the price already charged (per unit, or per kg for
     *  loose goods). The customer has paid, so a later price change can't touch it. */
    soldPrice?: number;
  }[];
  discount?: number;
  notes?: string;
  paymentMethod?: PaymentMethod;
  immediatePayment?: boolean;
  status?: OrderStatus;
  ticketNumber?: string;
  actorId?: string;
  // Retail: wholesale shop order, which account carries a credit bill, and
  // cash handed over (for change). Wholesale lines price at wholesale_price.
  isWholesale?: boolean;
  creditCustomerId?: string | null;
  // Offline sync only: who it was for, in case the account was removed meanwhile.
  account?: { name: string; kind?: string; phone?: string; gstin?: string; address?: string; stateCode?: string };
  // Offline sync only: GST the phone charged on top of the lines. Undefined = GST was in the price.
  soldTaxAdded?: number;
  cashTendered?: number;
  // The customer a shop order is for, also when paid on the spot (GST invoices).
  buyerId?: string | null;
  // Offline sync: when the sale really happened (phone clock), so it lands on
  // the right business day instead of the day it reached the server.
  createdAt?: string;
  // Customer QR: how the customer will pay and how long an unpaid order waits.
  qrPayMode?: 'UPI' | 'COUNTER';
  qrExpiryMinutes?: number;
}

export class OrderEngine {
  /**
   * Create a new order (Unified for Staff POS and Customer QR)
   * Enforces idempotency via clientOrderId / orderId and atomic ticket generation.
   */
  public async createOrder(params: CreateOrderParams): Promise<Order> {
    const orderId = params.id || crypto.randomUUID();
    const clientOrderId = params.clientOrderId || orderId;
    const now = params.createdAt || new Date().toISOString();
    const businessDate = istBusinessDate(new Date(now));

    // 1. Check idempotency: If order with clientOrderId or orderId exists, return existing order
    // Order ids are global, so an id owned by another store is a clash, never a
    // duplicate to hand back — returning it would leak that store's order.
    const existing = await queryOne(
      'SELECT id FROM orders WHERE store_id = $2 AND (id = $1 OR client_order_id = $3)',
      [orderId, params.storeId, clientOrderId]
    );

    if (!existing && (await queryOne('SELECT 1 AS taken FROM orders WHERE id = $1', [orderId]))) {
      throw new HttpError(409, 'ORDER_ID_CONFLICT', 'This order id is already in use. Retry without an id.');
    }

    if (existing) {
      const found = await this.getOrderById(existing.id);
      return found!;
    }

    // 2. Fetch store
    const store = await queryOne('SELECT * FROM stores WHERE id = $1', [params.storeId]);
    if (!store) {
      throw new Error(`Store not found with id: ${params.storeId}`);
    }

    // Billed offline, and the empty account was removed on another phone before
    // the bill got here. The goods are gone: open the account again.
    const accountId = params.creditCustomerId || params.buyerId;
    if (accountId && params.account) {
      const a = params.account;
      await query(
        `INSERT INTO credit_customers (id, store_id, name, kind, phone, credit_limit, owes, created_at, gstin, address, state_code)
         VALUES ($1, $2, $3, $4, $5, 0, 0, $6, $7, $8, $9) ON CONFLICT (id) DO NOTHING`,
        [accountId, params.storeId, a.name, a.kind === 'SHOP' ? 'SHOP' : 'REGULAR', a.phone || null, now, a.gstin || null, a.address || null, a.stateCode || null]
      );
    }
    // Credit has to land on an account, or the money is never asked for.
    if (params.paymentMethod === 'CREDIT') {
      const account = params.creditCustomerId
        ? await queryOne('SELECT id FROM credit_customers WHERE id = $1 AND store_id = $2', [params.creditCustomerId, params.storeId])
        : null;
      if (!account) throw new HttpError(400, 'CUSTOMER_NOT_FOUND', 'Pick the customer again. This account is not in your Dues list.');
    }

    // 3. Fetch product snapshots
    const wholesale = !!params.isWholesale;
    let subtotal = 0;
    const computedItems: {
      id: string;
      productId: string;
      packId: string | null;
      sellUnit: 'UNIT' | 'GRAM';
      productName: string;
      unitPrice: number;
      costSnapshot: number | null;
      quantity: number;
      modifiersJson: any;
      itemSubtotal: number;
      // How this line reduces stock inside the transaction.
      stock?: { kind: 'pack'; packId: string; units: number } | { kind: 'loose'; productId: string; grams: number };
    }[] = [];

    for (const itemInput of params.items) {
      let productId: string;
      let packId: string | null = null;
      let sellUnit: 'UNIT' | 'GRAM' = (itemInput.sellUnit as any) || 'UNIT';
      let productName: string;
      let basePrice: number;
      let costSnapshot: number | null = null;
      let itemSubtotal: number;
      let stock: (typeof computedItems)[number]['stock'];
      const sold = itemInput.soldPrice;

      // Retail pack SKU: price at wholesale for shop orders, else counter price.
      const pack = itemInput.packId
        ? await queryOne('SELECT * FROM product_packs WHERE id = $1 AND store_id = $2', [itemInput.packId, params.storeId])
        : null;
      const loose =
        !itemInput.packId && itemInput.productId && sellUnit === 'GRAM'
          ? await queryOne('SELECT * FROM products WHERE id = $1 AND store_id = $2', [itemInput.productId, params.storeId])
          : null;

      if (sold !== undefined && (itemInput.packId || sellUnit === 'GRAM') && !pack && !loose) {
        // Sold offline, then deleted from the catalogue before the bill got
        // here. The money is real, so keep the line by name; no stock to move.
        productId = 'CUSTOM';
        productName = itemInput.name || 'Item';
        basePrice = sold;
        itemSubtotal = sellUnit === 'GRAM' ? Math.round((sold * itemInput.quantity) / 1000) : sold * itemInput.quantity;
      } else if (itemInput.packId) {
        if (!pack) {
          throw new Error(`Pack not found with id: ${itemInput.packId} in store ${params.storeId}`);
        }
        const prod = await queryOne('SELECT name FROM products WHERE id = $1', [pack.product_id]);
        productId = pack.product_id;
        packId = pack.id;
        sellUnit = 'UNIT';
        const ws = pack.wholesale_price != null ? Number(pack.wholesale_price) : Number(pack.price);
        basePrice = sold ?? (wholesale ? ws : Number(pack.price));
        costSnapshot = pack.cost_price != null ? Number(pack.cost_price) : null;
        productName = `${prod?.name || 'Item'} ${pack.size}`;
        itemSubtotal = basePrice * itemInput.quantity;
        stock = { kind: 'pack', packId: pack.id, units: itemInput.quantity };
      } else if (itemInput.productId && sellUnit === 'GRAM') {
        // Loose goods sold by weight; quantity is grams.
        const product = loose;
        if (!product) {
          throw new Error(`Product not found with id: ${itemInput.productId} in store ${params.storeId}`);
        }
        productId = product.id;
        const perKg = sold ?? Number(product.per_kg || product.price);
        basePrice = perKg; // per-kg reference price; subtotal is the rounded amount
        productName = (product.name as string).replace(' (loose)', '');
        itemSubtotal = Math.round((perKg * itemInput.quantity) / 1000);
        // Per kg, like the price.
        costSnapshot = product.cost_per_kg != null ? Number(product.cost_per_kg) : null;
        stock = { kind: 'loose', productId: product.id, grams: itemInput.quantity };
      } else if (itemInput.productId) {
        const product = await queryOne('SELECT * FROM products WHERE id = $1 AND store_id = $2', [
          itemInput.productId,
          params.storeId,
        ]);
        if (!product) {
          throw new Error(`Product not found with id: ${itemInput.productId} in store ${params.storeId}`);
        }
        productId = product.id;
        productName = product.name;
        basePrice = Number(product.price);
        itemSubtotal = basePrice * itemInput.quantity;
      } else {
        // Ad-hoc line (quick-charge amount pad): no catalogue product.
        if (itemInput.unitPrice === undefined || itemInput.unitPrice === null) {
          throw new Error('Ad-hoc item requires a unitPrice');
        }
        productId = 'CUSTOM';
        productName = itemInput.name || 'Quick sale';
        basePrice = Number(itemInput.unitPrice);
        itemSubtotal = basePrice * itemInput.quantity;
      }

      if (itemInput.modifiers && itemInput.modifiers.length > 0 && sellUnit === 'UNIT' && !packId) {
        let unitPrice = basePrice;
        for (const mod of itemInput.modifiers) unitPrice += mod.priceDelta;
        itemSubtotal = unitPrice * itemInput.quantity;
      }

      subtotal += itemSubtotal;

      computedItems.push({
        id: crypto.randomUUID(),
        productId,
        packId,
        sellUnit,
        productName,
        unitPrice: basePrice,
        costSnapshot,
        quantity: itemInput.quantity,
        modifiersJson: itemInput.modifiers ? JSON.stringify(itemInput.modifiers) : null,
        itemSubtotal,
        stock,
      });
    }

    const discount = params.discount || 0;
    // Paise add up with float dust (3 × 199.10); money is kept to the paisa.
    subtotal = Math.round(subtotal * 100) / 100;
    const isRetail = (store.mode || 'FOOD') === 'RETAIL';
    const buyerId = params.buyerId || params.creditCustomerId || null;

    // GST-registered shops: every sale is a GST invoice, and shop orders may add
    // GST on top. createdAt is only set for a sale already made offline.
    const offline = !!params.createdAt;
    const gstFor = async (extra: boolean) =>
      isRetail && subtotal > discount
        ? gstOnSale(store, computedItems, { discount, wholesale: extra, buyerId, buyerName: params.customerName, offline })
        : null;
    // Offline, the phone already decided whether GST went on top.
    let gst = await gstFor(offline ? params.soldTaxAdded !== undefined : wholesale);
    const paidTax = offline ? params.soldTaxAdded || 0 : 0;
    if (offline && Math.abs((gst?.taxAdded || 0) - paidTax) > 0.004) {
      // GST setup changed between the sale and the sync, so today's sum differs
      // from what the customer paid. Their total stands: put the GST they paid
      // into the lines and work it back out of that.
      let before = 0;
      let given = 0;
      const goods = subtotal;
      for (const item of computedItems) {
        before += item.itemSubtotal;
        const upto = Math.round((paidTax * 100 * before) / goods) / 100;
        item.itemSubtotal = Math.round((item.itemSubtotal + upto - given) * 100) / 100;
        given = upto;
        item.unitPrice = Math.round((item.itemSubtotal / (item.sellUnit === 'GRAM' ? item.quantity / 1000 : item.quantity)) * 100) / 100;
      }
      subtotal = Math.round((goods + paidTax) * 100) / 100;
      gst = await gstFor(false);
    }
    const taxAdded = gst?.taxAdded || 0;
    const total = Math.max(0, Math.round((subtotal - discount + taxAdded) * 100) / 100);

    // 4. Determine initial order status & payment status.
    // RETAIL stores have no kitchen queue: a counter sale is COMPLETED at charge
    // time. FOOD stores enter the queue as ACCEPTED and advance through prep.
    let initialStatus: OrderStatus = params.status || 'NEW';
    let paymentStatus: PaymentStatus = 'PENDING';

    if (params.source === 'STAFF_POS') {
      paymentStatus = params.immediatePayment ? 'SUCCESS' : 'PENDING';
      if (!params.status) {
        initialStatus = isRetail ? 'COMPLETED' : 'ACCEPTED';
      }
    }

    const acceptedAt =
      initialStatus === 'ACCEPTED' || initialStatus === 'PREPARING' || initialStatus === 'READY' || initialStatus === 'COMPLETED'
        ? now
        : null;
    const preparingAt = initialStatus === 'PREPARING' || initialStatus === 'READY' || initialStatus === 'COMPLETED' ? now : null;
    const readyAt = initialStatus === 'READY' || initialStatus === 'COMPLETED' ? now : null;
    const completedAt = initialStatus === 'COMPLETED' ? now : null;

    // Execute order creation in PostgreSQL transaction
    const create = () => transaction(async (client) => {
      // 5. Generate ticket number inside transaction
      let ticketNumber = params.ticketNumber;
      if (!ticketNumber) {
        const ticketRes = await queueEngine.generateNextTicketNumber(params.storeId, businessDate, client);
        ticketNumber = ticketRes.ticketNumber;
      }

      // 5b. Shop orders and credit sales get the next bill number up front, so
      // money owed always has a bill to point at. Counter sales get one only
      // when a bill is shared (billService.ensureBillNumber). With GST on, every
      // sale gets its invoice here, numbered per financial year.
      const invoiceNumber: string | null = gst
        ? gst.lines
          ? await issueInvoice(client, orderId, params.storeId, now, params.paymentMethod === 'CREDIT', gst)
          : null
        : params.isWholesale || params.paymentMethod === 'CREDIT' ? await nextBillNumber(client, params.storeId) : null;

      // 5c. QR orders: the exact UPI amount (total + a few paise, unique among
      // this store's open QR orders) and when an unpaid order lapses.
      const qrExpectedAmount = params.qrPayMode === 'UPI' ? await pickQrUpiAmount(client, params.storeId, total) : null;
      const expiresAt = params.qrPayMode
        ? new Date(new Date(now).getTime() + (params.qrExpiryMinutes || 10) * 60000).toISOString()
        : null;

      // 6. Insert Order
      await client.query(
        `INSERT INTO orders (
          id, client_order_id, store_id, business_date, customer_id, source,
          status, payment_status, ticket_number, subtotal, discount, total,
          notes, created_at, accepted_at, preparing_at, ready_at, completed_at, actor_id,
          pay_method, is_wholesale, credit_customer_id, invoice_number, cash_tendered,
          customer_name, qr_pay_mode, qr_expected_amount, expires_at,
          buyer_id, tax_added, gst_pending
        ) VALUES (
          $1, $2, $3, $4, $5, $6,
          $7, $8, $9, $10, $11, $12,
          $13, $14, $15, $16, $17, $18, $19,
          $20, $21, $22, $23, $24,
          $25, $26, $27, $28,
          $29, $30, $31
        )`,
        [
          orderId,
          clientOrderId,
          params.storeId,
          businessDate,
          params.customerId || null,
          params.source,
          initialStatus,
          paymentStatus,
          ticketNumber,
          subtotal,
          discount,
          total,
          params.notes || null,
          now,
          acceptedAt,
          preparingAt,
          readyAt,
          completedAt,
          params.actorId || null,
          params.paymentMethod || null,
          !!params.isWholesale,
          params.creditCustomerId || null,
          invoiceNumber,
          params.cashTendered ?? null,
          params.customerName || null,
          params.qrPayMode || null,
          qrExpectedAmount,
          expiresAt,
          buyerId,
          taxAdded,
          !!gst && !gst.lines,
        ]
      );

      // 7. Insert Order Items (with pack, unit and cost snapshot for retail)
      for (const item of computedItems) {
        // Lock the shelf row first, so two phones selling the same item count in turn.
        let stockTaken: number | null = null;
        if (item.stock?.kind === 'pack') {
          const row = (await client.query('SELECT stock FROM product_packs WHERE id = $1 FOR UPDATE', [item.stock.packId])).rows[0];
          stockTaken = Math.min(item.stock.units, Math.max(0, Number(row?.stock ?? 0)));
        } else if (item.stock?.kind === 'loose') {
          const row = (await client.query('SELECT stock_grams FROM products WHERE id = $1 FOR UPDATE', [item.stock.productId])).rows[0];
          stockTaken = Math.min(item.stock.grams, Math.max(0, Number(row?.stock_grams ?? 0)));
        }

        await client.query(
          `INSERT INTO order_items (
            id, order_id, product_id, pack_id, sell_unit, product_name_snapshot,
            unit_price_snapshot, cost_snapshot, quantity, modifiers_json, subtotal, stock_taken
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [
            item.id,
            orderId,
            item.productId,
            item.packId,
            item.sellUnit,
            item.productName,
            item.unitPrice,
            item.costSnapshot,
            item.quantity,
            item.modifiersJson,
            item.itemSubtotal,
            stockTaken,
          ]
        );

        // 7b. Reduce live stock for this line (clamp at zero — the goods already
        // left the shelf, never block or oversell-error a completed sale).
        if (item.stock?.kind === 'pack') {
          // One statement, so two phones selling the same pack can't overwrite each other.
          await client.query('UPDATE product_packs SET stock = CASE WHEN stock > $1::int THEN stock - $1::int ELSE 0 END WHERE id = $2', [item.stock.units, item.stock.packId]);
        } else if (item.stock?.kind === 'loose') {
          await client.query('UPDATE products SET stock_grams = CASE WHEN COALESCE(stock_grams, 0) > $1::numeric THEN stock_grams - $1::numeric ELSE 0 END WHERE id = $2', [item.stock.grams, item.stock.productId]);
        }
      }

      // 7c. Credit sale: record the charge in the dues ledger and bump the
      // account balance (ageing from the first unpaid charge).
      if (params.paymentMethod === 'CREDIT' && params.creditCustomerId && total > 0) {
        await client.query(
          `INSERT INTO dues_entries (id, store_id, customer_id, order_id, kind, amount, note, business_date, created_at)
           VALUES ($1, $2, $3, $4, 'CHARGE', $5, $6, $7, $8)`,
          [crypto.randomUUID(), params.storeId, params.creditCustomerId, orderId, total, invoiceNumber || null, businessDate, now]
        );
        await client.query(
          'UPDATE credit_customers SET owes = owes + $1 WHERE id = $2 AND store_id = $3',
          [total, params.creditCustomerId, params.storeId]
        );
        // Start ageing if the account was clear, or if this bill was made
        // offline before the charge the ageing runs from now.
        await client.query(
          'UPDATE credit_customers SET oldest_due_at = $1 WHERE id = $2 AND (oldest_due_at IS NULL OR oldest_due_at > $1)',
          [now, params.creditCustomerId]
        );
      }

      // 8. Insert Payment Record
      if (params.paymentMethod) {
        await client.query(
          `INSERT INTO payments (id, order_id, method, status, amount, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [crypto.randomUUID(), orderId, params.paymentMethod, paymentStatus, total, now, now]
        );
      }

      // 9. Insert Queue Ticket Record
      await client.query(
        `INSERT INTO queue_tickets (id, order_id, store_id, business_date, ticket_number, created_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [crypto.randomUUID(), orderId, params.storeId, businessDate, ticketNumber, now]
      );

      // 10. Log Audit Trail
      await auditLogger.log({
        client,
        actorId: params.actorId || 'CUSTOMER',
        actorRole: params.source === 'STAFF_POS' ? 'STAFF' : undefined,
        storeId: params.storeId,
        action: 'ORDER_CREATED',
        entityType: 'ORDER',
        entityId: orderId,
        amount: total,
        details: { ticketNumber, source: params.source, paymentStatus },
      });

      // Construct Order object
      const createdOrder: Order = {
        id: orderId,
        clientOrderId,
        storeId: params.storeId,
        customerId: params.customerId || undefined,
        customerName: params.customerName || undefined,
        source: params.source,
        status: initialStatus,
        paymentStatus,
        payMethod: params.paymentMethod,
        isWholesale: !!params.isWholesale,
        creditCustomerId: params.creditCustomerId || undefined,
        invoiceNumber: invoiceNumber || undefined,
        cashTendered: params.cashTendered,
        qrPayMode: params.qrPayMode,
        qrExpectedAmount: qrExpectedAmount ?? undefined,
        expiresAt: expiresAt || undefined,
        ticketNumber,
        subtotal,
        discount,
        taxAdded: taxAdded || undefined,
        total,
        notes: params.notes || undefined,
        createdAt: now,
        acceptedAt: acceptedAt || undefined,
        preparingAt: preparingAt || undefined,
        readyAt: readyAt || undefined,
        completedAt: completedAt || undefined,
        items: computedItems.map((i) => ({
          id: i.id,
          orderId,
          productId: i.productId,
          packId: i.packId || undefined,
          sellUnit: i.sellUnit,
          productNameSnapshot: i.productName,
          unitPriceSnapshot: i.unitPrice,
          costSnapshot: i.costSnapshot ?? undefined,
          quantity: i.quantity,
          modifiers: i.modifiersJson ? JSON.parse(i.modifiersJson) : undefined,
          subtotal: i.itemSubtotal,
        })),
      };

      realtimeService.emit(params.storeId, {
        type: 'ORDER_CREATED',
        order: createdOrder,
      });

      return createdOrder;
    });

    try {
      return await create();
    } catch (err: any) {
      // The same sale sent twice at once (a retry crossing the first try): both
      // passed the check above, one was saved, so hand that one back.
      if (err?.code === '23505') {
        const saved = await queryOne('SELECT id FROM orders WHERE store_id = $2 AND (id = $1 OR client_order_id = $3)', [orderId, params.storeId, clientOrderId]);
        if (saved) return (await this.getOrderById(saved.id))!;
      }
      throw err;
    }
  }

  /**
   * Undo a shop's sale that was billed by mistake: the goods go back on the
   * shelf, a credit bill comes off the customer's account, and the sale leaves
   * the totals. The bill stays in the list as cancelled, so numbers have no gaps.
   */
  public async cancelRetailSale(orderId: string, storeId: string, actor: { id?: string; role?: string }): Promise<Order> {
    await transaction(async (client) => {
      const peek = (await client.query('SELECT credit_customer_id FROM orders WHERE id = $1 AND store_id = $2', [orderId, storeId])).rows[0];
      const store = (await client.query('SELECT mode FROM stores WHERE id = $1', [storeId])).rows[0];
      if (!peek || store?.mode !== 'RETAIL') throw new HttpError(404, 'SALE_NOT_FOUND', 'This sale was not found. Go back and refresh.');
      // Account first, then the bill: the same order a payment locks them in.
      const cust = peek.credit_customer_id
        ? (await client.query('SELECT * FROM credit_customers WHERE id = $1 AND store_id = $2 FOR UPDATE', [peek.credit_customer_id, storeId])).rows[0]
        : null;
      const o = (await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId])).rows[0];
      if (o.status === 'CANCELLED') return; // a second tap

      const credit = o.pay_method === 'CREDIT';
      const invoiced = (await client.query('SELECT id FROM gst_documents WHERE order_id = $1 LIMIT 1', [orderId])).rows.length > 0;
      const instead = invoiced ? ' Use “Return goods” to make a credit note instead.' : '';
      if (credit && Number(o.amount_paid || 0) > 0) {
        throw new HttpError(409, 'BILL_HAS_PAYMENT', 'Money was already received against this bill, so it can’t be cancelled.' + instead);
      }
      // An earlier day's cash is already counted.
      if (!credit && o.business_date !== istBusinessDate()) {
        throw new HttpError(409, 'DAY_IS_OVER', 'Only today’s paid sales can be cancelled. That day’s cash is already counted.' + instead);
      }

      const now = new Date().toISOString();
      await cancelInvoice(client, orderId, now);
      await client.query("UPDATE orders SET status = 'CANCELLED', cancelled_at = $1, cancellation_reason = $2 WHERE id = $3", [now, 'Cancelled by the shop', orderId]);

      const items = (await client.query('SELECT * FROM order_items WHERE order_id = $1', [orderId])).rows as any[];
      for (const it of items) {
        const back = Number(it.stock_taken ?? it.quantity);
        if (it.pack_id) await client.query('UPDATE product_packs SET stock = stock + $1::int WHERE id = $2 AND store_id = $3', [Math.round(back), it.pack_id, storeId]);
        else if (it.sell_unit === 'GRAM') await client.query('UPDATE products SET stock_grams = COALESCE(stock_grams, 0) + $1::numeric WHERE id = $2 AND store_id = $3', [back, it.product_id, storeId]);
      }

      if (credit && cust) {
        const total = Number(o.total);
        await client.query(
          `INSERT INTO dues_entries (id, store_id, customer_id, order_id, kind, amount, note, business_date, created_at)
           VALUES ($1, $2, $3, $4, 'CHARGE', $5, 'Cancelled', $6, $7)`,
          [crypto.randomUUID(), storeId, cust.id, orderId, -total, istBusinessDate(), now]
        );
        const owes = Math.max(0, Math.round((Number(cust.owes) - total) * 100) / 100);
        const open = (
          await client.query(
            `SELECT total, amount_paid, created_at FROM orders
             WHERE store_id = $1 AND credit_customer_id = $2 AND pay_method = 'CREDIT' AND status <> 'CANCELLED' AND amount_paid < total
             ORDER BY created_at ASC`,
            [storeId, cust.id]
          )
        ).rows as any[];
        // More owed than the open bills add up to is an old balance: keep its age.
        const billed = open.reduce((s, b) => s + Number(b.total) - Number(b.amount_paid), 0);
        const oldest = owes <= 0 ? null : owes - billed > 0.005 ? cust.oldest_due_at : open[0].created_at;
        await client.query('UPDATE credit_customers SET owes = $1, oldest_due_at = $2 WHERE id = $3', [owes, oldest, cust.id]);
      }
    });

    await auditLogger.log({
      actorId: actor.id || 'STAFF',
      actorRole: (actor.role as any) || 'STAFF',
      storeId,
      action: 'ORDER_STATUS_CHANGED',
      entityType: 'ORDER',
      entityId: orderId,
      details: { newStatus: 'CANCELLED', reason: 'Cancelled by the shop' },
    });
    const updated = (await this.getOrderById(orderId))!;
    realtimeService.emit(storeId, { type: 'ORDER_UPDATED', order: updated, previousStatus: 'COMPLETED' });
    return updated;
  }

  /**
   * Transition order to a new state with strict state machine validation
   */
  public async updateOrderStatus(orderId: string, storeId: string, newStatus: OrderStatus, reason?: string): Promise<Order> {
    const existing = await this.getOrderById(orderId);
    if (!existing) {
      throw new Error(`Order not found: ${orderId}`);
    }

    if (existing.storeId !== storeId) {
      throw new Error(`Unauthorized: Order does not belong to store ${storeId}`);
    }

    const allowedTransitions = ALLOWED_ORDER_TRANSITIONS[existing.status];
    if (!allowedTransitions.includes(newStatus)) {
      throw new Error(
        `Invalid status transition: Cannot transition order from ${existing.status} to ${newStatus}. Allowed transitions: [${allowedTransitions.join(
          ', '
        )}]`
      );
    }

    const now = new Date().toISOString();
    const updates: string[] = ['status = $1'];
    const values: any[] = [newStatus];
    let idx = 2;

    if (newStatus === 'ACCEPTED' && !existing.acceptedAt) {
      updates.push(`accepted_at = $${idx++}`);
      values.push(now);
    } else if (newStatus === 'PREPARING') {
      if (!existing.acceptedAt) {
        updates.push(`accepted_at = $${idx++}`);
        values.push(now);
      }
      updates.push(`preparing_at = $${idx++}`);
      values.push(now);
    } else if (newStatus === 'READY') {
      updates.push(`ready_at = $${idx++}`);
      values.push(now);
      await query('UPDATE queue_tickets SET called_at = $1 WHERE order_id = $2', [now, orderId]);
    } else if (newStatus === 'COMPLETED') {
      updates.push(`completed_at = $${idx++}`);
      values.push(now);
      await query('UPDATE queue_tickets SET completed_at = $1 WHERE order_id = $2', [now, orderId]);
    } else if (newStatus === 'CANCELLED') {
      updates.push(`cancelled_at = $${idx++}`);
      values.push(now);
      if (reason) {
        updates.push(`cancellation_reason = $${idx++}`);
        values.push(reason);
      }
    }

    values.push(orderId, storeId);
    const orderIdParamIdx = idx++;
    const storeIdParamIdx = idx++;

    await query(
      `UPDATE orders SET ${updates.join(', ')} WHERE id = $${orderIdParamIdx} AND store_id = $${storeIdParamIdx}`,
      values
    );

    const updatedOrder = (await this.getOrderById(orderId))!;

    await auditLogger.log({
      actorId: 'STAFF',
      actorRole: 'STAFF',
      storeId,
      action: 'ORDER_STATUS_CHANGED',
      entityType: 'ORDER',
      entityId: orderId,
      details: { previousStatus: existing.status, newStatus, reason },
    });

    realtimeService.emit(storeId, {
      type: 'ORDER_UPDATED',
      order: updatedOrder,
      previousStatus: existing.status,
    });

    return updatedOrder;
  }

  /**
   * Fetch single order by ID with its snapshotted items
   */
  public async getOrderById(orderId: string): Promise<Order | null> {
    const row = await queryOne('SELECT * FROM orders WHERE id = $1', [orderId]);
    if (!row) return null;

    const items = await query('SELECT * FROM order_items WHERE order_id = $1', [orderId]);
    return this.mapOrderRow(row, items);
  }

  /**
   * List orders for a store with optional status filters
   */
  public async listOrders(storeId: string, options?: { status?: OrderStatus; limit?: number }): Promise<Order[]> {
    let sql = 'SELECT * FROM orders WHERE store_id = $1';
    const params: any[] = [storeId];
    let idx = 2;

    if (options?.status) {
      sql += ` AND status = $${idx++}`;
      params.push(options.status);
    }

    sql += ' ORDER BY created_at DESC';

    if (options?.limit) {
      sql += ` LIMIT $${idx++}`;
      params.push(options.limit);
    }

    const rows = await query(sql, params);
    if (rows.length === 0) return [];

    const orderIds = rows.map((r) => r.id);
    const allItems = await query('SELECT * FROM order_items WHERE order_id = ANY($1::varchar[])', [orderIds]);

    const itemsByOrderId: Record<string, any[]> = {};
    for (const it of allItems) {
      if (!itemsByOrderId[it.order_id]) {
        itemsByOrderId[it.order_id] = [];
      }
      itemsByOrderId[it.order_id].push(it);
    }

    return rows.map((r) => this.mapOrderRow(r, itemsByOrderId[r.id] || []));
  }

  private mapOrderRow(row: any, items: any[]): Order {
    return {
      id: row.id,
      clientOrderId: row.client_order_id || undefined,
      storeId: row.store_id,
      customerId: row.customer_id,
      customerName: row.customer_name || undefined,
      customerPhone: row.customer_phone || undefined,
      source: row.source as OrderSource,
      status: row.status as OrderStatus,
      paymentStatus: row.payment_status as PaymentStatus,
      payMethod: (row.pay_method as PaymentMethod) || undefined,
      isWholesale: Boolean(row.is_wholesale),
      creditCustomerId: row.credit_customer_id || undefined,
      invoiceNumber: row.invoice_number || undefined,
      cashTendered: row.cash_tendered != null ? Number(row.cash_tendered) : undefined,
      qrPayMode: row.qr_pay_mode || undefined,
      qrExpectedAmount: row.qr_expected_amount != null ? Number(row.qr_expected_amount) : undefined,
      expiresAt: row.expires_at ? new Date(row.expires_at).toISOString() : undefined,
      ticketNumber: row.ticket_number,
      subtotal: Number(row.subtotal),
      discount: Number(row.discount || 0),
      taxAdded: Number(row.tax_added || 0) || undefined,
      total: Number(row.total),
      notes: row.notes || undefined,
      createdAt: new Date(row.created_at).toISOString(),
      acceptedAt: row.accepted_at ? new Date(row.accepted_at).toISOString() : undefined,
      preparingAt: row.preparing_at ? new Date(row.preparing_at).toISOString() : undefined,
      readyAt: row.ready_at ? new Date(row.ready_at).toISOString() : undefined,
      completedAt: row.completed_at ? new Date(row.completed_at).toISOString() : undefined,
      cancelledAt: row.cancelled_at ? new Date(row.cancelled_at).toISOString() : undefined,
      cancellationReason: row.cancellation_reason || undefined,
      readyEta: row.ready_eta ? new Date(row.ready_eta).toISOString() : undefined,
      extraMinutes: Number(row.extra_minutes || 0) || undefined,
      readyBy: row.ready_by || undefined,
      items: items.map((i) => ({
        id: i.id,
        orderId: i.order_id,
        productId: i.product_id,
        packId: i.pack_id || undefined,
        sellUnit: (i.sell_unit as any) || undefined,
        productNameSnapshot: i.product_name_snapshot,
        unitPriceSnapshot: Number(i.unit_price_snapshot),
        costSnapshot: i.cost_snapshot != null ? Number(i.cost_snapshot) : undefined,
        quantity: Number(i.quantity),
        modifiers: i.modifiers_json ? (typeof i.modifiers_json === 'string' ? JSON.parse(i.modifiers_json) : i.modifiers_json) : undefined,
        subtotal: Number(i.subtotal),
      })),
    };
  }
}

export const orderEngine = new OrderEngine();
