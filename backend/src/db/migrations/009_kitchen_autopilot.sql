-- FLOQ kitchen autopilot: orders start, turn ready and clear themselves.
-- The kitchen is one line with a few slots (stoves, cooks): an order waits
-- for a free slot, cooks for its usual time, and is called ready when that
-- time is up, unless the owner taps Ready first or asks for more time.

ALTER TABLE store_settings ADD COLUMN IF NOT EXISTS kitchen_auto boolean NOT NULL DEFAULT false;
-- How many orders the kitchen makes at the same time.
ALTER TABLE store_settings ADD COLUMN IF NOT EXISTS kitchen_slots integer NOT NULL DEFAULT 2;
-- Ready orders leave the queue after this many minutes.
ALTER TABLE store_settings ADD COLUMN IF NOT EXISTS kitchen_clear_minutes integer NOT NULL DEFAULT 10;

-- Usual cooking time per item: set by the owner, then learned from the
-- owner's own Ready taps.
ALTER TABLE products ADD COLUMN IF NOT EXISTS prep_minutes numeric(5, 2);
ALTER TABLE products ADD COLUMN IF NOT EXISTS learned_prep_minutes numeric(5, 2);

-- When the order should be ready (ISO time), extra minutes asked for, and
-- who called it ready: TAP (the owner) or AUTO (the timer).
ALTER TABLE orders ADD COLUMN IF NOT EXISTS ready_eta text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS extra_minutes integer NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS ready_by text;
