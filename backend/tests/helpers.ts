import jwt from 'jsonwebtoken';
import { JWTPayload } from '@floq/types';
import { config } from '../src/config';
import { query } from '../src/db';

// Seeded owner logins (src/db/seed.ts): the auth middleware rejects tokens for users that don't exist.
const SEED_OWNER: Record<string, string> = {
  merchant_sharma_01: 'user_sharma_owner',
  merchant_chaipoint_02: 'user_chaipoint_owner',
  merchant_nila_03: 'user_nila_owner',
};

export function getTestAuthHeader(merchantId = 'merchant_sharma_01', storeId = 'store_sharma_01') {
  const payload: JWTPayload = {
    userId: SEED_OWNER[merchantId] || `user_${merchantId}`,
    phone: '9876543210',
    merchantId,
    storeIds: [storeId],
    role: 'OWNER',
  };
  const token = jwt.sign(payload, config.jwtSecret);
  return {
    Authorization: `Bearer ${token}`,
    'x-store-id': storeId,
  };
}

/** A login on the seeded shop with this role. The server reads the role from the database, not the token. */
export async function getTeamAuthHeader(merchantId: string, storeId: string, role: 'MANAGER' | 'STAFF') {
  const userId = `user_${merchantId}_${role}`;
  await query('DELETE FROM users WHERE id = $1', [userId]);
  await query(
    `INSERT INTO users (id, phone, name, role, merchant_id, store_ids_json, status, created_at)
     VALUES ($1, $1, $2, $2, $3, $4, 'ACTIVE', $5)`,
    [userId, role, merchantId, JSON.stringify([storeId]), new Date().toISOString()]
  );
  const token = jwt.sign({ userId, phone: userId, merchantId, storeIds: [storeId], role } as JWTPayload, config.jwtSecret);
  return { Authorization: `Bearer ${token}`, 'x-store-id': storeId };
}
