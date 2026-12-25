-- GST invoices for registered shops (issue 52). Everything is off until the
-- owner turns it on, and shops without GST keep their plain bills.

-- REGULAR charges GST. COMPOSITION prints bills of supply without tax. Null is off.
ALTER TABLE store_settings ADD COLUMN IF NOT EXISTS gst_scheme text;
-- The name GST is registered in, when it is not the shop name.
ALTER TABLE store_settings ADD COLUMN IF NOT EXISTS gst_legal_name text;
-- Shop orders are quoted "plus GST". Counter prices always include it.
ALTER TABLE store_settings ADD COLUMN IF NOT EXISTS gst_wholesale_extra boolean NOT NULL DEFAULT false;
ALTER TABLE store_settings ADD COLUMN IF NOT EXISTS gst_prefix text NOT NULL DEFAULT 'INV';

ALTER TABLE products ADD COLUMN IF NOT EXISTS hsn text;
ALTER TABLE products ADD COLUMN IF NOT EXISTS gst_rate numeric(5, 2);

ALTER TABLE credit_customers ADD COLUMN IF NOT EXISTS gstin text;
ALTER TABLE credit_customers ADD COLUMN IF NOT EXISTS address text;
ALTER TABLE credit_customers ADD COLUMN IF NOT EXISTS state_code text;

-- Who a shop order is for, also when it was paid on the spot.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS buyer_id text;
-- GST added on top of the lines, with the round-off. 0 when prices include it.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS tax_added numeric(12, 2) NOT NULL DEFAULT 0;
-- A sale made offline with an item that had no GST rate: its invoice comes later.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS gst_pending boolean NOT NULL DEFAULT false;

-- One counter per kind of document per financial year.
CREATE TABLE IF NOT EXISTS gst_series (
  store_id text not null references stores(id),
  kind text not null,
  fy text not null,
  last_number integer not null default 0,
  primary key (store_id, kind, fy)
);

-- Issued invoices and credit notes, frozen as issued: a later change to the
-- shop, buyer or product never changes one. Nothing here is edited or removed;
-- a cancelled invoice keeps its number.
CREATE TABLE IF NOT EXISTS gst_documents (
  id text primary key,
  store_id text not null references stores(id),
  kind text not null,
  fy text not null,
  seq integer not null,
  number text not null,
  doc_date text not null,
  due_date text,
  order_id text not null,
  original_id text,
  scheme text not null,
  seller_json text not null,
  buyer_json text not null,
  place_of_supply text not null,
  lines_json text not null,
  taxable numeric(12, 2) not null,
  cgst numeric(12, 2) not null,
  sgst numeric(12, 2) not null,
  igst numeric(12, 2) not null,
  round_off numeric(12, 2) not null default 0,
  total numeric(12, 2) not null,
  reason text,
  cancelled_at text,
  created_at text not null,
  unique (store_id, kind, fy, seq)
);

CREATE INDEX IF NOT EXISTS idx_gst_documents_store_date ON gst_documents(store_id, doc_date);
CREATE INDEX IF NOT EXISTS idx_gst_documents_order ON gst_documents(order_id);
