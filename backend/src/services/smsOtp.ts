import jwt from 'jsonwebtoken';
import { config } from '../config';

// SMS OTP through 2Factor.in, an Indian DLT-registered sender. Firebase's
// international SMS routes are dropped by Indian carriers too often to rely on.
// 2Factor generates, stores and expires the code; we only relay send/verify and
// then hand the app a short-lived "phone verified" token that the existing
// login / signup / invite routes accept in place of a Firebase ID token.

const BASE = 'https://2factor.in/API/V1';
// A different secret from session tokens, so a phone proof can never be used
// as a login session (or a session as a phone proof).
const proofSecret = () => `${config.jwtSecret}:phone-otp`;

export class OtpError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

const isTestPhone = (phone: string) => !!config.otpTest.phone && phone === config.otpTest.phone;

async function call(path: string): Promise<{ Status: string; Details: string }> {
  if (!config.twoFactor.apiKey) throw new OtpError(503, 'OTP_NOT_CONFIGURED', 'Codes can’t be sent right now. Try again later.');
  let res: Response;
  try {
    res = await fetch(`${BASE}/${encodeURIComponent(config.twoFactor.apiKey)}/SMS/${path}`, { signal: AbortSignal.timeout(15000) });
  } catch {
    throw new OtpError(502, 'OTP_PROVIDER_DOWN', 'Could not send the code right now. Try again in a minute.');
  }
  // 2Factor answers errors with JSON too (sometimes on a 4xx).
  const body = (await res.json().catch(() => null)) as { Status: string; Details: string } | null;
  if (!body) throw new OtpError(502, 'OTP_PROVIDER_DOWN', 'Could not send the code right now. Try again in a minute.');
  return body;
}

/** Send a 6-digit code by SMS to a 10-digit Indian mobile number. */
export async function sendCode(phone: string): Promise<void> {
  if (isTestPhone(phone)) return;
  const template = config.twoFactor.template ? `/${encodeURIComponent(config.twoFactor.template)}` : '';
  const r = await call(`${phone}/AUTOGEN${template}`);
  if (r.Status !== 'Success') {
    console.error('[otp] 2Factor send failed:', r.Details);
    throw new OtpError(502, 'OTP_SEND_FAILED', 'Could not send the code. Check the number and try again.');
  }
}

/** Check the code; on a match return a 15-minute proof that this phone was verified. */
export async function verifyCode(phone: string, code: string): Promise<string> {
  if (isTestPhone(phone)) {
    if (code !== config.otpTest.code) throw new OtpError(401, 'OTP_MISMATCH', 'That code is wrong. Check it and try again.');
  } else {
    const r = await call(`VERIFY3/${phone}/${code}`);
    if (r.Status !== 'Success') {
      if (/expired/i.test(r.Details)) throw new OtpError(401, 'OTP_EXPIRED', 'That code has expired. Tap Resend for a new one.');
      if (/mismatch/i.test(r.Details)) throw new OtpError(401, 'OTP_MISMATCH', 'That code is wrong. Check it and try again.');
      console.error('[otp] 2Factor verify failed:', r.Details);
      throw new OtpError(401, 'OTP_INVALID', 'That code didn’t work. Tap Resend for a new one.');
    }
  }
  return jwt.sign({ typ: 'phone_otp', phone: `+91${phone}` }, proofSecret(), { algorithm: 'HS256', expiresIn: '15m' });
}

/** The verified phone ("+91…") in a proof from verifyCode; throws if forged or expired. */
export function verifyPhoneProof(token: string): string {
  const p = jwt.verify(token, proofSecret(), { algorithms: ['HS256'] }) as any;
  if (p?.typ !== 'phone_otp' || typeof p.phone !== 'string') throw new Error('Not a phone verification token');
  return p.phone;
}
