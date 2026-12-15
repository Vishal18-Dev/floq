-- FLOQ QR ordering (customer web page at /o/<store slug>)
-- A customer scans the shop's QR, orders, and pays by UPI or at the counter.
-- QR orders wait outside the kitchen (status NEW) until the payment is seen
-- (auto-matched from the owner's UPI alert, or the owner taps "Mark paid"), or
-- until the owner accepts a pay-at-counter order. Unpaid ones expire.

ALTER TABLE store_settings ADD COLUMN IF NOT EXISTS qr_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE store_settings ADD COLUMN IF NOT EXISTS qr_paused boolean NOT NULL DEFAULT false;
ALTER TABLE store_settings ADD COLUMN IF NOT EXISTS qr_pay_at_counter boolean NOT NULL DEFAULT true;
ALTER TABLE store_settings ADD COLUMN IF NOT EXISTS qr_max_open_orders integer NOT NULL DEFAULT 15;
ALTER TABLE store_settings ADD COLUMN IF NOT EXISTS qr_expiry_minutes integer NOT NULL DEFAULT 10;
ALTER TABLE store_settings ADD COLUMN IF NOT EXISTS qr_ticker_line text;

-- Name for the token (optional), how the customer chose to pay, the exact UPI
-- amount asked for (total plus a few paise, so each payment matches one
-- order), and when an unpaid order lapses.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS customer_name text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS qr_pay_mode text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS qr_expected_amount numeric(10, 2);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS expires_at text;

CREATE INDEX IF NOT EXISTS idx_orders_store_source_status ON orders(store_id, source, status);
