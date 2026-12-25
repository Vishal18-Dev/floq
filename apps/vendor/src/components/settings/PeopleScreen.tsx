import { StandardOnly, useBasicOnly } from '../subscription/StandardOnly';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, TextInput, TouchableOpacity, ScrollView, StyleSheet, KeyboardAvoidingView, Platform, ActivityIndicator } from 'react-native';
import { palette, fonts } from '../../theme';
import { api, StaffInviteDTO, TeamMember } from '../../services/api';
import { lastActive, sendInvite } from '../../services/team';
import { useStoreStore } from '../../store/useStoreStore';
import { useAuthStore } from '../../store/useAuthStore';
import { PinDots, PinPad } from '../common/ui';

// Owner only, from Settings: who can open this shop, and adding, changing or
// removing them.

type Role = 'MANAGER' | 'STAFF';
type View_ = { at: 'list' } | { at: 'add' } | { at: 'person'; id: string } | { at: 'remove'; id: string };

const PIN_LEN = 4;
const ROLE_NAME = { OWNER: 'Owner', MANAGER: 'Manager', STAFF: 'Staff' } as const;
const roleHint = (role: Role, retail: boolean) =>
  role === 'MANAGER'
    ? `Everything staff can do, and also change prices, see sales${retail ? ', give credit, see dues' : ''} and close the day.`
    : retail
      ? 'Bills, takes payments and counts stock. Can’t see sales totals or dues, change prices or close the day.'
      : 'Takes orders and payments and runs the queue. Can’t see sales totals, change prices or close the day.';
const fmtPhone = (p: string) => {
  const d = p.replace(/\D/g, '').slice(-10);
  return d.length > 5 ? `${d.slice(0, 5)} ${d.slice(5)}` : d;
};
const daysLeft = (iso: string) => {
  const n = Math.max(1, Math.ceil((Date.parse(iso) - Date.now()) / 86400000));
  return `${n} ${n === 1 ? 'day' : 'days'} left`;
};

export function PeopleScreen({ onBack }: { onBack: () => void }) {
  const store = useStoreStore((s) => s.store);
  const myId = useAuthStore((s) => s.session?.userId);
  const retail = store?.mode === 'RETAIL';

  const [members, setMembers] = useState<TeamMember[] | null>(null);
  const [invites, setInvites] = useState<StaffInviteDTO[]>([]);
  const [view, setView] = useState<View_>({ at: 'list' });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastT = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(toastT.current), []);
  const flash = (msg: string) => {
    clearTimeout(toastT.current);
    setToast(msg);
    toastT.current = setTimeout(() => setToast(null), 4000);
  };

  const load = useCallback(async () => {
    setError(null);
    try {
      const [m, i] = await Promise.all([api.getMembers(), api.getInvites()]);
      setMembers(m.members);
      setInvites(i.invites);
    } catch (e: any) {
      setError(e?.message || 'Check your internet connection and try again.');
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const basicOnly = useBasicOnly();
  /** Run one change; the message shows on whichever view is open. */
  const act = async (key: string, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(key);
    setError(null);
    try { await fn(); } catch (e: any) { setError(e?.message || 'Check your internet connection and try again.'); }
    setBusy(null);
  };
  const go = (v: View_) => { setError(null); setToast(null); setView(v); };

  const invite = (phone: string, role: Role) =>
    act('invite', async () => {
      const title = role === 'MANAGER' ? 'Manager' : retail ? 'Clerk' : 'Helper';
      const { invite: made } = await api.createInvite({ phone, role, title });
      setInvites((list) => [made, ...list.filter((i) => i.invitedPhone !== made.invitedPhone)]);
      setView({ at: 'list' });
      const opened = await sendInvite(phone, store?.name || 'our shop', made.code);
      flash(opened ? `Invite made for ${fmtPhone(phone)}. Press send in WhatsApp.` : `WhatsApp did not open. Tell them this code: ${made.code}`);
    });

  const cancelInvite = (i: StaffInviteDTO) =>
    act(i.id, async () => {
      await api.revokeInvite(i.id);
      setInvites((list) => list.filter((x) => x.id !== i.id));
      flash('Invite cancelled. The code no longer works.');
    });

  const changeRole = (m: TeamMember, role: Role) =>
    act(m.id, async () => {
      const { member } = await api.updateMemberRole(m.id, role);
      setMembers((list) => (list || []).map((x) => (x.id === m.id ? member : x)));
      flash(`${m.name || fmtPhone(m.phone)} is now ${role === 'MANAGER' ? 'a manager' : 'staff'}.`);
    });

  const remove = async (m: TeamMember) => {
    await api.removeMember(m.id);
    setMembers((list) => (list || []).filter((x) => x.id !== m.id));
    setView({ at: 'list' });
    flash(`${m.name || fmtPhone(m.phone)} can no longer open this shop.`);
  };

  // Same rule as the server (BASIC_HELPERS in plans.ts). People already in stay.
  const full = basicOnly && (members || []).filter((m) => m.role !== 'OWNER').length + invites.filter((i) => i.status !== 'EXPIRED').length >= 1;
  const person = view.at === 'person' || view.at === 'remove' ? (members || []).find((m) => m.id === view.id) : undefined;
  const title = view.at === 'add' ? 'Add person' : view.at === 'remove' ? 'Remove person' : person ? person.name || fmtPhone(person.phone) : 'People';
  const back = () => (view.at === 'list' ? onBack() : view.at === 'remove' ? go({ at: 'person', id: view.id }) : go({ at: 'list' }));

  return (
    <View style={st.screen}>
      <View style={st.head}>
        <TouchableOpacity onPress={back} style={st.back} accessibilityRole="button" accessibilityLabel="Back">
          <Text style={st.backArrow}>←</Text>
        </TouchableOpacity>
        <Text style={st.title} numberOfLines={1}>{title}</Text>
      </View>
      {toast ? <Text accessibilityLiveRegion="polite" style={st.toast}>{toast}</Text> : null}
      {error && members ? <Text accessibilityLiveRegion="polite" style={st.error}>{error}</Text> : null}

      {!members ? (
        <View style={st.center}>
          {error ? (
            <>
              <Text style={[st.hint, { textAlign: 'center' }]}>{error}</Text>
              <TouchableOpacity style={st.plainBtn} onPress={load} accessibilityRole="button"><Text style={st.link}>Try again</Text></TouchableOpacity>
            </>
          ) : <ActivityIndicator color={palette.ink} />}
        </View>
      ) : view.at === 'add' && full ? (
        <View style={st.body}><StandardOnly title="Add more people" body="Basic is for you and one helper. Standard has no limit on staff logins." /></View>
      ) : view.at === 'add' ? (
        <AddPerson retail={retail} busy={busy === 'invite'} onSend={invite} />
      ) : view.at === 'remove' && person ? (
        <RemoveWithPin person={person} onRemove={() => remove(person)} />
      ) : view.at === 'person' && person ? (
        <ScrollView contentContainerStyle={st.body}>
          <View style={[st.card, st.pad, { gap: 4 }]}>
            <Text style={st.rowTitle}>{fmtPhone(person.phone)}</Text>
            <Text style={st.hint}>{lastActive(person.lastActiveAt)}</Text>
          </View>
          <View style={{ gap: 6 }}>
            <Text style={st.label}>WHAT THEY CAN DO</Text>
            <RolePicker role={person.role as Role} retail={retail} disabled={!!busy} onPick={(r) => r !== person.role && changeRole(person, r)} />
          </View>
          <TouchableOpacity style={st.plainBtn} onPress={() => go({ at: 'remove', id: person.id })} accessibilityRole="button">
            <Text style={st.danger}>Remove from this shop</Text>
          </TouchableOpacity>
        </ScrollView>
      ) : (
        <>
          <ScrollView contentContainerStyle={st.body}>
            <View style={{ gap: 6 }}>
              <Text style={st.label}>CAN OPEN THIS SHOP</Text>
              <View style={st.card}>
                {members.map((m, i) => {
                  const me = m.id === myId;
                  const name = m.name || fmtPhone(m.phone);
                  return (
                    <TouchableOpacity
                      key={m.id}
                      style={[st.row, i > 0 && st.rule]}
                      disabled={m.role === 'OWNER'}
                      onPress={() => go({ at: 'person', id: m.id })}
                      accessibilityRole="button"
                      accessibilityLabel={`${name}, ${ROLE_NAME[m.role]}`}
                    >
                      <View style={st.initial}><Text style={st.initialText}>{name.trim().charAt(0).toUpperCase()}</Text></View>
                      <View style={{ flex: 1 }}>
                        <Text style={st.rowTitle} numberOfLines={1}>{name}{me ? ' (you)' : ''}</Text>
                        <Text style={st.hint}>{fmtPhone(m.phone)}</Text>
                        {me ? null : <Text style={st.hint}>{lastActive(m.lastActiveAt)}</Text>}
                      </View>
                      <Text style={[st.chip, m.role !== 'STAFF' && st.chipOn]}>{ROLE_NAME[m.role]}</Text>
                      {m.role === 'OWNER' ? null : <Text style={st.chev}>›</Text>}
                    </TouchableOpacity>
                  );
                })}
              </View>
              {members.length === 1 && !invites.length ? (
                <Text style={[st.hint, { paddingHorizontal: 4 }]}>Only you can open this shop. Add the people who work with you, so each one uses their own phone and number.</Text>
              ) : null}
            </View>

            {invites.length ? (
              <View style={{ gap: 6 }}>
                <Text style={st.label}>INVITED, NOT JOINED YET</Text>
                <View style={st.card}>
                  {invites.map((v, i) => {
                    const expired = v.status === 'EXPIRED';
                    return (
                      <View key={v.id} style={[st.pad, { gap: 4 }, i > 0 && st.rule]}>
                        <View style={st.between}>
                          <Text style={st.rowTitle}>{fmtPhone(v.invitedPhone || '')}</Text>
                          <Text style={st.chip}>{ROLE_NAME[v.role]}</Text>
                        </View>
                        <Text style={[st.hint, expired && { color: palette.accentRamp[600] }]}>
                          {expired ? 'Invite expired. Send a new one.' : `Code ${v.code} · ${daysLeft(v.expiresAt)}`}
                        </Text>
                        <View style={st.actions}>
                          <TouchableOpacity style={st.plainBtn} disabled={!!busy} onPress={() => invite(v.invitedPhone || '', v.role)} accessibilityRole="button">
                            <Text style={st.link}>{expired ? 'Send new invite' : 'Send again'}</Text>
                          </TouchableOpacity>
                          <TouchableOpacity style={st.plainBtn} disabled={!!busy} onPress={() => cancelInvite(v)} accessibilityRole="button">
                            <Text style={st.danger}>{expired ? 'Clear' : 'Cancel invite'}</Text>
                          </TouchableOpacity>
                        </View>
                      </View>
                    );
                  })}
                </View>
              </View>
            ) : null}
          </ScrollView>
          <View style={st.footer}>
            <TouchableOpacity style={st.save} onPress={() => go({ at: 'add' })} accessibilityRole="button">
              <Text style={st.saveText}>+ Add person</Text>
            </TouchableOpacity>
          </View>
        </>
      )}
    </View>
  );
}

function RolePicker({ role, retail, disabled, onPick }: { role: Role; retail: boolean; disabled?: boolean; onPick: (r: Role) => void }) {
  return (
    <View style={{ gap: 8 }}>
      {(['STAFF', 'MANAGER'] as Role[]).map((r) => {
        const on = r === role;
        return (
          <TouchableOpacity key={r} style={[st.card, st.role, on && st.roleOn]} disabled={disabled} onPress={() => onPick(r)} accessibilityRole="radio" accessibilityState={{ checked: on }}>
            <View style={[st.radio, on && st.radioOn]}>{on ? <View style={st.radioDot} /> : null}</View>
            <View style={{ flex: 1 }}>
              <Text style={st.rowTitle}>{ROLE_NAME[r]}</Text>
              <Text style={st.hint}>{roleHint(r, retail)}</Text>
            </View>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

function AddPerson({ retail, busy, onSend }: { retail: boolean; busy: boolean; onSend: (phone: string, role: Role) => void }) {
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<Role>('STAFF');
  const ok = /^[6-9]\d{9}$/.test(phone);
  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <ScrollView contentContainerStyle={st.body} keyboardShouldPersistTaps="handled">
        <View style={{ gap: 6 }}>
          <Text style={st.label}>THEIR MOBILE NUMBER</Text>
          <View style={[st.card, st.phoneBox]}>
            <Text style={st.rowTitle}>+91</Text>
            <TextInput
              style={st.phone}
              value={fmtPhone(phone)}
              onChangeText={(v) => setPhone(v.replace(/\D/g, '').slice(0, 10))}
              keyboardType="number-pad"
              placeholder="98765 43210"
              placeholderTextColor={palette.neutral[500]}
              accessibilityLabel="Their mobile number"
            />
          </View>
          <Text style={[st.hint, { paddingHorizontal: 4 }]}>They join with a code sent to this number. Nobody else can use the invite.</Text>
        </View>
        <View style={{ gap: 6 }}>
          <Text style={st.label}>WHAT THEY CAN DO</Text>
          <RolePicker role={role} retail={retail} onPick={setRole} />
        </View>
        <TouchableOpacity style={[st.save, (!ok || busy) && { opacity: 0.5 }]} disabled={!ok || busy} onPress={() => onSend(phone, role)} accessibilityRole="button">
          <Text style={st.saveText}>{busy ? 'Making the invite…' : 'Send invite on WhatsApp'}</Text>
        </TouchableOpacity>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

/** The owner's PIN is the confirmation. Wrong tries share the lock screen's limit. */
function RemoveWithPin({ person, onRemove }: { person: TeamMember; onRemove: () => Promise<void> }) {
  const checkPin = useAuthStore((s) => s.checkPin);
  const [pin, setPin] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(false);
  const busy = useRef(false);
  const name = person.name || fmtPhone(person.phone);

  const onKey = async (d: string) => {
    if (busy.current || blocked) return;
    const next = pin + d;
    setErr(null);
    setPin(next);
    if (next.length < PIN_LEN) return;
    busy.current = true;
    const { ok, triesLeft } = await checkPin(next);
    if (ok) {
      try {
        await onRemove();
        return; // this view is gone
      } catch (e: any) {
        setErr(e?.message || 'Could not remove. Check your internet and try again.');
      }
    } else if (triesLeft <= 0) setBlocked(true);
    else setErr(`Wrong PIN. ${triesLeft} ${triesLeft === 1 ? 'try' : 'tries'} left.`);
    setPin('');
    busy.current = false;
  };

  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 20 }}>
      <View style={[st.card, st.pad, { gap: 4 }]}>
        <Text style={st.rowTitle}>Remove {name}?</Text>
        <Text style={st.hint}>Their phone is logged out the next time it is online. The bills they made stay in your shop. You can invite them again later.</Text>
      </View>
      {blocked ? (
        <Text style={[st.hint, { fontSize: 16, lineHeight: 22 }]}>
          5 wrong PINs. Next time you open floq, log in with a code sent to your number and choose a new PIN. Nobody was removed.
        </Text>
      ) : (
        <>
          <View style={{ alignItems: 'center', gap: 12 }}>
            <Text style={st.rowTitle}>Enter your PIN to remove them</Text>
            {err ? <Text accessibilityLiveRegion="polite" style={st.err}>{err}</Text> : null}
            <PinDots filled={pin.length} error={!!err && !pin} />
          </View>
          <PinPad onKey={onKey} onBackspace={() => { if (!busy.current) setPin(pin.slice(0, -1)); }} />
        </>
      )}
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
  error: { borderRadius: 14, marginHorizontal: 16, marginTop: 4, paddingHorizontal: 14, paddingVertical: 10, backgroundColor: palette.accentRamp[100], color: palette.accentRamp[600], fontFamily: fonts.semibold, fontSize: 16 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 8 },
  body: { padding: 16, paddingTop: 8, gap: 18, paddingBottom: 24 },
  label: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 13, letterSpacing: 0.3, color: palette.neutral[600], paddingHorizontal: 4 },
  card: { borderRadius: 14, backgroundColor: palette.card },
  pad: { padding: 14 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 12, minHeight: 72 },
  rule: { borderTopWidth: 1, borderTopColor: palette.surface },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  initial: { borderRadius: 8, width: 44, height: 44, backgroundColor: palette.surface, alignItems: 'center', justifyContent: 'center' },
  initialText: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 20, color: palette.ink },
  rowTitle: { fontFamily: fonts.semibold, fontSize: 16, color: palette.ink },
  hint: { fontFamily: fonts.body, fontSize: 14, lineHeight: 19, color: palette.neutral[600] },
  chip: { borderRadius: 8, fontFamily: fonts.semibold, fontSize: 13, color: palette.ink, backgroundColor: palette.surface, paddingHorizontal: 8, paddingVertical: 4, overflow: 'hidden' },
  chipOn: { backgroundColor: palette.ink, color: palette.onAccent },
  chev: { fontFamily: fonts.semibold, fontSize: 22, color: palette.neutral[600] },
  actions: { flexDirection: 'row', gap: 24 },
  plainBtn: { alignSelf: 'flex-start', minHeight: 48, justifyContent: 'center', paddingHorizontal: 4 },
  link: { fontFamily: fonts.semibold, fontSize: 16, color: palette.link },
  danger: { fontFamily: fonts.semibold, fontSize: 16, color: palette.accentRamp[600] },
  role: { flexDirection: 'row', gap: 12, padding: 14, borderWidth: 2, borderColor: 'transparent' },
  roleOn: { borderColor: palette.ink },
  radio: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: palette.neutral[600], alignItems: 'center', justifyContent: 'center' },
  radioOn: { borderColor: palette.ink },
  radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: palette.ink },
  phoneBox: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14 },
  phone: { flex: 1, minHeight: 56, fontFamily: fonts.semibold, fontSize: 20, color: palette.ink },
  err: { fontFamily: fonts.semibold, fontSize: 15, color: palette.accentRamp[600], textAlign: 'center' },
  footer: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 16 },
  save: { borderRadius: 14, minHeight: 56, backgroundColor: palette.highlight, alignItems: 'center', justifyContent: 'center' },
  saveText: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 17, color: palette.onHighlight },
});
