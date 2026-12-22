import { api } from './api';
import { voiceService } from './voice';
import { RealtimeEvent, Order } from '@floq/types';

export type RealtimeListener = (event: RealtimeEvent) => void;

export class ResilientRealtimeClient {
  private processedEventIds: Set<string> = new Set();
  private isConnected: boolean = false;
  private reconnectTimer: any = null;
  private listeners: Set<RealtimeListener> = new Set();
  private xhr: XMLHttpRequest | null = null;
  private onReconnectedCallback?: () => void;
  private onOpenedCallback?: () => void;

  public subscribe(listener: RealtimeListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Runs every time the stream opens. The server ends it when the owner changes this person's role. */
  public setOpenedCallback(cb: () => void) {
    this.onOpenedCallback = cb;
  }

  public setReconnectedCallback(cb: () => void) {
    this.onReconnectedCallback = cb;
  }

  // React Native's fetch() buffers the whole response and never hands back a
  // stream, so an SSE stream over fetch never delivered a single event. XHR
  // gives the text as it arrives (onprogress), which is what SSE needs.
  public connect() {
    if (this.isConnected || this.xhr) return;
    this.disconnect();

    const token = api.getAuthToken();
    const storeId = api.getStoreId();
    const baseUrl = api.getBaseUrl();

    if (!token || !storeId) return;

    const xhr = new XMLHttpRequest();
    this.xhr = xhr;
    let seen = 0;
    let buffer = '';
    xhr.open('GET', `${baseUrl}/realtime?storeId=${encodeURIComponent(storeId)}`);
    xhr.setRequestHeader('Accept', 'text/event-stream');
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.setRequestHeader('Cache-Control', 'no-cache');
    xhr.onreadystatechange = () => {
      if (this.xhr !== xhr) return;
      if (xhr.readyState === 2 || xhr.readyState === 3) {
        if (xhr.status === 200 && !this.isConnected) {
          this.isConnected = true;
          this.openedAt = Date.now();
          this.onOpenedCallback?.();
          // Catch up on what the stream missed, at most twice a minute.
          if (this.onReconnectedCallback && Date.now() - this.lastReload > 30000) {
            this.lastReload = Date.now();
            this.onReconnectedCallback();
          }
        }
      } else if (xhr.readyState === 4) {
        this.xhr = null;
        // Refused: this login was removed. Any normal request finds out and logs out.
        if (xhr.status === 401 || xhr.status === 403) this.onReconnectedCallback?.();
        this.handleDisconnect();
      }
    };
    xhr.onprogress = () => {
      if (this.xhr !== xhr || xhr.status !== 200) return;
      const text = xhr.responseText || '';
      buffer += text.slice(seen);
      seen = text.length;
      // responseText keeps the whole day's stream: start a fresh one now and then.
      if (seen > 1_000_000) {
        this.disconnect();
        this.connect();
        return;
      }
      const parts = buffer.split('\n\n');
      buffer = parts.pop() || '';
      for (const chunk of parts) this.parseChunk(chunk);
    };
    xhr.onerror = () => {
      if (this.xhr !== xhr) return;
      this.xhr = null;
      this.handleDisconnect();
    };
    xhr.send();
  }

  private parseChunk(chunk: string) {
    const lines = chunk.split('\n');
    let dataStr = '';

    for (const line of lines) {
      if (line.startsWith('data: ')) {
        dataStr = line.substring(6).trim();
      }
    }

    if (!dataStr) return;

    try {
      const event: RealtimeEvent = JSON.parse(dataStr);
      if (!event.eventId || this.processedEventIds.has(event.eventId)) {
        // Deduplicate events
        return;
      }

      this.processedEventIds.add(event.eventId);
      // Keep processedEventIds set bounded
      if (this.processedEventIds.size > 500) {
        const first = this.processedEventIds.values().next().value;
        if (first) this.processedEventIds.delete(first);
      }

      // A customer who chose "pay at counter" is walking up now: call out the
      // token. UPI orders are called out once paid (App.tsx), so an order that
      // is never paid stays quiet. The counter's own sales are never spoken.
      if (event.type === 'ORDER_CREATED' && event.order) {
        const order: Order = event.order;
        this.announceQrArrival(event.order);
      }

      // Notify UI listeners
      for (const listener of this.listeners) {
        try { listener(event); } catch {}
      }
    } catch {}
  }

  private announced: Set<string> = new Set();
  /** Speak a new pay-at-counter QR order once, whether the stream or the backup poll saw it first. */
  public announceQrArrival(order: Order) {
    if (order.source !== 'CUSTOMER_QR' || order.qrPayMode !== 'COUNTER' || order.status !== 'NEW') return;
    if (this.announced.has(order.id)) return;
    this.announced.add(order.id);
    if (this.announced.size > 200) {
      const first = this.announced.values().next().value;
      if (first) this.announced.delete(first);
    }
    voiceService.announceNewOrder(order);
  }

  // A stream that keeps dropping must not hammer the server: each reconnect
  // also reloads the app's data. Wait 3 s, then 6, 12 ... up to 2 min, and
  // only go back to 3 s once a stream has stayed up for a minute.
  private attempts = 0;
  private openedAt = 0;
  private lastReload = 0;
  private handleDisconnect() {
    this.isConnected = false;
    if (this.openedAt && Date.now() - this.openedAt > 60000) this.attempts = 0;
    this.openedAt = 0;
    const delay = Math.min(120000, 3000 * 2 ** this.attempts) * (0.8 + Math.random() * 0.4);
    this.attempts = Math.min(this.attempts + 1, 10);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      this.connect();
    }, delay);
  }

  public disconnect() {
    this.isConnected = false;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const xhr = this.xhr;
    this.xhr = null;
    if (xhr) {
      try { xhr.abort(); } catch {}
    }
  }

  public isStreamConnected(): boolean {
    return this.isConnected;
  }
}

export const realtimeClient = new ResilientRealtimeClient();
