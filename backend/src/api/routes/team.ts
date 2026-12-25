import { Router, Response } from 'express';
import crypto from 'crypto';
import { CreateInviteSchema, UpdateMemberSchema } from '@floq/validation';
import { AuthenticatedRequest, requireRole } from '../middleware/auth';
import { BASIC_HELPERS } from '../../services/plans';
import { subscriptionService } from '../../services/subscriptionService';
import { effectiveStatus } from './invites';
import { query, queryOne, transaction } from '../../db';
import { auditLogger } from '../../services/auditLogger';
import { realtimeService } from '../../services/realtimeService';

const router = Router();

// Unambiguous alphabet (no I/O/0/1). ponytail: short, phone-gated, single-use,
// 7-day invite code — lengthen the random part if invites ever go public.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function genCode(): string {
  let c = 'FLQ';
  for (let i = 0; i < 3; i++) c += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return c;
}

function mapInvite(row: any) {
  return {
    id: row.id,
    storeId: row.store_id,
    merchantId: row.merchant_id,
    code: row.code,
    invitedPhone: row.invited_phone || undefined,
    role: row.role,
    title: row.title || undefined,
    status: effectiveStatus(row),
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  };
}

function mapMember(row: any) {
  return { id: row.id, phone: row.phone, name: row.name, role: row.role, lastActiveAt: row.last_active_at || undefined };
}

// POST /api/team/invites — owner/manager invites a helper by mobile + role.
router.post('/invites', requireRole('OWNER', 'MANAGER'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const input = CreateInviteSchema.parse(req.body);
    if (input.role === 'MANAGER' && req.userRole !== 'OWNER') {
      res.status(403).json({ error: 'FORBIDDEN_ROLE', message: 'Only the owner can add a manager' });
      return;
    }
    const store = await queryOne('SELECT id, merchant_id FROM stores WHERE id = $1', [req.storeId]);
    if (!store) {
      res.status(404).json({ error: 'STORE_NOT_FOUND', message: 'Store not found' });
      return;
    }
    const phone = input.phone.replace(/\D/g, '').slice(-10);

    // Can't invite the owner's own number, or a number already on the store.
    const owner = await queryOne('SELECT phone FROM users WHERE id = $1', [req.userId]);
    if (owner && String(owner.phone).replace(/\D/g, '').slice(-10) === phone) {
      res.status(400).json({ error: 'OWN_NUMBER', message: "That's your own number — you're already the owner." });
      return;
    }
    const existingMember = await queryOne(
      'SELECT id FROM users WHERE (phone = $1 OR phone LIKE $2) AND merchant_id = $3',
      [phone, `%${phone}`, store.merchant_id]
    );
    if (existingMember) {
      res.status(409).json({ error: 'ALREADY_MEMBER', message: 'This number is already on your team.' });
      return;
    }
    const title = input.title || (input.role === 'MANAGER' ? 'Manager' : 'Staff');
    // One live invite per number: asking again keeps the code, takes the role
    // chosen now and runs for another 7 days. An expired one is replaced.
    const pending = await queryOne(
      "SELECT * FROM staff_invites WHERE store_id = $1 AND invited_phone = $2 AND status = 'PENDING'",
      [store.id, phone]
    );
    if (pending && effectiveStatus(pending) === 'PENDING') {
      const renewed = { ...pending, role: input.role, title, expires_at: new Date(Date.now() + INVITE_TTL_MS).toISOString() };
      await query('UPDATE staff_invites SET role = $1, title = $2, expires_at = $3 WHERE id = $4', [renewed.role, title, renewed.expires_at, pending.id]);
      res.status(200).json({ invite: mapInvite(renewed), reused: true });
      return;
    }
    if (pending) await query("UPDATE staff_invites SET status = 'EXPIRED' WHERE id = $1", [pending.id]);

    // People already in stay, even when they are more than Basic allows.
    if (!(await subscriptionService.hasStandard(store.id))) {
      const [team, open] = await Promise.all([
        query("SELECT id FROM users WHERE merchant_id = $1 AND role <> 'OWNER'", [store.merchant_id]),
        query("SELECT status, expires_at FROM staff_invites WHERE store_id = $1 AND status = 'PENDING'", [store.id]),
      ]);
      if (team.length + open.filter((i) => effectiveStatus(i) === 'PENDING').length >= BASIC_HELPERS) {
        res.status(402).json({ error: 'STANDARD_ONLY', message: 'Basic is for you and one helper. More people are part of the Standard plan.' });
        return;
      }
    }

    // Generate a unique code (retry on the rare collision).
    let code = genCode();
    for (let tries = 0; tries < 6; tries++) {
      const clash = await queryOne('SELECT id FROM staff_invites WHERE code = $1', [code]);
      if (!clash) break;
      code = genCode();
    }
    const now = new Date();
    const row = {
      id: crypto.randomUUID(),
      store_id: store.id,
      merchant_id: store.merchant_id,
      code,
      invited_phone: phone,
      role: input.role,
      title,
      created_by: req.userId || null,
      status: 'PENDING',
      expires_at: new Date(now.getTime() + INVITE_TTL_MS).toISOString(),
      created_at: now.toISOString(),
    };
    await query(
      `INSERT INTO staff_invites (id, store_id, merchant_id, code, invited_phone, role, title, created_by, status, expires_at, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [row.id, row.store_id, row.merchant_id, row.code, row.invited_phone, row.role, row.title, row.created_by, row.status, row.expires_at, row.created_at]
    );
    res.status(201).json({ invite: mapInvite(row) });
  } catch (err) {
    next(err);
  }
});

// GET /api/team/invites — invites nobody has used yet; `status` says which have expired.
router.get('/invites', requireRole('OWNER', 'MANAGER'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const rows = await query(
      "SELECT * FROM staff_invites WHERE store_id = $1 AND status = 'PENDING' ORDER BY created_at DESC",
      [req.storeId]
    );
    res.json({ invites: rows.map(mapInvite) });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/team/invites/:id — revoke a pending invite.
router.delete('/invites/:id', requireRole('OWNER', 'MANAGER'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    await query("UPDATE staff_invites SET status = 'REVOKED' WHERE id = $1 AND store_id = $2 AND status = 'PENDING'", [
      req.params.id,
      req.storeId,
    ]);
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

// GET /api/team/members — the store's people (owner + joined staff).
router.get('/members', requireRole('OWNER', 'MANAGER'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const store = await queryOne('SELECT merchant_id FROM stores WHERE id = $1', [req.storeId]);
    const rows = store
      ? await query('SELECT id, phone, name, role, last_active_at FROM users WHERE merchant_id = $1 ORDER BY created_at', [store.merchant_id])
      : [];
    res.json({ members: rows.map(mapMember) });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/team/members/:id — owner makes someone a manager or staff. It
// applies to their next request; ending their stream makes the app reload.
router.patch('/members/:id', requireRole('OWNER'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const { role } = UpdateMemberSchema.parse(req.body);
    const now = new Date().toISOString();
    const [member] = await query(
      `UPDATE users SET role = $1, updated_at = $2 WHERE id = $3 AND merchant_id = $4 AND role <> 'OWNER'
       RETURNING id, phone, name, role, last_active_at`,
      [role, now, req.params.id, req.merchantId]
    );
    if (!member) {
      res.status(404).json({ error: 'MEMBER_NOT_FOUND', message: 'No such team member.' });
      return;
    }
    await query("UPDATE staff SET role = $1 WHERE store_id = $2 AND phone = $3 AND status = 'ACTIVE'", [role, req.storeId, member.phone]);
    await auditLogger.log({ actorId: req.userId, actorRole: 'OWNER', storeId: req.storeId!, action: 'MEMBER_ROLE_CHANGED', entityType: 'USER', entityId: member.id, details: { role } });
    realtimeService.disconnectUser(member.id);
    res.json({ member: mapMember(member) });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/team/members/:id — owner removes someone from the team. Their
// login is deleted, so their token stops working on the next request.
router.delete('/members/:id', requireRole('OWNER'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    if (req.params.id === req.userId) {
      res.status(400).json({ error: 'CANNOT_REMOVE_SELF', message: 'Use Delete account in Settings to remove your own login.' });
      return;
    }
    const removed = await transaction(async (client) => {
      const { rows } = await client.query(
        "DELETE FROM users WHERE id = $1 AND merchant_id = $2 AND role <> 'OWNER' RETURNING id, phone, name",
        [req.params.id, req.merchantId]
      );
      if (rows[0]) await client.query("UPDATE staff SET status = 'REMOVED' WHERE store_id = $1 AND phone = $2", [req.storeId, rows[0].phone]);
      return rows[0];
    });
    if (!removed) {
      res.status(404).json({ error: 'MEMBER_NOT_FOUND', message: 'No such team member.' });
      return;
    }
    await auditLogger.log({ actorId: req.userId, actorRole: 'OWNER', storeId: req.storeId!, action: 'MEMBER_REMOVED', entityType: 'USER', entityId: removed.id, details: { name: removed.name } });
    realtimeService.disconnectUser(removed.id);
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

export default router;
