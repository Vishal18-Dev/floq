import React, { useEffect, useState } from 'react';
import { View, Text, ScrollView, TouchableOpacity, StyleSheet, Alert, TextInput } from 'react-native';
import { CreditCustomer } from '@floq/types';
import { GST_STATES, gstinValid } from '@floq/utils';
import { palette, fonts } from '../../theme';
import { useT } from '../../i18n';
import { INR, num, customerDays, isOverdue, retailPrefs } from '../../services/retail';
import { useCustomersStore } from '../../store/useCustomersStore';
import { EmptyState, HeroCard } from '../common/ui';
import { StatementSheet } from '../bills/BillsScreens';
import { openWhatsApp } from '../bills/SendSheet';
import { api } from '../../services/api';
import { StatePicker } from '../bills/GstScreens';
import { StandardOnly, useBasicOnly } from '../subscription/StandardOnly';
import { useBack } from '../../hooks/useBack';
import { useStoreStore } from '../../store/useStoreStore';

export function DuesScreen({ customers, storeName, onOpenBills }: { customers: CreditCustomer[]; storeName: string; onOpenBills?: () => void }) {
  const { t } = useT();
  const basicOnly = useBasicOnly();
  const [openId, setOpenId] = useState<string | null>(null);
  const [remind, setRemind] = useState<CreditCustomer | null>(null);
  const [adding, setAdding] = useState(false);
  const [paying, setPaying] = useState<CreditCustomer | null>(null);
  const [editing, setEditing] = useState<CreditCustomer | null>(null);
  const [statement, setStatement] = useState<CreditCustomer | null>(null);

  const owing = customers.filter((c) => c.owes > 0);
  const overdue = owing.filter(isOverdue).sort((a, b) => b.owes - a.owes);
  const total = owing.reduce((s, c) => s + c.owes, 0);

  // Owing first, then overdue, then biggest balance.
  const rows = [...customers].sort(
    (a, b) =>
      Number(b.owes > 0) - Number(a.owes > 0) ||
      Number(isOverdue(b)) - Number(isOverdue(a)) ||
      b.owes - a.owes
  );

  const addBtn = (
    <TouchableOpacity style={styles.addBtn} onPress={() => setAdding(true)} activeOpacity={0.85}>
      <Text style={styles.addText}>+ Add customer</Text>
    </TouchableOpacity>
  );
  const addSheet = adding ? <AddCustomerSheet onClose={() => setAdding(false)} /> : null;

  if (customers.length === 0) {
    return (
      <View style={styles.wrap}>
        <EmptyState title="No credit accounts yet" subtitle="Add a regular customer or shop, then charge their bills ‘On credit’." />
        <View style={{ paddingHorizontal: 16 }}>{addBtn}</View>
        {addSheet}
      </View>
    );
  }

  return (
    <View style={styles.wrap}>
      <View style={styles.head}>
        <HeroCard>
          <View>
            <Text style={styles.headLabel}>To collect</Text>
            <Text style={styles.headTotal}>{INR(total)}</Text>
            <Text style={styles.headSub}>
              {owing.length} {owing.length === 1 ? 'customer' : 'customers'} · {overdue.length} overdue
            </Text>
          </View>
        </HeroCard>
        {overdue.length > 0 ? (
          <View style={styles.overdueCard}>
            <Text style={styles.overdueTitle}>Collect these first</Text>
            <Text style={styles.overdueText}>
              {INR(overdue.reduce((s, c) => s + c.owes, 0))} is more than {retailPrefs().termDays} days old: {overdue.slice(0, 3).map((c) => c.name).join(', ')}{overdue.length > 3 ? ` and ${overdue.length - 3} more` : ''}.
            </Text>
          </View>
        ) : null}
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}>{addBtn}</View>
          {onOpenBills ? (
            <TouchableOpacity style={[styles.addBtn, { flex: 1 }]} onPress={onOpenBills} activeOpacity={0.85}>
              <Text style={styles.addText}>Bills</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      </View>

      <ScrollView contentContainerStyle={{ padding: 16, gap: 8, paddingBottom: 24 }}>
        {rows.map((c) => {
          const paid = c.owes === 0;
          const late = isOverdue(c);
          const days = customerDays(c);
          const open = openId === c.id;
          return (
            <View key={c.id} style={styles.card}>
              <TouchableOpacity
                style={styles.cardTop}
                activeOpacity={0.7}
                onPress={() => setOpenId(open ? null : c.id)}
                accessibilityRole="button"
              >
                <View style={{ flex: 1 }}>
                  <Text style={styles.name}>{c.name}</Text>
                  <Text style={styles.kind}>
                    {c.kind === 'SHOP' ? 'Shop' : 'Regular customer'}
                    {c.creditLimit > 0 ? ` · limit ${INR(c.creditLimit)}` : ''}
                  </Text>
                </View>
                <View style={{ alignItems: 'flex-end', gap: 4 }}>
                  <Text style={styles.owes}>{INR(c.owes)}</Text>
                  <Text style={[styles.chip, paid ? styles.chipPaid : late ? styles.chipLate : styles.chipDue]}>
                    {paid ? 'Paid' : late ? `${days} days · overdue` : days === 0 ? 'Since today' : days === 1 ? '1 day' : `${days} days`}
                  </Text>
                </View>
              </TouchableOpacity>
              {open ? (
                <View style={[styles.actions, { flexWrap: 'wrap' }]}>
                  {!paid ? (
                    <TouchableOpacity style={styles.paidBtn} onPress={() => setPaying(c)}>
                      <Text style={styles.paidText}>Got paid</Text>
                    </TouchableOpacity>
                  ) : null}
                  {!paid ? (
                    <TouchableOpacity style={styles.remindBtn} onPress={() => setRemind(c)}>
                      <Text style={styles.remindText}>Remind</Text>
                    </TouchableOpacity>
                  ) : null}
                  <TouchableOpacity style={styles.remindBtn} onPress={() => setStatement(c)}>
                    <Text style={styles.remindText}>Statement</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.remindBtn} onPress={() => setEditing(c)}>
                    <Text style={styles.remindText}>Edit</Text>
                  </TouchableOpacity>
                </View>
              ) : null}
            </View>
          );
        })}
      </ScrollView>

      {addSheet}
      {paying ? <GotPaidSheet customer={paying} onClose={() => setPaying(null)} /> : null}
      {editing ? <AddCustomerSheet edit={editing} onClose={() => setEditing(null)} /> : null}
      {statement ? (basicOnly ? <LockedStatement onClose={() => setStatement(null)} /> : <StatementSheet customer={statement} onClose={() => setStatement(null)} />) : null}
      {remind ? <RemindSheet customer={remind} storeName={storeName} onClose={() => setRemind(null)} /> : null}
    </View>
  );
}

function LockedStatement({ onClose }: { onClose: () => void }) {
  useBack(onClose);
  return (
    <View style={styles.overlay}>
      <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={onClose} accessibilityLabel="Close" />
      <View style={styles.sheet}>
        <View style={styles.sheetGrip} />
        <StandardOnly title="Send an account statement" body="One page with every bill and payment, and what is left to pay. Reminders on WhatsApp still work on Basic." />
      </View>
    </View>
  );
}

/** Money received: all of it, or part. Clears the oldest bills first. */
function GotPaidSheet({ customer, onClose }: { customer: CreditCustomer; onClose: () => void }) {
  const markPaid = useCustomersStore((s) => s.markPaid);
  const [amount, setAmount] = useState(String(customer.owes));
  const [busy, setBusy] = useState(false);
  useBack(() => { if (!busy) onClose(); });
  const amt = num(amount);
  const valid = amt > 0 && amt <= customer.owes;

  // Cash goes in the box and is counted at night, so ask how it was paid.
  const pay = async (method: 'CASH' | 'UPI') => {
    if (!valid || busy) return;
    setBusy(true);
    try {
      await markPaid(customer.id, method, amt);
      onClose();
    } catch (e: any) {
      Alert.alert('Payment not saved', e?.network ? `${e.message} Check the balance before you enter it again.` : e?.message || 'Try again.');
      setBusy(false);
    }
  };

  return (
    <View style={styles.overlay}>
      <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={() => { if (!busy) onClose(); }} />
      <View style={styles.sheet}>
        <View style={styles.sheetGrip} />
        <Text style={styles.sheetTitle}>How much did {customer.name} pay?</Text>
        <Text style={styles.sheetSub}>They owe {INR(customer.owes)}. Change the amount if they paid part of it.</Text>
        <TextInput style={styles.input} value={amount} onChangeText={setAmount} keyboardType="decimal-pad" selectTextOnFocus accessibilityLabel="Amount received" />
        <Text style={styles.sheetSub}>
          {!(amt > 0) ? 'Type the amount in numbers.' : amt > customer.owes ? `That is more than the ${INR(customer.owes)} they owe.` : amt < customer.owes ? `${INR(customer.owes - amt)} will still be due.` : 'This clears their account.'}
        </Text>
        <View style={styles.actions}>
          {(['CASH', 'UPI'] as const).map((m) => (
            <TouchableOpacity key={m} style={[styles.sendBtn, { flex: 1 }, (!valid || busy) && { opacity: 0.5 }]} disabled={!valid || busy} onPress={() => pay(m)}>
              <Text style={styles.sendText}>{busy ? '…' : m === 'CASH' ? 'Paid cash' : 'Paid UPI'}</Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>
    </View>
  );
}

/** Add a credit account, or change one. Used from Dues, shop orders and the
 *  bill's "Whose account?" picker. */
export function AddCustomerSheet({ onClose, onAdded, edit, shop }: { onClose: () => void; onAdded?: (c: CreditCustomer) => void; edit?: CreditCustomer; shop?: boolean }) {
  const { addCustomer, updateCustomer, removeCustomer } = useCustomersStore();
  const defaultLimit = useStoreStore((s) => s.settings?.defaultCreditLimit) || 0;
  const [name, setName] = useState(edit?.name || '');
  const [phone, setPhone] = useState(edit?.phone || '');
  const [kind, setKind] = useState<'REGULAR' | 'SHOP'>(edit?.kind || (shop ? 'SHOP' : 'REGULAR'));
  const [limit, setLimit] = useState(edit?.creditLimit ? String(edit.creditLimit) : '');
  const [owes, setOwes] = useState('');
  const gst = useStoreStore((s) => !!s.settings?.gst);
  const [gstin, setGstin] = useState(edit?.gstin || '');
  const [address, setAddress] = useState(edit?.address || '');
  const [stateCode, setStateCode] = useState(edit?.stateCode || '');
  const [busy, setBusy] = useState(false);
  useBack(() => { if (!busy) onClose(); });

  const save = async () => {
    if (!name.trim() || busy) return;
    const digits = phone.replace(/\D/g, '').slice(-10);
    if (phone.trim() && digits.length !== 10) return Alert.alert('Check the number', 'A WhatsApp number has 10 digits. Leave it blank if you don’t have it.');
    const cap = limit.trim() ? num(limit) : 0;
    const old = owes.trim() ? num(owes) : 0;
    if (isNaN(cap) || isNaN(old)) return Alert.alert('Check the amount', 'Use numbers only, like 5000.');
    if (gst && gstin && !gstinValid(gstin)) return Alert.alert('Check the GSTIN', 'One of the 15 characters is wrong. Check it with the customer, or leave it blank.');
    if (gst && gstin && !address.trim()) return Alert.alert('Add the address', 'A GST invoice to a business needs its address.');
    const buyer = gst ? { gstin, address: address.trim(), stateCode: gstin ? '' : stateCode } : {};
    setBusy(true);
    try {
      if (edit) {
        await updateCustomer(edit.id, { name: name.trim(), kind, phone: digits, creditLimit: cap, ...buyer });
        onClose();
        return;
      }
      const c = await addCustomer({ name: name.trim(), kind, phone: digits || undefined, creditLimit: limit.trim() ? cap : undefined, owes: old || undefined, ...buyer });
      onClose();
      onAdded?.(c);
    } catch (e: any) {
      Alert.alert(edit ? 'Could not save' : 'Could not add customer', e?.message || 'Try again.');
      setBusy(false);
    }
  };

  const remove = () =>
    Alert.alert(`Remove ${edit!.name}?`, 'Only for an account added by mistake.', [
      { text: 'Keep', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => removeCustomer(edit!.id).then(onClose).catch((e) => Alert.alert('Not removed', e?.message || 'Try again.')) },
    ]);

  return (
    <View style={styles.overlay}>
      <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={onClose} />
      <View style={styles.sheet}>
        <View style={styles.sheetGrip} />
        <Text style={styles.sheetTitle}>{edit ? 'Edit customer' : shop ? 'New shop' : 'New credit customer'}</Text>
        <ScrollView style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 12 }} keyboardShouldPersistTaps="handled">
        <TextInput style={styles.input} placeholder="Name" value={name} onChangeText={setName} autoFocus={!edit} placeholderTextColor={palette.neutral[600]} />
        <TextInput style={styles.input} placeholder="WhatsApp number (optional)" value={phone} onChangeText={setPhone} keyboardType="phone-pad" placeholderTextColor={palette.neutral[600]} />
        <TextInput style={styles.input} placeholder={edit || !defaultLimit ? 'Credit limit ₹ (blank for no limit)' : `Credit limit ₹ (blank for ${INR(defaultLimit)}, 0 for none)`} value={limit} onChangeText={setLimit} keyboardType="decimal-pad" placeholderTextColor={palette.neutral[600]} accessibilityLabel="Credit limit" />
        {edit ? null : (
          <TextInput style={styles.input} placeholder="Already owes you ₹ (old dues, optional)" value={owes} onChangeText={setOwes} keyboardType="decimal-pad" placeholderTextColor={palette.neutral[600]} accessibilityLabel="Already owes" />
        )}
        <View style={styles.actions}>
          {(['REGULAR', 'SHOP'] as const).map((k) => (
            <TouchableOpacity key={k} style={[styles.kindBtn, kind === k && styles.kindOn]} onPress={() => setKind(k)}>
              <Text style={[styles.kindText, kind === k && styles.kindTextOn]}>{k === 'SHOP' ? 'Shop' : 'Regular customer'}</Text>
            </TouchableOpacity>
          ))}
        </View>
        {gst ? (
          <>
            <Text style={styles.sheetSub}>For GST invoices</Text>
            <TextInput style={styles.input} placeholder="GSTIN (if they have one)" value={gstin} onChangeText={(v) => setGstin(v.toUpperCase().replace(/\s/g, '').slice(0, 15))} autoCapitalize="characters" autoCorrect={false} placeholderTextColor={palette.neutral[600]} accessibilityLabel="GSTIN" />
            <TextInput style={styles.input} placeholder={gstin ? 'Address' : 'Address (needed for ₹50,000 or more)'} value={address} onChangeText={setAddress} maxLength={200} placeholderTextColor={palette.neutral[600]} accessibilityLabel="Address" />
            {gstinValid(gstin) ? <Text style={styles.sheetSub}>State: {GST_STATES[gstin.slice(0, 2)]}</Text> : gstin ? null : <StatePicker value={stateCode} onChange={setStateCode} />}
          </>
        ) : null}
        </ScrollView>
        <TouchableOpacity style={[styles.sendBtn, (!name.trim() || busy) && { opacity: 0.5 }]} onPress={save} disabled={!name.trim() || busy} activeOpacity={0.85}>
          <Text style={styles.sendText}>{busy ? '…' : edit ? 'Save' : 'Add'}</Text>
        </TouchableOpacity>
        {edit && edit.owes === 0 ? (
          <TouchableOpacity style={styles.removeBtn} onPress={remove} disabled={busy}><Text style={styles.remindText}>Remove this customer</Text></TouchableOpacity>
        ) : null}
      </View>
    </View>
  );
}

/** WhatsApp only makes web addresses tappable, not upi:// links, so the reminder
 *  carries a small web page: a Pay button with the shop's UPI ID and whatever
 *  is owed at that moment. */
function RemindSheet({ customer, storeName, onClose }: { customer: CreditCustomer; storeName: string; onClose: () => void }) {
  const upiId = useStoreStore((s) => s.settings?.upiId);
  // undefined while it loads, null if there is no link to add.
  const [link, setLink] = useState<string | null | undefined>(upiId ? undefined : null);
  const days = customerDays(customer);
  const due = `Hello ${customer.name}, ${INR(customer.owes)} is due to ${storeName}${days > 0 ? `, since ${days} ${days === 1 ? 'day' : 'days'}` : ''}.`;
  const pay = link ? `\n\nPay by UPI here:\n${link}\n\n` : upiId ? ` You can pay by UPI to ${upiId}. ` : ' ';
  const message = `${due}${pay}Thank you.`;
  useBack(onClose);

  useEffect(() => {
    if (!upiId) return;
    let live = true;
    const done = (url: string | null) => { if (live) setLink((l) => (l === undefined ? url : l)); };
    // On a slow network the reminder goes with the UPI ID instead of making the owner wait.
    const giveUp = setTimeout(() => done(null), 8000);
    api.payLink(customer.id).then((r) => done(api.payPageUrl(r.path)), () => done(null));
    return () => { live = false; clearTimeout(giveUp); };
  }, [customer.id, upiId]);

  const loading = link === undefined;
  const send = async () => {
    await openWhatsApp(customer.phone, message);
    onClose();
  };

  return (
    <View style={styles.overlay}>
      <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={onClose} />
      <View style={styles.sheet}>
        <View style={styles.sheetGrip} />
        <Text style={styles.sheetTitle}>Remind {customer.name}</Text>
        <Text style={styles.sheetSub}>Goes on WhatsApp. You can edit it there before sending.</Text>
        <View style={styles.msgBox}>
          <Text style={styles.msgText}>{loading ? `${due}\n\nAdding the pay link…` : message}</Text>
        </View>
        {loading || link ? null : (
          <Text style={styles.sheetSub}>
            {upiId ? 'Could not add the pay link, so your UPI ID is in the message instead.' : 'Add your UPI ID in Settings and reminders will carry a link to pay you.'}
          </Text>
        )}
        <TouchableOpacity style={[styles.sendBtn, loading && { opacity: 0.5 }]} onPress={send} disabled={loading} activeOpacity={0.85}>
          <Text style={styles.sendText}>{loading ? '…' : 'Send on WhatsApp'}</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: palette.bg },
  head: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 10, gap: 12 },
  headLabel: { fontFamily: fonts.semibold, fontSize: 15, color: palette.onDarkMuted },
  headTotal: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 46, lineHeight: 52, color: palette.bg, letterSpacing: -1, marginTop: 4 },
  headSub: { fontFamily: fonts.body, fontSize: 15, color: palette.onDarkMuted },
  overdueCard: { borderRadius: 14, backgroundColor: palette.ink, padding: 14, marginTop: 8, gap: 2 },
  overdueTitle: { fontFamily: fonts.semibold, fontSize: 16, color: palette.highlight },
  overdueText: { fontFamily: fonts.body, fontSize: 16, color: palette.bg, lineHeight: 22 },
  card: { borderRadius: 14, backgroundColor: palette.card, padding: 14, gap: 10 },
  cardTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  name: { fontFamily: fonts.semibold, fontSize: 16, color: palette.ink, lineHeight: 20 },
  kind: { fontFamily: fonts.body, fontSize: 14, color: palette.neutral[600] },
  owes: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 20, color: palette.ink },
  chip: { fontFamily: fonts.semibold, fontSize: 12, paddingHorizontal: 8, paddingVertical: 2, overflow: 'hidden' },
  chipPaid: { borderRadius: 8, backgroundColor: palette.successBg, color: palette.success },
  chipLate: { backgroundColor: palette.accentRamp[100], color: palette.accentRamp[600] },
  chipDue: { borderWidth: 1.5, borderColor: palette.neutral[600], color: palette.ink },
  actions: { flexDirection: 'row', gap: 8 },
  removeBtn: { minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  remindBtn: { borderRadius: 14, flexGrow: 1, flexBasis: '45%', minHeight: 48, backgroundColor: palette.bg, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: palette.dividerFaint },
  remindText: { fontFamily: fonts.semibold, fontSize: 16, color: palette.ink },
  paidBtn: { borderRadius: 14, flexGrow: 1, flexBasis: '45%', minHeight: 48, backgroundColor: palette.successBg, alignItems: 'center', justifyContent: 'center' },
  paidText: { fontFamily: fonts.semibold, fontSize: 16, color: palette.success },
  overlay: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: 'rgba(16,19,23,0.45)', justifyContent: 'flex-end' },
  sheet: { borderTopLeftRadius: 28, borderTopRightRadius: 28, backgroundColor: palette.bg, padding: 16, gap: 12, maxHeight: '90%' },
  sheetGrip: { width: 40, height: 4, borderRadius: 2, backgroundColor: palette.surface, alignSelf: 'center' },
  sheetTitle: { fontFamily: fonts.semibold, fontSize: 20, color: palette.ink },
  sheetSub: { fontFamily: fonts.body, fontSize: 14, color: palette.neutral[600] },
  msgBox: { borderRadius: 14, backgroundColor: palette.card, padding: 14 },
  msgText: { fontFamily: fonts.body, fontSize: 16, color: palette.ink, lineHeight: 24 },
  sendBtn: { borderRadius: 14, minHeight: 64, backgroundColor: palette.highlight, alignItems: 'center', justifyContent: 'center' },
  addBtn: { borderRadius: 14, minHeight: 48, backgroundColor: palette.card, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: palette.dividerFaint },
  addText: { fontFamily: fonts.semibold, fontSize: 16, color: palette.ink },
  input: { borderRadius: 14, minHeight: 52, backgroundColor: palette.card, paddingHorizontal: 14, fontFamily: fonts.semibold, fontSize: 16, color: palette.ink, borderWidth: 1, borderColor: palette.dividerFaint },
  kindBtn: { borderRadius: 14, flex: 1, minHeight: 48, backgroundColor: palette.card, alignItems: 'center', justifyContent: 'center' },
  kindOn: { backgroundColor: palette.ink },
  kindText: { fontFamily: fonts.semibold, fontSize: 15, color: palette.ink },
  kindTextOn: { color: palette.bg },
  sendText: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 20, color: palette.onHighlight },
});
