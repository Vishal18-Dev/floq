import { ItemChange, WeekFinding, WeekSummary } from '@floq/types';
import { INR } from '../../services/retail';

/** Words for the Week view. */

const at = (date: string) => new Date(`${date}T12:00:00+05:30`);
const fmt = (date: string, o: Intl.DateTimeFormatOptions) => at(date).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', ...o });
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
export const SHORT_DAYS = DAYS.map((d) => d.slice(0, 3));

/** 2026-12-14, 2026-12-20 -> "14 to 20 Dec"; across months "28 Dec to 3 Jan". */
export function rangeWord(start: string, end: string): string {
  const sameMonth = start.slice(0, 7) === end.slice(0, 7);
  return `${fmt(start, sameMonth ? { day: 'numeric' } : { day: 'numeric', month: 'short' })} to ${fmt(end, { day: 'numeric', month: 'short' })}`;
}

const ampm = (h: number) => (h % 24 < 12 ? 'am' : 'pm');
const h12 = (h: number) => h % 12 || 12;
export const hourWord = (h: number): string => `${h12(h)} ${ampm(h)}`;
/** 15, 17 -> "3 to 5 pm"; 11, 13 -> "11 am to 1 pm". */
export const hoursWord = (from: number, to: number): string => (ampm(from) === ampm(to) ? `${h12(from)} to ${hourWord(to)}` : `${hourWord(from)} to ${hourWord(to)}`);

export function compareWord(w: WeekSummary): { text: string; up: boolean } | null {
  if (!w.previous) return null;
  const diff = Math.round(w.revenue - w.previous.revenue);
  const than = w.current ? 'last week by this time' : 'the week before';
  if (diff === 0) return { text: w.current ? 'Same as last week by this time' : 'Same as the week before', up: true };
  return { text: `${INR(Math.abs(diff))} ${diff > 0 ? 'more' : 'less'} than ${than}`, up: diff > 0 };
}

export const amountWord = (n: number, unit: ItemChange['unit']): string => (unit === 'GRAM' ? `${Math.round(n / 100) / 10} kg` : n.toLocaleString('en-IN'));

export const countWord = (n: number, food: boolean): string => `${n.toLocaleString('en-IN')} ${food ? 'order' : 'bill'}${n === 1 ? '' : 's'}`;

export function findingText(f: WeekFinding, current: boolean): string {
  switch (f.kind) {
    case 'QUIET_HOURS':
      return `${hoursWord(f.from, f.to)} is quiet on weekdays.`;
    case 'BUSY_HOURS':
      return `${DAYS[f.weekday]}, ${hoursWord(f.from, f.to)}, is your busiest time.`;
    case 'ITEM_DOWN':
      return `${f.name} sold ${amountWord(f.now, f.unit)}, down from ${amountWord(f.before, f.unit)} ${current ? 'by this time last week' : 'the week before'}. Did it run out?`;
    case 'BEST_DAY':
      return `${fmt(f.businessDate, { weekday: 'long' })} was your best day in 4 weeks: ${INR(f.revenue)}.`;
  }
}

/** Two-hour columns for the hours card, from the first busy hour to the last, in the order the day runs (4 am first). */
export function hourColumns(grid: number[][]): { hour: number; values: number[] }[] {
  const order = Array.from({ length: 24 }, (_, i) => (i + 4) % 24);
  const used = order.map((h) => grid.some((d) => d[h] >= 0.5));
  const first = used.indexOf(true);
  if (first < 0) return [];
  const last = used.lastIndexOf(true);
  const cols = [];
  for (let i = first; i <= last; i += 2) {
    const pair = order.slice(i, Math.min(i + 2, last + 1));
    cols.push({ hour: pair[0], values: grid.map((d) => pair.reduce((n, h) => n + d[h], 0) / pair.length) });
  }
  return cols;
}
