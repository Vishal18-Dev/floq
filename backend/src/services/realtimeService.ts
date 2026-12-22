import { Response } from 'express';
import crypto from 'crypto';
import { RealtimeEvent, RealtimeEventType } from '@floq/types';

export class RealtimeService {
  private clients: Map<string, Set<Response>> = new Map();
  // In-process listeners (customer order pages): they get told that something
  // in the store changed, never the event itself, which carries other
  // customers' orders.
  private listeners: Map<string, Set<(type: RealtimeEventType) => void>> = new Map();

  public listen(storeId: string, fn: (type: RealtimeEventType) => void): () => void {
    if (!this.listeners.has(storeId)) this.listeners.set(storeId, new Set());
    const set = this.listeners.get(storeId)!;
    set.add(fn);
    return () => {
      set.delete(fn);
      if (set.size === 0) this.listeners.delete(storeId);
    };
  }

  // Server-side listeners for every store (the kitchen autopilot).
  private globalListeners: Set<(storeId: string, type: RealtimeEventType) => void> = new Set();

  public listenAll(fn: (storeId: string, type: RealtimeEventType) => void): () => void {
    this.globalListeners.add(fn);
    return () => this.globalListeners.delete(fn);
  }

  // Open streams per login, so a removed person's stream ends at once.
  private userStreams: Map<string, Set<Response>> = new Map();

  /** End a login's open streams. The app reconnects, and the server checks it again. */
  public disconnectUser(userId: string): void {
    for (const res of [...(this.userStreams.get(userId) || [])]) {
      try { res.end(); } catch { /* already closed */ }
    }
  }

  public subscribe(storeId: string, res: Response, userId: string): void {
    if (!this.userStreams.has(userId)) this.userStreams.set(userId, new Set());
    const mine = this.userStreams.get(userId)!;
    mine.add(res);

    if (!this.clients.has(storeId)) {
      this.clients.set(storeId, new Set());
    }
    const storeClients = this.clients.get(storeId)!;
    storeClients.add(res);

    const eventId = crypto.randomUUID();
    const handshakeEvent: RealtimeEvent = {
      eventId,
      type: 'CONNECTED',
      storeId,
      timestamp: new Date().toISOString(),
    };

    res.write(`id: ${eventId}\ndata: ${JSON.stringify(handshakeEvent)}\n\n`);

    // A comment line every 25 s keeps proxies (Render's included) from closing a quiet stream.
    const ping = setInterval(() => {
      try { res.write(': ping\n\n'); } catch { /* closed */ }
    }, 25000);

    res.on('close', () => {
      clearInterval(ping);
      storeClients.delete(res);
      mine.delete(res);
      if (mine.size === 0 && this.userStreams.get(userId) === mine) this.userStreams.delete(userId);
      if (storeClients.size === 0) {
        this.clients.delete(storeId);
      }
    });
  }

  public emit(storeId: string, event: Partial<RealtimeEvent> & { type: RealtimeEventType }): void {
    for (const fn of this.globalListeners) {
      try {
        fn(storeId, event.type);
      } catch {
        // never break the stream
      }
    }
    const fns = this.listeners.get(storeId);
    if (fns) {
      for (const fn of fns) {
        try {
          fn(event.type);
        } catch {
          // a broken page must never break the owner's stream
        }
      }
    }

    const storeClients = this.clients.get(storeId);
    if (!storeClients || storeClients.size === 0) return;

    const eventId = event.eventId || crypto.randomUUID();
    const payload: RealtimeEvent = {
      ...event,
      eventId,
      storeId,
      timestamp: new Date().toISOString(),
    };

    const sseMessage = `id: ${eventId}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of storeClients) {
      try {
        client.write(sseMessage);
      } catch {
        storeClients.delete(client);
      }
    }
  }
}

export const realtimeService = new RealtimeService();
