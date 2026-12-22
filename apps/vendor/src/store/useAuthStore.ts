import { Alert } from 'react-native';
import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getAuth } from '@react-native-firebase/auth';
import { UserSession } from '@floq/types';
import { api } from '../services/api';
import { authStorage } from '../services/authStorage';
import { realtimeClient } from '../services/realtimeClient';
import { NativeStorageService } from '../services/storage';
import { useCatalogStore } from './useCatalogStore';
import { useCustomersStore } from './useCustomersStore';
import { useOrdersStore } from './useOrdersStore';
import { useStoreStore } from './useStoreStore';

/** Thrown by loginWithOtp when the verified number has no account yet, so the
 *  UI can route into the onboarding wizard carrying the idToken + phone. */
export class NeedsOnboardingError extends Error {
  constructor(public idToken: string, public phone: string) {
    super('NEEDS_ONBOARDING');
  }
}

interface AuthState {
  session: UserSession | null;
  isAuthenticated: boolean;
  isLocked: boolean; // session valid but app needs PIN/biometric to open
  needsPinSetup: boolean; // authenticated but no local unlock PIN yet
  isLoading: boolean;
  error: string | null;
  loginWithPin: (phone: string, pin: string) => Promise<UserSession>;
  loginWithOtp: (idToken: string, phone: string) => Promise<UserSession>;
  /** Finish the onboarding wizard with a fresh session (self-serve or join).
   *  Flips the app to authenticated and routes into PIN setup. */
  completeOnboarding: (session: UserSession) => Promise<void>;
  /** Check the quick-unlock PIN. triesLeft hits 0 after MAX_UNLOCK_TRIES misses. */
  unlock: (pin: string) => Promise<{ ok: boolean; triesLeft: number }>;
  /** Same check and shared try limit as unlock, without opening the lock. */
  checkPin: (pin: string) => Promise<{ ok: boolean; triesLeft: number }>;
  /** Change the PIN here and for phone + PIN login. Throws if the server can't be reached. */
  changePin: (pin: string) => Promise<void>;
  updateMyName: (name: string) => Promise<void>;
  unlockBiometric: () => void;
  setUnlockPin: (pin: string, bioOn?: boolean) => Promise<void>;
  logout: () => Promise<void>;
  /** The server refused this login: leave, and say why if the owner removed it. */
  signedOut: (code?: string) => Promise<void>;
  /** Pick up a role or name changed since this phone logged in. */
  refreshMe: () => Promise<void>;
  /** Delete the account on the server, wipe this phone's local data, sign out. */
  deleteAccount: () => Promise<void>;
  restoreSession: () => Promise<void>;
  clearError: () => void;
}

/** Persist a fresh session and flip the store to authenticated. */
async function applySession(set: any, get: any, session: UserSession) {
  await authStorage.saveSession(session);
  api.setUnauthorizedCallback((code) => get().signedOut(code));
  // Just authenticated → unlocked for this run.
  set({ session, isAuthenticated: true, isLocked: false, isLoading: false, error: null });
  realtimeClient.connect();
}

export const MAX_UNLOCK_TRIES = 5;

export const useAuthStore = create<AuthState>((set, get) => ({
  session: null,
  isAuthenticated: false,
  isLocked: false,
  needsPinSetup: false,
  isLoading: true,
  error: null,

  restoreSession: async () => {
    try {
      set({ isLoading: true, error: null });
      const session = await authStorage.getSession();

      if (session) {
        api.setAuthToken(session.token);
        if (session.storeIds && session.storeIds[0]) {
          api.setStoreContext(session.merchantId, session.storeIds[0]);
        }
        api.setUnauthorizedCallback((code) => get().signedOut(code));

        // Every app open requires a quick unlock when a PIN is set; if none
        // exists yet (first run after OTP), route to PIN setup instead.
        const hasPin = await authStorage.hasUnlockPin();
        set({ session, isAuthenticated: true, isLocked: hasPin, needsPinSetup: !hasPin, isLoading: false });
        realtimeClient.connect();
      } else {
        set({ session: null, isAuthenticated: false, isLocked: false, needsPinSetup: false, isLoading: false });
      }
    } catch (err: any) {
      set({ session: null, isAuthenticated: false, isLocked: false, needsPinSetup: false, isLoading: false });
    }
  },

  checkPin: async (pin: string) => {
    const tries = await authStorage.getUnlockTries();
    if (tries >= MAX_UNLOCK_TRIES) return { ok: false, triesLeft: 0 };
    const stored = await authStorage.getUnlockPin();
    if (stored && pin === stored) {
      await authStorage.setUnlockTries(0);
      return { ok: true, triesLeft: MAX_UNLOCK_TRIES };
    }
    await authStorage.setUnlockTries(tries + 1);
    return { ok: false, triesLeft: MAX_UNLOCK_TRIES - tries - 1 };
  },

  unlock: async (pin: string) => {
    const res = await get().checkPin(pin);
    if (res.ok) set({ isLocked: false });
    return res;
  },

  changePin: async (pin: string) => {
    // Server first: if it fails, the old PIN keeps working everywhere.
    await api.setPin(pin);
    await authStorage.setUnlockPin(pin);
  },

  updateMyName: async (name: string) => {
    const res = await api.updateMe(name);
    const session = get().session;
    if (!session) return;
    const next = { ...session, name: res.name };
    set({ session: next });
    await authStorage.saveSession(next);
  },

  unlockBiometric: () => {
    authStorage.setUnlockTries(0).catch(() => {});
    set({ isLocked: false });
  },

  setUnlockPin: async (pin: string, bioOn = true) => {
    await authStorage.setUnlockPin(pin);
    await authStorage.setUnlockTries(0);
    await authStorage.setBioEnabled(bioOn);
    // Also register it on the server so phone + PIN login works on another
    // device. Best-effort: a quick-unlock PIN is set even if the sync fails.
    try { await api.setPin(pin); } catch { /* non-fatal — local unlock still set */ }
    set({ needsPinSetup: false, isLocked: false });
  },

  loginWithPin: async (phone: string, pin: string) => {
    try {
      // Not isLoading: App shows the splash on it, which would unmount the
      // onboarding wizard mid-flow (a new number lost its OTP and fell back to
      // the welcome screen). The caller shows its own busy state.
      set({ error: null });
      const session = await api.login(phone, pin);
      await authStorage.saveSession(session);

      api.setUnauthorizedCallback((code) => get().signedOut(code));

      set({ session, isAuthenticated: true, isLoading: false });
      realtimeClient.connect();
      return session;
    } catch (err: any) {
      set({ isLoading: false, error: err.message || 'Login failed' });
      throw err;
    }
  },

  loginWithOtp: async (idToken: string, phone: string) => {
    try {
      // Not isLoading: App shows the splash on it, which would unmount the
      // onboarding wizard mid-flow (a new number lost its OTP and fell back to
      // the welcome screen). The caller shows its own busy state.
      set({ error: null });
      const session = await api.loginWithFirebase(idToken);
      await applySession(set, get, session);
      // Returning user with no local PIN yet → have them set one.
      if (!(await authStorage.hasUnlockPin())) set({ needsPinSetup: true });
      return session;
    } catch (err: any) {
      set({ isLoading: false });
      // New number → route to onboarding instead of surfacing an error.
      if (err?.code === 'NEEDS_ONBOARDING' || err?.status === 404) {
        throw new NeedsOnboardingError(idToken, phone);
      }
      set({ error: err.message || 'Login failed' });
      throw err;
    }
  },

  completeOnboarding: async (session: UserSession) => {
    await applySession(set, get, session);
    // No device unlock PIN yet → route into PIN setup before the counter opens.
    if (!(await authStorage.hasUnlockPin())) set({ needsPinSetup: true });
  },

  logout: async () => {
    realtimeClient.disconnect();
    await authStorage.clearSession();
    api.setAuthToken(null);
    // The next person to log in on this phone must not see this shop's figures.
    useCatalogStore.setState({ products: [], categories: [], dailySummary: null, dayStatus: null, carriedOverTokens: 0 });
    useCustomersStore.setState({ customers: [] });
    useOrdersStore.setState({ orders: [] });
    useStoreStore.setState({ store: null, settings: null, subscription: null });
    await NativeStorageService.clearShop().catch(() => {});
    set({ session: null, isAuthenticated: false, isLocked: false, needsPinSetup: false, isLoading: false, error: null });
  },

  signedOut: async (code) => {
    // Several requests can be refused at once; only the first one acts.
    if (!get().isAuthenticated) return;
    const shop = useStoreStore.getState().store?.name || 'this shop';
    const unsent = code === 'ACCOUNT_INACTIVE' ? (await NativeStorageService.getPendingFor(api.getStoreId()).catch(() => [])).length : 0;
    if (!get().isAuthenticated) return;
    set({ isAuthenticated: false });
    await get().logout();
    if (code === 'ACCOUNT_INACTIVE') {
      Alert.alert(
        `You can’t open ${shop} any more`,
        `The owner removed this login, or the shop was deleted.${unsent ? ` ${unsent} ${unsent === 1 ? 'sale' : 'sales'} made on this phone never reached the shop. Please tell the owner.` : ''}`
      );
    }
  },

  refreshMe: async () => {
    try {
      const me = await api.getProfile();
      const session = get().session;
      if (!session || !me.role || (me.role === session.role && me.name === session.name)) return;
      const next = { ...session, role: me.role, name: me.name };
      set({ session: next });
      await authStorage.saveSession(next);
    } catch { /* offline: keep what we know */ }
  },

  deleteAccount: async () => {
    await api.deleteAccount();
    await AsyncStorage.clear().catch(() => {});
    await getAuth().signOut().catch(() => {});
    await get().logout();
  },

  clearError: () => set({ error: null }),
}));
