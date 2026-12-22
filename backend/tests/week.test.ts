import { describe, it, expect, beforeEach } from 'vitest';
import crypto from 'crypto';
import request from 'supertest';
import { businessDayRange, shiftDate } from '@floq/utils';
import { createServer } from '../src/server';
import { seedDatabase } from '../src/db/seed';
import { query } from '../src/db';
import { busyHours, getWeek, quietHours, weekStart, weekday } from '../src/services/weekService';
import { getTestAuthHeader, getTeamAuthHeader } from './helpers';

const S1 = 'store_sharma_01';
const S2 = 'store_chaipoint_02';
// Wednesday 16 Dec 2026, 3 pm IST.
const NOW = new Date('2026-12-16T09:30:00.000Z');
const MON = '2026-12-14';

describe('the owner\'s week', () => {
  let items: { id: string; name: string }[];

  /** A bill on `date` at `hour` o'clock IST. */
  const bill = async (date: string, hour: number, total: number, lines: [number, number][] = [], o: { store?: string; status?: string } = {}) => {
    const id = crypto.randomUUID();
    const at = new Date(Date.parse(businessDayRange(date).start) + ((hour + 20) % 24) * 3600000).toISOString();
    await query(
      `INSERT INTO orders (id, store_id, business_date, source, status, payment_status, ticket_number, subtotal, discount, total, created_at)
       VALUES ($1,$2,$3,'STAFF_POS',$4,'PAID',$5,$6,0,$6,$7)`,
      [id, o.store || S1, date, o.status || 'COMPLETED', id.slice(0, 8), total, at]
    );
    for (const [i, qty] of lines) {
      await query(
        `INSERT INTO order_items (id, order_id, product_id, sell_unit, product_name_snapshot, unit_price_snapshot, quantity, subtotal)
         VALUES ($1,$2,$3,'UNIT',$4,10,$5,$6)`,
        [crypto.randomUUID(), id, items[i]?.id || 'CUSTOM', items[i]?.name || 'Quick sale', qty, qty * 10]
      );
    }
  };

  beforeEach(async () => {
    await seedDatabase();
    for (const s of [S1, S2]) {
      await query('DELETE FROM queue_tickets WHERE store_id = $1', [s]);
      await query('DELETE FROM payments WHERE order_id IN (SELECT id FROM orders WHERE store_id = $1)', [s]);
      await query('DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE store_id = $1)', [s]);
      await query('DELETE FROM orders WHERE store_id = $1', [s]);
    }
    items = await query('SELECT id, name FROM products WHERE store_id = $1 ORDER BY sort_order, id LIMIT 3', [S1]);
  });

  it('weeks start on Monday', () => {
    expect(weekday(MON)).toBe(0);
    expect(weekStart('2026-12-20')).toBe(MON);
    expect(weekStart(MON)).toBe(MON);
  });

  it('adds up the week, and compares it with last week up to the same moment', async () => {
    await bill(shiftDate(MON, -7), 10, 100);
    await bill(shiftDate(MON, -5), 14, 50); // last Wednesday 2 pm: counts
    await bill(shiftDate(MON, -5), 18, 900); // last Wednesday 6 pm: later than now
    await bill(shiftDate(MON, -1), 10, 700); // last Sunday
    await bill(MON, 10, 120);
    await bill(MON, 2, 30); // 2 am still belongs to Monday
    await bill('2026-12-16', 9, 80);
    await bill('2026-12-16', 9, 999, [], { status: 'CANCELLED' });
    await bill('2026-12-16', 9, 555, [], { store: S2 });

    const w = await getWeek(S1, undefined, NOW);
    expect(w).toMatchObject({ start: MON, end: '2026-12-20', current: true, hasEarlier: true, revenue: 230, orders: 3, previous: { revenue: 150, orders: 2 } });
    expect(w.days.map((d) => d.revenue)).toEqual([150, 0, 80, 0, 0, 0, 0]);
    expect(w.days.map((d) => Boolean(d.future))).toEqual([false, false, false, true, true, true, true]);

    const last = await getWeek(S1, shiftDate(MON, -3), NOW);
    expect(last).toMatchObject({ start: shiftDate(MON, -7), current: false, hasEarlier: false, revenue: 1750, previous: null });
  });

  it('opens on last week when it is Monday', async () => {
    const monday = new Date('2026-12-14T05:00:00.000Z');
    expect((await getWeek(S1, undefined, monday)).start).toBe(shiftDate(MON, -7));
    expect((await getWeek(S1, MON, monday)).start).toBe(MON);
    // A date still to come shows this week, never an empty future one.
    expect((await getWeek(S1, '2027-03-01', NOW)).start).toBe(MON);
  });

  it('a new shop gets its totals, but no comparisons or guesses', async () => {
    await bill(shiftDate(MON, -4), 10, 100, [[0, 20]]);
    await bill(MON, 10, 100, [[0, 2]]);
    expect(await getWeek(S1, undefined, NOW)).toMatchObject({ revenue: 100, previous: null, up: [], down: [], findings: [], hours: null });
    expect(await getWeek(S2, undefined, NOW)).toMatchObject({ revenue: 0, orders: 0, previous: null, hasEarlier: false, findings: [], hours: null });
  });

  it('shows items going up and down, without noise, typed-in amounts or deleted items', async () => {
    const w1 = shiftDate(MON, -14);
    const w2 = shiftDate(MON, -7);
    await query(`INSERT INTO products (id, store_id, category_id, name, price) SELECT 'gone', store_id, category_id, 'Gone', 10 FROM products WHERE id = $1`, [items[0].id]);
    items.push({ id: 'gone', name: 'Gone' });
    for (const k of [0, 1, 2]) {
      await bill(shiftDate(w1, k), 10, 100, [[0, 10], [1, 15], [2, 10], [9, 30], [3, 30]]);
      await bill(shiftDate(w2, k), 10, 100, [[0, 20], [1, 5], [2, 10]]);
    }
    await bill(shiftDate(w2, 3), 10, 10, [[2, 2]]);
    await query("DELETE FROM products WHERE id = 'gone'");
    const w = await getWeek(S1, w2, NOW);
    expect(w.up).toEqual([{ name: items[0].name, now: 60, before: 30, unit: 'UNIT' }]);
    expect(w.down).toEqual([{ name: items[1].name, now: 15, before: 45, unit: 'UNIT' }]);
    expect(w.findings).toContainEqual({ kind: 'ITEM_DOWN', name: items[1].name, now: 15, before: 45, unit: 'UNIT' });
  });

  it('finds the best day in four weeks, and only with four weeks to look at', async () => {
    await bill(shiftDate(MON, -7), 10, 300);
    await bill(MON, 10, 500);
    expect((await getWeek(S1, undefined, NOW)).findings).toEqual([]);
    await bill(shiftDate(MON, -21), 10, 400);
    expect((await getWeek(S1, undefined, NOW)).findings).toContainEqual({ kind: 'BEST_DAY', businessDate: MON, revenue: 500 });
    await bill(shiftDate(MON, -20), 10, 600);
    expect((await getWeek(S1, undefined, NOW)).findings).toEqual([]);
  });

  it('averages hours over the days the shop was open', async () => {
    // Two weeks, Monday to Friday. The second Tuesday is a holiday.
    for (let k = 0; k < 14; k++) {
      if (k % 7 > 4 || k === 8) continue;
      const d = shiftDate(MON, -14 + k);
      await bill(d, 9, 10);
      await bill(d, 9, 10);
    }
    const { hours } = await getWeek(S1, undefined, NOW);
    expect(hours![0][9]).toBe(2);
    expect(hours![1][9]).toBe(2);
    expect(hours![5][9]).toBe(0);
  });

  it('finds a quiet stretch inside the day, not opening or closing time', () => {
    const day = new Array(24).fill(0);
    [[7, 2], [8, 12], [9, 14], [10, 12], [11, 10], [12, 12], [13, 12], [14, 10], [15, 3], [16, 4], [17, 14], [18, 15], [19, 12], [20, 2]].forEach(([h, v]) => (day[h] = v));
    const grid = Array.from({ length: 7 }, () => [...day]);
    expect(quietHours(grid)).toMatchObject({ from: 15, to: 17, perHour: 3.5 });
    grid[5][10] = 40;
    expect(busyHours(grid)).toMatchObject({ weekday: 5, from: 9, to: 11 });
    // A steady shop, a tiny shop and an empty one have no quiet hours to report.
    const flat = Array.from({ length: 7 }, () => day.map((v) => (v ? 10 : 0)));
    expect(quietHours(flat)).toBeNull();
    expect(quietHours(grid.map((d) => d.map((v) => v / 10)))).toBeNull();
    expect(quietHours(grid.map((d) => d.map(() => 0)))).toBeNull();
    expect(busyHours(grid.map((d) => d.map(() => 0)))).toBeNull();
  });

  it('is for owners and managers, and refuses a bad date', async () => {
    const app = createServer();
    const owner = getTestAuthHeader('merchant_sharma_01', S1);
    const get = (as: any, q = '') => request(app).get(`/api/analytics/week${q}`).set(as);
    expect((await get(owner)).body.days).toHaveLength(7);
    await get(owner, '?date=yesterday').expect(400);
    await get(owner, '?date=2026-13-45').expect(400);
    await get({}).expect(401);
    await get(await getTeamAuthHeader('merchant_sharma_01', S1, 'MANAGER')).expect(200);
    await get(await getTeamAuthHeader('merchant_sharma_01', S1, 'STAFF')).expect(403);
  });
});
