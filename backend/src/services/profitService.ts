import { MissingCost } from '@floq/types';
import { query } from '../db';

/**
 * Profit on the goods whose buying price is known. A line without one is left
 * out completely, rather than counted as all profit. The price saved with the
 * bill wins; older lines without one use the item's price today, so adding a
 * missing buying price also fills in the days already sold.
 */

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Packs cost per piece; loose goods cost per kg and are sold in grams. */
export const costOf = (quantity: number, cost: number, loose: boolean): number => (loose ? (quantity / 1000) * cost : quantity * cost);

/** A buying price of 0 means nobody filled it in. */
export const knownCost = (v: unknown): number | null => (Number(v) > 0 ? Number(v) : null);

export interface Profit {
  /** Null when nothing sold has a buying price. */
  profit: number | null;
  /** Sales the profit was worked out on. */
  onSales: number;
  /** Items sold without a buying price, biggest sales first. */
  missing: MissingCost[];
}

export async function getProfit(storeId: string, from: string, before: string): Promise<Profit> {
  // Only packs and loose goods have a buying price; dishes and typed-in amounts don't.
  const [lines, packs, loose] = await Promise.all([
    query(
      `SELECT oi.product_id, oi.pack_id, oi.sell_unit, oi.cost_snapshot, SUM(oi.quantity) AS quantity, SUM(oi.subtotal) AS sold
         FROM order_items oi
         JOIN orders o ON oi.order_id = o.id
        WHERE o.store_id = $1 AND o.created_at >= $2 AND o.created_at < $3 AND o.status != 'CANCELLED'
          AND (oi.pack_id IS NOT NULL OR oi.sell_unit = 'GRAM')
        GROUP BY oi.product_id, oi.pack_id, oi.sell_unit, oi.cost_snapshot`,
      [storeId, from, before]
    ),
    query('SELECT k.id, k.size, k.cost_price, p.name FROM product_packs k JOIN products p ON p.id = k.product_id WHERE k.store_id = $1', [storeId]),
    query('SELECT id, name, cost_per_kg FROM products WHERE store_id = $1 AND is_loose = true', [storeId]),
  ]);
  const items = new Map<string, { name: string; cost: number | null }>();
  for (const k of packs) items.set(`pack:${k.id}`, { name: `${k.name} ${k.size}`, cost: knownCost(k.cost_price) });
  for (const p of loose) items.set(`loose:${p.id}`, { name: p.name, cost: knownCost(p.cost_per_kg) });

  let cost = 0;
  let onSales = 0;
  const missing = new Map<string, MissingCost>();
  for (const l of lines) {
    const isLoose = l.sell_unit === 'GRAM';
    const key = isLoose ? `loose:${l.product_id}` : `pack:${l.pack_id}`;
    const item = items.get(key);
    const each = knownCost(l.cost_snapshot) ?? item?.cost ?? null;
    if (each !== null) {
      cost += costOf(Number(l.quantity), each, isLoose);
      onSales += Number(l.sold);
    } else if (item) {
      // Deleted items can't be given a price any more, so they aren't asked for.
      const m = missing.get(key) || { id: isLoose ? l.product_id : l.pack_id, name: item.name, loose: isLoose, sold: 0 };
      m.sold = round2(m.sold + Number(l.sold));
      missing.set(key, m);
    }
  }
  return {
    profit: onSales > 0 ? round2(onSales - cost) : null,
    onSales: round2(onSales),
    missing: [...missing.values()].sort((a, b) => b.sold - a.sold),
  };
}
