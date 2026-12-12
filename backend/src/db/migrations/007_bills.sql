-- FLOQ Bills (invoicing level 1)
-- Any sale can become a numbered bill shared as a link. Bill numbers come from
-- the store's existing invoice counter (stores.last_invoice_number) and live in
-- orders.invoice_number. Credit bills track how much of them has been paid so
-- the bills list can show paid / part paid / due.

ALTER TABLE orders ADD COLUMN IF NOT EXISTS bill_to_name text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS amount_paid numeric(12, 2) NOT NULL DEFAULT 0;

-- How each customer wants bills: remembered by phone so the next bill to the
-- same number fills itself in.
CREATE TABLE IF NOT EXISTS bill_contacts (
  id text primary key,
  store_id text not null references stores(id),
  phone text not null,
  name text,
  email text,
  send_via text,
  updated_at text
);

CREATE INDEX IF NOT EXISTS idx_bill_contacts_store_phone ON bill_contacts(store_id, phone);

-- Estimates (quotes): no stock or money moves. lines_json is the priced lines
-- as shown, and cart_json is the cart that turns it into a bill later.
CREATE TABLE IF NOT EXISTS estimates (
  id text primary key,
  store_id text not null references stores(id),
  number integer not null,
  customer_name text,
  customer_phone text,
  lines_json text not null,
  cart_json text,
  total numeric(12, 2) not null,
  status text not null default 'OPEN',
  order_id text,
  created_at text not null
);

CREATE INDEX IF NOT EXISTS idx_estimates_store ON estimates(store_id);
