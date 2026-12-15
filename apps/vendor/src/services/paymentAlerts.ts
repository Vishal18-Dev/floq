import { AppState, Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import { parseUpiAlert } from '@floq/utils';
import { api } from './api';
import { networkService } from './network';

/**
 * Auto-confirm QR payments from the owner's UPI "money received" alerts.
 *
 * The native listener (modules/floq-payment-alerts) keeps every alert from the
 * owner's UPI apps that mentions an amount in a queue on the phone. This side
 * reads that queue, keeps only real incoming payments, and sends each to the
 * server, which matches it to one waiting QR order (amount unique to the
 * paisa). Alerts stay queued until the server has answered, so a payment that
 * lands while the shop's internet is down is confirmed as soon as it is back,
 * even if the order expired meanwhile (the server revives it).
 */

export interface RawAlert {
  id: string;
  packageName: string;
  title: string;
  text: string;
  postedAt: number;
}

interface NativeAlerts {
  isEnabled(): boolean;
  openAccessSettings(): boolean;
  isIgnoringBatteryOptimizations(): boolean;
  openBatterySettings(): boolean;
  pending(): RawAlert[];
  ack(ids: string[]): void;
  addListener(event: 'onAlert', fn: (a: RawAlert) => void): { remove(): void };
}

// Null in Expo Go and on APKs built before this module (versionCode < 10).
const native: NativeAlerts | null = Platform.OS === 'android' ? requireOptionalNativeModule<NativeAlerts>('FloqPaymentAlerts') : null;

export type SeenAlert = { amount: number; app: string; at: number; matched?: boolean; ticket?: string };
type Listener = (a: SeenAlert) => void;

const APP_NAMES: Record<string, string> = {
  'com.phonepe.app.business': 'PhonePe Business',
  'com.phonepe.app': 'PhonePe',
  'com.paytm.business': 'Paytm for Business',
  'net.one97.paytm': 'Paytm',
  'com.bharatpe.app': 'BharatPe',
  'com.google.android.apps.nbu.paisa.merchant': 'Google Pay for Business',
  'com.google.android.apps.nbu.paisa.user': 'Google Pay',
  'in.org.npci.upiapp': 'BHIM',
};
export const appName = (pkg: string) => APP_NAMES[pkg] || pkg;

class PaymentAlertService {
  private started = false;
  private flushing = false;
  private listeners = new Set<Listener>();
  private last: SeenAlert | null = null;

  get available() {
    return !!native;
  }
  isEnabled() {
    try { return !!native?.isEnabled(); } catch { return false; }
  }
  openAccessSettings() {
    try { return !!native?.openAccessSettings(); } catch { return false; }
  }
  batteryOk() {
    try { return !!native?.isIgnoringBatteryOptimizations(); } catch { return false; }
  }
  openBatterySettings() {
    try { return !!native?.openBatterySettings(); } catch { return false; }
  }
  lastSeen() {
    return this.last;
  }
  /** Waiting to reach the server (e.g. the shop is offline). */
  queued(): number {
    try { return (native?.pending() || []).filter((a) => parseUpiAlert(a.title, a.text)).length; } catch { return 0; }
  }

  onSeen(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Call once after login. Safe to call again. */
  start() {
    if (!native || this.started) return;
    this.started = true;
    native.addListener('onAlert', (a) => {
      const p = parseUpiAlert(a.title, a.text);
      if (p) this.emit({ amount: p.amount, app: appName(a.packageName), at: a.postedAt });
      this.flush();
    });
    AppState.addEventListener('change', (s) => { if (s === 'active') this.flush(); });
    networkService.subscribe((online) => { if (online) this.flush(); });
    setInterval(() => this.flush(), 30000);
    this.flush();
  }

  private emit(a: SeenAlert) {
    this.last = a;
    this.listeners.forEach((fn) => { try { fn(a); } catch {} });
  }

  /** Send every queued alert; keep the ones the server could not take. */
  async flush(): Promise<void> {
    if (!native || this.flushing || !api.getAuthToken()) return;
    this.flushing = true;
    try {
      const all = native.pending() || [];
      const done: string[] = [];
      for (const a of all) {
        const p = parseUpiAlert(a.title, a.text);
        if (!p) { done.push(a.id); continue; } // not money in: drop it, never sent
        try {
          const res = await api.reportUpiAlert({
            amount: p.amount,
            note: p.note,
            reference: a.id.slice(0, 80),
            receivedAt: new Date(a.postedAt).toISOString(),
          });
          done.push(a.id);
          if (res.matched) this.emit({ amount: p.amount, app: appName(a.packageName), at: a.postedAt, matched: true, ticket: res.order?.ticketNumber });
        } catch (e: any) {
          // Offline or server down: keep it and the rest for the next try.
          if (!e?.status || e.status >= 500 || e.status === 401 || e.status === 429) break;
          done.push(a.id); // a 4xx we can't fix by retrying
        }
      }
      if (done.length) native.ack(done);
    } finally {
      this.flushing = false;
    }
  }
}

export const paymentAlerts = new PaymentAlertService();
