import { Request, Response, NextFunction } from 'express';
import { authService } from '../../services/authService';
import { execute, queryOne } from '../../db';
import { StaffRole } from '@floq/types';

export interface AuthenticatedRequest extends Request {
  userId?: string;
  merchantId?: string;
  storeId?: string;
  userRole?: StaffRole;
}

const ACTIVE_EVERY_MS = 5 * 60 * 1000;

/**
 * Strict Auth & Multi-Tenant Authorization Middleware (P0-1 Fix)
 * Derives merchant/user identity from verified JWT token.
 * NO SILENT DEFAULT FALLBACKS.
 */
export async function authMiddleware(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  // Bearer header only: tokens in URLs end up in proxy and server logs.
  const authHeader = req.headers.authorization;
  const token = authHeader && authHeader.startsWith('Bearer ') ? authHeader.substring(7) : null;

  if (!token) {
    res.status(401).json({
      error: 'UNAUTHORIZED',
      message: 'Authentication credential required. Please provide Authorization: Bearer <token>.',
    });
    return;
  }

  try {
    const payload = authService.verifyToken(token);

    const storeIdHeader = (req.headers['x-store-id'] as string) || (req.query.storeId as string) || (req.body?.storeId as string);
    const requestedStoreId = storeIdHeader || (payload.storeIds && payload.storeIds[0]);

    if (!requestedStoreId) {
      res.status(400).json({
        error: 'STORE_CONTEXT_REQUIRED',
        message: 'No active store context specified for request.',
      });
      return;
    }

    // A deleted or disabled login must stop working now, not when its token expires.
    const user = await queryOne('SELECT status, role, last_active_at FROM users WHERE id = $1', [payload.userId]);
    if (!user || (user.status && user.status !== 'ACTIVE')) {
      res.status(401).json({ error: 'ACCOUNT_INACTIVE', message: 'This account no longer exists or has been disabled.' });
      return;
    }

    // Verify store exists and belongs to token's merchant
    const store = await queryOne('SELECT id, merchant_id FROM stores WHERE id = $1', [requestedStoreId]);

    if (!store) {
      res.status(404).json({
        error: 'STORE_NOT_FOUND',
        message: `Store ${requestedStoreId} was not found.`,
      });
      return;
    }

    // Strictly enforce merchant boundaries
    if (store.merchant_id !== payload.merchantId) {
      res.status(403).json({
        error: 'FORBIDDEN',
        message: `Access denied: Merchant ${payload.merchantId} is not authorized to access store ${requestedStoreId}.`,
      });
      return;
    }

    req.userId = payload.userId;
    req.merchantId = payload.merchantId;
    req.storeId = requestedStoreId;
    // The role as it is now: the owner may have changed it since this login's token was made.
    req.userRole = user.role as StaffRole;

    // "Last active" for the owner's People screen, written at most every 5 minutes.
    const now = Date.now();
    if (!user.last_active_at || now - Date.parse(user.last_active_at) > ACTIVE_EVERY_MS) {
      await execute('UPDATE users SET last_active_at = $1 WHERE id = $2', [new Date(now).toISOString(), payload.userId]).catch((e) =>
        console.error('[FLOQ auth] last active not saved:', e)
      );
    }
    next();
  } catch (err: any) {
    res.status(401).json({
      error: 'INVALID_TOKEN',
      message: err.message || 'Authentication failed',
    });
  }
}

/**
 * Role-Based Authorization Guard
 */
export function requireRole(...allowedRoles: StaffRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.userRole || !allowedRoles.includes(req.userRole)) {
      res.status(403).json({
        error: 'FORBIDDEN_ROLE',
        message: `Insufficient permissions. Required role: [${allowedRoles.join(', ')}]`,
      });
      return;
    }
    next();
  };
}
