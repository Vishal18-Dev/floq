-- Regulars: customers a shop saved by phone number after a sale, so it can see
-- who comes back, who has gone quiet, and message the ones who agreed to it.
CREATE TABLE IF NOT EXISTS regulars (
  id text primary key,
  store_id text not null references stores(id),
  phone text not null,
  name text,
  -- They said yes to messages from this shop. False until somebody ticks it.
  offers_ok boolean not null default false,
  offers_ok_at text,
  created_at text not null,
  UNIQUE (store_id, phone)
);

-- Each time the owner opened WhatsApp to write to one. was_quiet: they had
-- stopped coming, so a visit after it counts as "came back".
CREATE TABLE IF NOT EXISTS regular_messages (
  id text primary key,
  store_id text not null references stores(id),
  regular_id text not null references regulars(id),
  was_quiet boolean not null,
  sent_at text not null
);
CREATE INDEX IF NOT EXISTS idx_regular_messages_store ON regular_messages (store_id);

ALTER TABLE orders ADD COLUMN IF NOT EXISTS regular_id text;
CREATE INDEX IF NOT EXISTS idx_orders_store_regular ON orders (store_id, regular_id);
