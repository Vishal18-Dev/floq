/**
 * The exact amount a QR customer is asked to pay by UPI: the bill total plus
 * 1-99 paise, picked so no other open QR order of the same store asks for the
 * same amount. The owner's "money received" alert then names one order, even
 * when two customers order the same thing a minute apart. The extra paise go
 * to the shop.
 */
export async function pickQrUpiAmount(client: { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> }, storeId: string, total: number): Promise<number> {
  // Waiting orders, and ones that expired in the last 2 hours: a late alert
  // (the shop's phone was offline) must still name exactly one order.
  const res = await client.query(
    `SELECT qr_expected_amount FROM orders
      WHERE store_id = $1 AND source = 'CUSTOMER_QR' AND qr_expected_amount IS NOT NULL
        AND ((status = 'NEW' AND payment_status = 'PENDING')
          OR (status = 'CANCELLED' AND cancellation_reason = 'QR_EXPIRED' AND cancelled_at >= $2))`,
    [storeId, new Date(Date.now() - 2 * 3600000).toISOString()]
  );
  const taken = new Set(res.rows.map((r: any) => Math.round(Number(r.qr_expected_amount) * 100)));
  const base = Math.round(total * 100);
  const free: number[] = [];
  for (let p = 1; p <= 99; p++) if (!taken.has(base + p)) free.push(p);
  // Random among the lowest few free ones: the extra stays a few paise, and two
  // orders placed at the same instant rarely pick the same amount. 99 open
  // orders of one total can't happen under the open-order cap, but fall back
  // to +1 paisa rather than fail.
  const low = free.slice(0, 5);
  const paise = low.length ? low[Math.floor(Math.random() * low.length)] : 1;
  return (base + paise) / 100;
}
