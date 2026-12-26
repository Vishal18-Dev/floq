import { config } from '../config';

/**
 * floq's plans, by business type. The app shows whatever this returns, so a
 * price or wording change needs no app update. The website (apps/web, English
 * and Hinglish) and the terms repeat these by hand: change them together.
 *
 * What Basic leaves out is locked by requireStandard and hasStandard; early
 * shops and shops on their free trial have everything.
 */
export type Tier = 'basic' | 'standard' | 'early';
export type Period = 'monthly' | 'annual';
export type Business = 'FOOD' | 'RETAIL';

export interface PlanOffer {
  tier: Tier | 'premium';
  name: string;
  promise: string;
  /** Absent on a plan that can't be bought yet. */
  prices?: Record<Period, number>;
  features: string[];
}

const PRICES: Record<'basic' | 'standard', Record<Period, number>> = {
  basic: { monthly: 99, annual: 999 },
  standard: { monthly: 249, annual: 2499 },
};

const FEATURES: Record<Business, Record<'basic' | 'standard' | 'premium', string[]>> = {
  FOOD: {
    basic: [
      'One-tap billing, cash or UPI on your own QR',
      'Tokens, a live queue and voice call-outs',
      'Billing without internet',
      'Close the day with a cash count',
      'Sales for today and this week',
      'You and one helper',
    ],
    standard: [
      'Everything in Basic',
      'QR ordering from the customer’s phone',
      'Kitchen autopilot with ready times',
      'Regulars list, and WhatsApp to those who stop coming',
      'See how many QR customers come back',
      'Month view with profit',
      'Unlimited staff logins',
    ],
    premium: ['Everything in Standard', 'AI receptionist that answers customers and takes orders'],
  },
  RETAIL: {
    basic: [
      'Bills by pack or weight: cash, UPI or credit',
      'Billing without internet',
      'PDF bills on WhatsApp or email',
      'Dues book with WhatsApp reminders',
      'Stock, low-stock warnings and reorder lists',
      'Close the day with a cash count',
      'Sales for today and this week',
      'You and one helper',
    ],
    standard: [
      'Everything in Basic',
      'Regulars list, and WhatsApp to those who stop coming',
      'Account statements for credit customers',
      'Wholesale orders by the case, on credit',
      'Month view with profit',
      'Unlimited staff logins',
      'GST invoices, and a monthly file for your CA',
    ],
    premium: ['Everything in Standard', 'AI money helper for cash flow and planning'],
  },
};

/** Early shops pay the price they joined at, for the whole app. */
const earlyPrices = (): Record<Period, number> => ({ monthly: config.subscription.monthlyPrice, annual: config.subscription.annualPrice });

/** People besides the owner on Basic. */
export const BASIC_HELPERS = 1;

/** Time left on one plan, as time on another: a Basic day is worth less than a Standard day. */
export function carryOver(ms: number, from: string | null, to: string | null): number {
  const a = PRICES[from as keyof typeof PRICES];
  const b = PRICES[to as keyof typeof PRICES];
  return a && b ? (ms * a.monthly) / b.monthly : ms;
}

/** What this shop pays for a plan, or null if it can't buy it. */
export function priceOf(tier: Tier, period: Period, early: boolean): number | null {
  if (tier === 'early') return early ? earlyPrices()[period] : null;
  return PRICES[tier]?.[period] ?? null;
}

export function plansFor(business: Business, early: boolean): PlanOffer[] {
  const f = FEATURES[business];
  const plans: PlanOffer[] = [
    { tier: 'basic', name: 'Basic', promise: 'Run your counter', prices: PRICES.basic, features: f.basic },
    { tier: 'standard', name: 'Standard', promise: 'Grow without losing control', prices: PRICES.standard, features: f.standard },
    { tier: 'premium', name: 'Premium', promise: 'A helper that works for you', features: f.premium },
  ];
  if (early) {
    plans.unshift({
      tier: 'early',
      name: 'Your early price',
      promise: 'For shops that joined before the new plans',
      prices: earlyPrices(),
      features: ['Everything in floq today', 'We’ll tell you at least 30 days before this price changes'],
    });
  }
  return plans;
}
