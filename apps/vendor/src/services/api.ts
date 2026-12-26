import { Platform } from 'react-native';
import {
  Category,
  CreditCustomer,
  DailySalesSummary, DayStatus,
  WeekSummary,
  MonthSummary,
  Regular,
  RegularsSummary,
  Order,
  OrderStatus,
  Product,
  Store,
  StoreSettings,
  SyncPayload,
  SyncResult,
  UserSession,
} from '@floq/types';
import Constants from 'expo-constants';
import { CreateOrderInput } from '@floq/validation';

/** The shop details an owner can edit in Settings. */
export type StoreProfile = Partial<Pick<Store, 'name' | 'nameLocal' | 'address' | 'city' | 'phone' | 'gstin'>>;

export interface SignupPayload {
  idToken: string;
  storeName: string;
  storeNameLocal?: string;
  ownerName?: string;
  storeType: string;
  mode: 'FOOD' | 'RETAIL';
  secondaryLanguage: string;
  city?: string;
  upiId?: string;
  imageUrl?: string;
  pin?: string;
}

export interface StoreSeedPayload {
  items?: {
    name: string;
    nameLocal?: string;
    price?: number;
    isLoose?: boolean;
    perKg?: number;
    stockKg?: number;
    packs?: { size: string; price: number; stock: number; caseQty?: number }[];
  }[];
  customers?: { name: string; kind?: 'SHOP' | 'REGULAR'; creditLimit?: number; owes?: number; oldestDueDays?: number }[];
  suppliers?: Record<string, string>;
  initialCategoryName?: string;
  gstin?: string;
  openingTime?: string;
  closingTime?: string;
  creditEnabled?: boolean;
  defaultCreditLimit?: number;
  servicePrefs?: { payFirst?: boolean; callBy?: 'number' | 'name'; service?: string[]; closedDays?: string[] };
}

export interface InviteInfo {
  valid: boolean;
  storeName?: string;
  ownerName?: string;
  city?: string;
  role?: 'MANAGER' | 'STAFF';
  title?: string;
  reason?: string;
  message?: string;
}

export interface TeamMember {
  id: string;
  phone: string;
  name: string | null;
  role: 'OWNER' | 'MANAGER' | 'STAFF';
  lastActiveAt?: string;
}

export interface StaffInviteDTO {
  id: string;
  code: string;
  invitedPhone?: string;
  role: 'MANAGER' | 'STAFF';
  title?: string;
  status: string;
  expiresAt: string;
}

export type BuyableTier = 'basic' | 'standard' | 'early';
export interface PlanOffer {
  tier: BuyableTier | 'premium';
  name: string;
  promise: string;
  /** Absent on a plan that can't be bought yet. */
  prices?: { monthly: number; annual: number };
  features: string[];
}

export interface SubscriptionStatus {
  status: 'trial' | 'active' | 'expired';
  plan: string | null;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  daysLeft: number;
  canSell: boolean;
  prices: { monthly: number; annual: number };
  /** Which plan the shop pays for; null before plans, or on a trial. */
  tier?: string | null;
  /** False only for a new shop on Basic. Absent from an older server. */
  hasStandard?: boolean;
  /** Plans for this shop's business type. Absent from a server older than this app. */
  business?: 'FOOD' | 'RETAIL';
  plans?: PlanOffer[];
  collectionUpiId: string;
  collectionUpiName: string;
  /** Automatic renewal over UPI AutoPay. Absent from a server older than this app. */
  autopay?: { available: boolean; on: boolean; plan: string | null; tier: string | null; amount: number | null; problem: 'RETRYING' | 'FAILED' | null };
}

/** A row of the bills list: a numbered bill (sale) or an estimate. */
export interface BillRow {
  kind: 'BILL' | 'ESTIMATE';
  id: string;
  /** Empty for a counter sale that was never sent as a bill. */
  number: string;
  name?: string;
  phone?: string;
  customerId?: string;
  total: number;
  due: number;
  payMethod?: string;
  /** The sale has a GST invoice. */
  gst?: boolean;
  /** A sale made offline that waits for an item's HSN code or rate. */
  gstPending?: boolean;
  /** Estimates: OPEN or BILLED. Bills: CANCELLED. */
  status?: string;
  /** Estimates: the cart that turns it into a bill. */
  cart?: Record<string, number>;
  createdAt: string;
  path: string;
}

export interface GstStatus {
  on: boolean;
  scheme: 'REGULAR' | 'COMPOSITION';
  gstin?: string;
  address?: string;
  legalName?: string;
  wholesaleExtra: boolean;
  prefix: string;
  next: number;
  /** The next invoice number in full, like INV/26-27/12. */
  nextNumber: string;
  /** An invoice was already made this financial year, so its numbering is fixed. */
  seriesLocked: boolean;
  /** Offline sales waiting for an item's HSN code or rate. */
  pending: number;
}
export interface GstNote { id: string; number: string; date: string; total: number; path: string }
export interface GstInvoice {
  number: string;
  cancelled: boolean;
  /** qty is pieces, or kg for loose goods. amount includes GST. */
  lines: { itemId: string; name: string; unit: 'NOS' | 'KGS'; qty: number; returned: number; amount: number }[];
  notes: GstNote[];
}
export interface GstReport { label: string; invoices: number; creditNotes: number; cancelled: number; taxable: number; tax: number; total: number; pending: number; path: string }

export type BillVia = 'WHATSAPP' | 'EMAIL' | 'BOTH';

export interface CloseDayInput {
  openingCash?: number;
  countedCash?: number;
  keptForTomorrow?: number;
  pauseQr?: boolean;
}

// Resolve host: prefer explicit env var (production APK), then Expo Go LAN host, then emulator fallback
const getBaseHost = () => {
  // Set EXPO_PUBLIC_API_URL=https://floq.onrender.com in .env for production builds
  const envUrl = process.env.EXPO_PUBLIC_API_URL;
  if (envUrl) return envUrl;

  const hostUri = Constants.expoConfig?.hostUri || (Constants as any).manifest2?.extra?.expoGo?.developerModuleHost;
  if (hostUri) {
    const ip = hostUri.split(':')[0];
    if (ip && ip !== 'localhost' && ip !== '127.0.0.1') {
      return `http://${ip}:4000`;
    }
  }
  return Platform.OS === 'android' ? 'http://10.0.2.2:4000' : 'http://localhost:4000';
};

const API_BASE = `${getBaseHost()}/api`;

// Owners never see an HTTP code: say what happened and what to do.
// A message our own server wrote is already in plain words, so it wins,
// except where a host in front of the server answered with a bare status.
export function friendlyError(status: number, serverMessage?: string): string {
  const bare = !serverMessage || /^[A-Z_ ]+$/.test(serverMessage) || ['Too Many Requests', 'Bad Request', 'Not Found', 'Forbidden', 'Internal Server Error', 'Bad Gateway', 'Service Unavailable'].includes(serverMessage);
  if (!bare) return serverMessage!;
  if (status === 429) return 'floq is getting too many requests from this phone. Wait a minute, then try again.';
  if (status >= 500) return "floq's server had a problem. Try again in a minute. Your saved sales are safe.";
  if (status === 403) return 'This account is not allowed to do that. Ask the shop owner.';
  if (status === 404) return 'That was not found. Go back, refresh and try again.';
  return 'That did not save. Check the details and try again.';
}

class NativeApiClient {
  private authToken: string | null = null;
  private merchantId: string = '';
  private storeId: string = '';
  private baseUrl: string = API_BASE;
  private onUnauthorizedCallback?: (code?: string) => void;

  public setBaseUrl(url: string) {
    this.baseUrl = url;
  }

  public setAuthToken(token: string | null) {
    this.authToken = token;
  }

  public setUnauthorizedCallback(callback: (code?: string) => void) {
    this.onUnauthorizedCallback = callback;
  }

  public setStoreContext(merchantId: string, storeId: string) {
    this.merchantId = merchantId;
    this.storeId = storeId;
  }

  public getStoreId(): string {
    return this.storeId;
  }

  public getMerchantId(): string {
    return this.merchantId;
  }

  public getBaseUrl(): string {
    return this.baseUrl;
  }

  public getAuthToken(): string | null {
    return this.authToken;
  }

  /**
   * Wake a sleeping backend (e.g. a free-tier host that spun down) before the
   * first real call, so a cold start becomes a short wait rather than a failed
   * login/sale. Fire-and-forget; swallows errors. Uses a long timeout because
   * a cold start can take ~50s.
   */
  /** Resolves true if the backend was asleep (the wake took long enough that
   *  the app's normal 15s requests will have timed out meanwhile). */
  public async warmup(timeoutMs: number = 60000): Promise<boolean> {
    const controller = new AbortController();
    const id = setTimeout(() => controller.abort(), timeoutMs);
    const started = Date.now();
    try {
      await fetch(`${this.baseUrl}/health`, { signal: controller.signal });
    } catch {
      /* ignore — this is best-effort */
    } finally {
      clearTimeout(id);
    }
    return Date.now() - started > 10000;
  }

  private async request<T>(endpoint: string, options: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
    const { timeoutMs, ...fetchOptions } = options;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-store-id': this.storeId,
      ...(fetchOptions.headers as Record<string, string> || {}),
    };

    if (this.authToken) {
      headers['Authorization'] = `Bearer ${this.authToken}`;
    }

    const controller = new AbortController();
    // Indian counters run on patchy 3G/4G — a short timeout aborts real sales.
    // Callers that may hit a cold start (login) pass a longer timeoutMs.
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs ?? 15000);

    try {
      const res = await fetch(`${this.baseUrl}${endpoint}`, {
        ...fetchOptions,
        headers,
        signal: controller.signal,
      });

      if (res.status === 401) {
        let errBody: any;
        try { errBody = await res.json(); } catch { errBody = { message: 'Unauthorized session' }; }
        // Ignore a late answer to a login this phone has already left.
        const mine = headers['Authorization'] === (this.authToken ? `Bearer ${this.authToken}` : undefined);
        if (this.onUnauthorizedCallback && mine && !endpoint.includes('/auth/')) {
          this.onUnauthorizedCallback(errBody.error);
        }
        throw new Error(errBody.message || 'Session expired. Please log in again.');
      }

      if (!res.ok) {
        let errBody: any;
        try {
          errBody = await res.json();
        } catch {
          errBody = { message: res.statusText };
        }
        const error: any = new Error(friendlyError(res.status, errBody?.message || errBody?.error));
        error.status = res.status;
        error.code = errBody.error;
        throw error;
      }

      return await res.json();
    } catch (e: any) {
      // fetch throws a bare TypeError ("Network request failed") offline and an
      // AbortError on timeout; give the merchant words they can act on.
      // `network` marks "the server's answer never arrived": the request may or
      // may not have been saved, so callers can fall back to the offline queue.
      const netErr = (msg: string) => Object.assign(new Error(msg), { network: true });
      if (e?.name === 'AbortError') throw netErr('The connection is too slow right now. Check your internet and try again.');
      // Not JSON: a wifi login page or a cut-off answer stood in for the server.
      if (e instanceof TypeError || e instanceof SyntaxError) throw netErr('No internet connection. Check your network and try again.');
      throw e;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  // Auth — phone + fixed PIN
  public async login(phone: string, pin: string): Promise<UserSession> {
    const session: UserSession = await this.request('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ phone, pin }),
      timeoutMs: 55000, // tolerate a free-tier cold start on the first login of the day
    });
    this.applySessionContext(session);
    return session;
  }

  /** SMS a 6-digit login code to a 10-digit mobile number. */
  public async sendOtp(phone: string): Promise<void> {
    await this.request('/auth/otp/send', { method: 'POST', body: JSON.stringify({ phone }), timeoutMs: 30000 });
  }

  /** Check the SMS code; returns a short-lived token for loginWithFirebase / signup / acceptInvite. */
  public async verifyOtp(phone: string, code: string): Promise<string> {
    const r: { idToken: string } = await this.request('/auth/otp/verify', {
      method: 'POST', body: JSON.stringify({ phone, code }), timeoutMs: 30000,
    });
    return r.idToken;
  }

  /** Log in with a verified OTP token (ours, or Firebase's from older builds). Throws with code
   *  'NEEDS_ONBOARDING' (status 404) when the number has no account yet. */
  public async loginWithFirebase(idToken: string): Promise<UserSession> {
    const session: UserSession = await this.request('/auth/firebase', {
      method: 'POST',
      body: JSON.stringify({ idToken }),
      timeoutMs: 55000,
    });
    this.applySessionContext(session);
    return session;
  }

  public async signup(payload: SignupPayload): Promise<UserSession> {
    const session: UserSession = await this.request('/signup', {
      method: 'POST',
      body: JSON.stringify(payload),
      timeoutMs: 55000,
    });
    this.applySessionContext(session);
    return session;
  }

  /** Seed the authenticated store with catalogue, stock, credit book and the
   *  onboarding answers (hours, GSTIN, credit on/off, service prefs). */
  public async seedStore(payload: StoreSeedPayload): Promise<{ success: boolean }> {
    return this.request('/stores/seed', { method: 'POST', body: JSON.stringify(payload), timeoutMs: 40000 });
  }

  /** Set the caller's PIN (also enables phone + PIN login on another device). */
  public async setPin(pin: string): Promise<{ success: boolean }> {
    return this.request('/auth/set-pin', { method: 'POST', body: JSON.stringify({ pin }) });
  }

  /** Change your own name. */
  public async updateMe(name: string): Promise<{ name: string }> {
    return this.request('/auth/me', { method: 'PATCH', body: JSON.stringify({ name }) });
  }

  /** Permanently delete this login (OWNER: the whole shop and team). */
  public async deleteAccount(): Promise<{ success: boolean; scope: 'MERCHANT' | 'USER' }> {
    return this.request('/auth/me', { method: 'DELETE', body: JSON.stringify({ confirm: 'DELETE' }) });
  }

  // Team invites (owner).
  public async createInvite(data: { phone: string; role: 'MANAGER' | 'STAFF'; title?: string }): Promise<{ invite: StaffInviteDTO }> {
    return this.request('/team/invites', { method: 'POST', body: JSON.stringify(data) });
  }

  public async getInvites(): Promise<{ invites: StaffInviteDTO[] }> {
    return this.request('/team/invites');
  }

  public async revokeInvite(id: string): Promise<{ success: boolean }> {
    return this.request(`/team/invites/${id}`, { method: 'DELETE' });
  }

  public async getMembers(): Promise<{ members: TeamMember[] }> {
    return this.request('/team/members');
  }

  public async updateMemberRole(id: string, role: 'MANAGER' | 'STAFF'): Promise<{ member: TeamMember }> {
    return this.request(`/team/members/${id}`, { method: 'PATCH', body: JSON.stringify({ role }) });
  }

  public async removeMember(id: string): Promise<{ success: boolean }> {
    return this.request(`/team/members/${id}`, { method: 'DELETE' });
  }

  // Join a team (public — no session yet).
  public async lookupInvite(code: string): Promise<InviteInfo> {
    return this.request(`/invites/${encodeURIComponent(code)}`, { timeoutMs: 30000 });
  }

  public async acceptInvite(code: string, idToken: string, name?: string): Promise<UserSession> {
    const session: UserSession = await this.request(`/invites/${encodeURIComponent(code)}/accept`, {
      method: 'POST',
      body: JSON.stringify({ idToken, name }),
      timeoutMs: 40000,
    });
    this.applySessionContext(session);
    return session;
  }

  private applySessionContext(session: UserSession) {
    this.setAuthToken(session.token);
    if (session.storeIds && session.storeIds[0]) {
      this.setStoreContext(session.merchantId, session.storeIds[0]);
    }
  }

  public async getProfile(): Promise<{ name: string; role: UserSession['role'] }> {
    return this.request('/auth/me');
  }

  // Store & Catalog
  public async getCurrentStore(): Promise<{
    store: Store;
    settings: StoreSettings | null;
    staff: any[];
    devices: any[];
  }> {
    // Long timeout: this decides the whole UI (mode, name), and the first open
    // of the day can hit a free-tier cold start. The cached copy covers the wait.
    return this.request('/stores/current', { timeoutMs: 55000 });
  }

  /** Owner only. An empty string clears a field. */
  public async updateStoreProfile(profile: StoreProfile): Promise<{ store: Store; settings: StoreSettings | null }> {
    return this.request('/stores/current', { method: 'PATCH', body: JSON.stringify(profile) });
  }

  public async updateStoreSettings(settings: Partial<StoreSettings>): Promise<{ settings: StoreSettings }> {
    return this.request('/stores/settings', {
      method: 'PATCH',
      body: JSON.stringify(settings),
    });
  }

  public async applyTemplate(templateKey: string): Promise<{ success: boolean; message: string }> {
    return this.request('/stores/apply-template', {
      method: 'POST',
      body: JSON.stringify({ templateKey }),
    });
  }

  public async getCatalog(): Promise<{ categories: Category[]; products: Product[] }> {
    return this.request('/products');
  }

  public async createProduct(product: Partial<Product>): Promise<{ product: Product }> {
    return this.request('/products', {
      method: 'POST',
      body: JSON.stringify(product),
    });
  }

  public async updatePerKg(productId: string, perKg: number): Promise<{ product: { id: string; perKg: number } }> {
    return this.request(`/retail/products/${productId}/per-kg`, { method: 'PATCH', body: JSON.stringify({ perKg }) });
  }

  public async updatePackPrice(id: string, price: number, wholesalePrice?: number): Promise<{ pack: { id: string; price: number; wholesalePrice?: number } }> {
    return this.request(`/retail/packs/${id}`, { method: 'PATCH', body: JSON.stringify({ price, wholesalePrice: wholesalePrice ?? null }) });
  }

  public async updateProduct(id: string, updates: Partial<Product>): Promise<{ product: Product }> {
    return this.request(`/products/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(updates),
    });
  }

  public async deleteProduct(id: string): Promise<{ success: boolean }> {
    return this.request(`/products/${id}`, {
      method: 'DELETE',
    });
  }

  public async setProductAvailability(id: string, isAvailable: boolean): Promise<{ product: Product }> {
    return this.request(`/products/${id}/availability`, {
      method: 'PATCH',
      body: JSON.stringify({ isAvailable }),
    });
  }

  public async getOrders(status?: OrderStatus): Promise<{ orders: Order[] }> {
    const query = status ? `?status=${status}` : '';
    return this.request(`/orders${query}`);
  }

  public async createOrder(data: CreateOrderInput, opts: { timeoutMs?: number } = {}): Promise<{ order: Order }> {
    return this.request('/orders', {
      method: 'POST',
      body: JSON.stringify(data),
      timeoutMs: opts.timeoutMs,
    });
  }

  public async updateOrderStatus(id: string, status: OrderStatus, reason?: string): Promise<{ order: Order }> {
    return this.request(`/orders/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status, reason }),
    });
  }

  /** Kitchen autopilot: this order needs a few more minutes. */
  public async moreTime(id: string, minutes = 3): Promise<{ order: Order }> {
    return this.request(`/orders/${id}/more-time`, { method: 'POST', body: JSON.stringify({ minutes }) });
  }

  /** Kitchen autopilot: the whole kitchen is running behind; push every order back. */
  public async kitchenBehind(minutes = 5): Promise<{ moved: number }> {
    return this.request('/orders/kitchen-behind', { method: 'POST', body: JSON.stringify({ minutes }) });
  }

  /** A QR order's money is in (UPI alert / soundbox, or cash at the counter): send it to the kitchen. */
  public async markQrPaid(id: string, method: 'UPI' | 'CASH' = 'UPI'): Promise<{ order: Order }> {
    return this.request(`/orders/${id}/qr-paid`, {
      method: 'POST',
      body: JSON.stringify({ method }),
    });
  }

  /** The phone saw a UPI "money received" alert: confirm the QR order it matches, if any. */
  public async reportUpiAlert(alert: { amount: number; note?: string; reference: string; receivedAt: string }): Promise<{ matched: boolean; duplicate?: boolean; order?: Order }> {
    return this.request('/orders/upi-alert', {
      method: 'POST',
      body: JSON.stringify(alert),
    });
  }

  // Retail — credit book (Dues screen) and shop orders.
  public async getCustomers(): Promise<{ customers: CreditCustomer[] }> {
    return this.request('/retail/customers');
  }

  public async createCustomer(data: {
    name: string;
    kind: 'SHOP' | 'REGULAR';
    phone?: string;
    creditLimit?: number;
    /** What they already owed before floq. */
    owes?: number;
    gstin?: string;
    address?: string;
    stateCode?: string;
  }): Promise<{ customer: CreditCustomer }> {
    return this.request('/retail/customers', { method: 'POST', body: JSON.stringify(data) });
  }

  public async updateCustomer(id: string, data: { name?: string; kind?: 'SHOP' | 'REGULAR'; phone?: string; creditLimit?: number; gstin?: string; address?: string; stateCode?: string }): Promise<{ customer: CreditCustomer }> {
    return this.request(`/retail/customers/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
  }

  public async deleteCustomer(id: string): Promise<{ success: boolean }> {
    return this.request(`/retail/customers/${id}`, { method: 'DELETE' });
  }

  /** Record a repayment. Omit amount to settle the whole balance ("Got paid"). */
  public async markCustomerPaid(id: string, method: 'CASH' | 'UPI', amount?: number): Promise<{ customer: CreditCustomer }> {
    return this.request(`/retail/customers/${id}/paid`, {
      method: 'POST',
      body: JSON.stringify({ method, ...(amount != null ? { amount } : {}) }),
    });
  }

  // Bills — shared as links to pages the backend renders (/b, /e, /s).
  /** Full public URL for a page path the bills API hands back. */
  public publicUrl(path: string): string {
    return this.baseUrl.replace(/\/api\/?$/, '') + path;
  }

  /** Where customers order from this shop: our own address on the live server, the server itself in development. */
  public orderPageUrl(slug: string): string {
    return this.baseUrl.includes('floq.onrender.com') ? `https://order.floqapp.in/${slug}` : this.publicUrl(`/o/${slug}`);
  }

  /** A page a customer pays from. On the live server it opens on our own address, which people trust more with money. */
  public payPageUrl(path: string): string {
    return this.baseUrl.includes('floq.onrender.com') ? `https://order.floqapp.in${path}` : this.publicUrl(path);
  }

  public async getBills(): Promise<{ bills: BillRow[]; nextNumber: number }> {
    return this.request('/bills?all=1');
  }

  /** Undo a sale billed by mistake: stock and dues go back. */
  public async cancelBill(orderId: string): Promise<{ order: Order }> {
    return this.request(`/bills/${orderId}/cancel`, { method: 'POST', body: '{}' });
  }

  /** Numbers the bill on first share and remembers how this customer wants bills. */
  public async shareBill(orderId: string, data: { name?: string; phone?: string; email?: string; via?: BillVia }): Promise<{ number: string; path: string }> {
    return this.request(`/bills/${orderId}/share`, { method: 'POST', body: JSON.stringify(data) });
  }

  public async getBillContact(phone: string): Promise<{ contact: { name?: string; email?: string; via?: BillVia } | null }> {
    return this.request(`/bills/contacts/${encodeURIComponent(phone)}`);
  }

  public async recordBillPayment(orderId: string, amount: number, method: 'UPI' | 'CASH' | 'BANK'): Promise<{ due: number; customerOwes: number }> {
    return this.request(`/bills/${orderId}/payments`, { method: 'POST', body: JSON.stringify({ amount, method }) });
  }

  public async createEstimate(data: {
    lines: { name: string; qty: string; rate?: number; amount: number }[];
    cart?: Record<string, number>;
    total: number;
    customerName?: string;
    customerPhone?: string;
  }): Promise<{ id: string; number: string; path: string }> {
    return this.request('/bills/estimates', { method: 'POST', body: JSON.stringify(data) });
  }

  public async markEstimateBilled(id: string, orderId: string): Promise<{ success: boolean }> {
    return this.request(`/bills/estimates/${id}/converted`, { method: 'POST', body: JSON.stringify({ orderId }) });
  }

  /** period: 'YYYY-MM' for a month, or 'unpaid' for every unpaid bill. */
  public async statementLink(customerId: string, period: string): Promise<{ path: string }> {
    return this.request('/bills/statements', { method: 'POST', body: JSON.stringify({ customerId, period }) });
  }

  /** The page a dues reminder links to: what the customer owes now, with a UPI pay button. */
  public async payLink(customerId: string): Promise<{ path: string }> {
    return this.request('/bills/pay-links', { method: 'POST', body: JSON.stringify({ customerId }) });
  }

  public async getGst(): Promise<{ gst: GstStatus }> {
    return this.request('/gst');
  }

  public async saveGst(data: { on: boolean; scheme?: GstStatus['scheme']; legalName?: string; wholesaleExtra?: boolean; prefix?: string; next?: number }): Promise<{ gst: GstStatus }> {
    return this.request('/gst', { method: 'PUT', body: JSON.stringify(data) });
  }

  /** The same HSN code and rate for one or more products. */
  public async setProductsGst(ids: string[], hsn: string, rate?: number): Promise<{ success: boolean }> {
    return this.request('/gst/products', { method: 'PUT', body: JSON.stringify({ ids, hsn, rate: rate ?? null }) });
  }

  public async getGstInvoice(orderId: string): Promise<{ invoice: GstInvoice }> {
    return this.request(`/gst/invoices/${orderId}`);
  }

  /** Goods came back: makes a credit note. The id is made here, so a retry is safe. */
  public async returnGoods(orderId: string, data: { id: string; lines: { itemId: string; qty: number }[]; restock: boolean; refund: 'CASH' | 'UPI' }): Promise<{ note: { number: string; total: number; path: string; offDues: number; refund: number } }> {
    return this.request(`/gst/invoices/${orderId}/return`, { method: 'POST', body: JSON.stringify(data) });
  }

  /** period: 'YYYY-MM' for a month, 'YYYY-MMq' for the quarter ending in it. */
  public async getGstReport(period: string): Promise<{ report: GstReport }> {
    return this.request(`/gst/report?period=${period}`);
  }

  public async setBillNumbering(next: number): Promise<{ nextNumber: number }> {
    return this.request('/bills/numbering', { method: 'PUT', body: JSON.stringify({ next }) });
  }

  /** Add a product with one pack (or a loose good). */
  public async createRetailProduct(data: {
    name: string;
    nameLocal?: string;
    categoryId: string;
    isLoose?: boolean;
    perKg?: number;
    stockGrams?: number;
    dailyGrams?: number;
    costPerKg?: number;
    hsn?: string;
    gstRate?: number;
    pack?: { size: string; price: number; wholesalePrice?: number; costPrice?: number; stock: number; caseQty?: number; dailyRate?: number };
  }): Promise<{ id: string }> {
    return this.request('/retail/products', { method: 'POST', body: JSON.stringify(data) });
  }

  /** Add received stock (and optionally update cost) to packs / loose goods. */
  public async receiveStock(lines: { packId?: string; productId?: string; qty: number; cost?: number }[]): Promise<{ success: boolean }> {
    return this.request('/retail/stock/receive', { method: 'POST', body: JSON.stringify({ lines }) });
  }

  /** Set stock to what was counted on the shelf (units, or grams for loose). */
  public async countStock(lines: { packId?: string; productId?: string; qty: number }[]): Promise<{ success: boolean }> {
    return this.request('/retail/stock/count', { method: 'POST', body: JSON.stringify({ lines }) });
  }

  public async createCategory(name: string, sortOrder: number): Promise<{ category: { id: string; name: string } }> {
    return this.request('/products/categories', { method: 'POST', body: JSON.stringify({ name, sortOrder }) });
  }

  public async getDailyAnalytics(date?: string): Promise<DailySalesSummary> {
    const query = date ? `?date=${date}` : '';
    return this.request(`/analytics/daily${query}`);
  }

  public async getDayStatus(): Promise<DayStatus> {
    return this.request('/analytics/day-status');
  }

  public async closeDay(input: CloseDayInput): Promise<{ success: boolean; summary: DailySalesSummary; status?: DayStatus }> {
    return this.request('/analytics/close-day', { method: 'POST', body: JSON.stringify(input) });
  }

  public async reopenDay(): Promise<DayStatus> {
    return this.request('/analytics/reopen-day', { method: 'POST', body: '{}' });
  }

  /** Hand over every token still in the queue. */
  public async finishTokens(): Promise<DayStatus> {
    return this.request('/analytics/finish-tokens', { method: 'POST', body: '{}' });
  }

  public async addCashOut(amount: number, reason?: string): Promise<DayStatus> {
    return this.request('/analytics/cash-out', { method: 'POST', body: JSON.stringify({ amount, reason }) });
  }

  public async removeCashOut(id: string): Promise<DayStatus> {
    return this.request(`/analytics/cash-out/${id}`, { method: 'DELETE' });
  }

  /** The Monday-to-Sunday week holding `date`; without one, the week worth opening on. */
  public async getWeek(date?: string): Promise<WeekSummary> {
    return this.request(`/analytics/week${date ? `?date=${date}` : ''}`);
  }

  /** One month (YYYY-MM); without it, the month worth opening on. */
  public async getMonth(month?: string): Promise<MonthSummary> {
    return this.request(`/analytics/month${month ? `?month=${month}` : ''}`);
  }

  /** Everyone who buys here, most visits first. */
  public async getRegulars(): Promise<RegularsSummary> {
    return this.request('/regulars');
  }

  /** What the shop knows about a mobile number, or null. */
  public async lookUpRegular(phone: string): Promise<{ customer: Regular | null }> {
    return this.request(`/regulars/lookup/${encodeURIComponent(phone)}`);
  }

  /** This sale was for this customer. */
  public async saveVisit(data: { orderId: string; phone: string; name?: string; offersOk?: boolean }): Promise<{ customer: Regular }> {
    return this.request('/regulars/visits', { method: 'POST', body: JSON.stringify(data) });
  }

  public async updateRegular(id: string, data: { name?: string; offersOk?: boolean }): Promise<{ success: boolean }> {
    return this.request(`/regulars/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
  }

  /** Note that the owner is writing to them. Refused if they never said yes to messages. */
  public async noteRegularMessage(id: string): Promise<{ sentAt: string }> {
    return this.request(`/regulars/${id}/messages`, { method: 'POST', body: '{}' });
  }

  public async removeRegular(id: string): Promise<{ success: boolean }> {
    return this.request(`/regulars/${id}`, { method: 'DELETE' });
  }

  /** What the shop pays: per piece for a pack, per kg for a loose good. */
  public async setBuyingPrice(id: string, loose: boolean, cost: number): Promise<{ success: boolean }> {
    return this.request('/retail/buying-price', { method: 'PUT', body: JSON.stringify({ id, loose, cost }) });
  }

  public async getSubscription(): Promise<SubscriptionStatus> {
    return this.request('/subscription');
  }

  /** The page where the owner approves automatic renewal. */
  public async startAutopay(plan: 'monthly' | 'annual', tier?: BuyableTier): Promise<{ link: string }> {
    return this.request('/subscription/autopay', { method: 'POST', body: JSON.stringify({ plan, tier }) });
  }

  public async stopAutopay(): Promise<{ success: boolean }> {
    return this.request('/subscription/autopay', { method: 'DELETE' });
  }

  public async submitSubscriptionPayment(
    plan: 'monthly' | 'annual',
    upiReference?: string,
    tier?: BuyableTier
  ): Promise<{ payment: { id: string; plan: string; amount: number; status: string }; message: string }> {
    return this.request('/subscription/submit', {
      method: 'POST',
      body: JSON.stringify({ plan, upiReference, tier }),
    });
  }

  /** Shop bills go to their own path: a server too old to know them answers 404
   *  and they stay on the phone, instead of being saved without stock or dues. */
  public async syncOfflineRecords(payload: SyncPayload, shopBills = false): Promise<SyncResult> {
    return this.request(shopBills ? '/sync/retail' : '/sync', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  public async simulateCustomerQROrder(slug: string, items: { productId: string; quantity: number }[]): Promise<any> {
    const res = await fetch(`${this.baseUrl}/public/stores/${slug}/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items,
        customerName: 'Customer @ Counter',
      }),
    });
    return res.json();
  }
}

export const api = new NativeApiClient();
