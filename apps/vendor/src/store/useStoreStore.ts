import { create } from 'zustand';
import { Store, StoreSettings } from '@floq/types';
import { api, PlanOffer, StoreProfile, SubscriptionStatus } from '../services/api';
import { NativeStorageService } from '../services/storage';

interface StoreState {
  store: Store | null;
  settings: StoreSettings | null;
  subscription: SubscriptionStatus | null;
  /** Last known: on Basic. Only read while `subscription` is unknown. */
  basicOnly: boolean;
  /** The plans screen is open, on this plan if one is named. */
  plans: { pick?: PlanOffer['tier'] } | null;
  openPlans: (pick?: PlanOffer['tier']) => void;
  closePlans: () => void;
  isLoading: boolean;
  error: string | null;
  loadStore: () => Promise<void>;
  loadSubscription: () => Promise<void>;
  updateSettings: (updates: Partial<StoreSettings>) => Promise<void>;
  /** Owner only: change the shop's name, address, phone or GSTIN. */
  updateProfile: (profile: StoreProfile) => Promise<Store>;
}

let retryTimer: ReturnType<typeof setTimeout> | null = null;

export const useStoreStore = create<StoreState>((set, get) => ({
  store: null,
  settings: null,
  subscription: null,
  basicOnly: false,
  plans: null,
  openPlans: (pick) => set({ plans: { pick } }),
  closePlans: () => set({ plans: null }),
  isLoading: false,
  error: null,

  loadStore: async () => {
    set({ isLoading: true, error: null });
    const fetchStore = async () => {
      try {
        const data = await api.getCurrentStore();
        set({ store: data.store, settings: data.settings, isLoading: false });
        NativeStorageService.saveStore({ store: data.store, settings: data.settings }).catch(() => {});
      } catch (err: any) {
        set({ isLoading: false, error: err.message || 'Failed to load store' });
        // Don't sit on an old copy: try again shortly (busy or offline server).
        if (!retryTimer) retryTimer = setTimeout(() => { retryTimer = null; if (api.getAuthToken()) fetchStore(); }, 30000);
      }
    };
    // A cached copy of THIS store (not a previous account's) renders the right
    // mode instantly; refresh in the background. No cache → wait for the server
    // rather than fall back to a guessed FOOD mode.
    const cached = await NativeStorageService.getStore().catch(() => null);
    if (cached && cached.store.id === api.getStoreId()) {
      set({ store: cached.store, settings: cached.settings });
      fetchStore();
      return;
    }
    await fetchStore();
  },

  loadSubscription: async () => {
    try {
      const subscription = await api.getSubscription();
      set({ subscription });
      NativeStorageService.saveBasicOnly(subscription.hasStandard === false).catch(() => {});
    } catch {
      // Non-fatal: if status can't load, don't lock the merchant out — the
      // backend still enforces the paywall on the sale itself.
      set({ basicOnly: await NativeStorageService.getBasicOnly().catch(() => false) });
    }
  },

  updateProfile: async (profile: StoreProfile) => {
    const { store, settings } = await api.updateStoreProfile(profile);
    set({ store, settings });
    NativeStorageService.saveStore({ store, settings }).catch(() => {});
    return store;
  },

  updateSettings: async (updates: Partial<StoreSettings>) => {
    try {
      const res = await api.updateStoreSettings(updates);
      set({ settings: res.settings });
      // Keep the phone's copy in step, so the app opens with what was saved
      // even when the server can't be reached at that moment.
      const store = get().store;
      if (store) NativeStorageService.saveStore({ store, settings: res.settings }).catch(() => {});
    } catch (err: any) {
      set({ error: err.message || 'Failed to update store settings' });
      throw err;
    }
  },
}));
