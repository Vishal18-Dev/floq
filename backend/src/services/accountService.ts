import { stopAllForStore } from './autopay';
import crypto from 'crypto';
import { transaction } from '../db';

// Tables keyed by store_id, children before parents (production FKs don't cascade).
const STORE_TABLES = [
  'gst_documents',
  'gst_series',
  'bill_contacts',
  'regular_messages',
  'regulars',
  'estimates',
  'dues_entries',
  'credit_customers',
  'product_packs',
  'queue_tickets',
  'orders', // order_items and payments are cleared first, by order
  'products',
  'categories',
  'devices',
  'staff',
  'staff_invites',
  'ticket_sequences',
  'day_closures',
  'cash_outs',
  'subscription_payments',
  'autopay_mandates',
  'subscriptions',
  'store_settings',
  'audit_logs',
];

/** Bills and their value per shop per business day. */
export const SHOP_DAYS_SQL = (where: string) =>
  `SELECT store_id, business_date, COUNT(*) AS bills, SUM(total) AS sales FROM orders WHERE status <> 'CANCELLED' AND ${where} GROUP BY store_id, business_date`;

/**
 * Delete the caller's account (Play Store / DPDP right to erasure).
 * OWNER: the whole merchant goes: every store, its data and every team login.
 * Anyone else: only their own login; the shop stays.
 * ponytail: hard delete, no grace period; add a soft-delete + 30-day purge if merchants ask for undo.
 */
export async function deleteAccount(userId: string): Promise<{ scope: 'MERCHANT' | 'USER' }> {
  return transaction(async (client) => {
    const { rows } = await client.query('SELECT id, role, merchant_id FROM users WHERE id = $1 FOR UPDATE', [userId]);
    const user = rows[0];
    if (!user) throw new Error('User not found');

    if (user.role !== 'OWNER') {
      await client.query('DELETE FROM users WHERE id = $1', [userId]);
      return { scope: 'USER' as const };
    }

    await deleteMerchant(client, user.merchant_id);
    return { scope: 'MERCHANT' as const };
  });
}

/** Delete a merchant with every store, its data and every login. Runs inside the caller's transaction. */
export async function deleteMerchant(client: any, merchantId: string): Promise<void> {
  const stores = await client.query('SELECT id, created_at, is_test FROM stores WHERE merchant_id = $1', [merchantId]);
  for (const store of stores.rows) {
    await stopAllForStore(client, store.id); // or a deleted shop would keep being charged
    if (!store.is_test) await keepTotals(client, store);
    await client.query('DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE store_id = $1)', [store.id]);
    await client.query('DELETE FROM payments WHERE order_id IN (SELECT id FROM orders WHERE store_id = $1)', [store.id]);
    for (const table of STORE_TABLES) {
      await client.query(`DELETE FROM ${table} WHERE store_id = $1`, [store.id]);
    }
  }
  await client.query('DELETE FROM staff_invites WHERE merchant_id = $1', [merchantId]);
  await client.query('DELETE FROM users WHERE merchant_id = $1', [merchantId]);
  await client.query('DELETE FROM stores WHERE merchant_id = $1', [merchantId]);
  await client.query('DELETE FROM merchants WHERE id = $1', [merchantId]);
}

/** Dates and totals for floq's own numbers, under a random id: nothing here says whose shop it was. */
async function keepTotals(client: any, store: any): Promise<void> {
  const [sub, payments, days] = [
    await client.query('SELECT trial_ends_at FROM subscriptions WHERE store_id = $1', [store.id]),
    await client.query("SELECT plan, amount, verified_at, period_end FROM subscription_payments WHERE store_id = $1 AND status = 'verified'", [store.id]),
    await client.query(SHOP_DAYS_SQL('store_id = $1'), [store.id]),
  ];
  if (!days.rows.length && !payments.rows.length) return; // never used: nothing to keep
  await client.query(
    `INSERT INTO deleted_shops (id, joined_at, deleted_at, trial_ends_at, payments_json, days_json) VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      crypto.randomUUID(),
      store.created_at,
      new Date().toISOString(),
      sub.rows[0]?.trial_ends_at || null,
      JSON.stringify(payments.rows),
      JSON.stringify(days.rows.map((d: any) => ({ business_date: d.business_date, bills: Number(d.bills), sales: Number(d.sales) }))),
    ]
  );
}
