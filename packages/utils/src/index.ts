import { OrderItem } from '@floq/types';

export * from './gst';

/**
 * Format an amount in Indian Rupees (₹)
 */
export function formatINR(amount: number): string {
  if (isNaN(amount)) return '₹0';
  const hasDecimals = amount % 1 !== 0;
  return `₹${amount.toLocaleString('en-IN', {
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: 2,
  })}`;
}

/**
 * Format ticket numbers (e.g. 143 -> "#143")
 */
export function formatTicketNumber(seq: number, prefix: string = '#'): string {
  const padded = seq.toString().padStart(3, '0');
  return `${prefix}${padded}`;
}

/**
 * Calculate elapsed minutes from a timestamp
 */
export function getElapsedMinutes(isoString: string): number {
  if (!isoString) return 0;
  const start = new Date(isoString).getTime();
  const now = Date.now();
  const diffMs = Math.max(0, now - start);
  return Math.floor(diffMs / (1000 * 60));
}

/**
 * Format elapsed time for display (e.g. "2m", "45s", "12m")
 */
export function formatElapsedTime(isoString: string): string {
  if (!isoString) return '0m';
  const start = new Date(isoString).getTime();
  const now = Date.now();
  const diffSeconds = Math.max(0, Math.floor((now - start) / 1000));
  if (diffSeconds < 60) {
    return `${diffSeconds}s`;
  }
  const minutes = Math.floor(diffSeconds / 60);
  return `${minutes}m`;
}

/**
 * Check if an order has exceeded the store's typical preparation threshold
 */
export function isOrderDelayed(
  createdAt: string,
  preparingAt?: string | null,
  typicalMinutes: number = 6
): boolean {
  const baseTime = preparingAt || createdAt;
  const elapsed = getElapsedMinutes(baseTime);
  return elapsed >= typicalMinutes;
}

/**
 * Generate a spoken summary string of items in an order
 * e.g. "Two Special Masala Chai and one Indori Poha"
 */
export function generateItemsSpokenSummary(items: OrderItem[]): string {
  if (!items || items.length === 0) return 'No items';
  const numberWords: Record<number, string> = {
    1: 'one',
    2: 'two',
    3: 'three',
    4: 'four',
    5: 'five',
    6: 'six',
    7: 'seven',
    8: 'eight',
    9: 'nine',
    10: 'ten',
  };

  const parts = items.map((item) => {
    const qtyWord = numberWords[item.quantity] || `${item.quantity}`;
    return `${qtyWord} ${item.productNameSnapshot}`;
  });

  if (parts.length === 1) return parts[0];
  if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
  return `${parts.slice(0, -1).join(', ')}, and ${parts[parts.length - 1]}`;
}

/**
 * Synthesize chimes & tones using the Web Audio API without external mp3 files
 */
export class WebAudioSynthesizer {
  private static ctx: AudioContext | null = null;

  private static getContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!WebAudioSynthesizer.ctx) {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (AudioCtx) {
        WebAudioSynthesizer.ctx = new AudioCtx();
      }
    }
    if (WebAudioSynthesizer.ctx && WebAudioSynthesizer.ctx.state === 'suspended') {
      WebAudioSynthesizer.ctx.resume().catch(() => {});
    }
    return WebAudioSynthesizer.ctx;
  }

  /**
   * Pleasant double-chime for incoming customer QR orders
   */
  public static playNewOrderChime(): void {
    const ctx = WebAudioSynthesizer.getContext();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      // Tone 1
      const osc1 = ctx.createOscillator();
      const gain1 = ctx.createGain();
      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(587.33, now); // D5
      gain1.gain.setValueAtTime(0.3, now);
      gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
      osc1.connect(gain1);
      gain1.connect(ctx.destination);
      osc1.start(now);
      osc1.stop(now + 0.3);

      // Tone 2
      const osc2 = ctx.createOscillator();
      const gain2 = ctx.createGain();
      osc2.type = 'sine';
      osc2.frequency.setValueAtTime(880, now + 0.15); // A5
      gain2.gain.setValueAtTime(0.35, now + 0.15);
      gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.5);
      osc2.connect(gain2);
      gain2.connect(ctx.destination);
      osc2.start(now + 0.15);
      osc2.stop(now + 0.5);
    } catch {
      // Audio context might be restricted before user gesture
    }
  }

  /**
   * Crisp bell for ready orders
   */
  public static playReadyChime(): void {
    const ctx = WebAudioSynthesizer.getContext();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(1046.5, now); // C6
      gain.gain.setValueAtTime(0.4, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.6);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.6);
    } catch {
      // Ignore
    }
  }

  /**
   * Cash register / payment success chirp
   */
  public static playPaymentSuccessChirp(): void {
    const ctx = WebAudioSynthesizer.getContext();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(523.25, now); // C5
      osc.frequency.exponentialRampToValueAtTime(1046.5, now + 0.15); // C6
      gain.gain.setValueAtTime(0.25, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.25);
    } catch {
      // Ignore
    }
  }
}

// Business day = the shop's day in India (UTC+5:30, no DST), running from 4 am
// to 4 am: a sale at 12:15 at night still belongs to the evening before.
// ponytail: fixed IST offset; every store is Asia/Kolkata. Read stores.timezone if we ever leave India.
const IST_OFFSET_MS = 330 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Hour (IST) at which one business day ends and the next begins. */
export const DAY_START_HOUR = 4;
const DAY_START_MS = DAY_START_HOUR * 60 * 60 * 1000;

/** YYYY-MM-DD of the business day containing `d`. */
export function businessDate(d: Date = new Date()): string {
  return new Date(d.getTime() + IST_OFFSET_MS - DAY_START_MS).toISOString().slice(0, 10);
}

/** `date` (YYYY-MM-DD) moved by `days`. */
export function shiftDate(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** UTC ISO bounds [start, end] of a business day (4 am to 4 am IST), for created_at comparisons. */
export function businessDayRange(date: string): { start: string; end: string } {
  const start = Date.parse(`${date}T00:00:00.000Z`) - IST_OFFSET_MS + DAY_START_MS;
  return { start: new Date(start).toISOString(), end: new Date(start + DAY_MS - 1).toISOString() };
}

/** IST hour (0-23) of an ISO timestamp. */
export function businessHour(iso: string): number {
  return new Date(Date.parse(iso) + IST_OFFSET_MS).getUTCHours();
}

/**
 * Read a UPI app's notification on the shop owner's phone and say whether it
 * reports money RECEIVED, and how much. Returns null for anything else
 * (money sent, requests, failed, refunds, offers, reminders). Wording differs
 * between PhonePe Business, Paytm for Business, BharatPe, GPay and banks, so
 * this is deliberately loose about the phrase and strict about direction.
 *
 *   "Received ₹55.02 from PRIYA S"            -> 55.02
 *   "₹70 received in your account"            -> 70
 *   "Payment of Rs. 1,250.00 received"        -> 1250
 *   "PRIYA paid you ₹55.02"                   -> 55.02
 *   "You paid ₹55 to Raju" / "₹55 debited"    -> null
 */
export function parseUpiAlert(title: string, text: string): { amount: number; note?: string } | null {
  const all = `${title || ''} · ${text || ''}`.replace(/\s+/g, ' ');
  const low = all.toLowerCase();
  const incoming = /(receiv|credited|paid you|has paid|sent you|got ₹|got rs|collected|payment success|money added)/.test(low);
  const outgoing = /(debited|you paid|paid to|sent to|you sent|request|failed|declined|pending|refund|cashback|reward|offer|reminder|due |bill |emi|autopay|mandate|recharge|withdraw|reversed)/.test(low);
  if (!incoming || outgoing) return null;
  const m = /(?:₹|\brs\.?|\binr)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i.exec(all);
  if (!m) return null;
  const amount = Number(m[1].replace(/,/g, ''));
  if (!isFinite(amount) || amount <= 0 || amount > 1000000) return null;
  const note = /FLOQ-?\s*[A-Za-z0-9]+/i.exec(all)?.[0];
  return note ? { amount, note } : { amount };
}
