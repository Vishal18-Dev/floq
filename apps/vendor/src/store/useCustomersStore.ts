import { create } from 'zustand';
import { CreditCustomer } from '@floq/types';
import { api } from '../services/api';
import { NativeStorageService } from '../services/storage';
import { chargeAccount, plusPendingDues } from '../services/offlineBills';
import { duesReachedServer } from '../services/sync';

const pendingBills = () => NativeStorageService.getPendingFor(api.getStoreId()).catch(() => []);

interface CustomersState {
  customers: CreditCustomer[];
  isLoading: boolean;
  loadCustomers: () => Promise<void>;
  /** Put a credit sale on an account without a reload. `queued` = the bill is
   *  still on this phone, so the stored copy of the server's book stays as is. */
  applyCharge: (customerId: string, amount: number, queued?: boolean) => void;
  /** Money received, all of what they owe or part of it. */
  markPaid: (customerId: string, method: 'CASH' | 'UPI', amount: number) => Promise<void>;
  updateCustomer: (customerId: string, data: { name?: string; kind?: 'SHOP' | 'REGULAR'; phone?: string; creditLimit?: number; gstin?: string; address?: string; stateCode?: string }) => Promise<void>;
  removeCustomer: (customerId: string) => Promise<void>;
  addCustomer: (data: { name: string; kind: 'SHOP' | 'REGULAR'; phone?: string; creditLimit?: number; owes?: number; gstin?: string; address?: string; stateCode?: string }) => Promise<CreditCustomer>;
}

export const useCustomersStore = create<CustomersState>((set) => {
  /** Change the server's book as this phone knows it, then show it with the bills still waiting here. */
  const commit = async (change: (c: CreditCustomer[]) => CreditCustomer[]) => {
    const book = await NativeStorageService.updateCustomers(change);
    set({ customers: plusPendingDues(book, await pendingBills()) });
  };

  return {
  customers: [],
  isLoading: false,

  loadCustomers: async () => {
    try {
      set({ isLoading: true });
      const res = await api.getCustomers();
      await commit(() => res.customers);
      set({ isLoading: false });
    } catch {
      // Offline/error: the last known book, or an honest empty state.
      const book = await NativeStorageService.getCustomers().catch(() => null);
      if (book) set({ customers: plusPendingDues(book, await pendingBills()) });
      set({ isLoading: false });
    }
  },

  applyCharge: (customerId, amount, queued) => {
    const charge = (c: CreditCustomer[]) => chargeAccount(c, customerId, amount, new Date().toISOString());
    set((s) => ({ customers: charge(s.customers) }));
    if (!queued) NativeStorageService.updateCustomers(charge).catch(() => {});
  },

  // Money: the balance changes only once the server has it.
  markPaid: async (customerId, method, amount) => {
    await duesReachedServer(customerId);
    const res = await api.markCustomerPaid(customerId, method, amount);
    await commit((list) => list.map((c) => (c.id === customerId ? res.customer : c)));
  },

  updateCustomer: async (customerId, data) => {
    const res = await api.updateCustomer(customerId, data);
    await commit((list) => list.map((c) => (c.id === customerId ? res.customer : c)));
  },

  removeCustomer: async (customerId) => {
    await duesReachedServer(customerId);
    await api.deleteCustomer(customerId);
    await commit((list) => list.filter((c) => c.id !== customerId));
  },

  addCustomer: async (data) => {
    const res = await api.createCustomer(data);
    await commit((list) => [...list, res.customer]);
    return res.customer;
  },
  };
});
