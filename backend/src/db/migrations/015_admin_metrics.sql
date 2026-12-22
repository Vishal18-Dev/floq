-- A shop used for testing or demos: left out of floq's own numbers.
ALTER TABLE stores ADD COLUMN IF NOT EXISTS is_test boolean NOT NULL DEFAULT false;

-- What a deleted shop leaves behind: dates and totals only, with nothing that
-- says whose shop it was. Without it, deleting a shop would rewrite past
-- revenue and hide that the shop left.
CREATE TABLE IF NOT EXISTS deleted_shops (
  id text primary key,
  joined_at text,
  deleted_at text not null,
  trial_ends_at text,
  payments_json text not null,
  days_json text not null
);
