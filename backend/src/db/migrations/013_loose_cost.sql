-- Buying price for goods sold by weight, in rupees per kg. Bills used to store a
-- guess (70% of the line) as the cost of these lines. Clear it, so profit only
-- counts real buying prices. From here on the snapshot is the price per kg.
ALTER TABLE products ADD COLUMN IF NOT EXISTS cost_per_kg numeric(10, 2);
UPDATE order_items SET cost_snapshot = NULL WHERE sell_unit = 'GRAM';
