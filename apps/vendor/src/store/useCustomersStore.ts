import { create } from 'zustand';
import { CreditCustomer } from '@floq/types';
import { api } from '../services/api';

interface CustomersState {
  customers: CreditCustomer[];
  isLoading: boolean;
  loadCustomers: () => Promise<void>;
  /** Optimistically charge a credit sale to an account (the server has already
   *  recorded it via the order); keeps Dues in sync without a reload. */
  applyCharge: (customerId: string, amount: number) => void;
  /** Money received, all of what they owe or part of it. */
  markPaid: (customerId: string, method: 'CASH' | 'UPI', amount: number) => Promise<void>;
  updateCustomer: (customerId: string, data: { name?: string; kind?: 'SHOP' | 'REGULAR'; phone?: string; creditLimit?: number; gstin?: string; address?: string; stateCode?: string }) => Promise<void>;
  removeCustomer: (customerId: string) => Promise<void>;
  addCustomer: (data: { name: string; kind: 'SHOP' | 'REGULAR'; phone?: string; creditLimit?: number; owes?: number; gstin?: string; address?: string; stateCode?: string }) => Promise<CreditCustomer>;
}

export const useCustomersStore = create<CustomersState>((set) => ({
  customers: [],
  isLoading: false,

  loadCustomers: async () => {
    try {
      set({ isLoading: true });
      const res = await api.getCustomers();
      set({ customers: res.customers, isLoading: false });
    } catch {
      // Offline/error: keep whatever we have; screens render an honest empty state.
      set({ isLoading: false });
    }
  },

  applyCharge: (customerId, amount) => {
    set((s) => ({
      customers: s.customers.map((c) =>
        c.id === customerId
          ? { ...c, owes: c.owes + amount, oldestDueAt: c.owes > 0 ? c.oldestDueAt : new Date().toISOString() }
          : c
      ),
    }));
  },

  // Money: the balance changes only once the server has it.
  markPaid: async (customerId, method, amount) => {
    const res = await api.markCustomerPaid(customerId, method, amount);
    set((s) => ({ customers: s.customers.map((c) => (c.id === customerId ? res.customer : c)) }));
  },

  updateCustomer: async (customerId, data) => {
    const res = await api.updateCustomer(customerId, data);
    set((s) => ({ customers: s.customers.map((c) => (c.id === customerId ? res.customer : c)) }));
  },

  removeCustomer: async (customerId) => {
    await api.deleteCustomer(customerId);
    set((s) => ({ customers: s.customers.filter((c) => c.id !== customerId) }));
  },

  addCustomer: async (data) => {
    const res = await api.createCustomer(data);
    set((s) => ({ customers: [...s.customers, res.customer] }));
    return res.customer;
  },
}));
