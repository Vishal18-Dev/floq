import React, { useEffect, useRef, useState } from 'react';
import { View, Text, TextInput, TouchableOpacity, StyleSheet } from 'react-native';
import { Regular } from '@floq/types';
import { palette, fonts } from '../../theme';
import { api } from '../../services/api';
import { syncEngine } from '../../services/sync';
import { HapticFeedback } from '../../services/haptics';
import { Icon } from '../common/Icon';
import { Sheet } from '../day/parts';
import { useBasicOnly } from '../subscription/StandardOnly';
import { lastWord, usualWord, visitsWord, who } from './regularsText';

/** The button after a sale. It never blocks the next one: in a rush, ignore it. */
export function SaveCustomer({ orderId }: { orderId: string }) {
  const basicOnly = useBasicOnly();
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<Regular | null>(null);
  if (basicOnly) return null;
  return (
    <>
      <TouchableOpacity style={r.btn} activeOpacity={0.85} onPress={() => setOpen(true)} accessibilityRole="button">
        <Icon name={saved ? 'check-circle' : 'plus'} size={22} color={palette.ink} />
        <View style={{ flexShrink: 1 }}>
          <Text style={r.btnText} numberOfLines={1}>{saved ? `${who(saved)} · ${visitsWord(saved.visits)}` : 'Save the customer'}</Text>
          {saved?.usual.length ? <Text style={r.btnSub} numberOfLines={1}>{usualWord(saved.usual)}</Text> : null}
        </View>
      </TouchableOpacity>
      {open ? <SaveSheet orderId={orderId} was={saved} onClose={() => setOpen(false)} onSaved={(c) => { setSaved(c); setOpen(false); }} /> : null}
    </>
  );
}

function SaveSheet({ orderId, was, onClose, onSaved }: { orderId: string; was: Regular | null; onClose: () => void; onSaved: (c: Regular) => void }) {
  const [phone, setPhone] = useState(was?.phone || '');
  const [name, setName] = useState(was?.name || '');
  const [known, setKnown] = useState<Regular | null>(was);
  /** Undefined until tapped, so saving never changes an answer nobody touched. */
  const [offersOk, setOffersOk] = useState<boolean | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const asked = useRef(was?.phone || '');
  const ready = phone.length === 10;

  useEffect(() => {
    if (!ready || asked.current === phone) return;
    asked.current = phone;
    api.lookUpRegular(phone).then(({ customer }) => {
      if (asked.current !== phone) return; // the number was changed meanwhile
      setKnown(customer);
      if (customer?.name) setName((n) => n || customer.name!);
    }).catch(() => {}); // not needed to save
  }, [phone, ready]);

  const type = (v: string) => {
    const d = v.replace(/\D/g, '');
    const next = d.length > 10 ? d.replace(/^(0|91)/, '').slice(0, 10) : d;
    if (next === phone) return;
    setPhone(next);
    setError('');
    if (known) { setKnown(null); setName(''); setOffersOk(undefined); asked.current = ''; }
  };

  const save = async () => {
    if (busy || !ready) return;
    setBusy(true);
    setError('');
    try {
      if ((await syncEngine.flush()).some((o) => o.id === orderId)) throw new Error('No internet right now. The sale is safe on this phone, but the customer can only be saved once it is back.');
      const { customer } = await api.saveVisit({ orderId, phone, name: name.trim() || undefined, offersOk });
      HapticFeedback.medium();
      onSaved(customer);
    } catch (e: any) {
      setError(e?.message || 'Could not save. Try again.');
      setBusy(false);
    }
  };

  const yes = offersOk ?? known?.offersOk ?? false;
  return (
    <Sheet title="Save the customer" onClose={onClose}>
      <TextInput style={[r.input, r.phone]} value={phone} onChangeText={type} keyboardType="phone-pad" autoFocus={!was} placeholder="Mobile number" placeholderTextColor={palette.neutral[500]} accessibilityLabel="Mobile number" />
      {known ? (
        <View style={r.known}>
          <Text style={r.knownName}>{who(known)}</Text>
          <Text style={r.knownText}>{[visitsWord(known.visits), lastWord(known.daysSince)].filter(Boolean).join(', ')}</Text>
          {known.usual.length ? <Text style={r.knownText}>{usualWord(known.usual)}</Text> : null}
        </View>
      ) : null}
      <TextInput style={r.input} value={name} onChangeText={setName} maxLength={60} placeholder="Name (optional)" placeholderTextColor={palette.neutral[500]} accessibilityLabel="Name" />
      <Consent on={yes} onChange={setOffersOk} />
      {error ? <Text style={r.error}>{error}</Text> : null}
      <TouchableOpacity style={[r.primary, (!ready || busy) && { opacity: 0.5 }]} disabled={!ready || busy} onPress={save} activeOpacity={0.85} accessibilityRole="button">
        <Text style={r.primaryText}>{busy ? '…' : 'Save'}</Text>
      </TouchableOpacity>
      <Text style={r.hint}>Only your shop sees this number. It is deleted after a year without a visit.</Text>
    </Sheet>
  );
}

/** Starts off for everyone: the shop has to ask. */
export function Consent({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return (
    <TouchableOpacity style={r.consent} activeOpacity={0.8} onPress={() => { HapticFeedback.light(); onChange(!on); }} accessibilityRole="checkbox" accessibilityState={{ checked: on }}>
      <View style={[r.box, on && r.boxOn]}>{on ? <Text style={r.tick}>✓</Text> : null}</View>
      <View style={{ flex: 1 }}>
        <Text style={r.consentText}>They said yes to WhatsApp messages</Text>
        <Text style={r.hint}>Ask first: “Can we message you about offers?”</Text>
      </View>
    </TouchableOpacity>
  );
}

export const r = StyleSheet.create({
  btn: { borderRadius: 14, minHeight: 60, backgroundColor: palette.card, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, paddingHorizontal: 14, borderWidth: 1, borderColor: palette.dividerFaint },
  btnText: { fontFamily: fonts.semibold, fontSize: 18, color: palette.ink },
  btnSub: { fontFamily: fonts.body, fontSize: 14, color: palette.neutral[600] },
  input: { borderRadius: 14, minHeight: 56, backgroundColor: palette.card, paddingHorizontal: 14, fontFamily: fonts.semibold, fontSize: 18, color: palette.ink, borderWidth: 1, borderColor: palette.dividerFaint },
  phone: { fontSize: 24, minHeight: 64, letterSpacing: 1 },
  known: { borderRadius: 14, backgroundColor: palette.ink, padding: 14, gap: 2 },
  knownName: { fontFamily: fonts.semibold, fontSize: 20, color: palette.highlight },
  knownText: { fontFamily: fonts.body, fontSize: 16, lineHeight: 22, color: palette.bg },
  consent: { flexDirection: 'row', gap: 12, alignItems: 'flex-start', paddingVertical: 8 },
  box: { width: 28, height: 28, borderRadius: 8, borderWidth: 2, borderColor: palette.ink, alignItems: 'center', justifyContent: 'center' },
  boxOn: { backgroundColor: palette.highlight },
  tick: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 16, lineHeight: 20, color: palette.onHighlight },
  consentText: { fontFamily: fonts.semibold, fontSize: 16, lineHeight: 22, color: palette.ink },
  hint: { fontFamily: fonts.body, fontSize: 14, lineHeight: 20, color: palette.neutral[600] },
  error: { fontFamily: fonts.semibold, fontSize: 15, lineHeight: 21, color: palette.accentRamp[600] },
  primary: { borderRadius: 14, minHeight: 60, backgroundColor: palette.highlight, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 },
  primaryText: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 19, color: palette.onHighlight },
  ghost: { borderRadius: 14, minHeight: 48, backgroundColor: palette.card, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: palette.dividerFaint, paddingHorizontal: 14 },
  ghostText: { fontFamily: fonts.semibold, fontSize: 16, color: palette.ink },
});
