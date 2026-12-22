import crypto from 'crypto';
import { OnboardMerchantSchema } from '@floq/validation';
import { queryOne, transaction } from '../db';
import { HttpError } from '../api/middleware/errorHandler';
import { hashPin, newUserId } from './authService';
import { seedStoreContents } from './storeSeed';
import { uniqueSlug } from './storeProfile';

/**
 * Set up a shop on the owner's behalf: merchant + store (mode, language) +
 * settings (UPI) + owner login with a hashed PIN + catalogue. A number that
 * already has a floq login is left alone and reported as `alreadyExisted`.
 */
export async function onboardMerchant(raw: unknown) {
  const input = OnboardMerchantSchema.parse(raw);
  const cleanPhone = input.phone.replace(/\D/g, '').slice(-10);
  // The app displays only the store/org name, so the owner record and the UPI
  // payee default to storeName — a person name is never required or shown.
  const ownerName = input.merchantName || input.storeName;
  const payeeName = input.upiName || input.storeName;

  if (cleanPhone.length < 10) throw new HttpError(400, 'INVALID_PHONE', 'Mobile number must be a valid 10-digit number');

  const now = new Date().toISOString();
  const slug = await uniqueSlug(input.storeName, `store-${cleanPhone}`);

  const existingUser = await queryOne(
    'SELECT id, merchant_id FROM users WHERE phone = $1 OR phone = $2 OR phone LIKE $3',
    [cleanPhone, `+91${cleanPhone}`, `%${cleanPhone}`]
  );

  if (existingUser) {
    const store = await queryOne('SELECT id, name FROM stores WHERE merchant_id = $1 LIMIT 1', [existingUser.merchant_id]);
    return {
      success: true,
      alreadyExisted: true,
      message: `A merchant with phone ${cleanPhone} is already onboarded. Use the reset-pin endpoint to change the PIN.`,
      merchantId: existingUser.merchant_id,
      storeId: store?.id || null,
      storeName: store?.name || input.storeName,
      userId: existingUser.id,
      phone: cleanPhone,
    };
  }

  const merchantId = `merchant_${slug.replace(/-/g, '_')}_${cleanPhone.slice(-4)}`;
  const storeId = `store_${slug.replace(/-/g, '_')}_${cleanPhone.slice(-4)}`;
  const userId = await newUserId(cleanPhone);
  const pinHash = hashPin(input.pin);
  let seed = { initialCategoryId: '', itemsCreated: 0, packsCreated: 0, customersCreated: 0 };

  await transaction(async (client) => {
    // 1. Merchant
    await client.query(
      `INSERT INTO merchants (id, name, phone, email, status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [merchantId, ownerName, cleanPhone, input.email || null, 'ACTIVE', now, now]
    );

    // 2. Store (with operating mode + bilingual name)
    await client.query(
      `INSERT INTO stores (id, merchant_id, name, name_local, slug, store_type, mode, address, phone, opening_time, closing_time, timezone, status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
      [
        storeId,
        merchantId,
        input.storeName,
        input.storeNameLocal || null,
        slug,
        input.storeType,
        input.mode,
        input.address || null,
        cleanPhone,
        '07:00',
        '23:00',
        'Asia/Kolkata',
        'ACTIVE',
        now,
        now,
      ]
    );

    // 3. Store settings (secondary language + UPI). No demo defaults.
    await client.query(
      `INSERT INTO store_settings (id, store_id, secondary_language, voice_enabled, voice_language, voice_verbosity, typical_prep_time_minutes, ticket_prefix, auto_accept_qr_orders, upi_id, upi_name)
       VALUES ($1, $2, $3, $4, $5, 'BRIEF', $6, '#', false, $7, $8)`,
      [
        crypto.randomUUID(),
        storeId,
        input.secondaryLanguage,
        input.mode === 'FOOD',
        input.secondaryLanguage === 'none' ? 'en-IN' : `${input.secondaryLanguage}-IN`,
        input.typicalPrepTimeMinutes || (input.mode === 'FOOD' ? 6 : 1),
        input.upiId || null,
        payeeName,
      ]
    );

    // 4. Owner user with hashed PIN
    await client.query(
      `INSERT INTO users (id, phone, name, role, merchant_id, store_ids_json, pin_hash, status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        userId,
        cleanPhone,
        ownerName,
        'OWNER',
        merchantId,
        JSON.stringify([storeId]),
        pinHash,
        'ACTIVE',
        now,
        now,
      ]
    );

    // 5. Catalogue, opening stock and credit book (shared with self-serve seed).
    seed = await seedStoreContents(client, storeId, slug, {
      items: input.items,
      customers: input.customers,
      suppliers: input.suppliers,
      initialCategoryName: input.initialCategoryName,
      mode: input.mode,
    });
  });

  return {
    success: true,
    alreadyExisted: false,
    message: `Merchant "${input.storeName}" onboarded in ${input.mode} mode.`,
    merchantId,
    storeId,
    userId,
    phone: cleanPhone,
    mode: input.mode,
    secondaryLanguage: input.secondaryLanguage,
    initialCategoryId: seed.initialCategoryId,
    itemsCreated: seed.itemsCreated,
    packsCreated: seed.packsCreated,
    customersCreated: seed.customersCreated,
  };
}
