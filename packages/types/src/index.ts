/**
 * FLOQ Shared Domain Types & Enums
 * Single source of truth for Vendor App, Customer PWA, Kitchen Display, Admin, and Shared Backend.
 */

export type MerchantStatus = 'ACTIVE' | 'SUSPENDED';

export interface Merchant {
  id: string;
  name: string;
  phone: string;
  email?: string;
  status: MerchantStatus;
  createdAt: string;
  updatedAt: string;
}

export type StoreType =
  | 'TEA_STALL'
  | 'BREAKFAST'
  | 'FOOD_STALL'
  | 'JUICE'
  | 'BAKERY'
  | 'GROCERY'
  | 'VEGETABLE'
  | 'SPECIALTY_VENDOR'
  | 'LAUNDRY'
  | 'SALON'
  | 'OTHER';

export type StoreStatus = 'ACTIVE' | 'INACTIVE' | 'CLOSED_TEMPORARILY';

/**
 * Operating mode drives the whole UX:
 * - FOOD: made-to-order counter with a live queue, prep timers, tokens and
 *   optional voice call-outs (tea stall, breakfast joint).
 * - RETAIL: sell → charge → receipt, no kitchen queue (reseller / distributor
 *   of packaged goods). Orders complete instantly at charge time.
 */
export type StoreMode = 'FOOD' | 'RETAIL';

export interface Store {
  id: string;
  merchantId: string;
  name: string;
  nameLocal?: string;
  slug: string;
  storeType: StoreType;
  mode: StoreMode;
  address?: string;
  city?: string;
  imageUrl?: string;
  phone?: string;
  openingTime?: string;
  closingTime?: string;
  /** GSTIN, when registered — prints on wholesale tax invoices. */
  gstin?: string;
  timezone: string;
  status: StoreStatus;
  createdAt: string;
  updatedAt: string;
}

export type StaffRole = 'OWNER' | 'MANAGER' | 'STAFF';
export type StaffStatus = 'ACTIVE' | 'INACTIVE';

export interface Staff {
  id: string;
  storeId: string;
  name: string;
  phone: string;
  role: StaffRole;
  status: StaffStatus;
  createdAt: string;
}

export type DeviceRole = 'VENDOR' | 'KITCHEN' | 'DISPLAY';

export interface Device {
  id: string;
  storeId: string;
  name: string;
  role: DeviceRole;
  lastActiveAt?: string;
  createdAt: string;
}

export interface Category {
  id: string;
  storeId: string;
  name: string;
  nameLocal?: string;
  sortOrder: number;
  isActive: boolean;
  /** Default supplier for one-tap reorder (retail stores). */
  supplier?: string;
  createdAt: string;
}

export type ProductStation = 'BEVERAGE' | 'HOT_FOOD' | 'GRILL' | 'BAKERY' | 'PACKAGED' | 'GENERAL';

export interface ProductModifier {
  id: string;
  productId: string;
  name: string;
  priceDelta: number;
  isAvailable: boolean;
}

export interface ProductInventorySummary {
  currentStock: number;
  lowStockThreshold: number;
  unit: string;
}

/**
 * A sellable pack size of a packed product (e.g. "500 ml", "1 L"). Each pack is
 * its own SKU with its own counter price, wholesale price, cost, live stock and
 * daily sales rate (used for days-left estimates).
 */
export interface ProductPack {
  id: string;
  productId: string;
  storeId: string;
  size: string;
  price: number;
  wholesalePrice?: number;
  costPrice?: number;
  stock: number;
  /** Units per case, for wholesale shop orders. */
  caseQty?: number;
  /** Average units sold per day, for days-left. */
  dailyRate: number;
  /** Free-text expiry warning, e.g. "6 expire in 12 days". */
  expiryNote?: string;
  sortOrder: number;
}

export interface Product {
  id: string;
  storeId: string;
  categoryId: string;
  name: string;
  nameLocal?: string;
  description?: string;
  /** Base price; for packed products this is 0 and packs carry the prices. */
  price: number;
  imageUrl?: string;
  isAvailable: boolean;
  sortOrder: number;
  station: ProductStation;
  /** Usual cooking time in minutes (food). Empty = the shop's usual time. */
  prepMinutes?: number | null;
  /** Cooking time floq learned from the owner's Ready taps. */
  learnedPrepMinutes?: number;
  modifiers?: ProductModifier[];
  inventory?: ProductInventorySummary;
  /** Pack sizes for a packed product (empty for loose goods). */
  packs?: ProductPack[];
  /** Sold loose by weight rather than in packs. */
  isLoose?: boolean;
  /** Loose price per kg. */
  perKg?: number;
  /** For GST invoices. */
  hsn?: string;
  gstRate?: number;
  /** Loose buying price per kg. */
  costPerKg?: number;
  /** Loose stock in grams. */
  stockGrams?: number;
  /** Loose average sold per day, in grams. */
  dailyGrams?: number;
  createdAt: string;
  updatedAt: string;
}

export type CreditCustomerKind = 'SHOP' | 'REGULAR';

/** A shop or regular who buys on credit against a limit. */
export interface CreditCustomer {
  id: string;
  storeId: string;
  name: string;
  kind: CreditCustomerKind;
  phone?: string;
  /** For GST invoices. A registered buyer's state is the first two digits of the GSTIN. */
  gstin?: string;
  address?: string;
  stateCode?: string;
  creditLimit: number;
  /** Denormalised balance (sum of the dues ledger). */
  owes: number;
  /** Timestamp of the oldest unpaid charge, for ageing. */
  oldestDueAt?: string;
  createdAt: string;
}

export type DueEntryKind = 'CHARGE' | 'PAYMENT' | 'RETURN';

/** One line of the credit ledger: a credit sale (CHARGE) or a repayment (PAYMENT). */
export interface DueEntry {
  id: string;
  storeId: string;
  customerId: string;
  orderId?: string;
  kind: DueEntryKind;
  /** Positive = charged to the account, negative = paid off. */
  amount: number;
  note?: string;
  businessDate?: string;
  createdAt: string;
}

export interface InventoryItem {
  id: string;
  storeId: string;
  productId: string;
  currentStock: number;
  lowStockThreshold: number;
  unit: string;
  updatedAt: string;
}

export interface Customer {
  id: string;
  storeId: string;
  name?: string;
  phone?: string;
  createdAt: string;
}

export type OrderSource = 'STAFF_POS' | 'CUSTOMER_QR' | 'WHATSAPP' | 'DELIVERY' | 'API';

export type OrderStatus =
  | 'NEW'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'READY'
  | 'COMPLETED'
  | 'CANCELLED';

export type PaymentStatus = 'PENDING' | 'SUCCESS' | 'FAILED' | 'REFUNDED';
export type PaymentMethod = 'UPI' | 'CASH' | 'CREDIT' | 'OTHER';

/** How a counter bill was settled. */
export type SellUnit = 'UNIT' | 'GRAM';

export interface OrderItemModifierSnapshot {
  name: string;
  priceDelta: number;
}

export interface OrderItem {
  id: string;
  orderId: string;
  productId: string;
  /** Pack sold, when the line is a packed SKU. */
  packId?: string;
  /** UNIT for packs/food, GRAM for loose goods sold by weight. */
  sellUnit?: SellUnit;
  productNameSnapshot: string;
  unitPriceSnapshot: number;
  /** Cost at sale time, snapshotted for profit reporting. */
  costSnapshot?: number;
  quantity: number;
  modifiers?: OrderItemModifierSnapshot[];
  subtotal: number;
}

export interface Order {
  id: string;
  clientOrderId?: string;
  storeId: string;
  businessDate?: string;
  customerId?: string | null;
  customerName?: string;
  customerPhone?: string;
  source: OrderSource;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  /** How the bill was settled (retail). */
  payMethod?: PaymentMethod;
  /** Wholesale shop order rather than a walk-in counter bill. */
  isWholesale?: boolean;
  /** Account the bill went on, for credit sales / shop invoices. */
  creditCustomerId?: string | null;
  /** Shop-order invoice number (FL-0231 ...). */
  invoiceNumber?: string;
  /** Cash handed over, for change calculation. */
  cashTendered?: number;
  /** Customer QR order: pays by UPI on their phone, or at the counter. */
  qrPayMode?: 'UPI' | 'COUNTER';
  /** Exact UPI amount asked of a QR customer (total + a few paise). */
  qrExpectedAmount?: number;
  /** When an unpaid / unaccepted QR order lapses. */
  expiresAt?: string;
  ticketNumber: string;
  subtotal: number;
  discount: number;
  /** GST added on top of the lines (shops that quote prices plus GST), with the round-off. */
  taxAdded?: number;
  total: number;
  notes?: string;
  items: OrderItem[];
  createdAt: string;
  acceptedAt?: string | null;
  preparingAt?: string | null;
  readyAt?: string | null;
  completedAt?: string | null;
  cancelledAt?: string | null;
  /** Why it was cancelled; QR_EXPIRED = a QR order nobody paid in time. */
  cancellationReason?: string;
  /** Kitchen autopilot: when this order should be ready. */
  readyEta?: string;
  /** Extra minutes the kitchen asked for on this order. */
  extraMinutes?: number;
  /** Who called it ready: the owner's tap, or the autopilot's timer. */
  readyBy?: 'TAP' | 'AUTO';
}

export interface Payment {
  id: string;
  orderId: string;
  provider: string;
  method: PaymentMethod;
  status: PaymentStatus;
  amount: number;
  providerReference?: string;
  createdAt: string;
  updatedAt: string;
}

export interface QueueTicket {
  id: string;
  orderId: string;
  storeId: string;
  ticketNumber: string;
  createdAt: string;
  calledAt?: string | null;
  readyAt?: string | null;
  completedAt?: string | null;
}

export type VoiceLanguage = 'en-IN' | 'hi-IN' | 'mr-IN' | 'ta-IN' | 'kn-IN';
export type VoiceVerbosity = 'BRIEF' | 'DETAILED';

/** Second language shown alongside English throughout the UI. */
export type SecondaryLanguage = 'ta' | 'hi' | 'mr' | 'kn' | 'none';

export interface StoreSettings {
  id: string;
  storeId: string;
  secondaryLanguage: SecondaryLanguage;
  voiceEnabled: boolean;
  voiceLanguage: VoiceLanguage;
  voiceVerbosity: VoiceVerbosity;
  typicalPrepTimeMinutes: number;
  ticketPrefix: string;
  autoAcceptQrOrders: boolean;
  upiId?: string;
  upiName?: string;
  /** Set when the shop issues GST invoices. wholesaleExtra: shop orders are quoted plus GST. */
  gst?: { scheme: 'REGULAR' | 'COMPOSITION'; wholesaleExtra: boolean };
  /** Retail: whether credit (udhaar) is offered. Off hides Dues + the on-credit
   *  pay option everywhere. */
  creditEnabled: boolean;
  /** Suggested credit limit (₹) for a new customer. */
  defaultCreditLimit?: number;
  /** Food: onboarding preferences the queue can grow into (pay-first, call-by,
   *  order types, closed days). */
  servicePrefs?: ServicePrefs;
  /** QR ordering: customers order from the shop's QR page (/o/<slug>). */
  qrEnabled?: boolean;
  /** Ordering stays on but the page shows "order at the counter" for now. */
  qrPaused?: boolean;
  /** Paused by closing the day: QR orders come back by themselves at this time (ISO). */
  qrPausedUntil?: string;
  /** Offer "pay at the counter" under the UPI slider. */
  qrPayAtCounter?: boolean;
  /** Above this many open QR orders the page says "order at the counter". */
  qrMaxOpenOrders?: number;
  /** Unpaid / unaccepted QR orders are cancelled after this many minutes. */
  qrExpiryMinutes?: number;
  /** Owner's own line in the menu ticker (40 characters). */
  qrTickerLine?: string;
  /** Kitchen autopilot: orders start, turn ready and clear on their own. */
  kitchenAuto?: boolean;
  /** How many orders the kitchen makes at the same time. */
  kitchenSlots?: number;
  /** Ready orders leave the queue after this many minutes. */
  kitchenClearMinutes?: number;
}

export interface ServicePrefs {
  /** Collect payment before handing a token, vs settle after eating. */
  payFirst?: boolean;
  /** Call a ready order by its token number or the customer's name. */
  callBy?: 'number' | 'name';
  /** Order types taken: parcel / dine-in / phone. */
  service?: string[];
  /** Weekdays the counter is closed (Mon…Sun). */
  closedDays?: string[];
  /** Retail: warn when an item has under this many days of stock left (default 5). */
  lowStockDays?: number;
  /** Retail: credit is overdue after this many days (default 30). */
  creditTermDays?: number;
  /** How shared bills look (bill layout screen). */
  bill?: BillLayout;
}

/** Bill layout: paper width, label language and the optional parts. */
export interface BillLayout {
  /** 'phone' = A4/phone PDF; '80' / '58' = thermal roll width in mm. */
  paper?: 'phone' | '80' | '58';
  lang?: 'en' | 'hi' | 'both';
  showLogo?: boolean;
  showQr?: boolean;
  /** "Made with floq" line; only the yearly plan may turn it off. */
  floqLine?: boolean;
  thanks?: string;
  /** Set once the owner has saved a layout (setup checklist). */
  saved?: boolean;
}

export type StaffInviteRole = 'MANAGER' | 'STAFF';
export type StaffInviteStatus = 'PENDING' | 'ACCEPTED' | 'EXPIRED' | 'REVOKED';

/** An invitation for a helper to join a store with a role. Single-use,
 *  phone-gated, expires in 7 days. */
export interface StaffInvite {
  id: string;
  storeId: string;
  merchantId: string;
  code: string;
  invitedPhone?: string;
  role: StaffInviteRole;
  /** Display label shown to the invitee (Clerk / Manager / Counter / Kitchen). */
  title?: string;
  status: StaffInviteStatus;
  expiresAt: string;
  createdAt: string;
}

export interface TopProductMetric {
  productId: string;
  name: string;
  quantity: number;
  revenue: number;
}

export interface HourlyMetric {
  hour: number;
  orderCount: number;
  revenue: number;
}

export interface DailySalesSummary {
  date: string;
  revenue: number;
  orders: number;
  averageOrderValue: number;
  upiRevenue: number;
  cashRevenue: number;
  otherRevenue: number;
  /** Retail: revenue booked on credit today (sales + shop invoices on account). */
  creditRevenue?: number;
  /** Retail: profit today on items with a buying price. Empty when none sold has one. */
  grossProfit?: number;
  /** Retail: items sold today that profit leaves out, because they have no buying price. */
  itemsWithoutCost?: number;
  /** Retail: money collected against the dues ledger today. */
  duesCollected?: number;
  topProducts: TopProductMetric[];
  peakHour: number | null;
  hourlyDistribution: HourlyMetric[];
  averagePreparationMinutes: number;
  delayedOrdersCount: number;
}

/** An item sold without a buying price. `id` is the pack, or the product for loose goods. */
export interface MissingCost {
  id: string;
  name: string;
  loose: boolean;
  sold: number;
}

/** Stock nobody bought for 30 days. `stock` is grams for loose goods. */
export interface SlowItem {
  id: string;
  name: string;
  loose: boolean;
  stock: number;
  /** At the buying price; null when it isn't known. */
  value: number | null;
}

export interface MonthSummary {
  /** YYYY-MM */
  month: string;
  start: string;
  end: string;
  current: boolean;
  hasEarlier: boolean;
  revenue: number;
  orders: number;
  /** Every day of the month, including the ones still to come. */
  days: { businessDate: string; revenue: number }[];
  /** The month before, up to the same day and time while this month runs. */
  previous: { revenue: number; orders: number; end: string } | null;
  top: TopProductMetric[];
  /** Retail only, like dues and slow. */
  profit?: { profit: number | null; onSales: number; missing: MissingCost[] };
  dues?: { given: number; collected: number; owedNow: number };
  slow?: { count: number; value: number; items: SlowItem[] };
}

/** One day of the Week view. */
export interface WeekDay {
  businessDate: string;
  revenue: number;
  orders: number;
  /** Still to come: drawn as an empty slot, not as a day with no sales. */
  future?: boolean;
  expectedCash?: number;
  countedCash?: number;
}

/** An item's sales this week against the same stretch of last week. */
export interface ItemChange {
  name: string;
  /** Pieces or packs; grams for loose goods. */
  now: number;
  before: number;
  unit: 'UNIT' | 'GRAM';
}

/** Something worth telling the owner. The app writes the words. */
export type WeekFinding =
  | { kind: 'QUIET_HOURS'; from: number; to: number; perHour: number; otherPerHour: number }
  | { kind: 'BUSY_HOURS'; weekday: number; from: number; to: number; perHour: number }
  | { kind: 'ITEM_DOWN'; name: string; now: number; before: number; unit: 'UNIT' | 'GRAM' }
  | { kind: 'BEST_DAY'; businessDate: string; revenue: number };

/** QR customers who came back. Phones are counted, not people, so it is always a little low. */
export type ReturningCustomers =
  | { ready: false; readyOn: string }
  | { ready: true; customers: number; returned: number; missingRegulars: number };

/** Somebody who buys at a shop: saved by phone after a sale, or a Dues account. */
export interface Regular {
  id: string;
  name?: string;
  /** 10 digits. Missing for a Dues account without a mobile number. */
  phone?: string;
  /** Has a credit account in Dues. */
  account: boolean;
  /** They said yes to messages from this shop. */
  offersOk: boolean;
  /** Days they bought something in the last year; two bills in one day are one visit. */
  visits: number;
  /** Business date of the last one. */
  lastVisit?: string;
  daysSince?: number;
  /** Rupees in the last year. Left out for the counter's lookup. */
  spent?: number;
  /** Up to two items they keep buying. */
  usual: string[];
  /** Three visits or more. */
  regular: boolean;
  /** A regular who has been away much longer than usual. */
  quiet: boolean;
  /** The last time the owner wrote to them from floq (ISO). */
  messagedAt?: string;
}

/** GET /api/regulars. winBack: quiet regulars written to in the last 60 days, and how many bought again within 30 days. */
export interface RegularsSummary {
  customers: Regular[];
  winBack: { messaged: number; cameBack: number };
}

/** GET /api/analytics/week. Weeks run Monday to Sunday, in 4 am business days. */
export interface WeekSummary {
  start: string;
  end: string;
  current: boolean;
  /** False on the shop's first week, so the app hides the back arrow. */
  hasEarlier: boolean;
  revenue: number;
  orders: number;
  days: WeekDay[];
  /** The week before, up to the same moment. Null until there is a full week to compare with. */
  previous: { revenue: number; orders: number } | null;
  up: ItemChange[];
  down: ItemChange[];
  findings: WeekFinding[];
  /** Average bills an hour over the last 4 weeks: [Monday..Sunday][0..23]. Null under two weeks of sales. */
  hours: number[][] | null;
  /** Null when the shop has no, or too few, QR customers this week. */
  returning: ReturningCustomers | null;
}

/** One "cash taken out" note: money that left the box during the day. */
export interface CashOut {
  id: string;
  amount: number;
  reason?: string;
  createdAt: string;
}

/** A token still open when the owner closes the day. */
export interface OpenToken {
  id: string;
  ticketNumber: string;
  status: OrderStatus;
  total: number;
  items: string;
  /** Older than today: left over from an earlier day. */
  carried: boolean;
}

/** Everything the end-of-day wrap-up needs, in one answer. */
export interface DayStatus {
  businessDate: string;
  carriedOverTokens: number;
  closed: boolean;
  closure: {
    closedAt: string;
    expectedCash?: number;
    countedCash?: number;
    keptForTomorrow?: number;
    /** Sales made after the day was closed. */
    ordersSince: number;
    revenueSince: number;
  } | null;
  cash: { opening: number; sales: number; dues: number; takenOut: number; expected: number };
  cashOuts: CashOut[];
  openTokens: OpenToken[];
  /** The same weekday last week, when the shop sold anything then. */
  lastWeek: { businessDate: string; revenue: number; orders: number } | null;
  qr: { enabled: boolean; paused: boolean; pausedUntil?: string; resumesAt: string };
}

export interface PublicStoreInfo {
  id: string;
  name: string;
  slug: string;
  storeType: StoreType;
  address?: string;
  phone?: string;
  openingTime?: string;
  closingTime?: string;
  upiId?: string;
  upiName?: string;
  typicalPrepTimeMinutes: number;
}

export interface PublicCategoryWithProducts {
  category: Category;
  products: Product[];
}

export interface UserSession {
  userId: string;
  phone: string;
  name: string;
  merchantId: string;
  storeIds: string[];
  role: StaffRole;
  token: string;
  expiresAt: string;
}

export interface JWTPayload {
  userId: string;
  phone: string;
  merchantId: string;
  storeIds: string[];
  role: StaffRole;
  iat?: number;
  exp?: number;
}

export interface AuditLog {
  id: string;
  actorId: string;
  actorRole: StaffRole;
  storeId: string;
  action: string;
  entityType: string;
  entityId: string;
  detailsJson?: string;
  createdAt: string;
}

export type RealtimeEventType =
  | 'CONNECTED'
  | 'ORDER_CREATED'
  | 'ORDER_UPDATED'
  | 'ORDER_CANCELLED'
  | 'QUEUE_UPDATED'
  | 'PAYMENT_UPDATED'
  | 'STOCK_ALERT';

export interface RealtimeEvent {
  eventId: string;
  type: RealtimeEventType;
  storeId: string;
  timestamp: string;
  order?: Order;
  payment?: Payment;
  previousStatus?: OrderStatus;
  [key: string]: any;
}

export interface SyncRecord {
  id: string;
  clientOrderId?: string;
  storeId: string;
  order: Order;
  payment?: Payment;
  clientTimestamp: string;
}

export interface SyncPayload {
  storeId: string;
  records: SyncRecord[];
}

export interface SyncResult {
  syncedOrderIds: string[];
  failedOrderIds: { id: string; reason: string }[];
  serverTimestamp: string;
}

