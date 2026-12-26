import express, { type RequestHandler } from 'express';
import fs from 'fs';
import path from 'path';
import cors from 'cors';
import * as Sentry from '@sentry/node';
import { config } from './config';
import { authMiddleware } from './api/middleware/auth';
import { errorHandler } from './api/middleware/errorHandler';
import { realtimeService } from './services/realtimeService';
import { authService } from './services/authService';
import { runMigrations } from './db/migrate';
import { queryOne } from './db';
import { createLimits } from './api/middleware/rateLimit';
import { startQrExpirySweeper } from './services/qrOrdering';
import { startKitchenAutopilot } from './services/kitchenLine';
import { startRegularsCleanup } from './services/regulars';
import regularsRouter from './api/routes/regulars';

import authRouter from './api/routes/auth';
import storesRouter from './api/routes/stores';
import productsRouter from './api/routes/products';
import ordersRouter from './api/routes/orders';
import paymentsRouter from './api/routes/payments';
import queueRouter from './api/routes/queue';
import analyticsRouter from './api/routes/analytics';
import syncRouter from './api/routes/sync';
import publicRouter from './api/routes/public';
import adminRouter from './api/routes/admin';
import signupRouter from './api/routes/signup';
import subscriptionRouter from './api/routes/subscription';
import { autopay } from './services/autopay';
import retailRouter from './api/routes/retail';
import teamRouter from './api/routes/team';
import invitesRouter from './api/routes/invites';
import billsRouter from './api/routes/bills';
import gstRouter from './api/routes/gst';
import billPagesRouter from './api/routes/billPages';
import dashboardRouter from './api/routes/dashboard';

// A static page from apps/, read once at boot. Works from src (tsx, tests) and dist.
function readPage(file: string): string | null {
  const candidates = [
    path.join(__dirname, '../../apps', file),
    path.join(process.cwd(), 'apps', file),
    path.join(process.cwd(), '../apps', file),
  ];
  const found = candidates.find((f) => fs.existsSync(f));
  return found ? fs.readFileSync(found, 'utf8') : null;
}
const customerPage = readPage('customer/index.html');
const dashboardPage = readPage('admin/index.html');

export function createServer() {
  const app = express();
  // Render terminates TLS at one proxy hop; this makes req.ip the real client IP.
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  const limits = createLimits();

  app.use(cors({ origin: config.corsOrigin, credentials: true }));
  // Razorpay reports automatic renewals here. Its signature covers the exact
  // bytes sent, so this comes before any JSON parsing.
  app.post('/api/webhooks/razorpay', express.raw({ type: () => true, limit: '200kb' }), async (req, res, next) => {
    try {
      if (!autopay.signatureOk(req.body, req.headers['x-razorpay-signature'])) {
        res.status(401).json({ error: 'BAD_SIGNATURE' });
        return;
      }
      await autopay.handleEvent(JSON.parse(req.body.toString('utf8')));
      res.json({ received: true });
    } catch (err) {
      next(err); // anything but a 2xx makes Razorpay send it again
    }
  });
  // Offline sync carries a whole queue of sales (about 1 KB each); everything
  // else stays small.
  app.use('/api/sync', express.json({ limit: '2mb' }));
  app.use(express.json({ limit: '200kb' }));

  // Health check
  app.get('/api/health', (req, res) => {
    res.json({
      status: 'ok',
      service: 'floq-backend',
      timestamp: new Date().toISOString(),
    });
  });

  // NOTE: There is deliberately NO auto-seed, /api/seed, or /api/debug route.
  // Seeding wipes tables and demo data must never touch a production database;
  // real merchants are provisioned via POST /api/admin/onboard-merchant.

  // Public auth routes (Unauthenticated)
  app.use('/api/auth/login', limits.loginIp, limits.loginPhone);
  app.use('/api/auth/firebase', limits.otpLogin);
  app.use('/api/auth/otp/send', limits.otpSendIp, limits.otpSendPhone);
  app.use('/api/auth/otp/verify', limits.otpLogin, limits.otpVerifyPhone);
  app.use('/api/auth', authRouter);

  // Realtime Server-Sent Events (SSE) stream (Authenticated via query token or Bearer header)
  app.get('/api/realtime', async (req, res) => {
    const authHeader = req.headers.authorization;
    // ponytail: ?token= kept only for phones still on the pre-header OTA; delete once every beta phone has updated.
    const token = authHeader && authHeader.startsWith('Bearer ') ? authHeader.substring(7) : (req.query.token as string);

    if (!token) {
      res.status(401).json({ error: 'UNAUTHORIZED', message: 'Realtime SSE requires authentication token' });
      return;
    }

    let payload;
    try {
      payload = authService.verifyToken(token);
    } catch {
      res.status(401).json({ error: 'INVALID_TOKEN', message: 'Realtime token verification failed' });
      return;
    }

    try {
      const storeId = (req.query.storeId as string) || (payload.storeIds && payload.storeIds[0]);

      if (!storeId) {
        res.status(400).json({ error: 'STORE_REQUIRED', message: 'storeId is required for realtime stream' });
        return;
      }

      // Same tenant check as authMiddleware: the stream is only for the caller's own store.
      const store = await queryOne('SELECT merchant_id FROM stores WHERE id = $1', [storeId]);
      const user = await queryOne('SELECT status FROM users WHERE id = $1', [payload.userId]);
      if (!store || store.merchant_id !== payload.merchantId || !user || (user.status && user.status !== 'ACTIVE')) {
        res.status(403).json({ error: 'FORBIDDEN', message: 'Not authorized for this store' });
        return;
      }

      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders();

      realtimeService.subscribe(storeId, res, payload.userId);
    } catch (err) {
      console.error('[FLOQ realtime]:', err);
      if (!res.headersSent) res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Could not open realtime stream' });
    }
  });

  // Public customer & admin routes
  app.post('/api/public/stores/:slug/orders', limits.qrPlaceOrder);
  app.use('/api/public', limits.qrPublic, publicRouter);
  // The customer's QR ordering page (apps/customer): one static file that
  // reads the shop slug from its own path and talks to /api/public. It lives at
  // order.floqapp.in/<slug>; /o/<slug> is the older link, on QR codes already printed.
  const sendCustomerPage: RequestHandler = (req, res) => {
    if (!customerPage) {
      res.status(404).send('Not found');
      return;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.send(customerPage);
  };
  app.get(['/o/:slug', '/o/:slug/'], limits.qrPublic, (req, res, next) => {
    // 302, not 301: phones remember a 301 for good, so it could not be undone.
    if (config.orderUrl) res.redirect(302, `${config.orderUrl}/${encodeURIComponent(req.params.slug)}`);
    else sendCustomerPage(req, res, next);
  });
  app.get('/', (req, res, next) => (req.hostname === config.orderHost ? res.redirect(302, 'https://floqapp.in') : next()));
  app.get('/:slug', (req, res, next) => (req.hostname === config.orderHost && !req.params.slug.includes('.') ? next() : next('route')), limits.qrPublic, sendCustomerPage);
  app.use('/api/admin', limits.admin, adminRouter);
  // floq's own dashboard (apps/admin). The page holds no data; everything it
  // shows comes from /api/dashboard, which needs a Google sign-in.
  app.get('/', (req, res, next) => {
    if (req.hostname === config.adminHost) req.url = '/admin';
    next();
  });
  app.get(['/admin', '/admin/'], limits.dashboard, (req, res) => {
    if (!dashboardPage) {
      res.status(404).send('Not found');
      return;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Nobody may frame it: a hidden Approve button could be clicked by trick.
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
    // Google sign-in needs to see which site is asking.
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.send(dashboardPage);
  });
  app.post('/api/dashboard/session', limits.dashboardSignIn);
  app.use('/api/dashboard', limits.dashboard, dashboardRouter);
  app.use('/api/signup', limits.signup, signupRouter);
  // Invite lookup + accept is public: the invitee has no session yet, and the
  // accept is gated by an OTP on the invited number.
  app.use('/api/invites', limits.invites, invitesRouter);
  // Bill / estimate / statement pages customers open from a shared link.
  app.use(['/b', '/e', '/s', '/c', '/g'], limits.publicApi);
  app.use(billPagesRouter);

  // Authenticated Merchant API Routes (with Data Isolation Middleware)
  app.use('/api/stores', authMiddleware, storesRouter);
  app.use('/api/products', authMiddleware, productsRouter);
  app.use('/api/orders', authMiddleware, ordersRouter);
  app.use('/api/payments', authMiddleware, paymentsRouter);
  app.use('/api/queue', authMiddleware, queueRouter);
  app.use('/api/analytics', authMiddleware, analyticsRouter);
  app.use('/api/subscription', authMiddleware, subscriptionRouter);
  app.use('/api/sync', authMiddleware, syncRouter);
  app.use('/api/retail', authMiddleware, retailRouter);
  app.use('/api/team', authMiddleware, teamRouter);
  app.use('/api/bills', authMiddleware, billsRouter);
  app.use('/api/gst', authMiddleware, gstRouter);
  app.use('/api/regulars', authMiddleware, regularsRouter);

  // Central Error Handler
  app.use(errorHandler);

  return app;
}

if (require.main === module) {
  // Error reports only, no tracing.
  // Collect nothing personal: request bodies, headers, query values, DB params and
  // local variables would carry customer phone numbers and khata amounts.
  if (config.sentryDsn) {
    Sentry.init({
      dsn: config.sentryDsn,
      environment: config.nodeEnv,
      tracesSampleRate: 0,
      dataCollection: {
        userInfo: false,
        cookies: false,
        httpHeaders: false,
        httpBodies: [],
        urlQueryParams: false,
        databaseQueryData: false,
        stackFrameVariables: false,
      },
    });
  }
  // Run schema migrations on boot, then start. Never seed automatically —
  // migrations are additive and safe; seeding is destructive and manual.
  runMigrations()
    .then(() => {
      const app = createServer();
      startQrExpirySweeper();
      startKitchenAutopilot();
      startRegularsCleanup();
      app.listen(config.port, '0.0.0.0', () => {
        console.log(`🚀 FLOQ Backend Server running on 0.0.0.0:${config.port} (${config.nodeEnv})`);
      });
    })
    .catch((err) => {
      console.error('❌ FATAL: migrations failed on boot, refusing to start:', err);
      process.exit(1);
    });
}
