import crypto from 'crypto';
import { Request, Response } from 'express';
import { ReturningCustomers } from '@floq/types';
import { businessDate, businessDayRange, shiftDate } from '@floq/utils';
import { execute, query } from '../db';

/**
 * Do QR customers come back? The order page gets a random code in a cookie
 * when it places an order (never for only looking at the menu), and the order
 * keeps a hash of it. No name, number or anything about the phone itself.
 *
 * The hash includes the shop, so the same phone looks unrelated at two shops
 * and nobody can follow a person from one to the other, floq included.
 *
 * It undercounts: a cleared browser or another scanner app is a new code.
 */

const COOKIE = 'floq_visitor';
export const KEEP_DAYS = 180;
/** Wait this long after the first counted order: before it, nobody has had time to return. */
const WARM_UP_DAYS = 14;
const MIN_CUSTOMERS = 5;

/** The phone's code for this shop, giving it a cookie if it has none. Null when the browser asks not to be tracked. */
export function qrDevice(req: Request, res: Response, storeId: string): string | null {
  if (req.headers['sec-gpc'] === '1' || req.headers.dnt === '1') return null;
  const code = new RegExp(`(?:^|;\\s*)${COOKIE}=([0-9a-f]{32})(?:;|$)`).exec(req.headers.cookie || '')?.[1] || crypto.randomBytes(16).toString('hex');
  // Set by the server and renewed on every order: Safari clears what a page
  // saves by itself after 7 days without a visit.
  res.cookie(COOKIE, code, { httpOnly: true, secure: req.secure, sameSite: 'lax', path: '/api/public', maxAge: KEEP_DAYS * 86400000 });
  return crypto.createHash('sha256').update(`${storeId}:${code}`).digest('hex').slice(0, 32);
}

/** Never lets a failure here cost the customer their order. */
export async function rememberQrDevice(orderId: string, device: string | null): Promise<void> {
  if (!device) return;
  await query('UPDATE orders SET qr_device = $1 WHERE id = $2', [device, orderId]).catch((err) => console.error('[FLOQ qr visitor]', err));
}

/** Drop codes past the time we said we keep them. */
export function forgetOldQrDevices(now = new Date()): Promise<number> {
  return execute('UPDATE orders SET qr_device = NULL WHERE qr_device IS NOT NULL AND created_at < $1', [new Date(now.getTime() - KEEP_DAYS * 86400000).toISOString()]);
}

/**
 * QR customers of the week starting `start`, and how many of them had also
 * ordered on an earlier day. `end` is the last day to look at.
 */
export async function returningCustomers(storeId: string, start: string, end: string): Promise<ReturningCustomers | null> {
  const rows = await query(
    `SELECT qr_device, created_at FROM orders
      WHERE store_id = $1 AND qr_device IS NOT NULL AND status != 'CANCELLED' AND created_at <= $2`,
    [storeId, businessDayRange(end).end]
  );
  const phones = new Map<string, Set<string>>();
  let first = '';
  for (const r of rows) {
    const d = businessDate(new Date(r.created_at));
    if (!first || d < first) first = d;
    if (!phones.has(r.qr_device)) phones.set(r.qr_device, new Set());
    phones.get(r.qr_device)!.add(d);
  }
  if (!first) return null;
  const readyOn = shiftDate(first, WARM_UP_DAYS);
  if (end < readyOn) return { ready: false, readyOn };

  let customers = 0;
  let returned = 0;
  let missing = 0;
  const quietSince = shiftDate(end, -21);
  for (const set of phones.values()) {
    const days = [...set].sort();
    const last = days[days.length - 1];
    if (last >= start) {
      customers += 1;
      if (days[0] < last) returned += 1;
    }
    // A regular: three separate days. Missing: none of them in three weeks.
    if (days.length >= 3 && last <= quietSince) missing += 1;
  }
  if (customers < MIN_CUSTOMERS) return null;
  return { ready: true, customers, returned, missingRegulars: missing };
}
