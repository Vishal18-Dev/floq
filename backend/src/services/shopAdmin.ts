import crypto from 'crypto';
import { z } from 'zod';
import { UpdateStoreProfileSchema } from '@floq/validation';
import { execute, query, queryOne, transaction } from '../db';
import { HttpError } from '../api/middleware/errorHandler';
import { deleteMerchant } from './accountService';
import { auditLogger } from './auditLogger';
import { hashPin, newUserId } from './authService';
import { onboardMerchant } from './onboarding';
import { realtimeService } from './realtimeService';
import { updateStoreProfile } from './storeProfile';
import { subscriptionService } from './subscriptionService';

// What floq itself can do to shops and their logins, from the owner dashboard.

const DAY = 86400000;
const PhoneField = z.string().trim().transform((v) => v.replace(/\D/g, '').slice(-10)).refine((v) => /^[6-9]\d{9}$/.test(v), 'Enter a valid 10-digit mobile number');
const PinField = z.string().trim().regex(/^\d{4,6}$/, 'PIN must be 4 to 6 digits');
const NameField = z.string().trim().min(1, 'Enter a name').max(60);
const RoleField = z.enum(['MANAGER', 'STAFF']);

const NewShopSchema = z.object({
  storeName: z.string().trim().min(1, 'Enter the shop name').max(80),
  ownerName: NameField,
  phone: PhoneField,
  pin: PinField,
  mode: z.enum(['FOOD', 'RETAIL']),
  city: z.string().trim().max(60).optional(),
  isTest: z.boolean().optional(),
});
const UpdateShopSchema = UpdateStoreProfileSchema.pick({ name: true, city: true, address: true, phone: true }).extend({ isTest: z.boolean().optional() });
const NewPersonSchema = z.object({ name: NameField, phone: PhoneField, role: RoleField, pin: PinField });
const UpdatePersonSchema = z.object({
  name: NameField.optional(),
  phone: PhoneField.optional(),
  role: RoleField.optional(),
  pin: PinField.optional(),
  blocked: z.boolean().optional(),
});
const FreeDaysSchema = z.object({ days: z.coerce.number().int().min(1, 'Give at least 1 day').max(365, 'Give at most 365 days') });

const audit = (storeId: string, action: string, entityType: string, entityId: string, details?: unknown) =>
  auditLogger.log({ actorId: 'FLOQ_ADMIN', storeId, action, entityType, entityId, details });

async function findShop(shopId: string) {
  const shop = await queryOne('SELECT * FROM stores WHERE id = $1', [shopId]);
  if (!shop) throw new HttpError(404, 'SHOP_NOT_FOUND', 'This shop no longer exists.');
  return shop;
}

/** The person and a shop of theirs, for the audit log. */
async function findPerson(personId: string) {
  const person = await queryOne('SELECT * FROM users WHERE id = $1', [personId]);
  const shop = person && (await queryOne('SELECT id FROM stores WHERE merchant_id = $1 ORDER BY created_at LIMIT 1', [person.merchant_id]));
  if (!person || !shop) throw new HttpError(404, 'PERSON_NOT_FOUND', 'This person no longer has a login.');
  return { person, shopId: shop.id as string };
}

async function checkPhoneFree(phone: string, exceptId = '') {
  // Same match as login: older rows may hold +91 in front.
  const taken = await queryOne('SELECT id FROM users WHERE phone LIKE $1 AND id <> $2', [`%${phone}`, exceptId]);
  if (taken) throw new HttpError(409, 'PHONE_TAKEN', 'This number already has a floq login.');
}

export async function getShop(shopId: string) {
  const shop = await findShop(shopId);
  const [people, payments, status] = await Promise.all([
    query('SELECT id, name, phone, role, status, last_active_at FROM users WHERE merchant_id = $1 ORDER BY created_at', [shop.merchant_id]),
    query('SELECT id, plan, tier, amount, upi_reference, status, submitted_at FROM subscription_payments WHERE store_id = $1 ORDER BY submitted_at DESC', [shopId]),
    // Read as is: looking at a shop must not start its free trial.
    queryOne('SELECT store_id FROM subscriptions WHERE store_id = $1', [shopId]).then((row) => (row ? subscriptionService.getStatus(shopId) : null)),
  ]);
  return {
    id: shop.id,
    name: shop.name,
    city: shop.city || '',
    address: shop.address || '',
    phone: String(shop.phone || '').replace(/^\+91/, ''),
    mode: shop.mode,
    isTest: Boolean(shop.is_test),
    joinedAt: shop.created_at,
    subscription: status && { status: status.status, plan: status.plan, tier: status.tier, daysLeft: status.daysLeft, endsAt: status.status === 'active' || status.plan ? status.currentPeriodEnd : status.trialEndsAt },
    people: people.map((p) => ({
      id: p.id,
      name: p.name,
      phone: String(p.phone).replace(/\D/g, '').slice(-10),
      role: p.role,
      blocked: Boolean(p.status && p.status !== 'ACTIVE'),
      lastActiveAt: p.last_active_at || null,
    })),
    payments: payments.map((p) => ({ id: p.id, plan: p.plan, tier: p.tier || null, amount: Number(p.amount), upiReference: p.upi_reference || null, status: p.status, submittedAt: p.submitted_at })),
  };
}

export async function createShop(raw: unknown): Promise<string> {
  const input = NewShopSchema.parse(raw);
  await checkPhoneFree(input.phone);
  const made = await onboardMerchant({
    storeName: input.storeName,
    merchantName: input.ownerName,
    phone: input.phone,
    pin: input.pin,
    mode: input.mode,
    storeType: input.mode === 'RETAIL' ? 'GROCERY' : 'TEA_STALL',
  });
  if (made.alreadyExisted || !made.storeId) throw new HttpError(409, 'PHONE_TAKEN', 'This number already has a floq login.');
  await execute('UPDATE stores SET city = $1, is_test = $2 WHERE id = $3', [input.city || null, Boolean(input.isTest), made.storeId]);
  await audit(made.storeId, 'SHOP_CREATED', 'STORE', made.storeId);
  return made.storeId;
}

export async function updateShop(shopId: string, raw: unknown): Promise<void> {
  const { isTest, ...profile } = UpdateShopSchema.parse(raw);
  await findShop(shopId);
  await updateStoreProfile(shopId, profile);
  if (isTest !== undefined) await execute('UPDATE stores SET is_test = $1 WHERE id = $2', [isTest, shopId]);
  await audit(shopId, 'SHOP_UPDATED', 'STORE', shopId, { fields: Object.keys({ ...profile, ...(isTest === undefined ? {} : { isTest }) }) });
}

/** Free days on top of what the shop has left, or from now if it has run out. */
export async function giveFreeDays(shopId: string, raw: unknown): Promise<string> {
  const { days } = FreeDaysSchema.parse(raw);
  await findShop(shopId);
  await subscriptionService.getStatus(shopId); // makes the row for a shop that has never opened floq
  const end = await transaction(async (client) => {
    const sub = (await client.query('SELECT status, trial_ends_at, current_period_end FROM subscriptions WHERE store_id = $1 FOR UPDATE', [shopId])).rows[0];
    const column = sub.status === 'active' ? 'current_period_end' : 'trial_ends_at';
    const until = new Date(Math.max(sub[column] ? Date.parse(sub[column]) : 0, Date.now()) + days * DAY).toISOString();
    await client.query(`UPDATE subscriptions SET ${column} = $1, updated_at = $2 WHERE store_id = $3`, [until, new Date().toISOString(), shopId]);
    return until;
  });
  await audit(shopId, 'FREE_DAYS_GIVEN', 'STORE', shopId, { days });
  return end;
}

/** Permanent. `confirm` must be the shop's exact name, checked here so no stray call can delete a shop. */
export async function deleteShop(shopId: string, confirm: unknown): Promise<void> {
  const shop = await findShop(shopId);
  if (typeof confirm !== 'string' || confirm.trim() !== String(shop.name).trim()) {
    throw new HttpError(400, 'NAME_MISMATCH', 'Type the shop name exactly as shown to delete it.');
  }
  const people = await query('SELECT id FROM users WHERE merchant_id = $1', [shop.merchant_id]);
  await transaction(async (client) => {
    const { rows } = await client.query('SELECT id FROM stores WHERE merchant_id = $1', [shop.merchant_id]);
    if (rows.length > 1) throw new HttpError(409, 'MORE_SHOPS', 'This owner has more than one shop, and deleting would remove them all.');
    await deleteMerchant(client, shop.merchant_id);
  });
  console.log(`[FLOQ dashboard] shop ${shopId} deleted`);
  people.forEach((p) => realtimeService.disconnectUser(p.id));
}

export async function addPerson(shopId: string, raw: unknown): Promise<void> {
  const input = NewPersonSchema.parse(raw);
  const shop = await findShop(shopId);
  await checkPhoneFree(input.phone);
  const id = await newUserId(input.phone);
  const now = new Date().toISOString();
  await transaction(async (client) => {
    await client.query(
      `INSERT INTO users (id, phone, name, role, merchant_id, store_ids_json, pin_hash, status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'ACTIVE', $8, $8)`,
      [id, input.phone, input.name, input.role, shop.merchant_id, JSON.stringify([shopId]), hashPin(input.pin), now]
    );
    await client.query(`INSERT INTO staff (id, store_id, name, phone, role, status, created_at) VALUES ($1, $2, $3, $4, $5, 'ACTIVE', $6)`, [
      crypto.randomUUID(), shopId, input.name, input.phone, input.role, now,
    ]);
    // An open invite for the same number has nothing left to do.
    await client.query("UPDATE staff_invites SET status = 'REVOKED' WHERE store_id = $1 AND invited_phone = $2 AND status = 'PENDING'", [shopId, input.phone]);
  });
  await audit(shopId, 'MEMBER_ADDED', 'USER', id, { role: input.role });
}

export async function updatePerson(personId: string, raw: unknown): Promise<void> {
  const input = UpdatePersonSchema.parse(raw);
  const { person, shopId } = await findPerson(personId);
  if (input.role && person.role === 'OWNER') throw new HttpError(400, 'OWNER_ROLE', "The owner's role can't be changed.");
  if (input.phone) await checkPhoneFree(input.phone, personId);

  const set: Record<string, unknown> = {};
  if (input.name) set.name = input.name;
  if (input.phone) set.phone = input.phone;
  if (input.role) set.role = input.role;
  if (input.blocked !== undefined) set.status = input.blocked ? 'BLOCKED' : 'ACTIVE';
  if (input.pin) Object.assign(set, { pin_hash: hashPin(input.pin), pin_attempts: 0, pin_locked_until: null });
  if (!Object.keys(set).length) return;
  set.updated_at = new Date().toISOString();

  await transaction(async (client) => {
    const columns = Object.keys(set);
    await client.query(`UPDATE users SET ${columns.map((c, i) => `${c} = $${i + 1}`).join(', ')} WHERE id = $${columns.length + 1}`, [...Object.values(set), personId]);
    await client.query("UPDATE staff SET name = $1, phone = $2, role = $3 WHERE store_id = $4 AND phone = $5 AND status = 'ACTIVE'", [
      input.name || person.name, input.phone || person.phone, input.role || person.role, shopId, person.phone,
    ]);
  });
  await audit(shopId, 'MEMBER_UPDATED', 'USER', personId, { fields: Object.keys(input) });
  // Ending the live stream makes the app reload, so a new role or a block shows at once.
  realtimeService.disconnectUser(personId);
}

export async function removePerson(personId: string): Promise<void> {
  const { person, shopId } = await findPerson(personId);
  if (person.role === 'OWNER') throw new HttpError(400, 'OWNER', "The owner can't be removed. Delete the shop instead.");
  await transaction(async (client) => {
    await client.query('DELETE FROM users WHERE id = $1', [personId]);
    await client.query("UPDATE staff SET status = 'REMOVED' WHERE store_id = $1 AND phone = $2", [shopId, person.phone]);
  });
  await audit(shopId, 'MEMBER_REMOVED', 'USER', personId);
  realtimeService.disconnectUser(personId);
}
