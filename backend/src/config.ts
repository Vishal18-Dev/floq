import dotenv from 'dotenv';

dotenv.config();

const nodeEnv = process.env.NODE_ENV || 'development';
const isProduction = nodeEnv === 'production';
const isStaging = nodeEnv === 'staging';
const isDevelopment = nodeEnv === 'development';
const isTest = nodeEnv === 'test';

const DEV_JWT_SECRET = 'floq-dev-secret-key-local-only';
const DEV_ADMIN_KEY = 'floq-dev-admin-key-local-only';

// Secrets MUST be provided by the environment in production/staging. We never
// ship a usable fallback — a known secret in the binary means anyone can forge
// owner tokens or hit admin endpoints. Dev/test fall back to a local-only value.
function requireSecret(envVar: string, devFallback: string): string {
  const value = process.env[envVar];
  if (value && value.trim().length > 0) return value;
  if (isProduction || isStaging) {
    throw new Error(
      `FATAL: ${envVar} is not set. Refusing to start in ${nodeEnv} with an insecure default. ` +
        `Set ${envVar} in the environment.`
    );
  }
  return devFallback;
}

const jwtSecret = requireSecret('JWT_SECRET', DEV_JWT_SECRET);
const adminKey = requireSecret('ADMIN_KEY', DEV_ADMIN_KEY);

// Beta payments are cash + static UPI QR with manual "payment received"
// confirmation — no gateway. The manual/mock provider models exactly that.
// Set ALLOW_MOCK_PAYMENTS=false only once a real gateway is wired.
const allowMockPayments = process.env.ALLOW_MOCK_PAYMENTS === 'false' ? false : true;

export const config = {
  port: parseInt(process.env.PORT || '4000', 10),
  nodeEnv,
  isProduction,
  isStaging,
  isDevelopment,
  isTest,
  databaseUrl: process.env.DATABASE_URL || 'postgresql://floq:floq_dev_password_2026@localhost:5432/floq_db',
  corsOrigin: process.env.CORS_ORIGIN
    ? process.env.CORS_ORIGIN.includes(',')
      ? process.env.CORS_ORIGIN.split(',').map((s) => s.trim())
      : process.env.CORS_ORIGIN
    : '*',
  jwtSecret,
  adminKey,
  allowMockPayments,
  // Owner dashboard (/admin): Google sign-in, only for these emails. Env only,
  // since this repo is public; unset means nobody can sign in.
  dashboard: {
    googleClientId: (process.env.ADMIN_GOOGLE_CLIENT_ID || '').trim(),
    emails: (process.env.ADMIN_EMAILS || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean),
  },
  // Our own addresses, all served by this one backend. The API and shared bills
  // stay on the Render address. An empty ORDER_URL turns off the forwarding of
  // /o/<shop> links, should order.floqapp.in ever break.
  adminHost: 'admin.floqapp.in',
  orderHost: 'order.floqapp.in',
  orderUrl: process.env.ORDER_URL ?? (isProduction ? 'https://order.floqapp.in' : ''),
  // PIN policy (phone + fixed PIN auth). 4 digits by default; tune via env.
  pinLength: parseInt(process.env.PIN_LENGTH || '4', 10),
  pinMaxAttempts: parseInt(process.env.PIN_MAX_ATTEMPTS || '5', 10),
  pinLockoutMinutes: parseInt(process.env.PIN_LOCKOUT_MINUTES || '15', 10),
  sentryDsn: process.env.SENTRY_DSN || null,
  // Firebase Phone Auth: we verify the client's ID token against Google's public
  // certs (no service-account secret needed) — only the project id is required.
  firebase: {
    projectId: process.env.FIREBASE_PROJECT_ID || 'floq-cd6b5',
  },
  // SMS OTP via 2Factor.in (DLT-registered Indian sender). No key = sends refused.
  twoFactor: {
    apiKey: process.env.TWOFACTOR_API_KEY || '',
    template: process.env.TWOFACTOR_OTP_TEMPLATE || '',
  },
  // One 10-digit number that takes a fixed code and sends no SMS — for store
  // reviewers. Env only; unset means no bypass.
  otpTest: {
    phone: (process.env.OTP_TEST_PHONE || '').replace(/\D/g, '').slice(-10),
    code: process.env.OTP_TEST_CODE || '',
  },
  // Razorpay collects automatic renewals (UPI AutoPay). Env only: until all three
  // are set, the app offers no automatic renewal and the webhook refuses everything.
  // Then only test shops see it, until RAZORPAY_ALL_SHOPS is "true".
  razorpay: {
    keyId: process.env.RAZORPAY_KEY_ID || '',
    keySecret: process.env.RAZORPAY_KEY_SECRET || '',
    webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || '',
    allShops: process.env.RAZORPAY_ALL_SHOPS === 'true',
  },
  // Subscription: manual UPI, paywall-gated. Prices in rupees. 7-day free trial
  // from signup; on expiry new sales are blocked but data stays readable. These two
  // are the early price, for shops from before the plans in services/plans.ts.
  subscription: {
    monthlyPrice: parseInt(process.env.SUB_MONTHLY_PRICE || '49', 10),
    annualPrice: parseInt(process.env.SUB_ANNUAL_PRICE || '499', 10),
    trialDays: parseInt(process.env.SUB_TRIAL_DAYS || '7', 10),
    // The UPI ID merchants pay their subscription INTO (FLOQ's own VPA). Env only:
    // unset means the Subscribe screen shows no payee instead of a stale one.
    collectionUpiId: process.env.SUB_COLLECTION_UPI_ID || '',
    collectionUpiName: process.env.SUB_COLLECTION_UPI_NAME || 'FLOQ',
  },
};
