/**
 * floq beta load + scenario test.
 *
 * Simulates three beta shops against a LOCAL or STAGING backend:
 *   organic  - retail organic store: packs + loose goods, credit (khata), bill PDFs
 *   chaat    - food counter, 2 phones, evening rush, kitchen queue
 *   canteen  - university canteen lunch rush: 4 billing phones + kitchen screen,
 *              flaky 4G, two phones drop offline and sync later, bill PDFs
 * then checks the data: no lost or double sales, totals, tokens, bill numbers,
 * stock and dues.
 *
 *   backend/loadtest/render-like.sh up
 *   npx tsx backend/loadtest/floq-loadtest.ts [--scale 1] [--minutes 3] [--scenario all|organic|chaat|canteen|ceiling|long-offline]
 *
 * Env: BASE_URL (default http://localhost:4000), ADMIN_KEY, CHECK_DB_URL (Postgres
 * the backend writes to, for the data checks), LOADTEST_ALLOW_REMOTE=1 to point at
 * a non-local staging URL. It refuses anything that looks like production.
 */
import crypto from 'crypto';
import { Client } from 'pg';

const BASE = process.env.BASE_URL || 'http://localhost:4000';
const ADMIN_KEY = process.env.ADMIN_KEY || 'floq-dev-admin-key-local-only';
const CHECK_DB_URL = process.env.CHECK_DB_URL || 'postgresql://floq:loadtest@localhost:55432/floq_lt';
const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const SCALE = Number(arg('scale', '1'));
const MINUTES = Number(arg('minutes', '3'));
const SCENARIO = arg('scenario', 'all');
const TAP_RETRY = process.argv.includes('--tap-retry'); // pre-#68 app: network error -> cashier taps again
const OLD_TOKENS = process.argv.includes('--old-tokens'); // pre-fix app: every phone used #OFF-101..
const RTT = Number(arg('rtt', '80')); // India phone -> Render Singapore, ms

{
  const host = new URL(BASE).hostname;
  const local = ['localhost', '127.0.0.1', '0.0.0.0'].includes(host);
  if (!local && process.env.LOADTEST_ALLOW_REMOTE !== '1') {
    console.error(`Refusing to load-test ${BASE}: not local. Set LOADTEST_ALLOW_REMOTE=1 for a staging server.`);
    process.exit(2);
  }
  if (/floqapp\.in|onrender\.com/.test(host) && !/staging/.test(host)) {
    console.error(`Refusing: ${host} looks like production.`);
    process.exit(2);
  }
}

/* ---------------- stats ---------------- */
const lat: Record<string, number[]> = {};
const errs: Record<string, number> = {};
const notes: string[] = [];
const rec = (k: string, ms: number) => (lat[k] ||= []).push(ms);
const err = (k: string) => (errs[k] = (errs[k] || 0) + 1);
const pct = (a: number[], p: number) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rnd = (a: number, b: number) => a + Math.random() * (b - a);
const pick = <T>(a: T[]) => a[Math.floor(Math.random() * a.length)];

class NetError extends Error {
  constructor(public stage: 'request' | 'response') {
    super(`network dropped (${stage})`);
  }
}

/* ---------------- a phone ---------------- */
interface Net { dropReq: number; dropResp: number; rtt: number }
const GOOD: Net = { dropReq: 0, dropResp: 0, rtt: RTT };

class Phone {
  token = '';
  storeId = '';
  offline = false;
  offlineLetter = '';
  offlineSeq = 100; // mirrors NativeStorageService.getNextOfflineTicketNumber
  pending: any[] = [];
  cashierErrors = 0;
  savedOffline = 0;
  constructor(public label: string, public net: Net = GOOD) {}

  async call(method: string, path: string, body?: any, tag = path, raw = false): Promise<any> {
    if (this.offline) throw new NetError('request');
    await sleep(this.net.rtt / 2 + rnd(0, this.net.rtt / 4));
    if (Math.random() < this.net.dropReq) throw new NetError('request');
    const t0 = performance.now();
    const ctl = new AbortController();
    const to = setTimeout(() => ctl.abort(), path === '/api/orders' && method === 'POST' ? 8000 : 15000); // api.ts timeouts
    let res: Response;
    try {
      res = await fetch(BASE + path, {
        method,
        signal: ctl.signal,
        headers: {
          'Content-Type': 'application/json',
          ...(this.token ? { Authorization: `Bearer ${this.token}`, 'x-store-id': this.storeId } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      err(`${tag} timeout/conn`);
      throw new NetError('request');
    } finally {
      clearTimeout(to);
    }
    const text = await res.text();
    rec(tag, performance.now() - t0);
    await sleep(this.net.rtt / 2);
    if (Math.random() < this.net.dropResp) throw new NetError('response'); // server did it, phone never heard
    if (!res.ok) {
      err(`${tag} ${res.status}`);
      const e: any = new Error(`${res.status} ${text.slice(0, 200)}`);
      e.status = res.status;
      throw e;
    }
    return raw ? text : text ? JSON.parse(text) : null;
  }
}

/* ---------------- shop setup ---------------- */
interface Shop {
  name: string;
  storeId: string;
  phone: string;
  products: any[];
  customers: any[];
  intended: Map<string, number>; // sale id -> expected total
  offlineIntended: Map<string, number>;
  ticketSeen: Set<string>;
  sseEvents: number;
  sseLagMs: number[];
}

const runTag = Date.now().toString().slice(-6);
let phoneCounter = 0;
const newPhone = () => `9${runTag}${String(phoneCounter++).padStart(3, '0')}`;

async function onboard(name: string, body: any): Promise<Shop> {
  const phone = newPhone();
  const r = await fetch(`${BASE}/api/admin/onboard-merchant`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-admin-key': ADMIN_KEY },
    body: JSON.stringify({ ...body, phone, pin: '4826', storeName: `${body.storeName} ${runTag}` }),
  });
  const j: any = await r.json();
  if (!r.ok) throw new Error(`onboard ${name}: ${JSON.stringify(j)}`);
  return {
    name, storeId: j.storeId, phone, products: [], customers: [],
    intended: new Map(), offlineIntended: new Map(), ticketSeen: new Set(), sseEvents: 0, sseLagMs: [],
  };
}

async function login(shop: Shop, label: string, net?: Net): Promise<Phone> {
  const p = new Phone(label, net);
  let s: any;
  for (let i = 0; ; i++) {
    try {
      s = await p.call('POST', '/api/auth/login', { phone: shop.phone, pin: '4826' }, 'login');
      break;
    } catch (e) {
      if (!(e instanceof NetError) || i > 5) throw e;
    }
  }
  p.token = s.token || s.accessToken;
  p.storeId = shop.storeId;
  return p;
}

const FOOD_MENU = (items: [string, number, string][]) =>
  items.map(([name, price, station]) => ({ name, price, category: 'Menu', station }));

const CHAAT_MENU = FOOD_MENU([
  ['Pani puri', 40, 'GENERAL'], ['Sev puri', 50, 'GENERAL'], ['Bhel puri', 50, 'GENERAL'],
  ['Dahi puri', 60, 'GENERAL'], ['Ragda pattice', 70, 'HOT_FOOD'], ['Samosa chaat', 60, 'HOT_FOOD'],
  ['Aloo tikki', 60, 'HOT_FOOD'], ['Masala puri', 50, 'HOT_FOOD'], ['Pav bhaji', 110, 'HOT_FOOD'],
  ['Extra pav', 20, 'HOT_FOOD'], ['Lassi', 50, 'BEVERAGE'], ['Masala chaas', 30, 'BEVERAGE'],
  ['Lime soda', 40, 'BEVERAGE'], ['Water bottle', 20, 'PACKAGED'],
]);
const CANTEEN_MENU = FOOD_MENU([
  ['Tea', 15, 'BEVERAGE'], ['Coffee', 20, 'BEVERAGE'], ['Cold coffee', 50, 'BEVERAGE'],
  ['Veg puff', 25, 'BAKERY'], ['Samosa', 15, 'HOT_FOOD'], ['Vada pav', 20, 'HOT_FOOD'],
  ['Masala dosa', 60, 'HOT_FOOD'], ['Idli vada', 45, 'HOT_FOOD'], ['Veg thali', 90, 'HOT_FOOD'],
  ['Veg fried rice', 80, 'GRILL'], ['Hakka noodles', 80, 'GRILL'], ['Paneer roll', 70, 'GRILL'],
  ['Maggi', 40, 'GRILL'], ['Sandwich', 45, 'GRILL'], ['Juice', 40, 'BEVERAGE'],
  ['Water bottle', 20, 'PACKAGED'], ['Chips', 20, 'PACKAGED'], ['Biscuit', 10, 'PACKAGED'],
]);
const ORGANIC_ITEMS = [
  ...['Groundnut oil', 'Coconut oil', 'Sesame oil'].map((n, i) => ({
    name: `Cold-pressed ${n}`, category: 'Oils',
    packs: [
      { size: '500 ml', price: 210 + i * 20, costPrice: 160, stock: 40, wholesalePrice: 190 },
      { size: '1 L', price: 380 + i * 30, costPrice: 300, stock: 30, wholesalePrice: 340 },
    ],
  })),
  ...['A2 ghee', 'Forest honey', 'Jaggery powder', 'Moringa powder', 'Millet flakes', 'Ragi flour', 'Brown rice', 'Toor dal']
    .map((n, i) => ({ name: n, category: 'Grocery', packs: [{ size: '500 g', price: 120 + i * 40, costPrice: 90 + i * 30, stock: 50 }] })),
  ...['Millet mix', 'Rock salt', 'Turmeric'].map((n, i) => ({
    name: `${n} (loose)`, category: 'Loose', isLoose: true, perKg: 160 + i * 60, stockKg: 25,
  })),
];

async function loadCatalog(shop: Shop, p: Phone) {
  const r = await p.call('GET', '/api/products', undefined, 'GET /products');
  shop.products = r.products;
  if (shop.name === 'organic') shop.customers = (await p.call('GET', '/api/retail/customers', undefined, 'GET /retail/customers')).customers;
}

/* ---------------- what one sale does (mirrors App.tsx createSale) ---------------- */
function foodCart(shop: Shop) {
  const n = Math.random() < 0.6 ? 1 : Math.random() < 0.7 ? 2 : Math.floor(rnd(3, 6));
  const lines: any[] = [];
  for (let i = 0; i < n; i++) {
    const pr = pick(shop.products);
    lines.push({ productId: pr.id, quantity: Math.random() < 0.8 ? 1 : 2, _price: pr.price, _name: pr.name });
  }
  if (Math.random() < 0.05) lines.push({ name: 'Quick sale', unitPrice: Math.round(rnd(10, 100)), quantity: 1 });
  return lines;
}
const cartTotal = (lines: any[]) => lines.reduce((s, l) => s + (l._price ?? l.unitPrice) * l.quantity, 0);
const strip = (lines: any[]) => lines.map(({ _price, _name, ...l }) => l);

/** App.tsx queueOfflineSale: local order + per-phone token, queued for /api/sync. */
function queueOffline(shop: Shop, p: Phone, lines: any[], method: string, total: number, saleId?: string) {
  p.offlineSeq += 1;
  p.offlineLetter ||= OLD_TOKENS ? 'OFF' : 'ABCDEFGHJKLMNPRTUVWXY'[Math.floor(Math.random() * 21)];
  const id = saleId || `offline_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const now = new Date().toISOString();
  p.pending.push({
    id, clientOrderId: id, storeId: shop.storeId, clientTimestamp: now,
    order: {
      id, clientOrderId: id, storeId: shop.storeId, ticketNumber: `#${p.offlineLetter}-${p.offlineSeq}`, source: 'STAFF_POS',
      status: 'ACCEPTED', paymentStatus: 'SUCCESS', subtotal: total, discount: 0, total, createdAt: now, acceptedAt: now,
      items: lines.map((l) => ({
        id: `item_${Math.random()}`, orderId: id, productId: l.productId || 'CUSTOM',
        productNameSnapshot: l._name || l.name, unitPriceSnapshot: l._price ?? l.unitPrice, quantity: l.quantity,
        subtotal: (l._price ?? l.unitPrice) * l.quantity,
      })),
    },
    payment: { method, status: 'SUCCESS', amount: total },
  });
  shop.offlineIntended.set(id, total);
}

async function foodSale(shop: Shop, p: Phone, opts: { share: number }) {
  const lines = foodCart(shop);
  const method = Math.random() < 0.7 ? 'UPI' : 'CASH';
  const total = cartTotal(lines);

  if (p.offline) {
    queueOffline(shop, p, lines, method, total);
    return;
  }

  // Online: one id per cart, reused when the cashier taps again after an error.
  const id = `sale_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  const t0 = performance.now();
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const r = await p.call('POST', '/api/orders', {
        id, storeId: shop.storeId, source: 'STAFF_POS', items: strip(lines), paymentMethod: method, immediatePayment: true,
      }, 'POST /orders');
      rec('sale tap->token (incl. retries)', performance.now() - t0);
      shop.intended.set(id, total);
      if (r.order.total !== total) notes.push(`${shop.name}: server total ${r.order.total} != cart ${total}`);
      if (shop.ticketSeen.has(r.order.ticketNumber)) notes.push(`${shop.name}: duplicate token ${r.order.ticketNumber}`);
      shop.ticketSeen.add(r.order.ticketNumber);
      p.call('GET', '/api/analytics/daily', undefined, 'GET /analytics/daily').catch(() => {}); // refreshAnalytics()
      if (Math.random() < opts.share) await shareBill(p, id);
      return;
    } catch (e: any) {
      if (e instanceof NetError && !TAP_RETRY) {
        // #68: weak signal -> keep the sale on the phone under the same id; sync delivers it.
        queueOffline(shop, p, lines, method, total, id);
        rec('sale tap->token (incl. retries)', performance.now() - t0);
        p.savedOffline++;
        return;
      }
      p.cashierErrors++;
      if (!(e instanceof NetError)) { notes.push(`${shop.name} sale failed: ${e.message}`); return; }
      if (attempt === 4) {
        // The app shows the error; the cashier takes cash and moves on. If the
        // server saved it on an earlier try, it still counts there.
        shop.intended.set(id, -total);
        return;
      }
      await sleep(1500); // cashier reads the error, taps Charge again
    }
  }
}

async function shareBill(p: Phone, orderId: string) {
  try {
    const s = await p.call('POST', `/api/bills/${orderId}/share`, { phone: '98' + String(Math.floor(rnd(1e7, 1e8))), via: 'WHATSAPP' }, 'POST /bills/:id/share');
    const html: string = await p.call('GET', s.path, undefined, 'GET /b/:token (PDF source)', true);
    if (!html.includes('</html>') && !html.includes('</body>')) notes.push('bill page looks truncated');
  } catch (e: any) {
    if (!(e instanceof NetError)) notes.push(`bill share failed: ${e.message.slice(0, 120)}`);
  }
}

async function syncPhone(shop: Shop, p: Phone) {
  if (!p.pending.length) return { synced: 0, failed: [] as any[] };
  // sync.ts: batches of SYNC_BATCH (the app before this fix sent the whole queue at once: --sync-batch 0).
  const batch = Number(arg('sync-batch', '50')) || p.pending.length;
  let synced = 0;
  const failed: any[] = [];
  const queue = [...p.pending];
  for (let i = 0; i < queue.length; i += batch) {
    try {
      const r = await p.call('POST', '/api/sync', { storeId: shop.storeId, records: queue.slice(i, i + batch) }, 'POST /sync');
      const ok = new Set(r.syncedOrderIds);
      p.pending = p.pending.filter((x) => !ok.has(x.id));
      synced += ok.size;
      failed.push(...r.failedOrderIds);
    } catch (e: any) {
      failed.push({ id: '*', reason: e.message.slice(0, 160) });
      break;
    }
  }
  return { synced, failed };
}

/* ---------------- kitchen screen: SSE + status changes ---------------- */
async function kitchen(shop: Shop, p: Phone, until: number) {
  const ctl = new AbortController();
  const stream = (async () => {
    try {
      const res = await fetch(`${BASE}/api/realtime?storeId=${shop.storeId}`, {
        headers: { Authorization: `Bearer ${p.token}` }, signal: ctl.signal,
      });
      const reader = res.body!.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
          const data = chunk.split('\n').find((l) => l.startsWith('data: '));
          if (!data) continue;
          const ev = JSON.parse(data.slice(6));
          if (ev.type === 'ORDER_CREATED') {
            shop.sseEvents++;
            // Synced offline sales carry their real (earlier) sale time; time only live ones.
            if (String(ev.order.id).startsWith('sale_')) shop.sseLagMs.push(Date.now() - new Date(ev.order.createdAt).getTime());
          }
        }
      }
    } catch {}
  })();
  const next: Record<string, string> = { ACCEPTED: 'PREPARING', PREPARING: 'READY', READY: 'COMPLETED' };
  while (Date.now() < until) {
    await sleep(3000);
    try {
      const q = await p.call('GET', '/api/orders?limit=50', undefined, 'GET /orders (kitchen poll)');
      const active = q.orders.filter((o: any) => next[o.status]).slice(0, 6);
      for (const o of active) await p.call('PATCH', `/api/orders/${o.id}/status`, { status: next[o.status] }, 'PATCH /orders/:id/status').catch(() => {});
    } catch {}
  }
  ctl.abort();
  await stream;
}

/* ---------------- scenarios ---------------- */
async function cashierLoop(shop: Shop, p: Phone, until: number, gapMs: [number, number], share: number) {
  let lastSync = Date.now();
  while (Date.now() < until) {
    await foodSale(shop, p, { share });
    // sync.ts retries queued sales every 30 s while the phone thinks it's online.
    if (!TAP_RETRY && !p.offline && p.pending.length && Date.now() - lastSync > 30000) {
      lastSync = Date.now();
      await syncPhone(shop, p);
    }
    await sleep(rnd(gapMs[0], gapMs[1]));
  }
}

async function runChaat(ms: number) {
  const shop = await onboard('chaat', { storeName: 'Chaat Corner', storeType: 'FOOD_STALL', mode: 'FOOD', items: CHAAT_MENU, initialCategoryName: 'Menu' });
  const a = await login(shop, 'chaat-counter');
  const b = await login(shop, 'chaat-owner');
  const k = await login(shop, 'chaat-kitchen');
  await loadCatalog(shop, a);
  const until = Date.now() + ms;
  // Evening rush: ~4 bills/min/phone (x scale).
  await Promise.all([
    cashierLoop(shop, a, until, [8000 / SCALE, 20000 / SCALE], 0.05),
    cashierLoop(shop, b, until, [10000 / SCALE, 25000 / SCALE], 0.05),
    kitchen(shop, k, until),
  ]);
  return { shop, phones: [a, b] };
}

async function runCanteen(ms: number) {
  const shop = await onboard('canteen', { storeName: 'Campus Canteen', storeType: 'FOOD_STALL', mode: 'FOOD', items: CANTEEN_MENU, initialCategoryName: 'Menu' });
  const flaky: Net = { dropReq: 0.04, dropResp: 0.03, rtt: RTT * 2.5 }; // crowded-hall 4G
  const phones = [
    await login(shop, 'canteen-1'),
    await login(shop, 'canteen-2', flaky),
    await login(shop, 'canteen-3', flaky),
    await login(shop, 'canteen-4'),
  ];
  const k = await login(shop, 'canteen-kitchen');
  await loadCatalog(shop, phones[0]);
  const until = Date.now() + ms;
  // Lunch bell: each counter bills every 2-5 s (~15-25 bills/min/counter x scale).
  const offlineDrill = (async () => {
    // Phones 2 and 3 lose signal for a third of the rush, then come back and sync.
    await sleep(ms * 0.25);
    phones[1].offline = phones[2].offline = true;
    await sleep(ms * 0.35);
    phones[1].offline = phones[2].offline = false;
    const r1 = await syncPhone(shop, phones[1]);
    const r2 = await syncPhone(shop, phones[2]);
    return { r1, r2 };
  })();
  await Promise.all([
    ...phones.map((p) => cashierLoop(shop, p, until, [2000 / SCALE, 5000 / SCALE], 0.1)),
    kitchen(shop, k, until),
  ]);
  const drill = await offlineDrill;
  // Second try, as the app would on the next network change.
  const retry1 = await syncPhone(shop, phones[1]);
  const retry2 = await syncPhone(shop, phones[2]);
  return { shop, phones, drill, retry: { retry1, retry2 } };
}

async function runOrganic(ms: number) {
  const shop = await onboard('organic', {
    storeName: 'Green Basket Organics', storeType: 'GROCERY', mode: 'RETAIL', items: ORGANIC_ITEMS, initialCategoryName: 'Oils',
    customers: [
      { name: 'Cafe Bloom', kind: 'SHOP', phone: '9811111111', creditLimit: 20000, owes: 2500, oldestDueDays: 5 },
      { name: 'Mrs Rao', kind: 'REGULAR', phone: '9822222222', creditLimit: 3000, owes: 0 },
      { name: 'Yoga Studio', kind: 'SHOP', phone: '9833333333', creditLimit: 10000, owes: 800, oldestDueDays: 12 },
    ],
  });
  const owner = await login(shop, 'organic-owner');
  const helper = await login(shop, 'organic-helper');
  await loadCatalog(shop, owner);
  const before = JSON.parse(JSON.stringify(shop.products));
  const sold: Record<string, number> = {};
  const until = Date.now() + ms;
  const loop = async (p: Phone) => {
    while (Date.now() < until) {
      const n = Math.floor(rnd(1, 6));
      const items: any[] = [];
      let total = 0;
      for (let i = 0; i < n; i++) {
        const pr = pick(shop.products);
        if (pr.isLoose) {
          const g = pick([250, 500, 1000]);
          items.push({ productId: pr.id, sellUnit: 'GRAM', quantity: g });
          total += Math.round((pr.perKg * g) / 1000);
          sold[pr.id] = (sold[pr.id] || 0) + g;
        } else {
          const pk = pick(pr.packs as any[]);
          items.push({ packId: pk.id, sellUnit: 'UNIT', quantity: 1 });
          total += pk.price;
          sold[pk.id] = (sold[pk.id] || 0) + 1;
        }
      }
      const credit = Math.random() < 0.2;
      const cust = pick(shop.customers);
      const id = `sale_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
      try {
        await p.call('POST', '/api/orders', {
          id, storeId: shop.storeId, source: 'STAFF_POS', items, paymentMethod: credit ? 'CREDIT' : pick(['UPI', 'CASH']),
          immediatePayment: !credit, creditCustomerId: credit ? cust.id : undefined,
        }, 'POST /orders (retail)');
        shop.intended.set(id, total);
        if (Math.random() < 0.5) await shareBill(p, id); // organic shoppers often want the bill
        if (credit && Math.random() < 0.3) {
          await p.call('POST', `/api/bills/${id}/payments`, { amount: Math.round(total / 2), method: 'UPI' }, 'POST /bills/:id/payments').catch((e) => notes.push(`record payment: ${e.message.slice(0, 120)}`));
        }
      } catch (e: any) {
        notes.push(`organic sale failed: ${e.message.slice(0, 160)}`);
      }
      await sleep(rnd(5000, 15000) / SCALE);
    }
  };
  await Promise.all([loop(owner), loop(helper)]);
  return { shop, phones: [owner, helper], before, sold };
}

/* ---------------- data checks (straight from Postgres) ---------------- */
async function checkShop(db: Client, shop: Shop, phones: Phone[]) {
  const out: Record<string, any> = { shop: shop.name };
  const orders = (await db.query('SELECT id, total, ticket_number, invoice_number, status FROM orders WHERE store_id = $1', [shop.storeId])).rows;
  const byId = new Map(orders.map((o: any) => [o.id, o]));
  let lost = 0, ambiguousSaved = 0, ambiguousLost = 0, wrongTotal = 0;
  for (const [id, total] of shop.intended) {
    const o: any = byId.get(id);
    if (total < 0) { o ? ambiguousSaved++ : ambiguousLost++; continue; }
    if (!o) lost++;
    else if (Number(o.total) !== total) wrongTotal++;
  }
  let offlineSynced = 0, offlineMissing = 0;
  for (const [id] of shop.offlineIntended) byId.has(id) ? offlineSynced++ : offlineMissing++;
  const known = new Set([...shop.intended.keys(), ...shop.offlineIntended.keys()]);
  const unexpected = orders.filter((o: any) => !known.has(o.id)).length;
  const dupTickets = (await db.query(
    `SELECT ticket_number, COUNT(*) FROM orders WHERE store_id = $1 GROUP BY business_date, ticket_number HAVING COUNT(*) > 1`, [shop.storeId])).rowCount;
  const dupInvoices = (await db.query(
    `SELECT invoice_number FROM orders WHERE store_id = $1 AND invoice_number IS NOT NULL GROUP BY invoice_number HAVING COUNT(*) > 1`, [shop.storeId])).rowCount;
  const summary = await phones[0].call('GET', '/api/analytics/daily', undefined, 'GET /analytics/daily');
  const dbRevenue = orders.filter((o: any) => o.status !== 'CANCELLED').reduce((s: number, o: any) => s + Number(o.total), 0);
  Object.assign(out, {
    salesAttemptedOnline: shop.intended.size,
    salesInDb: orders.length,
    lostOnlineSales: lost,
    wrongTotals: wrongTotal,
    cashierGaveUp_butSaved: ambiguousSaved,
    cashierGaveUp_notSaved: ambiguousLost,
    offlineSales: shop.offlineIntended.size,
    offlineSynced,
    offlineMissing,
    unexpectedOrdersInDb: unexpected,
    duplicateTokens: dupTickets,
    duplicateBillNumbers: dupInvoices,
    analyticsOrders: summary.orders,
    analyticsRevenue: summary.revenue,
    dbRevenue,
    cashierErrorPopups: phones.reduce((s, p) => s + p.cashierErrors, 0),
    savedOfflineOnBadSignal: phones.reduce((s, p) => s + p.savedOffline, 0),
    stillQueuedOnPhones: phones.reduce((s, p) => s + p.pending.length, 0),
    sseOrderEvents: shop.sseEvents,
    sseLagP95ms: pct(shop.sseLagMs, 95),
  });
  return out;
}

async function checkOrganicStock(db: Client, r: Awaited<ReturnType<typeof runOrganic>>) {
  let drift = 0;
  const lines: string[] = [];
  for (const pr of r.before) {
    if (pr.isLoose) {
      const now = Number((await db.query('SELECT stock_grams FROM products WHERE id = $1', [pr.id])).rows[0].stock_grams);
      const want = Math.max(0, pr.stockGrams - (r.sold[pr.id] || 0));
      if (now !== want) { drift++; lines.push(`${pr.name}: ${now} g in DB, expected ${want} g`); }
    } else {
      for (const pk of pr.packs) {
        const now = Number((await db.query('SELECT stock FROM product_packs WHERE id = $1', [pk.id])).rows[0].stock);
        const want = Math.max(0, pk.stock - (r.sold[pk.id] || 0));
        if (now !== want) { drift++; lines.push(`${pr.name} ${pk.size}: ${now} in DB, expected ${want}`); }
      }
    }
  }
  const dues = (await db.query(
    `SELECT c.name, c.owes, COALESCE((SELECT SUM(amount) FROM dues_entries d WHERE d.customer_id = c.id), 0) AS ledger
     FROM credit_customers c WHERE c.store_id = $1`, [r.shop.storeId])).rows;
  // Opening balances from onboarding have no ledger rows by design.
  const opening: Record<string, number> = { 'Cafe Bloom': 2500, 'Mrs Rao': 0, 'Yoga Studio': 800 };
  const duesMismatch = dues.filter((d: any) => Math.abs(Number(d.owes) - Number(d.ledger) - (opening[d.name] || 0)) > 0.5).map((d: any) => `${d.name}: owes ${d.owes}, ledger ${d.ledger}`);
  return { stockSkusDrifted: drift, stockDetail: lines.slice(0, 5), duesMismatch };
}

/* ---------------- ceiling: how many bills/min before it hurts ---------------- */
async function runCeiling() {
  const shop = await onboard('ceiling', { storeName: 'Ceiling Canteen', storeType: 'FOOD_STALL', mode: 'FOOD', items: CANTEEN_MENU, initialCategoryName: 'Menu' });
  const out: any[] = [];
  const phones: Phone[] = [];
  for (const conc of [4, 8, 16, 32, 64]) {
    // One login shared by every simulated phone (the PIN-login limit is 10 per number per 15 min).
    if (!phones.length) phones.push(await login(shop, 'c0', { dropReq: 0, dropResp: 0, rtt: 0 }));
    while (phones.length < conc) {
      const p = new Phone(`c${phones.length}`, { dropReq: 0, dropResp: 0, rtt: 0 });
      p.token = phones[0].token;
      p.storeId = shop.storeId;
      phones.push(p);
    }
    if (!shop.products.length) await loadCatalog(shop, phones[0]);
    const key = `ceiling POST /orders x${conc}`;
    const until = Date.now() + 30000;
    let n = 0, fail = 0;
    await Promise.all(phones.slice(0, conc).map(async (p) => {
      while (Date.now() < until) {
        const lines = foodCart(shop);
        const t0 = performance.now();
        try {
          await p.call('POST', '/api/orders', { id: crypto.randomUUID(), storeId: shop.storeId, source: 'STAFF_POS', items: strip(lines), paymentMethod: 'UPI', immediatePayment: true }, 'ceiling');
          await p.call('GET', '/api/analytics/daily', undefined, 'ceiling analytics');
          rec(key, performance.now() - t0);
          n++;
        } catch { fail++; }
      }
    }));
    const a = lat[key] || [];
    out.push({ phonesBillingNonStop: conc, billsPerMin: Math.round(n * 2), p50ms: pct(a, 50), p95ms: pct(a, 95), failures: fail });
    console.log(out[out.length - 1]);
    if (pct(a, 95) > 3000) break;
  }
  return out;
}

/* ---------------- long outage: one phone offline for a whole rush ---------------- */
async function runLongOffline(count: number) {
  const shop = await onboard('long-offline', { storeName: 'Outage Canteen', storeType: 'FOOD_STALL', mode: 'FOOD', items: CANTEEN_MENU, initialCategoryName: 'Menu' });
  const p = await login(shop, 'outage-phone');
  await loadCatalog(shop, p);
  p.offline = true;
  for (let i = 0; i < count; i++) await foodSale(shop, p, { share: 0 });
  p.offline = false;
  const first = await syncPhone(shop, p);
  const second = await syncPhone(shop, p);
  const inDb = Number((await p.call('GET', '/api/analytics/daily', undefined, 'GET /analytics/daily')).orders);
  return { offlineSales: count, firstSync: first, secondSync: second, ordersOnServer: inDb, stillQueuedOnPhone: p.pending.length };
}

/* ---------------- main ---------------- */
async function main() {
  const h = await fetch(`${BASE}/api/health`).then((r) => r.json()).catch(() => null);
  if (!h) throw new Error(`No backend at ${BASE}. Start one: backend/loadtest/render-like.sh up`);
  const ms = MINUTES * 60000;
  console.log(`floq load test -> ${BASE}  scenario=${SCENARIO} minutes=${MINUTES} scale=${SCALE} rtt=${RTT}ms`);
  const t0 = Date.now();
  const report: any = { startedAt: new Date().toISOString(), base: BASE, minutes: MINUTES, scale: SCALE };
  const db = new Client({ connectionString: CHECK_DB_URL });
  await db.connect();

  if (SCENARIO === 'ceiling') {
    report.ceiling = await runCeiling();
  } else if (SCENARIO === 'long-offline') {
    report.longOffline = await runLongOffline(Number(arg('count', '150')));
  } else {
    const want = (s: string) => SCENARIO === 'all' || SCENARIO === s;
    const [organic, chaat, canteen] = await Promise.all([
      want('organic') ? runOrganic(ms) : null,
      want('chaat') ? runChaat(ms) : null,
      want('canteen') ? runCanteen(ms) : null,
    ]);
    report.shops = [];
    if (organic) report.shops.push({ ...(await checkShop(db, organic.shop, organic.phones)), ...(await checkOrganicStock(db, organic)) });
    if (chaat) report.shops.push(await checkShop(db, chaat.shop, chaat.phones));
    if (canteen) report.shops.push({ ...(await checkShop(db, canteen.shop, canteen.phones)), offlineDrill: canteen.drill, syncRetry: canteen.retry });
  }
  await db.end();

  report.seconds = Math.round((Date.now() - t0) / 1000);
  report.latency = Object.fromEntries(
    Object.entries(lat).map(([k, a]) => [k, { n: a.length, p50: pct(a, 50), p95: pct(a, 95), p99: pct(a, 99), max: pct(a, 100) }])
  );
  report.errors = errs;
  report.notes = [...new Set(notes)].slice(0, 30);
  report.noteCount = notes.length;
  console.log(JSON.stringify(report, null, 2));
  const out = arg('out', '');
  if (out) require('fs').writeFileSync(out, JSON.stringify(report, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
