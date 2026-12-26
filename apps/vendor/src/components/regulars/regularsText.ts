import { Regular } from '@floq/types';

/** Words for the Regulars screens and the WhatsApp message. */

export const who = (c: Pick<Regular, 'name' | 'phone'>): string => c.name || prettyPhone(c.phone) || 'Customer';

/** 9811122233 -> "98111 22233" */
export const prettyPhone = (p?: string): string => (p ? `${p.slice(0, 5)} ${p.slice(5)}` : '');

export const visitsWord = (n: number): string => (n === 1 ? '1 visit' : `${n} visits`);

export const lastWord = (days?: number): string =>
  days === undefined ? '' : days <= 0 ? 'here today' : days === 1 ? 'here yesterday' : `last here ${days} days ago`;

export const usualWord = (usual: string[]): string => (usual.length ? `Usually ${usual.join(' and ')}` : '');

/** Days since an ISO time, as "today" / "yesterday" / "5 days ago". */
export function agoWord(iso: string, now = Date.now()): string {
  const d = Math.floor((now - Date.parse(iso)) / 86400000);
  return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`;
}

export type MessageLanguage = 'en' | 'hinglish';

/** The win-back message, or a plain offer for somebody who still comes. */
export function messageText(c: Regular, shop: string, offer: string, language: MessageLanguage): string {
  const gift = offer.trim();
  const name = c.name ? ` ${c.name}` : '';
  if (language === 'hinglish') {
    const open = c.quiet ? `Namaste${name}, ${shop} mein aapko kaafi din se nahi dekha.` : `Namaste${name}, ${shop} aane ke liye shukriya.`;
    const give = gift ? ` Agli baar yeh message dikhaiye aur paaiye ${gift}.` : ' Jaldi milte hain!';
    return `${open}${give}\n\nMessage nahi chahiye? STOP likh dijiye.`;
  }
  const open = c.quiet ? `Hi${name}, we have missed you at ${shop}.` : `Hi${name}, thank you for coming to ${shop}.`;
  const give = gift ? ` Show this message on your next visit and get ${gift}.` : ' Hope to see you again soon!';
  return `${open}${give}\n\nDon't want these messages? Reply STOP.`;
}
