import { DailySalesSummary, DayStatus } from '@floq/types';
import { INR } from '../../services/retail';

/** Words for the Day screen and the WhatsApp summary. */

const IST = { timeZone: 'Asia/Kolkata' } as const;

/** 2026-12-22T16:10:00Z -> "9:40 pm" */
export const clock = (iso: string): string =>
  new Date(iso).toLocaleTimeString('en-IN', { ...IST, hour: 'numeric', minute: '2-digit', hour12: true });

/** 2026-12-22 -> "Tue, 22 Dec" */
export const dayWord = (date: string): string =>
  new Date(`${date}T12:00:00+05:30`).toLocaleDateString('en-IN', { ...IST, weekday: 'short', day: 'numeric', month: 'short' });

/** Under a rupee either way is a match: the box holds whole rupees. */
export function cashWord(diff: number): { text: string; tone: 'ok' | 'short' | 'extra' } {
  if (Math.abs(diff) < 1) return { text: 'Cash matches', tone: 'ok' };
  return diff < 0 ? { text: `${INR(-diff)} short`, tone: 'short' } : { text: `${INR(diff)} extra`, tone: 'extra' };
}

export function weekCompare(revenue: number, last: { businessDate: string; revenue: number }): string {
  const day = new Date(`${last.businessDate}T12:00:00+05:30`).toLocaleDateString('en-IN', { ...IST, weekday: 'long' });
  const diff = Math.round(revenue - last.revenue);
  if (diff === 0) return `Same as last ${day}`;
  return `${INR(Math.abs(diff))} ${diff > 0 ? 'more' : 'less'} than last ${day}`;
}

export function summaryText(shop: string, status: DayStatus, summary: DailySalesSummary | null, restock: string[]): string {
  const c = status.closure;
  const lines = [`*${shop}* · ${dayWord(status.businessDate)}`, `Sales: ${INR(summary?.revenue || 0)} (${summary?.orders || 0} ${summary?.orders === 1 ? 'bill' : 'bills'})`];
  lines.push(`Cash ${INR(summary?.cashRevenue || 0)} · UPI ${INR(summary?.upiRevenue || 0)}${summary?.creditRevenue ? ` · On credit ${INR(summary.creditRevenue)}` : ''}`);
  if (summary && status.lastWeek) lines.push(weekCompare(summary.revenue, status.lastWeek));
  if (status.cash.takenOut > 0) lines.push(`Taken out: ${INR(status.cash.takenOut)}`);
  if (c?.countedCash !== undefined && c.expectedCash !== undefined) lines.push(`Cash in the box: ${INR(c.countedCash)} (${cashWord(c.countedCash - c.expectedCash).text.replace('Cash matches', 'matches')})`);
  if (summary?.topProducts?.[0]) lines.push(`Best seller: ${summary.topProducts[0].name}`);
  if (restock.length) lines.push(`Restock: ${restock.slice(0, 5).join(', ')}`);
  return lines.join('\n');
}
