import { requireStandard } from '../middleware/plan';
import { Router, Response } from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import { AuthenticatedRequest, requireRole } from '../middleware/auth';
import { query, queryOne, execute } from '../../db';
import { orderEngine } from '../../services/orderEngine';
import { signLink, ensureBillNumber, applyPayment, billDue } from '../../services/billService';

const router = Router();

const digits = (p: unknown) => String(p || '').replace(/\D/g, '').slice(-10);

// GET /api/bills — every numbered bill and estimate, newest first, with what is
// still owed. The app filters and searches this list itself. With ?all=1 a shop
// also gets sales that were never sent as a bill, so a wrong one can be found.
router.get('/', requireRole('OWNER', 'MANAGER'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const all = req.query.all === '1' && (await queryOne('SELECT mode FROM stores WHERE id = $1', [req.storeId]))?.mode === 'RETAIL';
    const orders = await query(
      `SELECT o.id, o.status, o.customer_name, o.invoice_number, o.total, o.amount_paid, o.pay_method, o.created_at, o.bill_to_name, o.credit_customer_id, o.buyer_id, o.gst_pending, c.name AS cust_name, g.id AS gst_id
       FROM orders o LEFT JOIN credit_customers c ON c.id = COALESCE(o.credit_customer_id, o.buyer_id)
       LEFT JOIN gst_documents g ON g.order_id = o.id AND g.kind = 'INVOICE'
       WHERE o.store_id = $1 ${all ? '' : 'AND o.invoice_number IS NOT NULL'}
       ORDER BY o.created_at DESC LIMIT 300`,
      [req.storeId]
    );
    const estimates = await query(
      'SELECT id, number, customer_name, customer_phone, total, status, cart_json, created_at FROM estimates WHERE store_id = $1 ORDER BY created_at DESC LIMIT 100',
      [req.storeId]
    );
    const store = await queryOne('SELECT last_invoice_number FROM stores WHERE id = $1', [req.storeId]);
    const bills = [
      ...orders.map((o: any) => ({
        kind: 'BILL' as const,
        id: o.id,
        number: o.invoice_number || '',
        name: o.bill_to_name || o.cust_name || o.customer_name || undefined,
        customerId: o.credit_customer_id || o.buyer_id || undefined,
        gst: o.gst_id ? true : undefined,
        gstPending: o.gst_pending || undefined,
        total: Number(o.total),
        due: billDue(o),
        payMethod: o.pay_method || undefined,
        status: o.status === 'CANCELLED' ? 'CANCELLED' : undefined,
        createdAt: o.created_at,
        path: `/b/${signLink('b', o.id)}`,
      })),
      ...estimates.map((e: any) => ({
        kind: 'ESTIMATE' as const,
        id: e.id,
        number: `E-${e.number}`,
        name: e.customer_name || undefined,
        phone: e.customer_phone || undefined,
        total: Number(e.total),
        due: 0,
        status: e.status,
        cart: e.cart_json ? JSON.parse(e.cart_json) : undefined,
        createdAt: e.created_at,
        path: `/e/${signLink('e', e.id)}`,
      })),
    ].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    res.json({ bills, nextNumber: Number(store?.last_invoice_number ?? 0) + 1 });
  } catch (err) {
    next(err);
  }
});

const ShareSchema = z.object({
  name: z.string().max(120).optional(),
  phone: z.string().max(20).optional(),
  email: z.string().email().max(200).optional().or(z.literal('')),
  via: z.enum(['WHATSAPP', 'EMAIL', 'BOTH']).optional(),
});

// POST /api/bills/:orderId/share — number the bill (first time only), save who
// it is for and how they want it, and hand back the link.
router.post('/:orderId/share', async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const body = ShareSchema.safeParse(req.body || {});
    if (!body.success) {
      res.status(400).json({ error: 'Check the phone number and email.' });
      return;
    }
    const number = await ensureBillNumber(req.storeId!, req.params.orderId);
    if (!number) {
      res.status(404).json({ error: 'Sale not found' });
      return;
    }
    const { name, email, via } = body.data;
    const phone = digits(body.data.phone);
    if (name !== undefined) {
      await execute('UPDATE orders SET bill_to_name = $1 WHERE id = $2 AND store_id = $3', [name.trim() || null, req.params.orderId, req.storeId]);
    }
    if (phone.length === 10) {
      const now = new Date().toISOString();
      const changed = await execute(
        'UPDATE bill_contacts SET name = $1, email = $2, send_via = $3, updated_at = $4 WHERE store_id = $5 AND phone = $6',
        [name?.trim() || null, email || null, via || null, now, req.storeId, phone]
      );
      if (!changed) {
        await execute(
          'INSERT INTO bill_contacts (id, store_id, phone, name, email, send_via, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7)',
          [crypto.randomUUID(), req.storeId, phone, name?.trim() || null, email || null, via || null, now]
        );
      }
    }
    res.json({ number, path: `/b/${signLink('b', req.params.orderId)}` });
  } catch (err) {
    next(err);
  }
});

// POST /api/bills/:orderId/cancel — a sale billed by mistake.
router.post('/:orderId/cancel', requireRole('OWNER', 'MANAGER'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const order = await orderEngine.cancelRetailSale(req.params.orderId, req.storeId!, { id: req.userId, role: req.userRole });
    res.json({ order });
  } catch (err) {
    next(err);
  }
});

// GET /api/bills/contacts/:phone — what we remember about this number.
router.get('/contacts/:phone', async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const c = await queryOne('SELECT name, email, send_via FROM bill_contacts WHERE store_id = $1 AND phone = $2', [
      req.storeId,
      digits(req.params.phone),
    ]);
    res.json({ contact: c ? { name: c.name || undefined, email: c.email || undefined, via: c.send_via || undefined } : null });
  } catch (err) {
    next(err);
  }
});

// POST /api/bills/:orderId/payments — money received against one credit bill.
router.post('/:orderId/payments', requireRole('OWNER', 'MANAGER'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const amount = Number(req.body?.amount);
    const method = ['UPI', 'CASH', 'BANK'].includes(req.body?.method) ? req.body.method : 'CASH';
    if (!(amount > 0)) {
      res.status(400).json({ error: 'Enter the amount received' });
      return;
    }
    const o = await queryOne('SELECT * FROM orders WHERE id = $1 AND store_id = $2', [req.params.orderId, req.storeId]);
    if (!o) {
      res.status(404).json({ error: 'Bill not found' });
      return;
    }
    if (o.pay_method !== 'CREDIT' || !o.credit_customer_id) {
      res.status(400).json({ error: 'This bill was paid at the counter' });
      return;
    }
    if (o.status === 'CANCELLED') {
      res.status(400).json({ error: 'This bill was cancelled' });
      return;
    }
    const due = billDue(o);
    if (amount > due) {
      res.status(400).json({ error: `Only ₹${due} is left on this bill` });
      return;
    }
    await applyPayment(req.storeId!, o.credit_customer_id, amount, {
      orderId: o.id,
      method,
      note: o.invoice_number ? `Bill ${o.invoice_number}` : undefined,
    });
    const after = await queryOne('SELECT total, amount_paid, pay_method FROM orders WHERE id = $1', [o.id]);
    const cust = await queryOne('SELECT owes FROM credit_customers WHERE id = $1', [o.credit_customer_id]);
    res.json({ due: billDue(after), customerOwes: Number(cust?.owes || 0) });
  } catch (err) {
    next(err);
  }
});

const EstimateSchema = z.object({
  lines: z.array(z.object({ name: z.string().max(200), qty: z.string().max(30), rate: z.number().optional(), amount: z.number() })).min(1).max(200),
  cart: z.record(z.number()).optional(),
  total: z.number().nonnegative(),
  customerName: z.string().max(120).optional(),
  customerPhone: z.string().max(20).optional(),
});

// POST /api/bills/estimates — save a quote. No stock or money moves.
router.post('/estimates', async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const body = EstimateSchema.safeParse(req.body || {});
    if (!body.success) {
      res.status(400).json({ error: 'Add at least one item to the estimate' });
      return;
    }
    const e = body.data;
    const id = crypto.randomUUID();
    // ponytail: max+1 can collide if two phones save at the same instant; a
    // counter column fixes it if that ever shows up.
    const last = await queryOne('SELECT MAX(number) AS n FROM estimates WHERE store_id = $1', [req.storeId]);
    const number = Number(last?.n || 0) + 1;
    await execute(
      `INSERT INTO estimates (id, store_id, number, customer_name, customer_phone, lines_json, cart_json, total, status, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'OPEN', $9)`,
      [id, req.storeId, number, e.customerName?.trim() || null, digits(e.customerPhone) || null, JSON.stringify(e.lines), e.cart ? JSON.stringify(e.cart) : null, e.total, new Date().toISOString()]
    );
    res.status(201).json({ id, number: `E-${number}`, path: `/e/${signLink('e', id)}` });
  } catch (err) {
    next(err);
  }
});

// POST /api/bills/estimates/:id/converted — the estimate became this sale.
router.post('/estimates/:id/converted', async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const changed = await execute("UPDATE estimates SET status = 'BILLED', order_id = $1 WHERE id = $2 AND store_id = $3", [
      req.body?.orderId || null,
      req.params.id,
      req.storeId,
    ]);
    if (!changed) {
      res.status(404).json({ error: 'Estimate not found' });
      return;
    }
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

// POST /api/bills/pay-links — link a dues reminder carries: what the customer
// owes right now, with a UPI pay button. On every plan, like reminders.
router.post('/pay-links', requireRole('OWNER', 'MANAGER'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const cust = await queryOne('SELECT id FROM credit_customers WHERE id = $1 AND store_id = $2', [req.body?.customerId, req.storeId]);
    if (!cust) {
      res.status(404).json({ error: 'Customer not found' });
      return;
    }
    res.json({ path: `/s/${signLink('s', `${cust.id}|pay`)}` });
  } catch (err) {
    next(err);
  }
});

// POST /api/bills/statements — link to a customer's month statement
// (period "YYYY-MM") or every unpaid bill (period "unpaid").
router.post('/statements', requireRole('OWNER', 'MANAGER'), requireStandard('Sending account statements'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const { customerId, period } = req.body || {};
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period) && period !== 'unpaid') {
      res.status(400).json({ error: 'period must be YYYY-MM or unpaid' });
      return;
    }
    const cust = await queryOne('SELECT id FROM credit_customers WHERE id = $1 AND store_id = $2', [customerId, req.storeId]);
    if (!cust) {
      res.status(404).json({ error: 'Customer not found' });
      return;
    }
    res.json({ path: `/s/${signLink('s', `${cust.id}|${period}`)}` });
  } catch (err) {
    next(err);
  }
});

// PUT /api/bills/numbering — where bill numbers carry on from (e.g. an old
// bill book). Once a bill has gone out only forward, so no number is ever issued twice.
router.put('/numbering', requireRole('OWNER', 'MANAGER'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const nextNo = Number(req.body?.next);
    const cur = await queryOne('SELECT last_invoice_number FROM stores WHERE id = $1', [req.storeId]);
    const used = await queryOne('SELECT id FROM orders WHERE store_id = $1 AND invoice_number IS NOT NULL LIMIT 1', [req.storeId]);
    const last = used ? Number(cur?.last_invoice_number ?? 0) : 0;
    if (!Number.isInteger(nextNo) || nextNo < 1 || nextNo > 99999999) {
      res.status(400).json({ error: 'Enter a whole number' });
      return;
    }
    if (nextNo <= last) {
      res.status(400).json({ error: `Bill ${last} is already used. Start at ${last + 1} or higher.` });
      return;
    }
    await execute('UPDATE stores SET last_invoice_number = $1 WHERE id = $2', [nextNo - 1, req.storeId]);
    res.json({ nextNumber: nextNo });
  } catch (err) {
    next(err);
  }
});

export default router;
