import React, { useState, useEffect, useCallback } from 'react';
import { View, Text, SafeAreaView, StatusBar, StyleSheet, Platform, ActivityIndicator, TouchableOpacity, Image, AppState, BackHandler } from 'react-native';
import { Order, OrderStatus, PaymentMethod } from '@floq/types';

import { Header } from './components/layout/Header';
import { BottomNav, TabType } from './components/layout/BottomNav';
import { SellScreen, ChargeLine } from './components/sell/SellScreen';
import { RetailSellScreen } from './components/retail/RetailSellScreen';
import { DuesScreen } from './components/retail/DuesScreen';
import { StockScreen } from './components/retail/StockScreen';
import { DayScreenRetail } from './components/retail/DayScreenRetail';
import { LiveQueueScreen, isWaitingQr } from './components/queue/LiveQueueScreen';
import { DayScreen } from './components/day/DayScreen';
import { DayTab } from './components/day/DayTab';
import { SettingsScreen } from './components/settings/SettingsScreen';
import { ProfileScreen } from './components/settings/ProfileScreen';
import { SubscribeScreen, SubscriptionInactive } from './components/subscription/SubscribeScreen';
import { IS_PLAY_BUILD } from './services/storeBuild';
import { ItemsManager } from './components/business/ItemsManager';
import { OnboardingFlow } from './components/auth/OnboardingFlow';
import { LockScreen } from './components/auth/LockScreen';
import { SetUnlockPinScreen } from './components/auth/SetUnlockPinScreen';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { BillsScreen, BillSetupScreen, BillLayoutScreen } from './components/bills/BillsScreens';
import { GstScreen } from './components/bills/GstScreens';

import * as Updates from 'expo-updates';
import { useBasicOnly } from './components/subscription/StandardOnly';
import { api, SubscriptionStatus } from './services/api';
import { useT } from './i18n';
import { syncEngine } from './services/sync';
import { NativeStorageService } from './services/storage';
import { voiceService } from './services/voice';
import { realtimeClient } from './services/realtimeClient';
import { paymentAlerts } from './services/paymentAlerts';

import { useAppFonts } from './theme/fonts';
import { palette, fonts } from './theme';
import { useAuthStore } from './store/useAuthStore';
import { canManage } from './services/team';
import { PeopleScreen } from './components/settings/PeopleScreen';
import { useStoreStore } from './store/useStoreStore';
import { useOrdersStore } from './store/useOrdersStore';
import { useCatalogStore } from './store/useCatalogStore';
import { useCustomersStore } from './store/useCustomersStore';
import { RetailCharge, cartLines, gstOnTop, isOverdue } from './services/retail';
import { makeQueuedBill, waitingText } from './services/offlineBills';
import { BackScope } from './hooks/useBack';
import { useKeyboardPad } from './hooks/useKeyboardPad';

const PLAY_402_MESSAGE = 'Subscription ended. New sales are paused.';
import { formatINR } from '@floq/utils';

export default function App() {
  const fontsReady = useAppFonts();
  const { isAuthenticated, isLocked, needsPinSetup, isLoading: authLoading, restoreSession, logout } = useAuthStore();
  const manager = useAuthStore((s) => canManage(s.session?.role));
  const refreshMe = useAuthStore((s) => s.refreshMe);
  const store = useStoreStore((s) => s.store);
  const settings = useStoreStore((s) => s.settings);
  const subscription = useStoreStore((s) => s.subscription);
  const loadStore = useStoreStore((s) => s.loadStore);
  const loadSubscription = useStoreStore((s) => s.loadSubscription);
  const orders = useOrdersStore((s) => s.orders);
  const loadOrders = useOrdersStore((s) => s.loadOrders);
  const upsertOrder = useOrdersStore((s) => s.upsertOrder);
  const { products, categories, dailySummary, loadCatalog, loadAnalytics, loadDayStatus, toggleAvailability, applyStockReduction } =
    useCatalogStore();
  const customers = useCustomersStore((s) => s.customers);
  const loadCustomers = useCustomersStore((s) => s.loadCustomers);
  const applyCharge = useCustomersStore((s) => s.applyCharge);

  // Sales totals and dues are for the owner and managers; the server refuses staff.
  const loadFigures = useCallback(async () => {
    if (canManage(useAuthStore.getState().session?.role)) await Promise.all([loadAnalytics(), loadDayStatus(), loadCustomers()]);
  }, [loadAnalytics, loadDayStatus, loadCustomers]);
  const refreshAnalytics = useCallback(() => {
    if (canManage(useAuthStore.getState().session?.role)) loadAnalytics();
  }, [loadAnalytics]);

  const [activeTab, setActiveTab] = useState<TabType>('SELL');
  const [dataLoading, setDataLoading] = useState(true);
  const [showSplash, setShowSplash] = useState(true);
  const [isOnline, setIsOnline] = useState(true);
  const [pendingSync, setPendingSync] = useState(0);
  const [unsentToday, setUnsentToday] = useState(0);
  const [reachable, setReachable] = useState(true);
  const [syncProblem, setSyncProblem] = useState<string | null>(null);
  const [itemsOpen, setItemsOpen] = useState(false);
  const plansOpen = useStoreStore((s) => s.plans);
  const { openPlans, closePlans } = useStoreStore.getState();
  const showSubscribe = !!plansOpen;
  const basicOnly = useBasicOnly();
  // A locked feature can open the plans from a screen that lies on top of them.
  useEffect(() => {
    if (plansOpen) { setBillsView(null); setProfileOpen(false); setPeopleOpen(false); }
  }, [plansOpen]);
  const [paymentPending, setPaymentPending] = useState(false);
  // Bills screens open over the current tab; an estimate can be turned into a bill on Sell.
  const [billsView, setBillsView] = useState<null | 'bills' | 'setup' | 'layout' | 'gst'>(null);
  const [layoutFrom, setLayoutFrom] = useState<null | 'setup'>(null); // where Bill layout goes back to
  const [profileOpen, setProfileOpen] = useState(false);
  const [peopleOpen, setPeopleOpen] = useState(false);
  const [estimateToBill, setEstimateToBill] = useState<{ id: string; cart: Record<string, number> } | null>(null);

  const keyboard = useKeyboardPad();

  // Android's back button steps back through floq (sheets and screens inside a
  // tab answer first, see useBack) and only leaves the app from the counter.
  const goBack = React.useRef<() => boolean>(() => false);
  goBack.current = () => {
    if (!isAuthenticated || isLocked || needsPinSetup) return false;
    if (profileOpen) setProfileOpen(false);
    else if (peopleOpen) setPeopleOpen(false);
    else if (billsView === 'layout') setBillsView(layoutFrom);
    else if (billsView) setBillsView(null);
    else if (showSubscribe) closePlans();
    else if (activeTab !== 'SELL') setActiveTab('SELL');
    else return false;
    return true;
  };
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => goBack.current());
    return () => sub.remove();
  }, []);

  const mode = store?.mode || 'FOOD';
  const isFood = mode === 'FOOD';

  useEffect(() => {
    // Wake a possibly-sleeping backend (free-tier spin-down) up front, so the
    // first login/sale isn't the request that eats the ~50s cold start.
    api.warmup().then((wasAsleep) => {
      // The first loads raced a cold start and fell back to cache or empty;
      // reload once now that the server is up.
      if (wasAsleep && useAuthStore.getState().isAuthenticated) loadAllRef.current(true);
    });
    restoreSession();
  }, [restoreSession]);

  // Cold-start splash (design 3b): show briefly, then the counter.
  useEffect(() => {
    const timer = setTimeout(() => setShowSplash(false), 1200);
    return () => clearTimeout(timer);
  }, []);

  // Connectivity + pending offline count from the sync engine.
  useEffect(() => {
    const unsub = syncEngine.subscribe(({ isOnline: online, pendingCount, canReach, pendingToday, problem }) => {
      setIsOnline(online);
      setPendingSync(pendingCount);
      setUnsentToday(pendingToday);
      setSyncProblem(problem);
      setReachable(canReach);
    });
    return () => { unsub && unsub(); };
  }, []);

  // silent: refresh in place without putting the splash back over the counter.
  const loadAll = useCallback(async (silent = false) => {
    if (!isAuthenticated) return;
    if (!silent) setDataLoading(true);
    const all = Promise.all([refreshMe(), loadStore(), loadCatalog(), loadOrders(), loadFigures(), loadSubscription()]);
    if (silent) { await all; return; }
    // On a dead or crawling connection, open the counter on what the phone
    // remembers; the fresh copy slots in when it arrives.
    const opened = setInterval(() => {
      if (useStoreStore.getState().store && useCatalogStore.getState().products.length) setDataLoading(false);
    }, 4000);
    await all;
    clearInterval(opened);
    setDataLoading(false);
    syncEngine.triggerSync(); // bills left from last time
  }, [isAuthenticated, refreshMe, loadStore, loadCatalog, loadOrders, loadFigures, loadSubscription]);

  useEffect(() => { if (isAuthenticated) loadAll(); }, [isAuthenticated, loadAll]);
  const loadAllRef = React.useRef(loadAll);
  loadAllRef.current = loadAll;

  // A shop's waiting bills just reached the server: take its stock, dues and totals.
  useEffect(() => {
    syncEngine.setSyncedCallback(async () => {
      if (useStoreStore.getState().store?.mode === 'RETAIL') await Promise.all([loadCatalog(), loadFigures()]);
    });
  }, [loadCatalog, loadFigures]);

  // The owner changed this person's role while the app was open.
  useEffect(() => {
    if (manager) { loadFigures(); return; }
    setBillsView(null);
    setItemsOpen(false);
    closePlans();
    setPeopleOpen(false);
    setActiveTab((t) => (t === 'DAY' || t === 'DUES' ? 'SELL' : t));
  }, [manager, loadFigures]);

  // A subscription payment is waiting to be confirmed and its screen is closed:
  // keep checking, so the trial banner goes away on its own once it's active.
  useEffect(() => {
    if (!paymentPending) return;
    if (!isAuthenticated) { setPaymentPending(false); return; } // the next login may be another shop
    if (showSubscribe) return;
    if (subscription?.status === 'active') { setPaymentPending(false); return; }
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') loadSubscription();
    }, 60000);
    return () => clearInterval(timer);
  }, [paymentPending, showSubscribe, isAuthenticated, subscription?.status, loadSubscription]);

  // Configure voice from store settings.
  useEffect(() => {
    if (settings) {
      voiceService.updateConfig({ enabled: settings.voiceEnabled, language: settings.voiceLanguage as any });
    }
  }, [settings]);

  // Realtime order events.
  useEffect(() => {
    if (!isAuthenticated) return;
    realtimeClient.setOpenedCallback(refreshMe);
    realtimeClient.setReconnectedCallback(() => loadAll(true));
    const unsub = realtimeClient.subscribe((event) => {
      if ((event.type === 'ORDER_CREATED' || event.type === 'ORDER_UPDATED') && event.order) {
        upsertOrder(event.order);
        // A customer's QR order just got paid (alert match or another phone's
        // tap): call it out, it is now in the kitchen.
        // (CANCELLED -> ACCEPTED: an expired order whose late payment just arrived.)
        if (event.order.source === 'CUSTOMER_QR' && event.type === 'ORDER_UPDATED' && (event.previousStatus === 'NEW' || event.previousStatus === 'CANCELLED') && event.order.status === 'ACCEPTED') {
          voiceService.announceNewOrder(event.order);
        }
        // Kitchen autopilot: the timer called an order ready. Say it out loud
        // so the counter knows which token to hand out.
        if (event.type === 'ORDER_UPDATED' && event.previousStatus === 'PREPARING' && event.order.status === 'READY' && event.order.readyBy === 'AUTO') {
          voiceService.announceOrderReady(event.order.ticketNumber);
        }
      }
    });
    return () => unsub();
  }, [isAuthenticated, loadAll, refreshMe, upsertOrder]);

  // Fixes reach the counter without two restarts: fetch a waiting update on
  // launch, then switch to it when the app comes back after 5 minutes away. A
  // quick hop to WhatsApp, a UPI app or the SMS code must not lose the screen.
  useEffect(() => {
    if (__DEV__ || !Updates.isEnabled) return;
    let ready = false;
    let leftAt = 0;
    Updates.checkForUpdateAsync()
      .then((r) => (r.isAvailable ? Updates.fetchUpdateAsync() : null))
      .then((f) => { if (f?.isNew) ready = true; })
      .catch(() => {});
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'background') leftAt = Date.now();
      if (st === 'active' && ready && leftAt && Date.now() - leftAt > 5 * 60_000) Updates.reloadAsync().catch(() => {});
    });
    return () => sub.remove();
  }, []);

  // Backup for the live stream: customers' QR orders are made on the server,
  // not on this phone, so if the stream drops they would only show after a
  // restart. Refresh the orders every 20 s while the app is open.
  useEffect(() => {
    if (!isAuthenticated || !isFood) return;
    let last = 0;
    const tick = async () => {
      if (AppState.currentState !== 'active' || !syncEngine.isOnline()) return;
      // With the live stream up, a check once a minute is plenty.
      if (realtimeClient.isStreamConnected() && Date.now() - last < 60000) return;
      last = Date.now();
      const before = new Set(useOrdersStore.getState().orders.map((o) => o.id));
      await loadOrders();
      for (const o of useOrdersStore.getState().orders) if (!before.has(o.id)) realtimeClient.announceQrArrival(o);
    };
    const timer = setInterval(tick, 20000);
    return () => clearInterval(timer);
  }, [isAuthenticated, isFood, loadOrders]);

  // Fresh orders whenever the counter looks: on opening the Queue tab and when
  // the app comes back to the front. Doesn't wait on the live stream.
  const refreshOrders = useCallback(async () => {
    const before = new Set(useOrdersStore.getState().orders.map((o) => o.id));
    await loadOrders();
    for (const o of useOrdersStore.getState().orders) if (!before.has(o.id)) realtimeClient.announceQrArrival(o);
  }, [loadOrders]);
  useEffect(() => {
    if (isAuthenticated && activeTab === 'QUEUE') refreshOrders();
  }, [isAuthenticated, activeTab, refreshOrders]);
  useEffect(() => {
    if (!isAuthenticated) return;
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') { refreshMe(); refreshOrders(); } });
    return () => sub.remove();
  }, [isAuthenticated, refreshMe, refreshOrders]);

  // The Day tab always opens on today's figures, also when the app was left
  // open overnight and a new day has begun.
  useEffect(() => {
    if (!isAuthenticated || activeTab !== 'DAY') return;
    const load = () => { loadAnalytics(); loadDayStatus(); };
    load();
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') load(); });
    return () => sub.remove();
  }, [isAuthenticated, activeTab, loadAnalytics, loadDayStatus]);

  // Confirm QR payments from the phone's UPI alerts (food mode, once allowed).
  // Alerts that arrive offline wait on the phone and go when the network is back.
  useEffect(() => {
    if (isAuthenticated && settings?.qrEnabled) paymentAlerts.start();
  }, [isAuthenticated, settings?.qrEnabled]);

  // A bill that timed out may still have been saved. Retrying the same cart
  // reuses its order id, so the server hands back that sale instead of billing twice.
  const pendingSale = React.useRef<{ key: string; id: string } | null>(null);
  const saleId = (cart: unknown) => {
    const key = JSON.stringify(cart);
    if (pendingSale.current?.key !== key) {
      pendingSale.current = { key, id: `sale_${Date.now()}_${Math.random().toString(36).slice(2, 10)}` };
    }
    return pendingSale.current.id;
  };
  // Only a network failure leaves the outcome unknown; any server answer settles it.
  const settleSale = (e?: any) => { if (!e || e.status) pendingSale.current = null; };

  // Create a sale (online → API; offline → local queue). Works for catalogue
  // lines and ad-hoc quick-charge lines.
  // Build a local order and queue it for idempotent sync. `id` is reused when
  // an online try may already have reached the server, so sync can't double it.
  const queueOfflineSale = useCallback(
    async (lines: ChargeLine[], method: PaymentMethod, id?: string): Promise<Order> => {
      const storeId = api.getStoreId();
      const clientOrderId = id || `offline_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const ticketNumber = await NativeStorageService.getNextOfflineTicketNumber();
      const resolved = lines.map((l) => {
        const p = l.productId ? products.find((pr) => pr.id === l.productId) : undefined;
        const unit = p ? p.price : l.unitPrice || 0;
        return {
          id: `item_${Math.random()}`,
          orderId: clientOrderId,
          productId: l.productId || 'CUSTOM',
          productNameSnapshot: p ? p.name : l.name || 'Quick sale',
          unitPriceSnapshot: unit,
          quantity: l.quantity,
          subtotal: unit * l.quantity,
        };
      });
      const total = resolved.reduce((s, i) => s + i.subtotal, 0);
      const now = new Date().toISOString();
      const offlineOrder: Order = {
        id: clientOrderId,
        clientOrderId,
        storeId,
        ticketNumber,
        source: 'STAFF_POS',
        status: isFood ? 'ACCEPTED' : 'COMPLETED',
        paymentStatus: 'SUCCESS',
        subtotal: total,
        discount: 0,
        total,
        createdAt: now,
        acceptedAt: now,
        completedAt: isFood ? undefined : now,
        items: resolved,
      };
      await syncEngine.queueOfflineOrder(offlineOrder, { method, status: 'SUCCESS', amount: total });
      upsertOrder(offlineOrder);
      // pendingSync updates via the syncEngine subscription above.
      return offlineOrder;
    },
    [products, isFood, upsertOrder]
  );

  const createSale = useCallback(
    async (lines: ChargeLine[], method: PaymentMethod): Promise<Order> => {
      const storeId = api.getStoreId();
      if (syncEngine.isOnline()) {
        const id = saleId({ lines, method });
        let res;
        try {
          res = await api.createOrder(
            {
              id,
              storeId,
              source: 'STAFF_POS',
              items: lines,
              paymentMethod: method,
              immediatePayment: true,
            },
            // A rush can't wait 15 s on one bad request; the offline queue below catches it.
            { timeoutMs: 8000 }
          );
          settleSale();
        } catch (e: any) {
          // Weak signal: the answer never came back. Don't make the cashier tap
          // again: keep the sale on the phone under the same id and let sync
          // deliver it (the server ignores it if the first try did land).
          if (e?.network) {
            settleSale();
            return queueOfflineSale(lines, method, id);
          }
          settleSale(e);
          // Subscription lapsed mid-session: refresh status so the Sell tab
          // flips to the paywall, and surface a clear message.
          if (e?.status === 402) {
            loadSubscription();
            if (IS_PLAY_BUILD && e.code !== 'STANDARD_ONLY') e.message = PLAY_402_MESSAGE; // the server's text says "Subscribe"
          }
          throw e;
        }
        upsertOrder(res.order);
        refreshAnalytics();
        return res.order;
      }
      return queueOfflineSale(lines, method);
    },
    [upsertOrder, refreshAnalytics, loadSubscription, queueOfflineSale]
  );

  // Retail counter bill / shop order. Online path: the backend reduces stock,
  // posts dues for credit, and stamps invoices. We mirror stock + dues locally
  // so the shelf and Dues update instantly. No internet: the bill waits on the
  // phone and the server does the same work, once, when it arrives.
  const createRetailSale = useCallback(
    async (charge: RetailCharge): Promise<Order> => {
      const storeId = api.getStoreId();
      const items = charge.items.map((i) =>
        i.loose
          ? { productId: i.productId, sellUnit: i.sellUnit, quantity: i.quantity }
          : { packId: i.packId, sellUnit: i.sellUnit, quantity: i.quantity }
      );
      const id = saleId(charge);
      const moves = charge.items.map((i) => ({ key: i.key, qty: i.quantity, loose: i.loose }));
      const saveOnPhone = async (): Promise<Order> => {
        const cart = Object.fromEntries(charge.items.map((i) => [i.key, i.quantity]));
        const lines = cartLines(useCatalogStore.getState().products, cart, !!charge.isWholesale);
        const account = useCustomersStore.getState().customers.find((c) => c.id === (charge.creditCustomerId || charge.buyerId));
        const bill = makeQueuedBill({
          id,
          storeId,
          ticketNumber: await NativeStorageService.getNextOfflineTicketNumber(),
          charge,
          lines,
          account,
          taxAdded: charge.isWholesale ? gstOnTop(lines, account) : undefined,
          now: new Date().toISOString(),
        });
        await syncEngine.queueOfflineOrder(bill, { method: charge.method, status: bill.paymentStatus, amount: bill.total });
        settleSale();
        applyStockReduction(moves, true);
        if (charge.method === 'CREDIT' && charge.creditCustomerId) applyCharge(charge.creditCustomerId, bill.total, true);
        return bill;
      };
      if (!syncEngine.canReach()) return saveOnPhone();
      let res;
      try {
        res = await api.createOrder(
          {
            id,
            storeId,
            source: 'STAFF_POS',
            items,
            paymentMethod: charge.method,
            immediatePayment: charge.method !== 'CREDIT',
            creditCustomerId: charge.creditCustomerId,
            buyerId: charge.buyerId,
            customerName: charge.customerName,
            isWholesale: charge.isWholesale,
            cashTendered: charge.cashTendered,
          },
          { timeoutMs: 8000 }
        );
        settleSale();
      } catch (e: any) {
        // No answer, or the server is restarting. The bill may or may not have
        // landed: queue it under the same id and the server keeps only one.
        if (e?.network || e?.status >= 502) {
          syncEngine.noteUnreachable();
          return saveOnPhone();
        }
        settleSale(e);
        if (e?.status === 402) {
          loadSubscription();
          if (IS_PLAY_BUILD && e.code !== 'STANDARD_ONLY') e.message = PLAY_402_MESSAGE; // the server's text says "Subscribe"
        }
        throw e;
      }
      upsertOrder(res.order);
      refreshAnalytics();
      applyStockReduction(moves);
      if (charge.method === 'CREDIT' && charge.creditCustomerId) applyCharge(charge.creditCustomerId, res.order.total);
      return res.order;
    },
    [upsertOrder, refreshAnalytics, applyStockReduction, applyCharge, loadSubscription]
  );

  const advanceStatus = useCallback(
    async (orderId: string, current: OrderStatus) => {
      const map: Record<string, OrderStatus> = { NEW: 'ACCEPTED', ACCEPTED: 'PREPARING', PREPARING: 'READY', READY: 'COMPLETED' };
      // Autopilot has one tap, Ready, even for an order still waiting its turn.
      const autoReady = !!settings?.kitchenAuto && !basicOnly && current === 'ACCEPTED';
      const next = autoReady ? 'READY' : map[current] || 'ACCEPTED';
      try {
        if (autoReady) await api.updateOrderStatus(orderId, 'PREPARING');
        const res = await api.updateOrderStatus(orderId, next);
        upsertOrder(res.order);
        if (next === 'READY') voiceService.announceOrderReady(res.order.ticketNumber);
        if (next === 'COMPLETED') refreshAnalytics();
      } catch (e: any) {
        alert(e?.message || 'Could not update the order');
      }
    },
    [upsertOrder, refreshAnalytics, settings?.kitchenAuto, basicOnly]
  );

  const moreTime = useCallback(
    async (orderId: string) => {
      try {
        const res = await api.moreTime(orderId, 3);
        upsertOrder(res.order);
      } catch (e: any) {
        alert(e?.message || 'Could not add time to the order');
      }
    },
    [upsertOrder]
  );

  const kitchenBehind = useCallback(async () => {
    try {
      await api.kitchenBehind(5);
      await refreshOrders();
    } catch (e: any) {
      alert(e?.message || 'Could not move the orders back');
    }
  }, [refreshOrders]);

  // QR orders: money seen (UPI alert / soundbox, or cash at the counter) sends
  // the order to the kitchen; Cancel drops an order nobody paid for.
  const markQrPaid = useCallback(
    async (orderId: string, method: 'UPI' | 'CASH') => {
      try {
        const res = await api.markQrPaid(orderId, method);
        upsertOrder(res.order);
        refreshAnalytics();
      } catch (e: any) {
        alert(e?.message || 'Could not confirm the payment');
      }
    },
    [upsertOrder, refreshAnalytics]
  );
  const cancelOrder = useCallback(
    async (orderId: string) => {
      try {
        const res = await api.updateOrderStatus(orderId, 'CANCELLED', 'Cancelled at the counter');
        upsertOrder(res.order);
      } catch (e: any) {
        alert(e?.message || 'Could not cancel the order');
      }
    },
    [upsertOrder]
  );

  // ---- Render gates ----
  if (!fontsReady || authLoading) {
    return <Splash />;
  }
  // Auth screens render outside the main shell; RN's SafeAreaView is iOS-only,
  // so pad Android's edge-to-edge status bar here (same approach as Header).
  const authGate = !isAuthenticated ? <OnboardingFlow />
    : needsPinSetup ? <SetUnlockPinScreen />
    : isLocked ? <LockScreen storeName={store?.name} />
    : null;
  if (authGate) {
    return (
      <View style={[styles.authShell, { paddingBottom: keyboard.pad }]} onLayout={keyboard.onLayout}>
        <StatusBar barStyle="dark-content" backgroundColor={palette.bg} />
        {authGate}
      </View>
    );
  }
  if (showSplash || dataLoading) {
    return <Splash storeName={store?.name} carryOver={useCatalogStore.getState().carriedOverTokens} />;
  }

  const waitingQr = orders.filter(isWaitingQr);
  const queueCount = orders.filter((o) => ['NEW', 'ACCEPTED', 'PREPARING'].includes(o.status)).length;

  return (
    <ErrorBoundary>
      <SafeAreaView style={[styles.app, { paddingBottom: keyboard.pad }]} onLayout={keyboard.onLayout}>
        <StatusBar barStyle="dark-content" backgroundColor={palette.bg} />
        <Header
          storeName={store?.name || 'FLOQ'}
          storeNameLocal={store?.nameLocal}
          isOnline={isOnline}
          pendingSyncCount={pendingSync}
          onOpenSettings={() => setActiveTab('SETTINGS')}
          todayRevenue={manager && mode === 'RETAIL' && activeTab === 'SELL' && dailySummary ? formatINR(dailySummary.revenue + unsentToday) : undefined}
          onOpenToday={() => setActiveTab('DAY')}
        />

        {IS_PLAY_BUILD ? null : <SubscriptionBanner subscription={subscription} onPress={() => openPlans()} />}

        {mode === 'RETAIL' && pendingSync > 0 ? (
          <TouchableOpacity style={styles.waiting} activeOpacity={0.8} onPress={() => syncEngine.triggerSync()} accessibilityRole="button" accessibilityLabel="Send waiting bills now">
            <Text style={styles.waitingText}>{waitingText(pendingSync, reachable, syncProblem)}</Text>
          </TouchableOpacity>
        ) : null}

        <View style={styles.main}>
          {/* The counter stays mounted behind the other tabs, so a half-made bill
              is still there after a look at Stock or Dues. */}
          {mode === 'RETAIL' && !(subscription && !subscription.canSell) ? (
            <View style={activeTab === 'SELL' && !showSubscribe ? styles.main : styles.behind}>
              <BackScope.Provider value={activeTab === 'SELL' && !showSubscribe && !billsView}>
                <RetailSellScreen
                  products={products}
                  categories={categories}
                  settings={settings}
                  customers={customers}
                  onCharge={createRetailSale}
                  estimate={estimateToBill}
                  onEstimateUsed={() => setEstimateToBill(null)}
                />
              </BackScope.Provider>
            </View>
          ) : null}
          {showSubscribe && subscription && !IS_PLAY_BUILD ? (
            <SubscribeScreen subscription={subscription} pick={plansOpen?.pick} pending={paymentPending} onPendingChange={setPaymentPending} onSubmitted={loadSubscription} onClose={() => closePlans()} />
          ) : (
          <>
          {activeTab === 'SELL' && isFood && waitingQr.length > 0 ? (
            <TouchableOpacity style={styles.qrStrip} activeOpacity={0.8} onPress={() => setActiveTab('QUEUE')}>
              <Text style={styles.qrStripText} numberOfLines={1}>
                {waitingQr.length === 1 ? '1 QR order waiting' : `${waitingQr.length} QR orders waiting`} · {waitingQr.map((o) => o.ticketNumber.replace('#', '')).slice(0, 3).join(', ')}
              </Text>
              <Text style={styles.qrStripCta}>Open queue →</Text>
            </TouchableOpacity>
          ) : null}
          {activeTab === 'SELL' && (
            subscription && !subscription.canSell ? (
              IS_PLAY_BUILD ? <SubscriptionInactive /> : <SubscribeScreen subscription={subscription} pending={paymentPending} onPendingChange={setPaymentPending} onSubmitted={loadSubscription} />
            ) : mode === 'RETAIL' ? null : (
              <SellScreen
                products={products}
                categories={categories}
                dailySummary={dailySummary}
                settings={settings}
                onCharge={createSale}
                onToggleAvailability={toggleAvailability}
              />
            )
          )}
          {activeTab === 'QUEUE' && isFood && (
            <LiveQueueScreen
              orders={orders}
              typicalPrepMinutes={settings?.typicalPrepTimeMinutes || 6}
              kitchenAuto={!!settings?.kitchenAuto && !basicOnly}
              kitchenSlots={settings?.kitchenSlots || 2}
              onMoreTime={moreTime}
              onKitchenBehind={kitchenBehind}
              onAdvance={advanceStatus}
              onQrPaid={markQrPaid}
              onCancel={cancelOrder}
              onRefresh={refreshOrders}
            />
          )}
          {activeTab === 'DUES' && !isFood && manager && <DuesScreen customers={customers} storeName={store?.name || 'floq'} onOpenBills={() => setBillsView('bills')} />}
          {activeTab === 'STOCK' && !isFood && (
            <StockScreen products={products} categories={categories} onReload={loadCatalog} />
          )}
          {activeTab === 'DAY' && manager && (
            <DayTab food={mode !== 'RETAIL'}>
              {mode === 'RETAIL' ? (
                <DayScreenRetail
                  summary={dailySummary}
                  products={products}
                  customers={customers}
                />
              ) : (
                <DayScreen dailySummary={dailySummary} products={products} onManageItems={() => setItemsOpen(true)} />
              )}
            </DayTab>
          )}
          {activeTab === 'SETTINGS' && (
            <SettingsScreen
              onManageItems={() => setItemsOpen(true)}
              onManageSubscription={() => openPlans()}
              onLogout={logout}
              onBack={() => setActiveTab('SELL')}
              onBills={(v) => { setLayoutFrom(null); setBillsView(v); }}
              onProfile={() => setProfileOpen(true)}
              onPeople={() => setPeopleOpen(true)}
              onGst={() => setBillsView('gst')}
            />
          )}
          </>
          )}
          {billsView === 'bills' ? (
            <BillsScreen
              onBack={() => setBillsView(null)}
              onCancelled={() => { loadCatalog(); loadFigures(); }}
              onMakeBill={(e) => { setEstimateToBill({ ...e }); setBillsView(null); setActiveTab('SELL'); }}
            />
          ) : null}
          {billsView === 'setup' ? (
            <BillSetupScreen onBack={() => setBillsView(null)} onLayout={() => { setLayoutFrom('setup'); setBillsView('layout'); }} onBills={() => setBillsView('bills')} onProfile={() => setProfileOpen(true)} />
          ) : null}
          {billsView === 'layout' ? <BillLayoutScreen onBack={() => setBillsView(layoutFrom)} /> : null}
          {billsView === 'gst' ? <GstScreen onBack={() => setBillsView(null)} onProfile={() => setProfileOpen(true)} /> : null}
          {peopleOpen ? <PeopleScreen onBack={() => setPeopleOpen(false)} /> : null}
          {profileOpen ? <ProfileScreen onBack={() => setProfileOpen(false)} /> : null}
        </View>

        {activeTab !== 'SETTINGS' && !keyboard.open && (
          <BottomNav
            activeTab={activeTab}
            onChangeTab={(tab) => { closePlans(); setBillsView(null); setProfileOpen(false); setPeopleOpen(false); setActiveTab(tab); }}
            mode={mode}
            queueCount={queueCount}
            overdueCount={customers.filter(isOverdue).length}
            creditEnabled={settings?.creditEnabled !== false}
            manager={manager}
          />
        )}

        <ItemsManager visible={itemsOpen} onClose={() => setItemsOpen(false)} />
      </SafeAreaView>
    </ErrorBoundary>
  );
}

/** Slim bar shown when the trial is nearly up or the subscription has lapsed.
 *  Tapping it opens the Subscribe screen. */
function SubscriptionBanner({ subscription, onPress }: { subscription: SubscriptionStatus | null; onPress: () => void }) {
  const { t } = useT();
  if (!subscription) return null;
  const expired = subscription.status === 'expired';
  const trialEnding = subscription.status === 'trial' && !subscription.autopay?.on && subscription.daysLeft <= 3;
  if (!expired && !trialEnding) return null;
  return (
    <TouchableOpacity
      style={[bannerStyles.bar, expired ? bannerStyles.barExpired : bannerStyles.barTrial]}
      onPress={onPress}
      activeOpacity={0.85}
    >
      <Text style={[bannerStyles.text, expired && bannerStyles.textExpired]} numberOfLines={1}>
        {expired ? t('subEndedShort') : `${subscription.daysLeft} ${t('trialDaysLeft')}`}
      </Text>
      <Text style={[bannerStyles.cta, expired && bannerStyles.textExpired]}>{t('subscribe')} →</Text>
    </TouchableOpacity>
  );
}

const bannerStyles = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 14, paddingVertical: 8 },
  barTrial: { backgroundColor: palette.ink },
  barExpired: { backgroundColor: palette.accent },
  text: { fontFamily: fonts.semibold, fontSize: 13, color: palette.onAccent, flex: 1 },
  textExpired: { color: palette.onAccent },
  cta: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 12, letterSpacing: 0.5, color: palette.onAccent },
});

function Splash({ storeName, carryOver }: { storeName?: string; carryOver?: number }) {
  return (
    <View style={styles.splash}>
      <Text style={styles.splashStore}>{storeName || 'floq Merchant'}</Text>
      <View>
        <Image source={require('../assets/floq_wordmark.png')} style={styles.splashLogo} resizeMode="contain" />
        <Text style={styles.splashSub}>
          {carryOver && carryOver > 0 ? `Counter loading, ${carryOver} tokens carried over` : 'Counter loading…'}
        </Text>
      </View>
      <ActivityIndicator color={palette.ink} />
    </View>
  );
}

const styles = StyleSheet.create({
  app: { flex: 1, backgroundColor: palette.bg },
  authShell: { flex: 1, backgroundColor: palette.bg, paddingTop: Platform.OS === 'android' ? StatusBar.currentHeight ?? 24 : 0 },
  main: { flex: 1, backgroundColor: palette.bg },
  behind: { display: 'none' },
  waiting: { marginHorizontal: 12, marginTop: 8, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 14, backgroundColor: palette.ink },
  waitingText: { color: '#FFFFFF', fontFamily: fonts.semibold, fontSize: 14, lineHeight: 19 },
  qrStrip: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginHorizontal: 16, marginTop: 8, paddingHorizontal: 14, paddingVertical: 12, borderRadius: 14, backgroundColor: palette.ink },
  qrStripText: { flex: 1, color: '#FFFFFF', fontFamily: fonts.semibold, fontSize: 15, marginRight: 8 },
  qrStripCta: { color: palette.highlight, fontFamily: fonts.semibold, fontSize: 14 },
  splash: { flex: 1, backgroundColor: palette.highlight, justifyContent: 'space-between', padding: 30, paddingTop: 60, paddingBottom: 50 },
  splashStore: { fontFamily: fonts.semibold, fontSize: 16, color: palette.ink, opacity: 0.8 },
  splashLogo: { width: 200, height: 100 },
  splashSub: { fontFamily: fonts.body, fontSize: 18, color: palette.ink, opacity: 0.85, marginTop: 16 },
});
