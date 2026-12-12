import { getAuth, signInWithPhoneNumber, onAuthStateChanged } from '@react-native-firebase/auth';

// Thin wrapper over Firebase phone auth (RNFirebase v27 modular API). Isolates
// the native module so the rest of the app deals only in
// (phone -> confirmation -> idToken).
export type OtpConfirmation = Awaited<ReturnType<typeof signInWithPhoneNumber>>;

// Firebase refuses to send for these before any SMS goes out; its own text
// ("[auth/...] We have blocked all requests...") means nothing at a counter.
const SEND_ERRORS: Record<string, string> = {
  'auth/too-many-requests': 'Too many code requests from this phone. Wait an hour, then try again.',
  'auth/quota-exceeded': 'We can’t send codes right now. Try again in a few minutes.',
  'auth/invalid-phone-number': 'That mobile number doesn’t look right. Check the 10 digits.',
  'auth/network-request-failed': 'No internet connection. Check your network and try again.',
  'auth/invalid-app-credential': 'This phone couldn’t be verified by Google. Update Google Play services and try again.',
  'auth/missing-client-identifier': 'This phone couldn’t be verified by Google. Update Google Play services and try again.',
  'auth/app-not-authorized': 'This copy of the app can’t send codes. Install floq from the app store and try again.',
  'auth/web-context-canceled': 'The check was closed before it finished. Tap Send code again.',
};

/** Send an OTP to a +91 number. Returns a confirmation handle for the code. */
export async function sendOtp(tenDigitPhone: string): Promise<OtpConfirmation> {
  try {
    return await signInWithPhoneNumber(getAuth(), `+91${tenDigitPhone}`);
  } catch (e: any) {
    const msg = SEND_ERRORS[e?.code];
    if (msg) throw new Error(msg);
    throw new Error('Could not send the code. Check the number and your connection, then try again.');
  }
}

/** Confirm the SMS code and return a verified Firebase ID token. */
export async function confirmOtp(confirmation: OtpConfirmation, code: string): Promise<string> {
  const cred = await confirmation.confirm(code);
  if (!cred?.user) throw new Error('Could not verify the code. Try again.');
  return cred.user.getIdToken(true);
}

/**
 * Android can verify a number with no SMS at all (instant verification when the
 * number was verified on this device before, or auto-read of the SMS). Firebase
 * then signs in silently and `confirm()` is never needed, so watch for it.
 * Fires immediately if this number is already signed in. Returns unsubscribe.
 */
export function onAutoVerified(tenDigitPhone: string, cb: (idToken: string) => void): () => void {
  return onAuthStateChanged(getAuth(), (user) => {
    if (user?.phoneNumber?.endsWith(tenDigitPhone)) user.getIdToken(true).then(cb, () => {});
  });
}
