import { MonthSummary } from '@floq/types';
import { INR, fmtG } from '../../services/retail';
import { countWord, rangeWord } from './weekText';

/** Words for the Month view. */

const name = (month: string, o: Intl.DateTimeFormatOptions) => new Date(`${month}-15T12:00:00+05:30`).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', ...o });
/** 2026-12 -> "December 2026". */
export const monthWord = (month: string): string => name(month, { month: 'long', year: 'numeric' });

export function monthCompareWord(m: MonthSummary): { text: string; up: boolean } | null {
  if (!m.previous) return null;
  const diff = Math.round(m.revenue - m.previous.revenue);
  const prevStart = `${m.previous.end.slice(0, 7)}-01`;
  const day = m.previous.end === prevStart ? rangeWord(prevStart, prevStart).split(' to ')[1] : rangeWord(prevStart, m.previous.end);
  const than = m.current ? day : name(m.previous.end.slice(0, 7), { month: 'long' });
  if (diff === 0) return { text: `Same as ${than}`, up: true };
  return { text: `${INR(Math.abs(diff))} ${diff > 0 ? 'more' : 'less'} than ${than}`, up: diff > 0 };
}

export const leftWord = (stock: number, loose: boolean): string => `${loose ? fmtG(stock) : stock.toLocaleString('en-IN')} left`;

/** The month as a message, for a partner or an accountant. */
export function monthMessage(shop: string, m: MonthSummary, food: boolean): string {
  const cmp = monthCompareWord(m);
  const p = m.profit;
  return [
    `*${shop}*, ${monthWord(m.month)}${m.current ? ' so far' : ''}`,
    `Sales: ${INR(m.revenue)} (${countWord(m.orders, food)})`,
    cmp ? cmp.text : null,
    p && p.profit !== null ? `${p.profit < 0 ? 'Loss' : 'Profit'}: ${INR(Math.abs(p.profit))}${p.missing.length ? ` (on ${INR(p.onSales)} of sales with a buying price)` : ''}` : null,
    m.dues && (m.dues.given || m.dues.collected) ? `Given on credit: ${INR(m.dues.given)}. Came back: ${INR(m.dues.collected)}` : null,
    m.top[0] ? `Best seller: ${m.top[0].name}` : null,
  ].filter(Boolean).join('\n');
}
