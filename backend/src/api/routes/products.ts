import { Router, Response } from 'express';
import { AuthenticatedRequest, requireRole } from '../middleware/auth';
import { query, queryOne, execute } from '../../db';
import { CreateProductSchema, UpdateProductSchema, CreateCategorySchema } from '@floq/validation';
import crypto from 'crypto';

const router = Router();

const DAY_MS = 24 * 60 * 60 * 1000;

/** How fast each pack (units) or loose good (grams) sells per day over the last
 *  two weeks. A new shop is averaged over at least a week, so one busy morning
 *  doesn't mark the whole shelf as running out. */
async function salesPace(storeId: string): Promise<Record<string, number>> {
  const since = new Date(Date.now() - 14 * DAY_MS).toISOString();
  const rows = await query(
    `SELECT i.product_id, i.pack_id, i.sell_unit, i.quantity, o.created_at FROM order_items i
       JOIN orders o ON o.id = i.order_id
      WHERE o.store_id = $1 AND o.created_at >= $2 AND o.status <> 'CANCELLED'`,
    [storeId, since]
  );
  const sold: Record<string, number> = {};
  let first = Date.now();
  for (const r of rows) {
    const key = r.pack_id || (r.sell_unit === 'GRAM' ? r.product_id : null);
    if (!key) continue;
    sold[key] = (sold[key] || 0) + Number(r.quantity);
    first = Math.min(first, new Date(r.created_at).getTime());
  }
  const days = Math.min(14, Math.max(7, Math.ceil((Date.now() - first) / DAY_MS)));
  for (const k of Object.keys(sold)) sold[k] = sold[k] / days;
  return sold;
}

// GET /api/products - Get all categories and products for the authenticated store
router.get('/', async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const categories = await query(
      'SELECT * FROM categories WHERE store_id = $1 AND is_active = true ORDER BY sort_order ASC',
      [req.storeId]
    );

    const products = await query('SELECT * FROM products WHERE store_id = $1 ORDER BY sort_order ASC', [
      req.storeId,
    ]);

    const store = await queryOne('SELECT mode FROM stores WHERE id = $1', [req.storeId]);
    const pace = store?.mode === 'RETAIL' ? await salesPace(req.storeId!) : {};

    // What the shop pays its suppliers is for the people who run it.
    const seesCosts = req.userRole === 'OWNER' || req.userRole === 'MANAGER';
    // Pack sizes for packed products, grouped by product.
    const packs = await query(
      'SELECT * FROM product_packs WHERE store_id = $1 ORDER BY sort_order ASC',
      [req.storeId]
    );
    const packsByProduct: Record<string, any[]> = {};
    for (const k of packs) {
      (packsByProduct[k.product_id] ||= []).push({
        id: k.id,
        productId: k.product_id,
        storeId: k.store_id,
        size: k.size,
        price: Number(k.price),
        wholesalePrice: k.wholesale_price != null ? Number(k.wholesale_price) : undefined,
        costPrice: seesCosts && k.cost_price != null ? Number(k.cost_price) : undefined,
        stock: Number(k.stock),
        caseQty: k.case_qty != null ? Number(k.case_qty) : undefined,
        dailyRate: pace[k.id] ?? Number(k.daily_rate),
        expiryNote: k.expiry_note || undefined,
        sortOrder: k.sort_order,
      });
    }

    const mappedProducts = products.map((p) => ({
      id: p.id,
      storeId: p.store_id,
      categoryId: p.category_id,
      name: p.name,
      nameLocal: p.name_local || undefined,
      description: p.description || undefined,
      price: Number(p.price),
      imageUrl: p.image_url || undefined,
      isAvailable: Boolean(p.is_available),
      sortOrder: p.sort_order,
      station: p.station,
        prepMinutes: p.prep_minutes != null ? Number(p.prep_minutes) : undefined,
        learnedPrepMinutes: p.learned_prep_minutes != null ? Number(p.learned_prep_minutes) : undefined,
      modifiers: [],
      packs: packsByProduct[p.id] || [],
      isLoose: Boolean(p.is_loose),
      perKg: p.per_kg != null ? Number(p.per_kg) : undefined,
      stockGrams: p.stock_grams != null ? Number(p.stock_grams) : undefined,
      hsn: p.hsn || undefined,
      gstRate: p.gst_rate != null ? Number(p.gst_rate) : undefined,
      costPerKg: seesCosts && p.cost_per_kg != null ? Number(p.cost_per_kg) : undefined,
      dailyGrams: pace[p.id] ?? (p.daily_grams != null ? Number(p.daily_grams) : undefined),
      createdAt: new Date(p.created_at).toISOString(),
      updatedAt: new Date(p.updated_at).toISOString(),
    }));

    res.json({
      categories: categories.map((c) => ({
        id: c.id,
        storeId: c.store_id,
        name: c.name,
        nameLocal: c.name_local || undefined,
        sortOrder: c.sort_order,
        isActive: Boolean(c.is_active),
        supplier: c.supplier || undefined,
        createdAt: new Date(c.created_at).toISOString(),
      })),
      products: mappedProducts,
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/products - Create a new product
router.post('/', requireRole('OWNER', 'MANAGER'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const input = CreateProductSchema.parse(req.body);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    await query(
      `INSERT INTO products (id, store_id, category_id, name, name_local, description, price, is_available, sort_order, station, created_at, updated_at, prep_minutes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        id,
        req.storeId,
        input.categoryId,
        input.name,
        input.nameLocal || null,
        input.description || null,
        input.price,
        input.isAvailable !== false,
        input.sortOrder,
        input.station,
        now,
        now,
        input.prepMinutes ?? null,
      ]
    );

    const created = await queryOne('SELECT * FROM products WHERE id = $1', [id]);
    res.status(201).json({
      product: {
        id: created.id,
        storeId: created.store_id,
        categoryId: created.category_id,
        name: created.name,
        description: created.description,
        price: Number(created.price),
        imageUrl: created.image_url,
        isAvailable: Boolean(created.is_available),
        sortOrder: created.sort_order,
        station: created.station,
        prepMinutes: created.prep_minutes != null ? Number(created.prep_minutes) : undefined,
        learnedPrepMinutes: created.learned_prep_minutes != null ? Number(created.learned_prep_minutes) : undefined,
        createdAt: new Date(created.created_at).toISOString(),
        updatedAt: new Date(created.updated_at).toISOString(),
      },
    });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/products/:id - Update product
router.patch('/:id', requireRole('OWNER', 'MANAGER'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const input = UpdateProductSchema.parse(req.body);
    const productId = req.params.id;

    const fields: string[] = ['updated_at = $1'];
    const values: any[] = [new Date().toISOString()];
    let idx = 2;

    if (input.name !== undefined) {
      fields.push(`name = $${idx++}`);
      values.push(input.name);
    }
    if (input.nameLocal !== undefined) {
      fields.push(`name_local = $${idx++}`);
      values.push(input.nameLocal || null);
    }
    if (input.price !== undefined) {
      fields.push(`price = $${idx++}`);
      values.push(input.price);
    }
    if (input.categoryId !== undefined) {
      fields.push(`category_id = $${idx++}`);
      values.push(input.categoryId);
    }
    if (input.description !== undefined) {
      fields.push(`description = $${idx++}`);
      values.push(input.description);
    }
    if (input.isAvailable !== undefined) {
      fields.push(`is_available = $${idx++}`);
      values.push(input.isAvailable);
    }
    if (input.sortOrder !== undefined) {
      fields.push(`sort_order = $${idx++}`);
      values.push(input.sortOrder);
    }
    if (input.station !== undefined) {
      fields.push(`station = $${idx++}`);
      values.push(input.station);
    }
    if (input.prepMinutes !== undefined) {
      // A new usual time from the owner replaces what floq learned. The app
      // sends the whole item back on every save, so only a real change counts.
      const cur = await queryOne('SELECT prep_minutes FROM products WHERE id = $1 AND store_id = $2', [productId, req.storeId]);
      const was = cur?.prep_minutes != null ? Number(cur.prep_minutes) : null;
      if (was !== (input.prepMinutes ?? null)) {
        fields.push(`prep_minutes = $${idx++}`, 'learned_prep_minutes = NULL');
        values.push(input.prepMinutes);
      }
    }

    const prodParamIdx = idx++;
    const storeParamIdx = idx++;
    values.push(productId, req.storeId);

    const changes = await execute(
      `UPDATE products SET ${fields.join(', ')} WHERE id = $${prodParamIdx} AND store_id = $${storeParamIdx}`,
      values
    );

    if (changes === 0) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }

    const updated = await queryOne('SELECT * FROM products WHERE id = $1', [productId]);
    res.json({
      product: {
        id: updated.id,
        storeId: updated.store_id,
        categoryId: updated.category_id,
        name: updated.name,
        description: updated.description,
        price: Number(updated.price),
        imageUrl: updated.image_url,
        isAvailable: Boolean(updated.is_available),
        sortOrder: updated.sort_order,
        station: updated.station,
        prepMinutes: updated.prep_minutes != null ? Number(updated.prep_minutes) : undefined,
        learnedPrepMinutes: updated.learned_prep_minutes != null ? Number(updated.learned_prep_minutes) : undefined,
        createdAt: new Date(updated.created_at).toISOString(),
        updatedAt: new Date(updated.updated_at).toISOString(),
      },
    });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/products/:id/availability - Toggle sold-out (store-scoped)
router.patch('/:id/availability', async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const isAvailable = Boolean(req.body?.isAvailable);
    const changes = await execute(
      'UPDATE products SET is_available = $1, updated_at = $2 WHERE id = $3 AND store_id = $4',
      [isAvailable, new Date().toISOString(), req.params.id, req.storeId]
    );
    if (changes === 0) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }
    const updated = await queryOne('SELECT * FROM products WHERE id = $1', [req.params.id]);
    res.json({
      product: {
        id: updated.id,
        storeId: updated.store_id,
        categoryId: updated.category_id,
        name: updated.name,
        nameLocal: updated.name_local || undefined,
        price: Number(updated.price),
        isAvailable: Boolean(updated.is_available),
        sortOrder: updated.sort_order,
        station: updated.station,
        prepMinutes: updated.prep_minutes != null ? Number(updated.prep_minutes) : undefined,
        learnedPrepMinutes: updated.learned_prep_minutes != null ? Number(updated.learned_prep_minutes) : undefined,
        createdAt: new Date(updated.created_at).toISOString(),
        updatedAt: new Date(updated.updated_at).toISOString(),
      },
    });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/products/:id - Delete product
router.delete('/:id', requireRole('OWNER', 'MANAGER'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const changes = await execute('DELETE FROM products WHERE id = $1 AND store_id = $2', [req.params.id, req.storeId]);
    if (changes === 0) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }
    res.json({ success: true, message: 'Product deleted' });
  } catch (err) {
    next(err);
  }
});

// POST /api/products/categories - Create category
router.post('/categories', requireRole('OWNER', 'MANAGER'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const input = CreateCategorySchema.parse(req.body);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    await query(
      `INSERT INTO categories (id, store_id, name, name_local, sort_order, is_active, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [id, req.storeId, input.name, input.nameLocal || null, input.sortOrder, input.isActive !== false, now]
    );

    res.status(201).json({
      category: {
        id,
        storeId: req.storeId,
        name: input.name,
        nameLocal: input.nameLocal,
        sortOrder: input.sortOrder,
        isActive: input.isActive,
        createdAt: now,
      },
    });
  } catch (err) {
    next(err);
  }
});

export default router;
