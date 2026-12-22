import { Linking } from 'react-native';
import type { StaffRole } from '@floq/types';

/** Owners and managers see dues, sales totals and the day; staff sell and run the queue. */
export const canManage = (role?: StaffRole): boolean => role === 'OWNER' || role === 'MANAGER';

/** Open WhatsApp with the invite, addressed to the person. False if it could not open. */
export const sendInvite = (phone: string, shop: string, code: string): Promise<boolean> => {
  const msg = `You're invited to join ${shop} on floq. Install the app and enter invite code ${code}.`;
  return Linking.openURL(`https://wa.me/91${phone}?text=${encodeURIComponent(msg)}`).then(() => true, () => false);
};

const day = (d: Date) => d.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' });

/** "Active now", "Active today, 3:40 pm", "Active yesterday", "Last active 12 Dec 2026". */
export function lastActive(iso: string | undefined, now = new Date()): string {
  if (!iso) return 'Not seen yet';
  const at = new Date(iso);
  if (now.getTime() - at.getTime() < 10 * 60000) return 'Active now';
  if (day(at) === day(now)) {
    return `Active today, ${at.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true })}`;
  }
  if (day(at) === day(new Date(now.getTime() - 86400000))) return 'Active yesterday';
  return `Last active ${day(at)}`;
}
