import jwt from 'jsonwebtoken';
import { NextFunction, Request, Response } from 'express';
import { config } from '../config';
import { HttpError } from '../api/middleware/errorHandler';
import { getCerts } from './firebaseAuth';

const GOOGLE_CERTS_URL = 'https://www.googleapis.com/oauth2/v1/certs';
const COOKIE = 'floq_admin';
const SESSION_DAYS = 14;
// Keeps these sessions apart from shop logins, which are signed with the same secret.
const AUDIENCE = 'floq-dashboard';

const allowed = (email: unknown): email is string =>
  typeof email === 'string' && config.dashboard.emails.includes(email.toLowerCase());

/** The email in a Google sign-in token, once Google's signature, our client id and the allowed list all check out. */
export async function verifyGoogleSignIn(credential: string): Promise<string> {
  if (!config.dashboard.googleClientId) throw new HttpError(503, 'NOT_SET_UP', 'Sign-in is not set up yet.');
  let payload: any;
  try {
    const kid = jwt.decode(credential, { complete: true })?.header.kid;
    const cert = kid && (await getCerts(GOOGLE_CERTS_URL))[kid];
    if (!cert) throw new Error('Unknown signing key');
    payload = jwt.verify(credential, cert, {
      algorithms: ['RS256'],
      audience: config.dashboard.googleClientId,
      issuer: ['https://accounts.google.com', 'accounts.google.com'],
    });
  } catch (e) {
    console.error('[FLOQ dashboard] Google sign-in refused:', (e as Error).message);
    throw new HttpError(401, 'SIGN_IN_FAILED', 'Google sign-in did not work. Please try again.');
  }
  if (payload.email_verified !== true || !allowed(payload.email)) {
    throw new HttpError(403, 'NOT_ALLOWED', 'This Google account cannot open the dashboard.');
  }
  return payload.email.toLowerCase();
}

const cookieOptions = () => ({ httpOnly: true, secure: config.isProduction || config.isStaging, sameSite: 'strict' as const, path: '/api/dashboard' });

export function startSession(res: Response, email: string): void {
  const token = jwt.sign({ email }, config.jwtSecret, { audience: AUDIENCE, expiresIn: `${SESSION_DAYS}d` });
  res.cookie(COOKIE, token, { ...cookieOptions(), maxAge: SESSION_DAYS * 86400000 });
}

export function endSession(res: Response): void {
  res.clearCookie(COOKIE, cookieOptions());
}

export function requireDashboardUser(req: Request, res: Response, next: NextFunction): void {
  const token = (req.headers.cookie || '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  try {
    const payload = jwt.verify(token || '', config.jwtSecret, { algorithms: ['HS256'], audience: AUDIENCE }) as { email?: string };
    // Checked every time, so taking an email off the list locks it out at once.
    if (allowed(payload.email)) return next();
  } catch {
    // Missing, expired or not ours: same answer.
  }
  res.status(401).json({ error: 'SIGN_IN_REQUIRED', message: 'Please sign in.' });
}
