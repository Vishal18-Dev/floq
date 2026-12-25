import crypto from 'crypto';
import { UpdateStoreProfileInput } from '@floq/validation';
import { gstinValid } from '@floq/utils';
import { queryOne, transaction } from '../db';
import { HttpError } from '../api/middleware/errorHandler';

/** The shop details printed on a bill, as they were when it was issued. */
export interface ShopSnapshot {
  name: string;
  nameLocal: string | null;
  address: string | null;
  city: string | null;
  phone: string | null;
  gstin: string | null;
}

const COLUMNS: [keyof ShopSnapshot, string][] = [
  ['name', 'name'],
  ['nameLocal', 'name_local'],
  ['address', 'address'],
  ['city', 'city'],
  ['phone', 'phone'],
  ['gstin', 'gstin'],
];

export function parseSnapshot(json: string | null | undefined): ShopSnapshot | null {
  if (!json) return null;
  try { return JSON.parse(json); } catch { return null; }
}

/**
 * Change the shop's details. Bills and estimates already issued are stamped
 * with the old details first, so they keep reading as they did. The slug never
 * changes: printed QR codes point at it.
 */
export async function updateStoreProfile(storeId: string, input: UpdateStoreProfileInput): Promise<void> {
  await transaction(async (client) => {
    // Bill numbers are handed out by updating this row, so holding it means no
    // bill can be issued between the stamping and the change.
    const store = (await client.query('SELECT * FROM stores WHERE id = $1 FOR UPDATE', [storeId])).rows[0];
    if (!store) return;

    const before = Object.fromEntries(COLUMNS.map(([key, col]) => [key, store[col] || null])) as unknown as ShopSnapshot;
    const changed = COLUMNS.filter(([key]) => input[key] !== undefined && (input[key] || null) !== before[key]);
    if (!changed.length) return;

    // Both have to be on every GST invoice, so they can change but not go while it is on.
    if ((input.gstin !== undefined && !gstinValid(input.gstin)) || (input.address !== undefined && !input.address)) {
      const s = (await client.query('SELECT gst_scheme FROM store_settings WHERE store_id = $1', [storeId])).rows[0];
      if (s?.gst_scheme) {
        throw new HttpError(400, 'GST_IS_ON', !input.gstin && input.gstin !== undefined
          ? 'GST invoices are on and need your GSTIN. Turn them off first, in Settings.'
          : input.gstin && !gstinValid(input.gstin)
          ? 'This GSTIN has a mistake in it. Check it against your GST certificate.'
          : 'GST invoices are on and need your shop address.');
      }
    }

    const snapshot = JSON.stringify(before);
    await client.query(
      'UPDATE orders SET shop_snapshot_json = $1 WHERE store_id = $2 AND invoice_number IS NOT NULL AND shop_snapshot_json IS NULL',
      [snapshot, storeId]
    );
    await client.query('UPDATE estimates SET shop_snapshot_json = $1 WHERE store_id = $2 AND shop_snapshot_json IS NULL', [snapshot, storeId]);

    const values: any[] = changed.map(([key]) => input[key] || null);
    const sets = changed.map(([, col], i) => `${col} = $${i + 1}`);
    values.push(new Date().toISOString(), storeId);
    await client.query(`UPDATE stores SET ${sets.join(', ')}, updated_at = $${values.length - 1} WHERE id = $${values.length}`, values);

    // The payee name customers see in their UPI app follows the shop name,
    // unless it was set to something else on purpose.
    if (input.name && input.name !== before.name) {
      await client.query('UPDATE store_settings SET upi_name = $1 WHERE store_id = $2 AND (upi_name IS NULL OR upi_name = $3)', [
        input.name,
        storeId,
        before.name,
      ]);
    }
  });
}

/** URL name for a new shop. Shops share names, so a taken one gets a short random ending. */
export async function uniqueSlug(name: string, fallback: string): Promise<string> {
  const base = name.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || fallback;
  let slug = base;
  while (await queryOne('SELECT id FROM stores WHERE slug = $1', [slug])) {
    slug = `${base}-${crypto.randomBytes(3).toString('hex')}`;
  }
  return slug;
}
