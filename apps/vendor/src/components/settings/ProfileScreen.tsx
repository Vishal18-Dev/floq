import React, { useEffect, useRef, useState } from 'react';
import { View, Text, TextInput, TouchableOpacity, ScrollView, StyleSheet, Alert, KeyboardAvoidingView, Platform, TextInputProps } from 'react-native';
import { palette, fonts } from '../../theme';
import { useStoreStore } from '../../store/useStoreStore';
import { useAuthStore } from '../../store/useAuthStore';
import { gstinValid } from '@floq/utils';
import { weakPin } from '../auth/SetUnlockPinScreen';
import { PinDots, PinPad } from '../common/ui';

// Opened from the shop card at the top of Settings: "Your shop" (owner edits,
// team reads) and "You" (everyone).

const PIN_LEN = 4;
const phoneDigits = (v: string) => {
  const d = v.replace(/\D/g, '');
  return d.length === 12 && d.startsWith('91') ? d.slice(2) : d;
};

export function ProfileScreen({ onBack }: { onBack: () => void }) {
  const store = useStoreStore((s) => s.store);
  const updateProfile = useStoreStore((s) => s.updateProfile);
  const session = useAuthStore((s) => s.session);
  const updateMyName = useAuthStore((s) => s.updateMyName);
  const owner = session?.role === 'OWNER';

  const saved = {
    name: store?.name || '',
    nameLocal: store?.nameLocal || '',
    address: store?.address || '',
    city: store?.city || '',
    phone: phoneDigits(store?.phone || ''),
    gstin: store?.gstin || '',
  };
  const [shop, setShop] = useState(saved);
  const [me, setMe] = useState(session?.name || '');
  const [busy, setBusy] = useState<null | 'shop' | 'me'>(null);
  const [pinOpen, setPinOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const toastT = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(toastT.current), []);
  const flash = (msg: string) => {
    clearTimeout(toastT.current);
    setToast(msg);
    toastT.current = setTimeout(() => setToast(null), 3000);
  };

  const keys = Object.keys(saved) as (keyof typeof saved)[];
  const changed = keys.filter((k) => shop[k].trim() !== saved[k]);
  const shopDirty = owner && changed.length > 0;
  const meDirty = me.trim() !== (session?.name || '');
  const edit = (k: keyof typeof saved) => (v: string) => setShop((s) => ({ ...s, [k]: v }));

  const saveShop = async () => {
    if (!shop.name.trim()) return Alert.alert('Enter your shop name', 'It shows on your bills and to customers.');
    if (shop.phone && !/^\d{10,11}$/.test(shop.phone)) return Alert.alert('Check the phone number', 'Enter a 10-digit mobile number, or a landline with its area code.');
    if (changed.includes('gstin') && shop.gstin && !gstinValid(shop.gstin)) return Alert.alert('Check the GSTIN', 'One of the 15 characters is wrong. Copy it from your GST certificate, or leave it blank if unsure.');
    setBusy('shop');
    try {
      const store = await updateProfile(Object.fromEntries(changed.map((k) => [k, shop[k].trim()])));
      setShop((s) => ({ ...s, name: store.name }));
      flash('Shop details saved. New bills will use them.');
    } catch (e: any) {
      Alert.alert('Could not save', e?.message || 'Check your internet connection and try again.');
    } finally {
      setBusy(null);
    }
  };

  const saveMe = async () => {
    if (!me.trim()) return Alert.alert('Enter your name');
    setBusy('me');
    try {
      await updateMyName(me.trim());
      setMe(me.trim());
      flash('Your name is saved.');
    } catch (e: any) {
      Alert.alert('Could not save', e?.message || 'Check your internet connection and try again.');
    } finally {
      setBusy(null);
    }
  };

  const back = () => {
    if (pinOpen) return setPinOpen(false);
    if (!shopDirty && !meDirty) return onBack();
    Alert.alert('Leave without saving?', 'Your changes will be lost.', [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Leave', style: 'destructive', onPress: onBack },
    ]);
  };

  return (
    <View style={st.screen}>
      <View style={st.head}>
        <TouchableOpacity onPress={back} style={st.back} accessibilityRole="button" accessibilityLabel="Back">
          <Text style={st.backArrow}>←</Text>
        </TouchableOpacity>
        <Text style={st.title}>{pinOpen ? 'Change PIN' : 'Shop and profile'}</Text>
      </View>
      {toast ? <Text accessibilityLiveRegion="polite" style={st.toast}>{toast}</Text> : null}

      {pinOpen ? (
        <ChangePin onDone={() => { setPinOpen(false); flash('PIN changed. Use the new one from now on.'); }} />
      ) : (
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <ScrollView contentContainerStyle={st.body} keyboardShouldPersistTaps="handled">
            <View style={{ gap: 6 }}>
              <Text style={st.label}>YOUR SHOP</Text>
              <View style={st.card}>
                {owner ? null : <Text style={st.hint}>Only the owner can change these.</Text>}
                <Field label="Shop name" value={shop.name} onChangeText={edit('name')} maxLength={80} editable={owner} />
                <Field label="Name in your language (optional)" value={shop.nameLocal} onChangeText={edit('nameLocal')} maxLength={80} editable={owner} />
                <Field label="Address" value={shop.address} onChangeText={edit('address')} maxLength={200} editable={owner} multiline placeholder="Shop no., street, area" hint="Prints at the top of your bills." />
                <Field label="City" value={shop.city} onChangeText={edit('city')} maxLength={60} editable={owner} />
                <Field
                  label="Phone on bills"
                  value={shop.phone}
                  onChangeText={(v) => edit('phone')(phoneDigits(v).slice(0, 11))}
                  keyboardType="phone-pad"
                  editable={owner}
                  hint="Customers see this number. Your login number stays the same."
                />
                <Field
                  label="GSTIN (optional)"
                  value={shop.gstin}
                  onChangeText={(v) => edit('gstin')(v.toUpperCase().replace(/\s/g, '').slice(0, 15))}
                  autoCapitalize="characters"
                  autoCorrect={false}
                  editable={owner}
                  hint="Used on GST invoices. Turn them on in Settings, GST invoices."
                />
                {owner ? (
                  <>
                    <Text style={st.hint}>Bills you already made keep the old details. Your QR code keeps working.</Text>
                    <SaveButton label="Save shop details" busy={busy === 'shop'} disabled={!shopDirty || !!busy} onPress={saveShop} />
                  </>
                ) : null}
              </View>
            </View>

            <View style={{ gap: 6 }}>
              <Text style={st.label}>YOU</Text>
              <View style={st.card}>
                <Field label="Your name" value={me} onChangeText={setMe} maxLength={60} editable />
                <View>
                  <Text style={st.fieldLabel}>Login number</Text>
                  <Text style={st.fixed}>{session?.phone}</Text>
                </View>
                <SaveButton label="Save your name" busy={busy === 'me'} disabled={!meDirty || !!busy} onPress={saveMe} />
              </View>
              <TouchableOpacity style={[st.card, st.row]} onPress={() => { setToast(null); setPinOpen(true); }} accessibilityRole="button">
                <View style={{ flex: 1 }}>
                  <Text style={st.rowTitle}>Change PIN</Text>
                  <Text style={st.hint}>The 4 digits that open floq on this phone</Text>
                </View>
                <Text style={st.chev}>›</Text>
              </TouchableOpacity>
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
      )}
    </View>
  );
}

function Field({ label, hint, editable, multiline, ...input }: { label: string; hint?: string } & TextInputProps) {
  return (
    <View style={{ gap: 4 }}>
      <Text style={st.fieldLabel}>{label}</Text>
      <TextInput
        {...input}
        editable={editable}
        multiline={multiline}
        style={[st.input, multiline && st.inputTall, !editable && st.inputOff]}
        placeholderTextColor={palette.neutral[500]}
        accessibilityLabel={label}
      />
      {hint ? <Text style={st.hint}>{hint}</Text> : null}
    </View>
  );
}

function SaveButton({ label, busy, disabled, onPress }: { label: string; busy: boolean; disabled: boolean; onPress: () => void }) {
  return (
    <TouchableOpacity style={[st.save, disabled && { opacity: 0.5 }]} disabled={disabled} onPress={onPress} accessibilityRole="button">
      <Text style={st.saveText}>{busy ? 'Saving…' : label}</Text>
    </TouchableOpacity>
  );
}

/** Current PIN, then the new one twice. Wrong tries share the lock screen's limit. */
function ChangePin({ onDone }: { onDone: () => void }) {
  const { checkPin, changePin } = useAuthStore();
  const [step, setStep] = useState<'current' | 'new' | 'again'>('current');
  const [pin, setPin] = useState('');
  const [current, setCurrent] = useState('');
  const [first, setFirst] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(false);
  const busy = useRef(false);

  const submit = async (p: string) => {
    if (step === 'current') {
      const { ok, triesLeft } = await checkPin(p);
      if (ok) { setCurrent(p); return setStep('new'); }
      if (triesLeft <= 0) return setBlocked(true);
      return setErr(`Wrong PIN. ${triesLeft} ${triesLeft === 1 ? 'try' : 'tries'} left.`);
    }
    if (step === 'new') {
      if (p === current) return setErr('That is your current PIN. Choose a new one.');
      if (weakPin(p)) return setErr('Too easy to guess. Avoid repeats and runs like 1234.');
      setFirst(p);
      return setStep('again');
    }
    if (p !== first) {
      setStep('new');
      return setErr('Those PINs didn’t match. Choose your new PIN again.');
    }
    try {
      await changePin(p);
      onDone();
    } catch (e: any) {
      setStep('new');
      setErr(`${e?.message || 'Check your internet connection.'} Your old PIN still works.`);
    }
  };

  const onKey = async (d: string) => {
    if (busy.current || blocked) return;
    const next = pin + d;
    setErr(null);
    setPin(next);
    if (next.length < PIN_LEN) return;
    busy.current = true;
    await submit(next);
    setPin('');
    busy.current = false;
  };

  if (blocked) {
    return (
      <Text style={[st.hint, { padding: 20, fontSize: 16, lineHeight: 22 }]}>
        5 wrong PINs. Next time you open floq, log in with a code sent to your number and choose a new PIN. Your bills, stock and dues are safe.
      </Text>
    );
  }
  const prompt = step === 'current' ? 'Enter your current PIN' : step === 'new' ? 'Choose a new 4-digit PIN' : 'Enter the new PIN again';
  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 20 }}>
      <View style={{ alignItems: 'center', gap: 12 }}>
        <Text style={st.rowTitle}>{prompt}</Text>
        {err ? <Text accessibilityLiveRegion="polite" style={st.err}>{err}</Text> : null}
        <PinDots filled={pin.length} error={!!err && !pin} />
      </View>
      <PinPad onKey={onKey} onBackspace={() => { if (!busy.current) setPin(pin.slice(0, -1)); }} />
    </ScrollView>
  );
}

const st = StyleSheet.create({
  screen: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: palette.bg, zIndex: 10 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingTop: 8, paddingBottom: 4 },
  back: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  backArrow: { fontFamily: fonts.semibold, fontSize: 24, color: palette.ink },
  title: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 26, color: palette.ink, flex: 1 },
  toast: { borderRadius: 14, marginHorizontal: 16, marginTop: 4, paddingHorizontal: 14, paddingVertical: 10, backgroundColor: palette.successBg, color: palette.success, fontFamily: fonts.semibold, fontSize: 16 },
  body: { padding: 16, paddingTop: 8, gap: 18, paddingBottom: 40 },
  label: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 13, letterSpacing: 0.3, color: palette.neutral[600], paddingHorizontal: 4 },
  card: { borderRadius: 14, backgroundColor: palette.card, padding: 14, gap: 14 },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 64, marginTop: 4 },
  rowTitle: { fontFamily: fonts.semibold, fontSize: 16, color: palette.ink },
  chev: { fontFamily: fonts.semibold, fontSize: 22, color: palette.neutral[600] },
  fieldLabel: { fontFamily: fonts.semibold, fontSize: 14, color: palette.neutral[700] },
  fixed: { fontFamily: fonts.semibold, fontSize: 16, color: palette.ink, paddingTop: 4 },
  input: { borderRadius: 14, minHeight: 48, backgroundColor: palette.bg, paddingHorizontal: 12, paddingVertical: 10, fontFamily: fonts.semibold, fontSize: 16, color: palette.ink },
  inputTall: { minHeight: 72, textAlignVertical: 'top' },
  inputOff: { color: palette.neutral[600] },
  hint: { fontFamily: fonts.body, fontSize: 14, lineHeight: 18, color: palette.neutral[600] },
  err: { fontFamily: fonts.semibold, fontSize: 15, color: palette.accentRamp[600], textAlign: 'center' },
  save: { borderRadius: 14, minHeight: 52, backgroundColor: palette.highlight, alignItems: 'center', justifyContent: 'center' },
  saveText: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 17, color: palette.onHighlight },
});
