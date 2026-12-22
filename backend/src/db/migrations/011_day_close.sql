-- FLOQ end-of-day wrap-up. Every day closes by itself at 4 am, so past days
-- are read from the orders. A closure row now records what the owner did at
-- night: the cash count, and what stays in the box for tomorrow.

ALTER TABLE day_closures ADD COLUMN IF NOT EXISTS opening_cash numeric(12, 2);
ALTER TABLE day_closures ADD COLUMN IF NOT EXISTS expected_cash numeric(12, 2);
ALTER TABLE day_closures ADD COLUMN IF NOT EXISTS counted_cash numeric(12, 2);
ALTER TABLE day_closures ADD COLUMN IF NOT EXISTS kept_for_tomorrow numeric(12, 2);
-- Set when the owner reopens the day, cleared when they close it again.
ALTER TABLE day_closures ADD COLUMN IF NOT EXISTS reopened_at text;

-- Cash taken out of the box during the day (milk, gas, wages).
CREATE TABLE IF NOT EXISTS cash_outs (
  id text primary key,
  store_id text not null references stores(id),
  business_date text not null,
  amount numeric(12, 2) not null,
  reason text,
  created_by text,
  created_at text not null
);
CREATE INDEX IF NOT EXISTS idx_cash_outs_store_date ON cash_outs(store_id, business_date);

-- How a due was paid back: only CASH goes in the box. Older rows are empty.
ALTER TABLE dues_entries ADD COLUMN IF NOT EXISTS method text;

-- QR orders paused by closing the day come back by themselves at this time.
ALTER TABLE store_settings ADD COLUMN IF NOT EXISTS qr_paused_until text;

-- This file and 010_shop_snapshot were both numbered 010 when they first
-- shipped (PRs 90 and 91), and a number runs only once, so a database may have
-- only one of them. Everything here is safe to repeat: whichever was skipped
-- is added now.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS shop_snapshot_json text;
ALTER TABLE estimates ADD COLUMN IF NOT EXISTS shop_snapshot_json text;
