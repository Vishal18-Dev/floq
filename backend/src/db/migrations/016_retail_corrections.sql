-- What a sale line really took off the shelf. Stock stops at zero, so a line can
-- sell more than was counted. Cancelling the sale puts back only what it took.
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS stock_taken numeric(12, 2);

-- Setup saved "Case of 24" both as the pack itself (priced per case, stock in
-- cases) and as 24 to a case, so a shop order for 1 case was billed as 24.
UPDATE product_packs SET case_qty = NULL
 WHERE case_qty IS NOT NULL AND size = 'Case of ' || CAST(case_qty AS text);

-- Bill numbers started at 231, left over from a design mock-up. A new shop's
-- first bill is number 1, and so is that of a shop that has not billed yet.
ALTER TABLE stores ALTER COLUMN last_invoice_number SET DEFAULT 0;
UPDATE stores SET last_invoice_number = 0
 WHERE last_invoice_number = 230
   AND id NOT IN (SELECT store_id FROM orders WHERE invoice_number IS NOT NULL);
