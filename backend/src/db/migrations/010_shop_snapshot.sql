-- Bills and estimates keep the shop details they were issued with.
-- NULL means "the shop has not changed its details since": the page reads the
-- store row. When the owner edits the shop, every issued bill and estimate that
-- is still NULL is stamped with the old details first (storeProfile.ts).
ALTER TABLE orders ADD COLUMN IF NOT EXISTS shop_snapshot_json text;
ALTER TABLE estimates ADD COLUMN IF NOT EXISTS shop_snapshot_json text;
