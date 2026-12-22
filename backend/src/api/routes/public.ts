import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { query, queryOne } from '../../db';
import { realtimeService } from '../../services/realtimeService';
import { qrDevice, rememberQrDevice } from '../../services/qrVisitors';
import { getQrSettings, qrState, placeQrOrder, publicOrderView, menuTags, tickerLines } from '../../services/qrOrdering';

const router = Router();

const activeStore = (slug: string) => queryOne("SELECT * FROM stores WHERE slug = $1 AND status = 'ACTIVE'", [slug]);

// GET /api/public/stores/:slug - Safe public store details
router.get('/stores/:slug', async (req: Request, res: Response, next) => {
  try {
    const store = await activeStore(req.params.slug);
    if (!store) {
      res.status(404).json({ error: 'STORE_NOT_FOUND', message: 'Store not found or inactive.' });
      return;
    }

    const s = await getQrSettings(store.id);
    const { state, waitMinutes } = await qrState(store, s);

    res.json({
      store: {
        id: store.id,
        name: store.name,
        nameLocal: store.name_local || undefined,
        slug: store.slug,
        storeType: store.store_type,
        address: store.address,
        city: store.city || undefined,
        phone: store.phone,
        openingTime: store.opening_time,
        closingTime: store.closing_time,
        typicalPrepTimeMinutes: s.typicalPrepMinutes,
        upiId: s.upiId,
        upiName: s.upiName || store.name,
      },
      // What the QR page may offer right now.
      qr: {
        state,
        waitMinutes,
        payByUpi: !!s.upiId,
        payAtCounter: s.payAtCounter,
      },
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/public/stores/:slug/products - Safe public product catalogue
router.get('/stores/:slug/products', async (req: Request, res: Response, next) => {
  try {
    const store = await activeStore(req.params.slug);
    if (!store) {
      res.status(404).json({ error: 'STORE_NOT_FOUND', message: 'Store not found.' });
      return;
    }

    const categories = await query(
      'SELECT id, name, name_local, sort_order FROM categories WHERE store_id = $1 AND is_active = true ORDER BY sort_order ASC',
      [store.id]
    );

    // Sold-out items stay listed (struck through, "Khatam") so regulars see
    // they exist.
    const products = await query(
      'SELECT * FROM products WHERE store_id = $1 ORDER BY sort_order ASC',
      [store.id]
    );
    const tags = await menuTags(store.id);

    const productsByCat: Record<string, any[]> = {};
    for (const p of products) {
      if (!productsByCat[p.category_id]) productsByCat[p.category_id] = [];
      productsByCat[p.category_id].push({
        id: p.id,
        name: p.name,
        nameLocal: p.name_local || undefined,
        description: p.description,
        price: Number(p.price),
        station: p.station,
        soldOut: !p.is_available,
        tag: tags[p.id],
        modifiers: [],
      });
    }

    const menu = categories
      .map((c) => ({
        category: {
          id: c.id,
          name: c.name,
          nameLocal: c.name_local || undefined,
        },
        products: productsByCat[c.id] || [],
      }))
      .filter((m) => m.products.length > 0);

    res.json({ menu });
  } catch (err) {
    next(err);
  }
});

// GET /api/public/stores/:slug/ticker - Live lines for the menu ticker
router.get('/stores/:slug/ticker', async (req: Request, res: Response, next) => {
  try {
    const store = await activeStore(req.params.slug);
    if (!store) {
      res.status(404).json({ error: 'STORE_NOT_FOUND', message: 'Store not found.' });
      return;
    }
    res.json({ lines: await tickerLines(store.id) });
  } catch (err) {
    next(err);
  }
});

const PlaceQrOrderSchema = z.object({
  items: z
    .array(z.object({ productId: z.string().min(1).max(100), quantity: z.number().int().min(1).max(20) }).strict())
    .min(1)
    .max(30),
  customerName: z.string().max(60).optional(),
  payMode: z.enum(['UPI', 'COUNTER']).default('UPI'),
});

// POST /api/public/stores/:slug/orders - Customer places an order via QR.
// Only menu items, priced by the server. The order waits outside the kitchen
// until it is paid (UPI) or the owner accepts it (pay at counter).
router.post('/stores/:slug/orders', async (req: Request, res: Response, next) => {
  try {
    const store = await activeStore(req.params.slug);
    if (!store) {
      res.status(404).json({ error: 'STORE_NOT_FOUND', message: 'Store not found.' });
      return;
    }

    const parsed = PlaceQrOrderSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'INVALID_ITEMS', message: 'Only menu items can be ordered.' });
      return;
    }

    const { order, upiUri } = await placeQrOrder(store, parsed.data);
    await rememberQrDevice(order.id, qrDevice(req, res, store.id));
    const view = await publicOrderView(order.id);
    res.status(201).json({ ...view, upiUri });
  } catch (err) {
    next(err);
  }
});

// GET /api/public/orders/:id - Customer tracks their order (id is an unguessable UUID)
router.get('/orders/:id', async (req: Request, res: Response, next) => {
  try {
    const view = await publicOrderView(req.params.id);
    if (!view) {
      res.status(404).json({ error: 'ORDER_NOT_FOUND', message: 'Order not found.' });
      return;
    }
    res.json(view);
  } catch (err) {
    next(err);
  }
});

// GET /api/public/orders/:id/stream - Live updates for one customer's order
// (SSE). Sends the same view as GET /orders/:id whenever anything in the shop's
// queue moves; never another customer's order.
router.get('/orders/:id/stream', async (req: Request, res: Response, next) => {
  try {
    const first = await publicOrderView(req.params.id);
    if (!first) {
      res.status(404).json({ error: 'ORDER_NOT_FOUND', message: 'Order not found.' });
      return;
    }
    const storeRow = await queryOne('SELECT store_id FROM orders WHERE id = $1', [req.params.id]);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    let last = JSON.stringify(first);
    res.write(`data: ${last}\n\n`);
    const done = (v: any) => ['COMPLETED', 'CANCELLED'].includes(v?.order?.status);

    let timer: NodeJS.Timeout | null = null;
    let closed = false;
    const push = async () => {
      timer = null;
      if (closed) return;
      try {
        const view = await publicOrderView(req.params.id);
        const body = JSON.stringify(view);
        if (body !== last) {
          last = body;
          res.write(`data: ${body}\n\n`);
        }
        if (done(view)) res.end();
      } catch {
        // next event or the page's own poll will catch up
      }
    };
    const unlisten = realtimeService.listen(storeRow.store_id, () => {
      if (!timer) timer = setTimeout(push, 400);
    });
    // Comments keep proxies from closing a quiet stream; a slow refresh also
    // moves the wait estimate along.
    const beat = setInterval(() => {
      res.write(': ping\n\n');
    }, 25000);
    const refresh = setInterval(() => {
      if (!timer) timer = setTimeout(push, 0);
    }, 60000);
    const cleanup = () => {
      closed = true;
      unlisten();
      clearInterval(beat);
      clearInterval(refresh);
      if (timer) clearTimeout(timer);
    };
    res.on('close', cleanup);
    if (done(first)) res.end();
  } catch (err) {
    next(err);
  }
});

export default router;
