import crypto from 'crypto';
import { Regular, RegularsSummary } from '@floq/types';
import { businessDate } from '@floq/utils';
import { execute, placeholders, query, queryOne, transaction } from '../db';
import { HttpError } from '../api/middleware/errorHandler';

/**
 * Who comes back to a shop. Two kinds of people are in the list:
 *  - saved by phone number after a sale (table regulars, orders.regular_id)
 *  - credit accounts from Dues, whose bills already carry their account
 * The same phone number in both is one person.
 *
 * A visit is a day they bought something, so three bills in one evening are
 * one visit. Everything is worked out from the bills, nothing is counted twice
 * or left behind when a bill is cancelled.
 */

const DAY_MS = 86400000;
/** How far back visits are counted, and how long a number is kept after the last one. */
export const KEEP_DAYS = 365;
/** From this many visits on, somebody is a regular and can go quiet. */
const REGULAR_VISITS = 3;
/** A visit within this many days of a message counts as coming back. */
const CAME_BACK_DAYS = 30;

/** An Indian mobile number as 10 digits, or null. */
export function mobile(v: unknown): string | null {
  const d = String(v ?? '').replace(/\D/g, '');
  const ten = d.length === 12 && d.startsWith('91') ? d.slice(2) : d.length === 11 && d.startsWith('0') ? d.slice(1) : d;
  return /^[6-9]\d{9}$/.test(ten) ? ten : null;
}

const dayNumber = (date: string) => Math.round(Date.parse(`${date}T00:00:00Z`) / DAY_MS);

/**
 * How long a silence is too long depends on the person: twice their usual gap,
 * but never under 10 days (a daily chai customer on a short trip) or over 60.
 * `days` are the dates they came, oldest first.
 */
export function goneQuiet(days: string[], today: string): boolean {
  if (days.length < REGULAR_VISITS) return false;
  const last = dayNumber(days[days.length - 1]);
  const recent = days.slice(-10);
  const gap = (last - dayNumber(recent[0])) / (recent.length - 1);
  return dayNumber(today) - last >= Math.min(60, Math.max(10, gap * 2));
}

/** The one or two things they buy most, only if they bought them more than once. */
function usualOf(orders: { id: string }[], itemsByOrder: Map<string, string[]>): string[] {
  const times = new Map<string, number>();
  for (const o of orders.slice(-10)) for (const name of new Set(itemsByOrder.get(o.id) || [])) times.set(name, (times.get(name) || 0) + 1);
  return [...times.entries()].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([name]) => name);
}

interface Person {
  id: string;
  regularId?: string;
  name?: string;
  phone?: string;
  account: boolean;
  offersOk: boolean;
  orders: { id: string; created_at: string; total: number }[];
}

/** Everyone the shop knows, or only the person with one phone number. */
async function people(storeId: string, onlyPhone?: string, now = new Date()): Promise<Person[]> {
  const since = new Date(now.getTime() - KEEP_DAYS * DAY_MS).toISOString();
  const [regs, accounts] = [
    await query('SELECT * FROM regulars WHERE store_id = $1', [storeId]),
    await query('SELECT id, name, phone FROM credit_customers WHERE store_id = $1', [storeId]),
  ];
  const byRegular = new Map<string, Person>();
  const byAccount = new Map<string, Person>();
  const byPhone = new Map<string, Person>();
  const all: Person[] = [];
  for (const r of regs) {
    if (onlyPhone && r.phone !== onlyPhone) continue;
    const p: Person = { id: r.id, regularId: r.id, name: r.name || undefined, phone: r.phone, account: false, offersOk: !!r.offers_ok, orders: [] };
    byRegular.set(r.id, p);
    byPhone.set(r.phone, p);
    all.push(p);
  }
  for (const a of accounts) {
    const phone = mobile(a.phone) || undefined;
    if (onlyPhone && phone !== onlyPhone) continue;
    let p = phone ? byPhone.get(phone) : undefined;
    if (!p) {
      p = { id: `acct_${a.id}`, phone, account: true, offersOk: false, orders: [] };
      if (phone) byPhone.set(phone, p);
      all.push(p);
    }
    p.account = true;
    p.name = p.name || a.name;
    byAccount.set(a.id, p);
  }
  if (!all.length) return all;
  // For one person, read only their bills: the counter is waiting.
  const ids = onlyPhone ? [...byRegular.keys(), ...byAccount.keys()] : [];
  const theirs = ids.length ? `AND (${['regular_id', 'credit_customer_id', 'buyer_id'].map((c) => `${c} IN (${placeholders(ids.length, 3)})`).join(' OR ')})` : '';
  const orders = await query(
    `SELECT id, regular_id, credit_customer_id, buyer_id, created_at, total FROM orders
      WHERE store_id = $1 AND status <> 'CANCELLED' AND created_at >= $2
        AND (regular_id IS NOT NULL OR credit_customer_id IS NOT NULL OR buyer_id IS NOT NULL) ${theirs}
      ORDER BY created_at ASC`,
    [storeId, since, ...ids]
  );
  for (const o of orders) {
    const p = byRegular.get(o.regular_id) || byAccount.get(o.credit_customer_id || o.buyer_id);
    p?.orders.push({ id: o.id, created_at: new Date(o.created_at).toISOString(), total: Number(o.total) });
  }
  return all;
}

/** What was on each bill: every known customer's, or only the bills given. */
async function itemNames(storeId: string, orderIds: string[] = []): Promise<Map<string, string[]>> {
  const since = new Date(Date.now() - KEEP_DAYS * DAY_MS).toISOString();
  const rows = await query(
    `SELECT oi.order_id, oi.product_id, oi.product_name_snapshot AS name FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE o.store_id = $1 AND o.created_at >= $2
        AND (o.regular_id IS NOT NULL OR o.credit_customer_id IS NOT NULL OR o.buyer_id IS NOT NULL)
        ${orderIds.length ? `AND o.id IN (${placeholders(orderIds.length, 3)})` : ''}`,
    [storeId, since, ...orderIds]
  );
  const map = new Map<string, string[]>();
  for (const r of rows) {
    if (r.product_id === 'CUSTOM') continue; // an amount typed on the pad says nothing about what they like
    if (!map.has(r.order_id)) map.set(r.order_id, []);
    map.get(r.order_id)!.push(r.name);
  }
  return map;
}

function toRegular(p: Person, items: Map<string, string[]>, today: string, messagedAt?: string): Regular {
  const days = [...new Set(p.orders.map((o) => businessDate(new Date(o.created_at))))].sort();
  const last = days[days.length - 1];
  return {
    id: p.id,
    name: p.name,
    phone: p.phone,
    account: p.account,
    offersOk: p.offersOk,
    visits: days.length,
    lastVisit: last,
    daysSince: last ? dayNumber(today) - dayNumber(last) : undefined,
    spent: Math.round(p.orders.reduce((n, o) => n + o.total, 0)),
    usual: usualOf(p.orders, items),
    regular: days.length >= REGULAR_VISITS,
    quiet: goneQuiet(days, today),
    messagedAt,
  };
}

export async function listRegulars(storeId: string, now = new Date()): Promise<RegularsSummary> {
  const today = businessDate(now);
  const [everyone, items, messages] = [
    await people(storeId),
    await itemNames(storeId),
    await query('SELECT regular_id, was_quiet, sent_at FROM regular_messages WHERE store_id = $1 ORDER BY sent_at ASC', [storeId]),
  ];
  const lastMessage = new Map<string, string>(messages.map((m: any) => [m.regular_id, m.sent_at]));
  const customers = everyone
    .filter((p) => p.orders.length) // an account with no bills in a year has nothing to say here
    .map((p) => toRegular(p, items, today, p.regularId && lastMessage.get(p.regularId)))
    .sort((a, b) => b.visits - a.visits || (a.daysSince ?? 0) - (b.daysSince ?? 0));

  // Of the quiet regulars written to in the last 60 days, who bought again
  // within 30 days of a message.
  const from = new Date(now.getTime() - 60 * DAY_MS).toISOString();
  const wrote = new Set<string>();
  const back = new Set<string>();
  const byId = new Map(everyone.filter((p) => p.regularId).map((p) => [p.regularId!, p]));
  for (const m of messages) {
    const p = byId.get(m.regular_id);
    if (!m.was_quiet || m.sent_at < from || !p) continue;
    wrote.add(p.id);
    const until = new Date(Date.parse(m.sent_at) + CAME_BACK_DAYS * DAY_MS).toISOString();
    if (p.orders.some((o) => o.created_at > m.sent_at && o.created_at <= until)) back.add(p.id);
  }
  return { customers, winBack: { messaged: wrote.size, cameBack: back.size } };
}

/** What the counter sees while typing a number. No totals: staff use this too. */
export async function lookUp(storeId: string, phone: string): Promise<Regular | null> {
  const [p] = await people(storeId, phone);
  if (!p) return null;
  const items = p.orders.length ? await itemNames(storeId, p.orders.slice(-10).map((o) => o.id)) : new Map();
  return { ...toRegular(p, items, businessDate()), spent: undefined };
}

/** Save who a sale was for. Saving the same sale again moves it to the new number. */
export async function saveVisit(storeId: string, input: { orderId: string; phone: string; name?: string; offersOk?: boolean }): Promise<Regular> {
  const phone = mobile(input.phone);
  if (!phone) throw new HttpError(400, 'BAD_PHONE', 'Check the number. A mobile number has 10 digits.');
  const order = await queryOne('SELECT id, status FROM orders WHERE id = $1 AND store_id = $2', [input.orderId, storeId]);
  if (!order) throw new HttpError(404, 'SALE_NOT_FOUND', 'This sale has not reached floq yet. Try again when the internet is back.');
  if (order.status === 'CANCELLED') throw new HttpError(409, 'SALE_CANCELLED', 'This sale was cancelled.');
  const id = await ensureRegular(storeId, phone, input);
  await execute('UPDATE orders SET regular_id = $1 WHERE id = $2 AND store_id = $3', [id, order.id, storeId]);
  return (await lookUp(storeId, phone))!;
}

/** The row for a phone number, made if it is new. Only what was given is changed. */
async function ensureRegular(storeId: string, phone: string, set: { name?: string; offersOk?: boolean }): Promise<string> {
  const now = new Date().toISOString();
  const name = set.name?.replace(/\s+/g, ' ').trim().slice(0, 60);
  await execute('INSERT INTO regulars (id, store_id, phone, created_at) VALUES ($1, $2, $3, $4) ON CONFLICT (store_id, phone) DO NOTHING', [
    crypto.randomUUID(), storeId, phone, now,
  ]);
  const row = await queryOne('SELECT id FROM regulars WHERE store_id = $1 AND phone = $2', [storeId, phone]);
  if (name) await execute('UPDATE regulars SET name = $1 WHERE id = $2', [name, row.id]);
  if (set.offersOk !== undefined) {
    await execute('UPDATE regulars SET offers_ok = $1, offers_ok_at = $2 WHERE id = $3', [set.offersOk, set.offersOk ? now : null, row.id]);
  }
  return row.id;
}

/** The regulars row behind an id from the list; a Dues account gets one the first time it is needed. */
async function rowFor(storeId: string, id: string, set: { name?: string; offersOk?: boolean } = {}): Promise<any> {
  const gone = new HttpError(404, 'CUSTOMER_NOT_FOUND', 'This customer was not found. Go back and refresh.');
  let phone: string | null;
  if (id.startsWith('acct_')) {
    const a = await queryOne('SELECT phone FROM credit_customers WHERE id = $1 AND store_id = $2', [id.slice(5), storeId]);
    if (!a) throw gone;
    phone = mobile(a.phone);
    if (!phone) throw new HttpError(400, 'NO_PHONE', 'Add their mobile number in Dues first.');
  } else {
    phone = (await queryOne('SELECT phone FROM regulars WHERE id = $1 AND store_id = $2', [id, storeId]))?.phone || null;
    if (!phone) throw gone;
  }
  return queryOne('SELECT * FROM regulars WHERE id = $1', [await ensureRegular(storeId, phone, set)]);
}

export async function updateRegular(storeId: string, id: string, set: { name?: string; offersOk?: boolean }): Promise<void> {
  await rowFor(storeId, id, set);
}

/** The owner is opening WhatsApp to write to them. Refused unless they said yes to messages. */
export async function noteMessage(storeId: string, id: string): Promise<{ sentAt: string }> {
  const row = await rowFor(storeId, id);
  if (!row.offers_ok) throw new HttpError(403, 'NO_CONSENT', 'Ask them first. They have not said yes to messages.');
  const [p] = await people(storeId, row.phone);
  const quiet = !!p && toRegular(p, new Map(), businessDate()).quiet;
  const sentAt = new Date().toISOString();
  await execute('INSERT INTO regular_messages (id, store_id, regular_id, was_quiet, sent_at) VALUES ($1, $2, $3, $4, $5)', [
    crypto.randomUUID(), storeId, row.id, quiet, sentAt,
  ]);
  return { sentAt };
}

/** Forget a number: the sales stay, without who they were for. A Dues account itself stays in Dues. */
export async function removeRegular(storeId: string, id: string): Promise<void> {
  await transaction(async (client) => {
    await client.query('UPDATE orders SET regular_id = NULL WHERE store_id = $1 AND regular_id = $2', [storeId, id]);
    await client.query('DELETE FROM regular_messages WHERE store_id = $1 AND regular_id = $2', [storeId, id]);
    const r = await client.query('DELETE FROM regulars WHERE store_id = $1 AND id = $2', [storeId, id]);
    if (!r.rowCount) throw new HttpError(404, 'CUSTOMER_NOT_FOUND', 'This customer was not found. Go back and refresh.');
  });
}

/** Drop numbers with no visit in a year, as the privacy policy says. */
export async function forgetOldRegulars(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - KEEP_DAYS * DAY_MS).toISOString();
  const old = await query('SELECT id, store_id, phone FROM regulars WHERE created_at < $1', [cutoff]);
  let gone = 0;
  for (const r of old) {
    if ((await people(r.store_id, r.phone, now)).some((p) => p.orders.length)) continue;
    await removeRegular(r.store_id, r.id);
    gone += 1;
  }
  return gone;
}

/** On start and daily (server process only). */
export function startRegularsCleanup(): void {
  const run = () => forgetOldRegulars().catch((err) => console.error('[FLOQ regulars]', err));
  run();
  setInterval(run, DAY_MS).unref();
}
