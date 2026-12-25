-- Plans by business type: which plan (basic, standard) a shop pays for. The
-- existing "plan" column stays the billing period (monthly, annual).
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS tier text;
ALTER TABLE subscription_payments ADD COLUMN IF NOT EXISTS tier text;

-- Shops that joined before the new prices keep the old one. The terms promise
-- 30 days' notice before a price change reaches them, so nothing ends this by itself.
ALTER TABLE stores ADD COLUMN IF NOT EXISTS early_price boolean DEFAULT false;
UPDATE stores SET early_price = true;
