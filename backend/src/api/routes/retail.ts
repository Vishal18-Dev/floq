import { Router, Response } from 'express';
import { AuthenticatedRequest, requireRole } from '../middleware/auth';
import { query, queryOne, execute } from '../../db';
import crypto from 'crypto';
import { applyPayment } from '../../services/billService';

const router = Router();

const DAY_MS = 24 * 60 * 60 * 1000;

function mapCustomer(c: any) {
  const owes = Number(c.owes);
  const oldest = c.oldest_due_at ? new Date(c.oldest_due_at).getTime() : null;
  const days = owes > 0 && oldest ? Math.max(0, Math.floor((Date.now() - oldest) / DAY_MS)) : 0;
  return {
    id: c.id,
    storeId: c.store_id,
    name: c.name,
    kind: c.kind,
    phone: c.phone || undefined,
    creditLimit: Number(c.credit_limit),
    owes,
    oldestDueAt: c.oldest_due_at || undefined,
    days,
    createdAt: c.created_at ? new Date(c.created_at).toISOString() : undefined,
  };
}

// GET /api/retail/customers — credit accounts (shops + regulars) with balances.
router.get('/customers', requireRole('OWNER', 'MANAGER'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const rows = await query(
      'SELECT * FROM credit_customers WHERE store_id = $1 ORDER BY name ASC',
      [req.storeId]
    );
    res.json({ customers: rows.map(mapCustomer) });
  } catch (err) {
    next(err);
  }
});

// POST /api/retail/customers — add a credit account.
router.post('/customers', requireRole('OWNER', 'MANAGER'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const { name, kind, phone, creditLimit } = req.body || {};
    if (!name || typeof name !== 'string') {
      res.status(400).json({ error: 'name is required' });
      return;
    }
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    // No limit given → the store's "Limit for new customers" from Settings.
    let limit = Number(creditLimit) || 0;
    if (!limit) {
      const s = await queryOne('SELECT default_credit_limit FROM store_settings WHERE store_id = $1', [req.storeId]);
      limit = Number(s?.default_credit_limit) || 0;
    }
    await query(
      `INSERT INTO credit_customers (id, store_id, name, kind, phone, credit_limit, owes, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, 0, $7)`,
      [id, req.storeId, name, kind === 'SHOP' ? 'SHOP' : 'REGULAR', phone || null, limit, now]
    );
    const created = await queryOne('SELECT * FROM credit_customers WHERE id = $1', [id]);
    res.status(201).json({ customer: mapCustomer(created) });
  } catch (err) {
    next(err);
  }
});

// POST /api/retail/customers/:id/paid — record a repayment. Omit amount to
// settle the whole balance ("Got paid" on the Dues screen).
router.post('/customers/:id/paid', requireRole('OWNER', 'MANAGER'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const cust = await queryOne('SELECT * FROM credit_customers WHERE id = $1 AND store_id = $2', [
      req.params.id,
      req.storeId,
    ]);
    if (!cust) {
      res.status(404).json({ error: 'Customer not found' });
      return;
    }
    const amount = req.body?.amount != null ? Number(req.body.amount) : null;
    const method = ['UPI', 'CASH', 'BANK'].includes(req.body?.method) ? req.body.method : undefined;
    const updated = await applyPayment(req.storeId!, cust.id, amount, { method, note: req.body?.note });
    res.json({ customer: mapCustomer(updated) });
  } catch (err) {
    next(err);
  }
});

// POST /api/retail/products — add a product with one pack, or a loose good.
router.post('/products', requireRole('OWNER', 'MANAGER'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const b = req.body || {};
    if (!b.name || !b.categoryId) {
      res.status(400).json({ error: 'name and categoryId are required' });
      return;
    }
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const isLoose = !!b.isLoose;
    await query(
      `INSERT INTO products (id, store_id, category_id, name, name_local, price, is_available, sort_order, station, is_loose, per_kg, stock_grams, daily_grams, cost_per_kg, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, true, 0, 'PACKAGED', $7, $8, $9, $10, $11, $12, $12)`,
      [
        id, req.storeId, b.categoryId, b.name, b.nameLocal || null,
        isLoose ? Number(b.perKg) || 0 : 0,
        isLoose,
        isLoose ? Number(b.perKg) || 0 : null,
        isLoose ? Number(b.stockGrams) || 0 : null,
        isLoose ? Number(b.dailyGrams) || 0 : null,
        isLoose ? Number(b.costPerKg) || null : null,
        now,
      ]
    );
    if (!isLoose && b.pack) {
      const k = b.pack;
      await query(
        `INSERT INTO product_packs (id, product_id, store_id, size, price, wholesale_price, cost_price, stock, case_qty, daily_rate, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 0)`,
        [`${id}_0`, id, req.storeId, k.size || '1 unit', Number(k.price) || 0, Number(k.wholesalePrice) || null, Number(k.costPrice) || null, Math.round(Number(k.stock) || 0), Math.round(Number(k.caseQty)) || null, Number(k.dailyRate) || 0]
      );
    }
    res.status(201).json({ id });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/retail/products/:id/per-kg — change a loose good's price per kg.
router.patch('/products/:id/per-kg', requireRole('OWNER', 'MANAGER'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const perKg = req.body?.perKg;
    if (typeof perKg !== 'number' || !(perKg > 0)) {
      res.status(400).json({ error: 'perKg must be a positive number' });
      return;
    }
    // price mirrors per_kg for loose goods (set that way on create).
    const changes = await execute(
      'UPDATE products SET per_kg = $1, price = $1, updated_at = $2 WHERE id = $3 AND store_id = $4 AND is_loose = true',
      [perKg, new Date().toISOString(), req.params.id, req.storeId]
    );
    if (changes === 0) {
      res.status(404).json({ error: 'Loose product not found' });
      return;
    }
    res.json({ product: { id: req.params.id, perKg } });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/retail/packs/:id — change a pack's selling / wholesale price.
router.patch('/packs/:id', requireRole('OWNER', 'MANAGER'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const { price, wholesalePrice } = req.body || {};
    if (typeof price !== 'number' || !(price > 0)) {
      res.status(400).json({ error: 'price must be a positive number' });
      return;
    }
    if (wholesalePrice != null && (typeof wholesalePrice !== 'number' || !(wholesalePrice > 0))) {
      res.status(400).json({ error: 'wholesalePrice must be a positive number' });
      return;
    }
    const changes = await execute(
      'UPDATE product_packs SET price = $1, wholesale_price = $2 WHERE id = $3 AND store_id = $4',
      [price, wholesalePrice ?? null, req.params.id, req.storeId]
    );
    if (changes === 0) {
      res.status(404).json({ error: 'Pack not found' });
      return;
    }
    const k = await queryOne('SELECT price, wholesale_price FROM product_packs WHERE id = $1', [req.params.id]);
    res.json({ pack: { id: req.params.id, price: Number(k.price), wholesalePrice: k.wholesale_price != null ? Number(k.wholesale_price) : undefined } });
  } catch (err) {
    next(err);
  }
});

// PUT /api/retail/buying-price - what the shop pays for a pack (each) or a loose good (per kg).
router.put('/buying-price', requireRole('OWNER', 'MANAGER'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const { id, loose, cost } = req.body || {};
    if (typeof id !== 'string' || typeof cost !== 'number' || !(cost > 0 && cost < 10000000)) {
      res.status(400).json({ error: 'Enter a buying price above 0' });
      return;
    }
    const changes = loose
      ? await execute('UPDATE products SET cost_per_kg = $1, updated_at = $2 WHERE id = $3 AND store_id = $4 AND is_loose = true', [cost, new Date().toISOString(), id, req.storeId])
      : await execute('UPDATE product_packs SET cost_price = $1 WHERE id = $2 AND store_id = $3', [cost, id, req.storeId]);
    if (changes === 0) {
      res.status(404).json({ error: 'Item not found' });
      return;
    }
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

// POST /api/retail/stock/receive — add received stock to packs / loose goods,
// updating the cost price when the supplier bill gives a new one.
router.post('/stock/receive', async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const lines: { packId?: string; productId?: string; qty: number; cost?: number }[] = req.body?.lines || [];
    for (const l of lines) {
      if (!l.qty || l.qty <= 0) continue;
      if (l.packId) {
        const cur = await queryOne('SELECT stock FROM product_packs WHERE id = $1 AND store_id = $2', [l.packId, req.storeId]);
        if (!cur) continue;
        const add = Math.round(Number(l.qty)); // packs are whole units; the numeric keypad allows decimals
        // Add in SQL, so a sale on another phone at the same moment isn't overwritten.
        if (l.cost != null) {
          await execute('UPDATE product_packs SET stock = stock + $1, cost_price = $2 WHERE id = $3', [add, Number(l.cost), l.packId]);
        } else {
          await execute('UPDATE product_packs SET stock = stock + $1 WHERE id = $2', [add, l.packId]);
        }
      } else if (l.productId) {
        const cur = await queryOne('SELECT stock_grams FROM products WHERE id = $1 AND store_id = $2', [l.productId, req.storeId]);
        if (!cur) continue;
        await execute('UPDATE products SET stock_grams = COALESCE(stock_grams, 0) + $1 WHERE id = $2', [Number(l.qty), l.productId]);
      }
    }
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

export default router;
