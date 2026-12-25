import { z } from 'zod';

// Every string is capped so one request can't carry megabytes of text.
const str = () => z.string().max(500);

export const StoreTypeEnum = z.enum([
  'TEA_STALL',
  'BREAKFAST',
  'FOOD_STALL',
  'JUICE',
  'BAKERY',
  'GROCERY',
  'VEGETABLE',
  'SPECIALTY_VENDOR',
  'LAUNDRY',
  'SALON',
  'OTHER',
]);

export const ProductStationEnum = z.enum([
  'BEVERAGE',
  'HOT_FOOD',
  'GRILL',
  'BAKERY',
  'PACKAGED',
  'GENERAL',
]);

export const OrderSourceEnum = z.enum([
  'STAFF_POS',
  'CUSTOMER_QR',
  'WHATSAPP',
  'DELIVERY',
  'API',
]);

export const OrderStatusEnum = z.enum([
  'NEW',
  'ACCEPTED',
  'PREPARING',
  'READY',
  'COMPLETED',
  'CANCELLED',
]);

export const PaymentStatusEnum = z.enum([
  'PENDING',
  'SUCCESS',
  'FAILED',
  'REFUNDED',
]);

export const PaymentMethodEnum = z.enum(['UPI', 'CASH', 'CREDIT', 'OTHER']);

export const VoiceLanguageEnum = z.enum(['en-IN', 'hi-IN', 'mr-IN', 'ta-IN', 'kn-IN']);
export const VoiceVerbosityEnum = z.enum(['BRIEF', 'DETAILED']);
export const SecondaryLanguageEnum = z.enum(['ta', 'hi', 'mr', 'kn', 'none']);
export const StoreModeEnum = z.enum(['FOOD', 'RETAIL']);

export const StaffRoleEnum = z.enum(['OWNER', 'MANAGER', 'STAFF']);
export const DeviceRoleEnum = z.enum(['VENDOR', 'KITCHEN', 'DISPLAY']);

// Order Item Input. Either a catalogue productId, OR an ad-hoc line
// (name + unitPrice) used by the quick-charge amount pad.
export const OrderItemInputSchema = z
  .object({
    productId: str().optional(),
    // Retail: a specific pack SKU, and the unit it was sold in. GRAM lines
    // (loose goods) carry quantity in grams; UNIT lines carry a count.
    packId: str().optional(),
    sellUnit: z.enum(['UNIT', 'GRAM']).optional(),
    name: str().optional(),
    unitPrice: z.number().nonnegative().optional(),
    quantity: z.number().positive('Quantity must be at least 1'),
    modifiers: z
      .array(
        z.object({
          name: str(),
          priceDelta: z.number().nonnegative(),
        })
      )
      .max(20)
      .optional(),
  })
  .refine((v) => !!v.productId || !!v.packId || (!!v.name && v.unitPrice !== undefined), {
    message: 'Item needs a productId/packId or a name + unitPrice',
  });

// Create Order Schema (Unified for STAFF_POS & CUSTOMER_QR)
export const CreateOrderSchema = z.object({
  id: str().optional(), // Client-generated UUID for offline-first support
  clientOrderId: str().optional(),
  storeId: str().min(1, 'Store ID is required'),
  customerId: str().optional().nullable(),
  customerName: str().optional(),
  customerPhone: str().optional(),
  source: OrderSourceEnum.default('STAFF_POS'),
  items: z.array(OrderItemInputSchema).min(1, 'At least one item is required').max(200),
  discount: z.number().nonnegative().default(0),
  notes: str().optional(),
  paymentMethod: PaymentMethodEnum.optional(),
  immediatePayment: z.boolean().default(false),
  status: OrderStatusEnum.optional(),
  // Retail counter bill / shop order extras.
  isWholesale: z.boolean().optional(),
  creditCustomerId: str().optional().nullable(),
  buyerId: str().optional().nullable(),
  cashTendered: z.number().nonnegative().optional(),
});

export type CreateOrderInput = z.input<typeof CreateOrderSchema>;

// Update Order Status Schema
export const UpdateOrderStatusSchema = z.object({
  status: OrderStatusEnum,
  reason: str().optional(),
});

export type UpdateOrderStatusInput = z.input<typeof UpdateOrderStatusSchema>;

// Payment Schemas
export const CreatePaymentSchema = z.object({
  orderId: str().min(1, 'Order ID is required'),
  method: PaymentMethodEnum,
  amount: z.number().positive('Amount must be positive'),
  provider: str().default('FLOQ_MOCK_PAYMENT'),
  providerReference: str().optional(),
});

export type CreatePaymentInput = z.input<typeof CreatePaymentSchema>;

export const ConfirmPaymentSchema = z.object({
  paymentId: str().min(1, 'Payment ID is required'),
  providerReference: str().optional(),
  status: PaymentStatusEnum.default('SUCCESS'),
});

export type ConfirmPaymentInput = z.input<typeof ConfirmPaymentSchema>;

// Product Schemas
export const CreateProductSchema = z.object({
  name: str().min(1, 'Product name is required'),
  nameLocal: str().optional(),
  categoryId: str().min(1, 'Category ID is required'),
  price: z.number().nonnegative('Price cannot be negative'),
  description: str().optional(),
  imageUrl: str().optional(),
  isAvailable: z.boolean().default(true),
  sortOrder: z.number().int().default(0),
  station: ProductStationEnum.default('GENERAL'),
  prepMinutes: z.number().min(0.5).max(120).nullable().optional(),
});

export type CreateProductInput = z.input<typeof CreateProductSchema>;

export const UpdateProductSchema = CreateProductSchema.partial();
export type UpdateProductInput = z.input<typeof UpdateProductSchema>;

// Category Schemas
export const CreateCategorySchema = z.object({
  name: str().min(1, 'Category name is required'),
  nameLocal: str().optional(),
  sortOrder: z.number().int().default(0),
  isActive: z.boolean().default(true),
});

export type CreateCategoryInput = z.input<typeof CreateCategorySchema>;

// Store & Settings Schemas
export const CreateStoreSchema = z.object({
  merchantId: str().min(1, 'Merchant ID is required'),
  name: str().min(1, 'Store name is required'),
  slug: str().min(1, 'Store slug is required'),
  storeType: StoreTypeEnum.default('TEA_STALL'),
  address: str().optional(),
  phone: str().optional(),
  template: str().optional(),
});

export type CreateStoreInput = z.input<typeof CreateStoreSchema>;

// Service preferences set at onboarding / in Settings. Stored as JSON.
export const ServicePrefsSchema = z.object({
  payFirst: z.boolean().optional(),
  callBy: z.enum(['number', 'name']).optional(),
  service: z.array(str()).max(20).optional(),
  closedDays: z.array(str()).max(7).optional(),
  /** Retail: warn when an item has under this many days of stock left. */
  lowStockDays: z.number().int().min(2).max(14).optional(),
  /** Retail: credit is overdue after this many days. */
  creditTermDays: z.union([z.literal(7), z.literal(15), z.literal(30)]).optional(),
  bill: z
    .object({
      paper: z.enum(['phone', '80', '58']).optional(),
      lang: z.enum(['en', 'hi', 'both']).optional(),
      showLogo: z.boolean().optional(),
      showQr: z.boolean().optional(),
      floqLine: z.boolean().optional(),
      thanks: str().max(80).optional(),
      saved: z.boolean().optional(),
    })
    .optional(),
});
export type ServicePrefsInput = z.input<typeof ServicePrefsSchema>;

export const UpdateStoreSettingsSchema = z.object({
  secondaryLanguage: SecondaryLanguageEnum.optional(),
  voiceEnabled: z.boolean().optional(),
  voiceLanguage: VoiceLanguageEnum.optional(),
  voiceVerbosity: VoiceVerbosityEnum.optional(),
  typicalPrepTimeMinutes: z.number().int().positive().optional(),
  ticketPrefix: str().optional(),
  autoAcceptQrOrders: z.boolean().optional(),
  upiId: str().optional(),
  upiName: str().optional(),
  creditEnabled: z.boolean().optional(),
  defaultCreditLimit: z.number().int().nonnegative().optional(),
  servicePrefs: ServicePrefsSchema.optional(),
  qrEnabled: z.boolean().optional(),
  qrPaused: z.boolean().optional(),
  qrPayAtCounter: z.boolean().optional(),
  qrMaxOpenOrders: z.number().int().min(1).max(200).optional(),
  qrExpiryMinutes: z.number().int().min(3).max(60).optional(),
  qrTickerLine: z.string().max(40).optional(),
  kitchenAuto: z.boolean().optional(),
  kitchenSlots: z.number().int().min(1).max(20).optional(),
  kitchenClearMinutes: z.number().int().min(2).max(60).optional(),
});

/** 15-character GST number, like 29ABCDE1234F1Z5. */
export const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

// "Your shop" in Settings. An empty string clears a field; the name can't be empty.
export const UpdateStoreProfileSchema = z.object({
  name: str().trim().min(1, 'Enter your shop name').max(80).optional(),
  nameLocal: str().trim().max(80).optional(),
  address: str().trim().max(200).optional(),
  city: str().trim().max(60).optional(),
  phone: str().trim().regex(/^(\d{10,11})?$/, 'Enter a 10-digit mobile number, or a landline with its area code').optional(),
  gstin: str().trim()
    .refine((v) => !v || GSTIN_RE.test(v), 'A GSTIN has 15 characters, like 29ABCDE1234F1Z5')
    .optional(),
});
export type UpdateStoreProfileInput = z.output<typeof UpdateStoreProfileSchema>;

// "You" in Settings.
export const UpdateMeSchema = z.object({ name: str().trim().min(1, 'Enter your name').max(60) });

export type UpdateStoreSettingsInput = z.input<typeof UpdateStoreSettingsSchema>;

// Auth Schemas — phone + fixed PIN (no SMS OTP)
export const PinLoginSchema = z.object({
  phone: str().min(10, 'Phone number must be at least 10 digits'),
  pin: str().min(4, 'PIN must be 4 to 6 digits').max(6, 'PIN must be 4 to 6 digits').regex(/^\d+$/, 'PIN must be digits only'),
});
export type PinLoginInput = z.input<typeof PinLoginSchema>;

// Offline Sync Schema. Only the fields sync actually reads are typed; extra
// client fields pass through untouched.
export const SyncOrderSchema = z
  .object({
    id: str(),
    clientOrderId: str().optional(),
    source: OrderSourceEnum.optional(),
    status: OrderStatusEnum.optional(),
    ticketNumber: z.union([str(), z.number()]).transform(String).optional(),
    discount: z.number().nonnegative().optional(),
    notes: str().optional(),
    items: z
      .array(
        z
          .object({
            productId: str().optional(),
            product_id: str().optional(),
            quantity: z.number().positive(),
            modifiers: z.array(z.object({ name: str(), priceDelta: z.number().nonnegative() })).max(20).optional(),
          })
          .passthrough()
      )
      .max(200)
      .optional(),
  })
  .passthrough();

export const SyncRecordSchema = z.object({
  id: str(),
  clientOrderId: str().optional(),
  storeId: str(),
  order: SyncOrderSchema,
  payment: z.object({ method: PaymentMethodEnum.optional() }).passthrough().optional(),
  clientTimestamp: str(),
});

export const SyncPayloadSchema = z.object({
  storeId: str(),
  // A canteen phone offline through a lunch rush can hold several hundred sales;
  // the app sends them in batches, but older app builds send the whole queue.
  records: z.array(SyncRecordSchema).max(1000),
});

export type SyncPayloadInput = z.input<typeof SyncPayloadSchema>;

// A single catalogue item supplied at onboarding time (bilingual).
// A pack size within a retail item (prices in rupees, stock in units).
export const OnboardPackSchema = z.object({
  size: str().min(1, 'Pack size is required'),
  price: z.number().nonnegative(),
  wholesalePrice: z.number().nonnegative().optional(),
  costPrice: z.number().nonnegative().optional(),
  stock: z.number().int().nonnegative().default(0),
  caseQty: z.number().int().positive().optional(),
  dailyRate: z.number().nonnegative().optional(),
  expiryNote: str().optional(),
});
export type OnboardPackInput = z.input<typeof OnboardPackSchema>;

export const OnboardItemSchema = z.object({
  name: str().min(1, 'Item name is required'),
  nameLocal: str().optional(),
  // Flat price for a simple/FOOD item. Packed retail items leave this 0 and
  // carry their prices on each pack instead.
  price: z.number().nonnegative('Price cannot be negative').default(0),
  category: str().optional(),
  station: ProductStationEnum.optional(),
  // Retail pack sizes. Omit for a flat item or a loose good.
  packs: z.array(OnboardPackSchema).max(20).optional(),
  // Retail loose good (sold by weight). stockKg/dailyKg convert to grams.
  isLoose: z.boolean().optional(),
  perKg: z.number().nonnegative().optional(),
  stockKg: z.number().nonnegative().optional(),
  dailyKg: z.number().nonnegative().optional(),
});
export type OnboardItemInput = z.input<typeof OnboardItemSchema>;

// A credit account to seed at onboarding (an existing khata), with an optional
// opening balance aged by oldestDueDays.
export const OnboardCustomerSchema = z.object({
  name: str().min(1, 'Customer name is required'),
  kind: z.enum(['SHOP', 'REGULAR']).default('REGULAR'),
  phone: str().optional(),
  creditLimit: z.number().nonnegative().default(0),
  owes: z.number().nonnegative().default(0),
  oldestDueDays: z.number().int().nonnegative().optional(),
});
export type OnboardCustomerInput = z.input<typeof OnboardCustomerSchema>;

// Admin White-Glove Merchant Onboarding Schema
export const OnboardMerchantSchema = z.object({
  // Optional: the app only ever displays the store/org name. When omitted the
  // owner record and UPI payee both fall back to storeName, so onboarding never
  // needs a separate person name.
  merchantName: str().min(1).optional(),
  phone: str().min(10, '10-digit mobile number required'),
  pin: str().min(4, 'PIN must be 4 to 6 digits').max(6).regex(/^\d+$/, 'PIN must be digits only'),
  email: str().email().optional().nullable(),
  storeName: str().min(1, 'Store name is required'),
  storeNameLocal: str().optional(),
  storeType: StoreTypeEnum.default('TEA_STALL'),
  mode: StoreModeEnum.default('FOOD'),
  secondaryLanguage: SecondaryLanguageEnum.default('hi'),
  address: str().optional(),
  upiId: str().optional(),
  upiName: str().optional(),
  typicalPrepTimeMinutes: z.number().int().positive().optional(),
  initialCategoryName: str().default('General'),
  items: z.array(OnboardItemSchema).max(1000).optional(),
  // Retail: default reorder supplier per category name, and the opening credit book.
  suppliers: z.record(str()).optional(),
  customers: z.array(OnboardCustomerSchema).max(2000).optional(),
});

export type OnboardMerchantInput = z.input<typeof OnboardMerchantSchema>;

// Self-serve signup (public). Phone comes from the verified Firebase OTP token,
// not the body. The account is created with its identity here; the catalogue,
// opening stock and credit book are seeded afterwards via /api/stores/seed (the
// wizard runs while authenticated). The PIN is set after onboarding as the
// device quick-unlock, so it is optional here.
export const SelfSignupSchema = z.object({
  idToken: z.string().min(1, 'OTP token is required').max(4096), // Firebase ID tokens are ~1KB; str() caps at 500
  storeName: str().min(1, 'Store name is required'),
  storeNameLocal: str().optional(),
  ownerName: str().min(1).optional(),
  storeType: StoreTypeEnum.default('GROCERY'),
  mode: StoreModeEnum.default('RETAIL'),
  secondaryLanguage: SecondaryLanguageEnum.default('hi'),
  city: str().optional(),
  upiId: str().optional(),
  imageUrl: str().url().optional(),
  pin: str().min(4, 'PIN must be 4 to 6 digits').max(6).regex(/^\d+$/, 'PIN must be digits only').optional(),
});

export type SelfSignupInput = z.input<typeof SelfSignupSchema>;

// Seed an authenticated store with catalogue, opening stock and credit book.
// Reuses the onboarding item/customer shapes. The store is derived from the
// session, never the body.
export const StoreSeedSchema = z.object({
  items: z.array(OnboardItemSchema).max(1000).optional(),
  customers: z.array(OnboardCustomerSchema).max(2000).optional(),
  suppliers: z.record(str()).optional(),
  initialCategoryName: str().optional(),
  // Store-level answers captured in the wizard.
  gstin: str().optional(),
  openingTime: str().optional(),
  closingTime: str().optional(),
  creditEnabled: z.boolean().optional(),
  defaultCreditLimit: z.number().int().nonnegative().optional(),
  servicePrefs: ServicePrefsSchema.optional(),
});
export type StoreSeedInput = z.input<typeof StoreSeedSchema>;

// Owner creates a staff invite for a mobile number + role.
export const CreateInviteSchema = z.object({
  phone: str().regex(/^[6-9]\d{9}$/, 'Enter a valid 10-digit mobile number'),
  role: z.enum(['MANAGER', 'STAFF']).default('STAFF'),
  title: str().max(40).optional(),
});
export type CreateInviteInput = z.input<typeof CreateInviteSchema>;

// Owner changes what someone on the team can do.
export const UpdateMemberSchema = z.object({ role: z.enum(['MANAGER', 'STAFF']) });

// Invitee accepts an invite: verified by OTP for the invited number.
export const AcceptInviteSchema = z.object({
  idToken: z.string().min(1, 'OTP token is required').max(4096), // Firebase ID tokens are ~1KB; str() caps at 500
  name: str().min(1).optional(),
});
export type AcceptInviteInput = z.input<typeof AcceptInviteSchema>;
