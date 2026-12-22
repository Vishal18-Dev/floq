-- Returning QR customers: which phone placed a QR order, as a random code from
-- a cookie, hashed per shop (qrVisitors.ts). Empty for older orders, for
-- browsers that ask not to be tracked, and again after 180 days.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS qr_device text;
CREATE INDEX IF NOT EXISTS idx_orders_store_qr_device ON orders(store_id, qr_device);
