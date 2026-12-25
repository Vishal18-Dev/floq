import { create } from 'zustand';
import { Category, DailySalesSummary, DayStatus, Product } from '@floq/types';
import { api } from '../services/api';
import { NativeStorageService } from '../services/storage';
import { lessPendingStock, mutateStock, StockMove } from '../services/offlineBills';

const pendingBills = () => NativeStorageService.getPendingFor(api.getStoreId()).catch(() => []);

interface CatalogState {
  products: Product[];
  categories: Category[];
  dailySummary: DailySalesSummary | null;
  carriedOverTokens: number;
  dayStatus: DayStatus | null;
  isLoading: boolean;
  loadCatalog: () => Promise<void>;
  loadAnalytics: () => Promise<void>;
  loadDayStatus: () => Promise<void>;
  setDayStatus: (s: DayStatus) => void;
  refreshAnalytics: () => void;
  saveProduct: (data: Partial<Product>) => Promise<void>;
  deleteProduct: (id: string) => Promise<void>;
  toggleAvailability: (id: string, isAvailable: boolean) => Promise<void>;
  /** Decrement live stock after a sale/shop order — pack units or loose grams
   *  by SKU key — so the shelf reflects it instantly. `queued` = the bill is
   *  still on this phone, so the stored copy of the server's stock stays as is. */
  applyStockReduction: (items: StockMove[], queued?: boolean) => void;
  /** Add received stock back (Stock-arrived flow). */
  applyStockReceipt: (items: StockMove[]) => void;
}

export const useCatalogStore = create<CatalogState>((set, get) => ({
  products: [],
  categories: [],
  dailySummary: null,
  carriedOverTokens: 0,
  dayStatus: null,
  isLoading: false,

  loadCatalog: async () => {
    const fromPhone = async () => {
      const [products, categories, pending] = await Promise.all([NativeStorageService.getProducts(), NativeStorageService.getCategories(), pendingBills()]);
      set({ products: lessPendingStock(products, pending), categories });
    };
    try {
      set({ isLoading: true });
      if (!get().products.length) await fromPhone(); // open on the last known shelf while the server answers
      const res = await api.getCatalog();
      set({ products: lessPendingStock(res.products, await pendingBills()), categories: res.categories, isLoading: false });
      // Cache for offline launch.
      NativeStorageService.saveProducts(res.products).catch(() => {});
      NativeStorageService.saveCategories(res.categories).catch(() => {});
    } catch {
      // Offline / error → hydrate from cache. Real cache or empty; never demo data.
      await fromPhone();
      set({ isLoading: false });
    }
  },

  loadAnalytics: async () => {
    try {
      const summary = await api.getDailyAnalytics();
      set({ dailySummary: summary });
    } catch {
      /* leave prior summary; screens render honest zeros when null */
    }
  },

  loadDayStatus: async () => {
    try {
      get().setDayStatus(await api.getDayStatus());
    } catch {
      /* ignore */
    }
  },

  // A server from before the wrap-up sends no cash figures; wait for the new one.
  setDayStatus: (s) => set({ carriedOverTokens: s.carriedOverTokens, dayStatus: s.cash ? s : null }),

  refreshAnalytics: () => {
    get().loadAnalytics();
  },

  saveProduct: async (data: Partial<Product>) => {
    if (data.id) {
      const res = await api.updateProduct(data.id, data);
      // The response has no packs/loose fields, so merge rather than replace.
      set((s) => ({ products: s.products.map((p) => (p.id === data.id ? { ...p, ...data, ...res.product } : p)) }));
    } else {
      const res = await api.createProduct(data);
      set((s) => ({ products: [...s.products, res.product] }));
    }
  },

  deleteProduct: async (id: string) => {
    await api.deleteProduct(id);
    set((s) => ({ products: s.products.filter((p) => p.id !== id) }));
  },

  toggleAvailability: async (id: string, isAvailable: boolean) => {
    // Optimistic — the counter must feel instant.
    set((s) => ({ products: s.products.map((p) => (p.id === id ? { ...p, isAvailable } : p)) }));
    try {
      await api.setProductAvailability(id, isAvailable);
    } catch {
      set((s) => ({ products: s.products.map((p) => (p.id === id ? { ...p, isAvailable: !isAvailable } : p)) }));
    }
  },

  applyStockReduction: (items, queued) => {
    set((s) => ({ products: mutateStock(s.products, items, -1) }));
    if (!queued) NativeStorageService.updateProducts((p) => mutateStock(p, items, -1)).catch(() => {});
  },
  applyStockReceipt: (items) => {
    set((s) => ({ products: mutateStock(s.products, items, +1) }));
    NativeStorageService.updateProducts((p) => mutateStock(p, items, +1)).catch(() => {});
  },
}));
