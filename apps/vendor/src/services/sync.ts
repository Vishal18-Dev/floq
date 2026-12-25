import { NativeStorageService } from './storage';
import { api } from './api';
import { networkService } from './network';
import { Order, SyncRecord, SyncResult } from '@floq/types';
import { isShopBill, lessPendingStock, pendingToday, plusPendingDues } from './offlineBills';

const SYNC_BATCH = 50;
const RETRY_MS = 30000;

type SyncListener = (status: {
  isOnline: boolean;
  pendingCount: number;
  isSyncing: boolean;
  /** Connected, and the last try got an answer. */
  canReach: boolean;
  /** Today's sales still on this phone, in rupees. */
  pendingToday: number;
  /** Why the server refused a waiting sale, if it did. */
  problem: string | null;
}) => void;

class NativeSyncEngine {
  private isOnlineState: boolean = true;
  private isSimulatedOffline: boolean = false;
  private isSyncing: boolean = false;
  private running: Promise<void> | null = null;
  private problem: string | null = null;
  // The phone says it is connected but the last try never got an answer.
  private unreachable: boolean = false;
  private syncedCallback?: () => Promise<unknown>;
  private listeners: Set<SyncListener> = new Set();

  constructor() {
    // Listen to real network changes from networkService
    networkService.init();
    networkService.subscribe((connected) => {
      this.setOnlineStatus(connected);
    });
    // Weak signal often never flips the phone to "offline", so no network
    // change ever fires. Retry queued sales on a timer while any are waiting.
    setInterval(() => {
      NativeStorageService.getPendingFor(api.getStoreId())
        .then((items) => { if (items.length) this.triggerSync(); })
        .catch(() => {});
    }, RETRY_MS);
  }

  public subscribe(listener: SyncListener): () => void {
    this.listeners.add(listener);
    this.notify();
    return () => this.listeners.delete(listener);
  }

  private async notify() {
    const effectiveOnline = this.isOnline();
    const pendingItems = await NativeStorageService.getPendingFor(api.getStoreId());
    for (const listener of this.listeners) {
      try {
        listener({
          isOnline: effectiveOnline,
          pendingCount: pendingItems.length,
          isSyncing: this.isSyncing,
          canReach: this.canReach(),
          pendingToday: pendingToday(pendingItems),
          problem: this.problem,
        });
      } catch {}
    }
  }

  public isOnline(): boolean {
    return this.isOnlineState && !this.isSimulatedOffline;
  }

  /** Worth trying the server for this sale? After a try that got no answer, bills
   *  go straight to the queue until a sync gets through, so a dead wifi doesn't
   *  cost every customer in the line a wait. */
  public canReach(): boolean {
    return this.isOnline() && !this.unreachable;
  }

  public noteUnreachable() {
    this.unreachable = true;
  }

  /** Runs after waiting sales reach the server, before the waiting count drops. */
  public setSyncedCallback(cb: () => Promise<unknown>) {
    this.syncedCallback = cb;
  }

  /** Send what is waiting now, and say what is still on the phone afterwards. */
  public async flush(): Promise<Order[]> {
    const waiting = async () => (await NativeStorageService.getPendingFor(api.getStoreId())).map((i) => i.order);
    if (!(await waiting()).length) return [];
    await this.running; // that run may have started before the newest sale
    await this.triggerSync();
    return waiting();
  }

  public setSimulatedOffline(offline: boolean) {
    this.isSimulatedOffline = offline;
    this.notify();
    if (!offline && this.isOnlineState) {
      this.triggerSync();
    }
  }

  public setOnlineStatus(online: boolean) {
    this.isOnlineState = online;
    if (online) this.unreachable = false; // a new connection deserves a fresh try
    this.notify();
    if (online && !this.isSimulatedOffline) {
      this.triggerSync();
    }
  }

  public async queueOfflineOrder(order: Order, payment?: any): Promise<void> {
    const clientOrderId = order.clientOrderId || order.id;
    const enrichedOrder: Order = {
      ...order,
      clientOrderId,
    };

    await NativeStorageService.enqueuePendingOrder(enrichedOrder, payment);
    await this.notify();

    if (this.isOnline()) {
      this.triggerSync();
    }
  }

  public triggerSync(): Promise<void> {
    if (this.running) return this.running;
    if (!this.isOnline() || !api.getAuthToken()) return Promise.resolve();
    this.running = this.run().finally(() => { this.running = null; });
    return this.running;
  }

  /** One batch. If the server can't read it, go one by one, so a single bad
   *  record can't hold back every other sale on the phone. */
  private async send(storeId: string, records: SyncRecord[]): Promise<Pick<SyncResult, 'syncedOrderIds' | 'failedOrderIds'>> {
    try {
      const res = await api.syncOfflineRecords({ storeId, records }, records.some((r) => isShopBill(r.order)));
      this.unreachable = false;
      return res;
    } catch (e: any) {
      if (e?.status !== 400) throw e;
      if (records.length === 1) return { syncedOrderIds: [], failedOrderIds: [{ id: records[0].id, reason: e.message }] };
      const all: Pick<SyncResult, 'syncedOrderIds' | 'failedOrderIds'> = { syncedOrderIds: [], failedOrderIds: [] };
      for (const r of records) {
        const one = await this.send(storeId, [r]);
        all.syncedOrderIds.push(...one.syncedOrderIds);
        all.failedOrderIds.push(...one.failedOrderIds);
      }
      return all;
    }
  }

  private async run(): Promise<void> {
    let sent = 0;
    try {
      this.isSyncing = true;
      this.notify();

      const pendingItems = await NativeStorageService.getPendingFor(api.getStoreId());
      if (pendingItems.length === 0) {
        this.problem = null;
        return;
      }

      let problem: string | null = null;
      const storeId = api.getStoreId();
      // Send in batches: a phone that was offline through a rush can hold
      // hundreds of sales, and one huge request is slow and easy to lose.
      for (let i = 0; i < pendingItems.length; i += SYNC_BATCH) {
        if (!this.isOnline()) break;
        const records = pendingItems.slice(i, i + SYNC_BATCH).map((item) => ({
          id: item.id,
          clientOrderId: item.order?.clientOrderId || item.id,
          storeId: item.storeId,
          order: item.order,
          payment: item.payment,
          clientTimestamp: item.clientTimestamp,
        }));

        const result = await this.send(storeId, records);
        problem = problem || result.failedOrderIds?.[0]?.reason || null;

        if (result.syncedOrderIds && result.syncedOrderIds.length > 0) {
          // The server has them now: move them from "waiting" into the stored
          // shelf and credit book, so both stay right if the reload below fails.
          const landed = pendingItems.filter((p) => result.syncedOrderIds.includes(p.id) && isShopBill(p.order));
          if (landed.length) {
            await NativeStorageService.updateProducts((p) => lessPendingStock(p, landed));
            await NativeStorageService.updateCustomers((c) => plusPendingDues(c, landed));
          }
          await NativeStorageService.removeSyncedOrders(result.syncedOrderIds);
          sent += result.syncedOrderIds.length;
        }
      }
      this.problem = problem;
    } catch (e: any) {
      // Sync failed, will retry later on network restoration
      if (!e?.network && !(e?.status >= 502)) this.unreachable = false; // it did answer
    } finally {
      if (sent) await this.syncedCallback?.().catch(() => {});
      this.isSyncing = false;
      this.notify();
    }
  }
}

export const syncEngine = new NativeSyncEngine();

const STILL_HERE = 'Bills on this phone have not reached floq yet. Try again when the internet is back.';

/** Before sending someone their bill: the server has to have it (and have numbered it). */
export async function billReachedServer(orderId: string): Promise<void> {
  if ((await syncEngine.flush()).some((o) => o.id === orderId)) {
    throw new Error('This bill is saved on your phone and has not reached floq yet. When the internet is back, send it from Bills.');
  }
}

/** Before taking money on an account: its waiting credit bills must be in the balance first. */
export async function duesReachedServer(customerId: string): Promise<void> {
  if ((await syncEngine.flush()).some((o) => o.creditCustomerId === customerId)) throw new Error(STILL_HERE);
}

/** Before a shelf count: waiting sales would come off the counted number again. */
export async function salesReachedServer(): Promise<void> {
  if ((await syncEngine.flush()).length) throw new Error(STILL_HERE);
}
