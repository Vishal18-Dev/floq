import React, { useEffect, useRef, useState } from 'react';
import { View, Text, TextInput, TouchableOpacity, StyleSheet, Linking, Alert, ScrollView } from 'react-native';
import { palette, fonts } from '../../theme';
import { api, BillVia } from '../../services/api';
import { INR } from '../../services/retail';
import { useBack } from '../../hooks/useBack';
import { useStoreStore } from '../../store/useStoreStore';
import { pdfSupported, makeBillPdf, sharePdf, emailPdf } from '../../services/billPdf';

// Design 6a. A bill, estimate or statement goes out as a PDF file from the
// shop's own WhatsApp or mail app, so there is nothing to connect. On an older
// APK without the PDF modules it goes as a link to the same page instead.

const digits = (p?: string) => (p || '').replace(/\D/g, '').slice(-10);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function openWhatsApp(phone: string | undefined, text: string) {
  const d = digits(phone);
  const url = d.length === 10 ? `https://wa.me/91${d}?text=${encodeURIComponent(text)}` : `whatsapp://send?text=${encodeURIComponent(text)}`;
  try {
    await Linking.openURL(url);
  } catch {
    Alert.alert('WhatsApp not available', 'Install WhatsApp, or send the bill by email.');
  }
}

export async function openEmail(to: string, subject: string, body: string) {
  try {
    await Linking.openURL(`mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`);
  } catch {
    Alert.alert('No email app', 'Set up an email app on this phone, or send the bill on WhatsApp.');
  }
}

export interface SendContact {
  name?: string;
  phone?: string;
  email?: string;
  via: BillVia;
}

export function SendSheet({
  title,
  heading,
  amount,
  defaultPhone,
  defaultName,
  askName = true,
  makeLink,
  message,
  onClose,
  extra,
}: {
  title: string;
  /** e.g. "Bill · Paid by UPI" */
  heading: string;
  amount: number;
  defaultPhone?: string;
  defaultName?: string;
  /** Show the "name or company on the bill" field. */
  askName?: boolean;
  /** Make (or fetch) the link for this contact. Label is what it is called, e.g. "Bill 1043". */
  makeLink: (c: SendContact) => Promise<{ url: string; label: string }>;
  message: (label: string, url: string) => string;
  onClose: () => void;
  /** Extra controls shown under the title (e.g. the statement period). */
  extra?: React.ReactNode;
}) {
  const [via, setVia] = useState<BillVia>('WHATSAPP');
  const [phone, setPhone] = useState(defaultPhone || '');
  const [email, setEmail] = useState('');
  const [name, setName] = useState(defaultName || '');
  const [busy, setBusy] = useState(false);
  const [emailNext, setEmailNext] = useState<{ subject: string; body: string; file?: string } | null>(null);
  const shop = useStoreStore((x) => x.store?.name) || 'floq';
  useBack(() => { if (!busy) onClose(); });
  const pdf = pdfSupported();
  const looked = useRef('');

  // Fill in what we remember about this number (name, email, how they want it).
  const d = digits(phone);
  useEffect(() => {
    if (d.length !== 10 || looked.current === d) return;
    looked.current = d;
    api.getBillContact(d).then(({ contact }) => {
      if (!contact) return;
      if (contact.via) setVia(contact.via);
      if (contact.email) setEmail((e) => e || contact.email!);
      if (contact.name) setName((n) => n || contact.name!);
    }).catch(() => {});
  }, [d]);

  const wantsWa = via !== 'EMAIL';
  const wantsEmail = via !== 'WHATSAPP';
  const emailOk = !wantsEmail || EMAIL_RE.test(email.trim());

  const link = () => makeLink({ name: name.trim() || undefined, phone: d || undefined, email: email.trim() || undefined, via });

  const see = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await link();
      await Linking.openURL(r.url);
    } catch (e: any) {
      Alert.alert('Could not open the bill', e?.message || 'Try again.');
    } finally {
      setBusy(false);
    }
  };

  const send = async () => {
    if (busy) return;
    if (!emailOk) { Alert.alert('Check the email', 'It looks like name@company.com.'); return; }
    setBusy(true);
    try {
      const r = await link();
      // Both: WhatsApp goes first; the email goes when they come back.
      if (pdf) {
        const file = await makeBillPdf(r.url, r.label);
        const subject = `${r.label} from ${shop}`;
        const body = `Hello${name.trim() ? ` ${name.trim()}` : ''},\n\n${r.label} for ${INR(amount)} is attached as a PDF.\n\nThank you,\n${shop}`;
        if (wantsWa) await sharePdf(file, 'Send on WhatsApp');
        if (via === 'EMAIL') await emailPdf(file, email.trim(), subject, body);
        if (via === 'BOTH') setEmailNext({ subject, body, file });
        else onClose();
        return;
      }
      const text = message(r.label, r.url);
      if (wantsWa) await openWhatsApp(d, text);
      if (via === 'EMAIL') await openEmail(email.trim(), r.label, text);
      if (via === 'BOTH') setEmailNext({ subject: r.label, body: text });
      else onClose();
    } catch (e: any) {
      Alert.alert('Could not send', e?.message || 'Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={s.overlay}>
      <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={onClose} accessibilityLabel="Close" />
      <View style={s.sheet}>
        <View style={s.grip} />
        <ScrollView contentContainerStyle={{ gap: 12 }} keyboardShouldPersistTaps="handled">
          <View style={s.headCard}>
            <Text style={s.headSub}>{heading}</Text>
            <Text style={s.headAmt}>{INR(amount)}</Text>
          </View>
          <Text style={s.title}>{title}</Text>
          {extra}

          {emailNext ? (
            <>
              <Text style={s.note}>WhatsApp is done. Now send the same {emailNext.file ? 'PDF' : 'link'} by email.</Text>
              <TouchableOpacity
                style={s.primary}
                onPress={() => {
                  if (emailNext.file) emailPdf(emailNext.file, email.trim(), emailNext.subject, emailNext.body).catch(() => {});
                  else openEmail(email.trim(), emailNext.subject, emailNext.body);
                  onClose();
                }}
              >
                <Text style={s.primaryText}>Send the email</Text>
              </TouchableOpacity>
              <TouchableOpacity style={s.ghost} onPress={onClose}><Text style={s.ghostText}>Skip the email</Text></TouchableOpacity>
            </>
          ) : (
            <>
              <View style={s.seg}>
                {(['WHATSAPP', 'EMAIL', 'BOTH'] as BillVia[]).map((v) => (
                  <TouchableOpacity key={v} style={[s.segBtn, via === v && s.segOn]} onPress={() => setVia(v)} accessibilityRole="button" accessibilityState={{ selected: via === v }}>
                    <Text style={[s.segText, via === v && s.segTextOn]}>{v === 'WHATSAPP' ? 'WhatsApp' : v === 'EMAIL' ? 'Email' : 'Both'}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              {wantsWa ? (
                <TextInput style={s.input} value={phone} onChangeText={setPhone} keyboardType="phone-pad" placeholder="Customer WhatsApp number" placeholderTextColor={palette.neutral[500]} accessibilityLabel="Customer WhatsApp number" />
              ) : null}
              {wantsEmail ? (
                <TextInput style={s.input} value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} placeholder="Email" placeholderTextColor={palette.neutral[500]} accessibilityLabel="Email" />
              ) : null}
              {askName ? (
                <>
                  <TextInput style={s.input} value={name} onChangeText={setName} placeholder="Name or company on the bill (optional)" placeholderTextColor={palette.neutral[500]} accessibilityLabel="Name or company on the bill" />
                  <Text style={s.note}>Good for office orders that need a bill to claim back. floq remembers the name, email and choice for this number.</Text>
                </>
              ) : null}
              <View style={s.row}>
                <TouchableOpacity style={[s.ghost, { flex: 1 }]} onPress={see} disabled={busy}>
                  <Text style={s.ghostText}>See it</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[s.primary, { flex: 2 }, (busy || !emailOk) && { opacity: 0.5 }]} onPress={send} disabled={busy}>
                  <Text style={s.primaryText}>{busy ? '…' : 'Send'}</Text>
                </TouchableOpacity>
              </View>
              <Text style={s.note}>
                {pdf
                  ? wantsWa
                    ? 'floq makes a PDF. Pick WhatsApp, then the customer’s chat.'
                    : 'floq makes a PDF and attaches it to the email.'
                  : 'The customer gets a link to a one-page bill they can print or save as PDF. Update the app to send a PDF file.'}
              </Text>
            </>
          )}
        </ScrollView>
      </View>
    </View>
  );
}

export const s = StyleSheet.create({
  overlay: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: 'rgba(16,19,23,0.45)', justifyContent: 'flex-end', zIndex: 20 },
  sheet: { borderTopLeftRadius: 28, borderTopRightRadius: 28, backgroundColor: palette.bg, padding: 16, gap: 12, maxHeight: '90%' },
  grip: { width: 40, height: 4, borderRadius: 2, backgroundColor: palette.surface, alignSelf: 'center' },
  headCard: { borderRadius: 14, backgroundColor: palette.ink, padding: 14 },
  headSub: { fontFamily: fonts.semibold, fontSize: 14, color: palette.neutral[300] },
  headAmt: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 32, color: palette.bg },
  title: { fontFamily: fonts.semibold, fontSize: 20, color: palette.ink },
  note: { fontFamily: fonts.body, fontSize: 14, lineHeight: 20, color: palette.neutral[600] },
  seg: { borderRadius: 8, flexDirection: 'row', padding: 4, gap: 4, backgroundColor: palette.surface },
  segBtn: { borderRadius: 8, flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  segOn: { backgroundColor: palette.card },
  segText: { fontFamily: fonts.body, fontSize: 16, color: palette.ink },
  segTextOn: { fontFamily: fonts.heading, fontWeight: '800' },
  input: { borderRadius: 14, minHeight: 52, backgroundColor: palette.card, paddingHorizontal: 14, fontFamily: fonts.semibold, fontSize: 16, color: palette.ink, borderWidth: 1, borderColor: palette.dividerFaint },
  row: { flexDirection: 'row', gap: 8 },
  primary: { borderRadius: 14, minHeight: 60, backgroundColor: palette.highlight, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 },
  primaryText: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 19, color: palette.onHighlight },
  ghost: { borderRadius: 14, minHeight: 60, backgroundColor: palette.card, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: palette.dividerFaint, paddingHorizontal: 14 },
  ghostText: { fontFamily: fonts.semibold, fontSize: 16, color: palette.ink },
});
