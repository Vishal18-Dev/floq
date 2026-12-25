import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { View, Text, TextInput, TouchableOpacity, ScrollView, StyleSheet, Alert, Linking, Image, ActivityIndicator } from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import type { BillLayout, CreditCustomer } from '@floq/types';
import { businessDate } from '@floq/utils';
import { palette, fonts } from '../../theme';
import { api, BillRow } from '../../services/api';
import { INR, num, paisa } from '../../services/retail';
import { useBack } from '../../hooks/useBack';
import { useStoreStore } from '../../store/useStoreStore';
import { useCustomersStore } from '../../store/useCustomersStore';
import { SendSheet, openWhatsApp, s as sheet } from './SendSheet';
import { ReturnSheet } from './GstScreens';

const dateLabel = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });

export function Head({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <View style={st.head}>
      <TouchableOpacity onPress={onBack} style={st.back} accessibilityRole="button" accessibilityLabel="Back">
        <Text style={st.backArrow}>←</Text>
      </TouchableOpacity>
      <Text style={st.title}>{title}</Text>
    </View>
  );
}

function billStatus(b: BillRow): { text: string; tone: 'ok' | 'due' | 'muted' } {
  if (b.kind === 'ESTIMATE') return b.status === 'BILLED' ? { text: 'Estimate · billed', tone: 'muted' } : { text: 'Estimate', tone: 'muted' };
  if (b.status === 'CANCELLED') return { text: 'Cancelled', tone: 'muted' };
  if (b.due <= 0) return { text: `Paid${b.payMethod && b.payMethod !== 'CREDIT' ? ` · ${b.payMethod === 'UPI' ? 'UPI' : 'Cash'}` : ''}`, tone: 'ok' };
  return b.due < b.total ? { text: `Part paid · ${INR(b.due)} left`, tone: 'due' } : { text: 'Unpaid', tone: 'due' };
}

/* ---------- 6m Bills and invoices ---------- */
const billName = (b: BillRow) => (b.kind === 'ESTIMATE' ? b.number : b.number ? `${b.gst ? 'Invoice' : 'Bill'} ${b.number}` : 'Counter sale');

export function BillsScreen({ onBack, onMakeBill, onCancelled }: { onBack: () => void; onCancelled: () => void; onMakeBill: (e: { id: string; cart: Record<string, number> }) => void }) {
  const shop = useStoreStore((x) => x.store?.name) || 'floq';
  const customers = useCustomersStore((x) => x.customers);
  const [bills, setBills] = useState<BillRow[] | null>(null);
  const [filter, setFilter] = useState<'all' | 'unpaid' | 'estimates'>('all');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [sending, setSending] = useState<BillRow | null>(null);
  const [paying, setPaying] = useState<BillRow | null>(null);
  const [returning, setReturning] = useState<BillRow | null>(null);

  const load = useCallback(() => {
    api.getBills().then((r) => setBills(r.bills)).catch((e) => { setBills((b) => b || []); Alert.alert('Could not load bills', e?.message || 'Try again.'); });
  }, []);
  useEffect(load, [load]);

  const cancel = (b: BillRow) =>
    Alert.alert(
      `Cancel ${b.number ? `${b.gst ? 'invoice' : 'bill'} ${b.number}` : 'this sale'}?`,
      `The items go back into stock and ${INR(b.total)} comes off ${b.payMethod === 'CREDIT' ? `${b.name || 'the customer'}’s dues` : `today’s sales. Give the ${b.payMethod === 'UPI' ? 'UPI money' : 'cash'} back to the customer yourself`}. This can’t be undone.`,
      [
        { text: 'Keep it', style: 'cancel' },
        {
          text: b.gst ? 'Cancel invoice' : 'Cancel bill', style: 'destructive',
          onPress: () => api.cancelBill(b.id).then(() => { load(); onCancelled(); }).catch((e) => Alert.alert('Not cancelled', e?.message || 'Try again.')),
        },
      ]
    );

  const phoneOf = (b: BillRow) => b.phone || customers.find((c) => c.id === b.customerId)?.phone;
  const unpaid = (bills || []).filter((b) => b.kind === 'BILL' && b.due > 0);
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (bills || []).filter((b) => {
      if (filter === 'unpaid' && !(b.kind === 'BILL' && b.due > 0)) return false;
      if (filter === 'estimates' && b.kind !== 'ESTIMATE') return false;
      return !t || b.number.toLowerCase().includes(t) || (b.name || '').toLowerCase().includes(t);
    });
  }, [bills, filter, q]);

  return (
    <View style={st.screen}>
      <Head title="Bills and invoices" onBack={onBack} />
      <View style={st.pad}>
        <TextInput style={sheet.input} value={q} onChangeText={setQ} placeholder="Search by name or bill number" placeholderTextColor={palette.neutral[500]} />
        <View style={sheet.seg}>
          {([['all', 'All'], ['unpaid', `Unpaid · ${unpaid.length}`], ['estimates', 'Estimates']] as const).map(([v, l]) => (
            <TouchableOpacity key={v} style={[sheet.segBtn, filter === v && sheet.segOn]} onPress={() => setFilter(v)} accessibilityState={{ selected: filter === v }}>
              <Text style={[sheet.segText, filter === v && sheet.segTextOn]}>{l}</Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>
      {!bills ? (
        <ActivityIndicator color={palette.ink} style={{ marginTop: 40 }} />
      ) : (
        <ScrollView contentContainerStyle={st.list}>
          {shown.length === 0 ? (
            <Text style={st.empty}>{bills.length === 0 ? 'No bills yet. After a sale, tap Send bill and it shows here.' : 'Nothing matches.'}</Text>
          ) : null}
          {shown.map((b) => {
            const stt = billStatus(b);
            const isOpen = open === b.id;
            return (
              <View key={b.id} style={st.card}>
                <TouchableOpacity style={st.rowTop} onPress={() => setOpen(isOpen ? null : b.id)} accessibilityRole="button">
                  <View style={{ flex: 1 }}>
                    <Text style={st.name} numberOfLines={1}>{b.name || 'Walk-in customer'}</Text>
                    <Text style={st.sub}>{billName(b)} · {dateLabel(b.createdAt)}</Text>
                  </View>
                  <View style={{ alignItems: 'flex-end', gap: 4 }}>
                    <Text style={st.amt}>{INR(b.total)}</Text>
                    <Text style={[st.chip, stt.tone === 'ok' ? st.chipOk : stt.tone === 'due' ? st.chipDue : st.chipMuted]}>{stt.text}</Text>
                  </View>
                </TouchableOpacity>
                {isOpen ? (
                  <View style={st.actions}>
                    {b.number ? <Action label="Open" onPress={() => Linking.openURL(api.publicUrl(b.path)).catch(() => Alert.alert('Could not open the bill', 'Try again.'))} /> : null}
                    {b.status !== 'CANCELLED' ? <Action label="Send" onPress={() => setSending(b)} /> : null}
                    {b.kind === 'BILL' && b.due > 0 ? <Action label="Record payment" strong onPress={() => setPaying(b)} /> : null}
                    {b.gst && b.status !== 'CANCELLED' ? <Action label="Return goods" onPress={() => setReturning(b)} /> : null}
                    {canCancel(b) ? <Action label={b.gst ? 'Cancel invoice' : 'Cancel bill'} onPress={() => cancel(b)} /> : null}
                    {b.kind === 'ESTIMATE' && b.status !== 'BILLED' && b.cart ? <Action label="Make bill" strong onPress={() => onMakeBill({ id: b.id, cart: b.cart! })} /> : null}
                  </View>
                ) : null}
              </View>
            );
          })}
        </ScrollView>
      )}

      {sending ? (
        <SendSheet
          title={sending.kind === 'ESTIMATE' ? 'Send the estimate' : sending.gst ? 'Send the invoice' : 'Send the bill'}
          heading={`${billName(sending)} · ${billStatus(sending).text}`}
          amount={sending.total}
          defaultPhone={phoneOf(sending)}
          defaultName={sending.name}
          askName={sending.kind === 'BILL'}
          makeLink={async (c) => {
            if (sending.kind === 'ESTIMATE') return { url: api.publicUrl(sending.path), label: `Estimate ${sending.number}` };
            const r = await api.shareBill(sending.id, c);
            return { url: api.publicUrl(r.path), label: `${sending.gst ? 'Invoice' : 'Bill'} ${r.number}` };
          }}
          message={(label, url) => `${shop}: ${label} for ${INR(sending.total)}. See or save it here: ${url}`}
          onClose={() => { setSending(null); load(); }}
        />
      ) : null}

      {paying ? <RecordPaymentSheet bill={paying} phone={phoneOf(paying)} onClose={() => setPaying(null)} onSaved={load} /> : null}
      {returning ? <ReturnSheet bill={returning} phone={phoneOf(returning)} onClose={() => setReturning(null)} onSaved={() => { load(); onCancelled(); }} /> : null}
    </View>
  );
}

/** Credit bills until money comes in, and paid sales on the day (the server has the final say). */
function canCancel(b: BillRow): boolean {
  if (b.kind !== 'BILL' || b.status === 'CANCELLED') return false;
  if (b.payMethod === 'CREDIT') return b.due === b.total;
  return businessDate(new Date(b.createdAt)) === businessDate();
}

export function Action({ label, onPress, strong }: { label: string; onPress: () => void; strong?: boolean }) {
  return (
    <TouchableOpacity style={[st.action, strong && st.actionStrong]} onPress={onPress}>
      <Text style={st.actionText}>{label}</Text>
    </TouchableOpacity>
  );
}

/* ---------- 6n Record payment ---------- */
function RecordPaymentSheet({ bill, phone, onClose, onSaved }: { bill: BillRow; phone?: string; onClose: () => void; onSaved: () => void }) {
  const shop = useStoreStore((x) => x.store?.name) || 'floq';
  const loadCustomers = useCustomersStore((x) => x.loadCustomers);
  const [amount, setAmount] = useState(String(paisa(bill.due)));
  useBack(onClose);
  const [method, setMethod] = useState<'UPI' | 'CASH' | 'BANK'>('UPI');
  const [receipt, setReceipt] = useState(!!phone);
  const [busy, setBusy] = useState(false);
  const amt = num(amount) || 0;
  const valid = amt > 0 && amt <= bill.due;

  const save = async () => {
    if (!valid || busy) return;
    setBusy(true);
    try {
      const r = await api.recordBillPayment(bill.id, amt, method);
      loadCustomers();
      onSaved();
      if (receipt && phone) {
        const left = r.due > 0 ? ` ${INR(r.due)} is left to pay.` : ' This bill is fully paid.';
        await openWhatsApp(phone, `${shop}: received ${INR(amt)} for ${billName(bill)}, thank you.${left} Bill: ${api.publicUrl(bill.path)}`);
      }
      onClose();
    } catch (e: any) {
      Alert.alert('Could not record the payment', e?.message || 'Try again.');
      setBusy(false);
    }
  };

  return (
    <View style={sheet.overlay}>
      <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={onClose} />
      <View style={sheet.sheet}>
        <View style={sheet.grip} />
        <View style={sheet.headCard}>
          <Text style={sheet.headSub}>{bill.name || 'Customer'} · {billName(bill)} · left to pay</Text>
          <Text style={sheet.headAmt}>{INR(bill.due)}</Text>
        </View>
        <Text style={sheet.title}>Record payment</Text>
        <TextInput style={sheet.input} value={amount} onChangeText={setAmount} keyboardType="decimal-pad" accessibilityLabel="Amount received" />
        <View style={sheet.seg}>
          {(['UPI', 'CASH', 'BANK'] as const).map((m) => (
            <TouchableOpacity key={m} style={[sheet.segBtn, method === m && sheet.segOn]} onPress={() => setMethod(m)}>
              <Text style={[sheet.segText, method === m && sheet.segTextOn]}>{m === 'UPI' ? 'UPI' : m === 'CASH' ? 'Cash' : 'Bank'}</Text>
            </TouchableOpacity>
          ))}
        </View>
        {phone ? (
          <TouchableOpacity style={st.checkRow} onPress={() => setReceipt((x) => !x)} accessibilityRole="checkbox" accessibilityState={{ checked: receipt }}>
            <Text style={st.check}>{receipt ? '☑' : '☐'}</Text>
            <Text style={sheet.note}>Send a receipt on WhatsApp with the new balance</Text>
          </TouchableOpacity>
        ) : null}
        {!(amt > 0) ? <Text style={st.err}>Type the amount in numbers.</Text> : null}
        {!valid && amt > bill.due ? <Text style={st.err}>Only {INR(bill.due)} is left on this bill.</Text> : null}
        <TouchableOpacity style={[sheet.primary, (!valid || busy) && { opacity: 0.5 }]} onPress={save} disabled={!valid || busy}>
          <Text style={sheet.primaryText}>{busy ? '…' : `Mark ${INR(amt)} received`}</Text>
        </TouchableOpacity>
        <Text style={sheet.note}>The bill and the Dues book update together.</Text>
      </View>
    </View>
  );
}

/* ---------- 6c Statement (from Dues) ---------- */
export function StatementSheet({ customer, onClose }: { customer: CreditCustomer; onClose: () => void }) {
  const shop = useStoreStore((x) => x.store?.name) || 'floq';
  const now = new Date();
  const ym = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  const last = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const periods: [string, string][] = [
    ['unpaid', 'All unpaid'],
    [ym(now), now.toLocaleDateString('en-IN', { month: 'long' })],
    [ym(last), last.toLocaleDateString('en-IN', { month: 'long' })],
  ];
  const [period, setPeriod] = useState('unpaid');
  return (
    <SendSheet
      title={`Statement for ${customer.name}`}
      heading={`Owes · ${periods.find((p) => p[0] === period)?.[1]}`}
      amount={customer.owes}
      defaultPhone={customer.phone}
      askName={false}
      extra={
        <View style={sheet.seg}>
          {periods.map(([v, l]) => (
            <TouchableOpacity key={v} style={[sheet.segBtn, period === v && sheet.segOn]} onPress={() => setPeriod(v)}>
              <Text style={[sheet.segText, period === v && sheet.segTextOn]}>{l}</Text>
            </TouchableOpacity>
          ))}
        </View>
      }
      makeLink={async () => {
        const r = await api.statementLink(customer.id, period);
        return { url: api.publicUrl(r.path), label: 'Statement' };
      }}
      message={(_l, url) => `${shop}: hello ${customer.name}, your account statement is here. ${INR(customer.owes)} to pay, by UPI from the link: ${url}`}
      onClose={onClose}
    />
  );
}

/* ---------- 6l Bill layout ---------- */
const PAPERS: [NonNullable<BillLayout['paper']>, string, string][] = [
  ['phone', 'Phone / A4', 'Full page. Best for WhatsApp and email.'],
  ['80', '80 mm roll', 'For an 80 mm thermal printer roll.'],
  ['58', '58 mm roll', 'For a small 58 mm printer roll.'],
];
const LANGS: [NonNullable<BillLayout['lang']>, string][] = [['en', 'English'], ['hi', 'हिन्दी'], ['both', 'Both']];

export function layoutOf(p?: BillLayout): Required<Omit<BillLayout, 'saved'>> {
  return { paper: p?.paper || 'phone', lang: p?.lang || 'en', showLogo: p?.showLogo !== false, showQr: p?.showQr !== false, floqLine: p?.floqLine !== false, thanks: p?.thanks ?? 'Thank you, visit again!' };
}

export function BillLayoutScreen({ onBack }: { onBack: () => void }) {
  const store = useStoreStore((x) => x.store);
  const settings = useStoreStore((x) => x.settings);
  const subscription = useStoreStore((x) => x.subscription);
  const updateSettings = useStoreStore((x) => x.updateSettings);
  const [l, setL] = useState(layoutOf(settings?.servicePrefs?.bill));
  const [busy, setBusy] = useState(false);
  const yearly = subscription?.plan === 'annual';
  const set = (p: Partial<typeof l>) => setL((x) => ({ ...x, ...p }));

  const save = async () => {
    setBusy(true);
    try {
      await updateSettings({ servicePrefs: { ...settings?.servicePrefs, bill: { ...l, floqLine: yearly ? l.floqLine : true, saved: true } } });
      onBack();
    } catch (e: any) {
      Alert.alert('Could not save', e?.message || 'Try again.');
      setBusy(false);
    }
  };

  const width = l.paper === '58' ? 200 : l.paper === '80' ? 260 : undefined;
  const label = (en: string, hi: string) => (l.lang === 'en' ? en : l.lang === 'hi' ? hi : `${en} / ${hi}`);
  return (
    <View style={st.screen}>
      <Head title="Bill layout" onBack={onBack} />
      <ScrollView contentContainerStyle={st.list}>
        <Text style={sheet.note}>Changes show on the bill as you tap.</Text>
        {/* Preview */}
        <View style={[st.preview, width ? { width, alignSelf: 'center' } : null]}>
          <View style={[st.pvHead, width ? { flexDirection: 'column' } : null]}>
            {l.showLogo ? (
              store?.imageUrl ? <Image source={{ uri: store.imageUrl }} style={st.pvLogo} /> : <View style={[st.pvLogo, st.pvInitial]}><Text style={st.pvInitialText}>{(store?.name || 'f').trim().charAt(0).toUpperCase()}</Text></View>
            ) : null}
            <View style={width ? { alignItems: 'center' } : { flex: 1 }}>
              <Text style={st.pvName}>{store?.name || 'Your shop'}</Text>
              {l.lang !== 'en' && store?.nameLocal ? <Text style={st.pvSmall}>{store.nameLocal}</Text> : null}
              <Text style={st.pvSmall}>{[store?.address, store?.city, store?.phone].filter(Boolean).join(' · ')}</Text>
            </View>
          </View>
          <Text style={st.pvSmall}>{label('Bill', 'बिल')} 1001 · {dateLabel(new Date().toISOString())}</Text>
          <View style={st.pvLine}><Text style={st.pvText}>Tata Tea Gold 500 g × 2</Text><Text style={st.pvText}>₹580</Text></View>
          <View style={st.pvLine}><Text style={st.pvText}>Parle-G 800 g × 3</Text><Text style={st.pvText}>₹270</Text></View>
          <View style={[st.pvLine, st.pvTotal]}><Text style={st.pvBold}>{label('Total', 'कुल')}</Text><Text style={st.pvBold}>₹850</Text></View>
          {l.showQr && settings?.upiId ? (
            <View style={{ alignItems: 'center', gap: 4, marginTop: 8 }}>
              <QRCode value={`upi://pay?pa=${settings.upiId}&am=850.00&cu=INR`} size={96} />
              <Text style={st.pvSmall}>{label('Scan to pay', 'स्कैन करके भुगतान करें')} · {settings.upiId}</Text>
            </View>
          ) : null}
          {l.thanks ? <Text style={[st.pvText, { textAlign: 'center', marginTop: 8 }]}>{l.thanks}</Text> : null}
          {l.floqLine || !yearly ? <Text style={[st.pvSmall, { textAlign: 'center' }]}>Made with floq · floqapp.in</Text> : null}
        </View>

        <Text style={st.label}>Paper</Text>
        <View style={sheet.seg}>
          {PAPERS.map(([v, t]) => (
            <TouchableOpacity key={v} style={[sheet.segBtn, l.paper === v && sheet.segOn]} onPress={() => set({ paper: v })}>
              <Text style={[sheet.segText, l.paper === v && sheet.segTextOn]}>{t}</Text>
            </TouchableOpacity>
          ))}
        </View>
        <Text style={sheet.note}>{PAPERS.find((p) => p[0] === l.paper)?.[2]}</Text>

        <Text style={st.label}>Bill language</Text>
        <View style={sheet.seg}>
          {LANGS.map(([v, t]) => (
            <TouchableOpacity key={v} style={[sheet.segBtn, l.lang === v && sheet.segOn]} onPress={() => set({ lang: v })}>
              <Text style={[sheet.segText, l.lang === v && sheet.segTextOn]}>{t}</Text>
            </TouchableOpacity>
          ))}
        </View>

        <View style={st.card}>
          <Toggle title="Logo" sub={store?.imageUrl ? 'Your shop photo' : `Your initial "${(store?.name || 'f').trim().charAt(0).toUpperCase()}"`} on={l.showLogo} onPress={() => set({ showLogo: !l.showLogo })} />
          <Toggle title="UPI pay QR" sub={settings?.upiId ? 'Customers can pay a due bill by scanning' : 'Add a UPI ID in Settings first'} on={l.showQr} onPress={() => set({ showQr: !l.showQr })} />
          <Toggle
            title={'"Made with floq" line'}
            sub={yearly ? 'You can turn it off on the yearly plan' : 'Can be turned off on the yearly plan'}
            on={yearly ? l.floqLine : true}
            disabled={!yearly}
            onPress={() => set({ floqLine: !l.floqLine })}
          />
        </View>

        <Text style={st.label}>Bottom line</Text>
        <TextInput style={sheet.input} value={l.thanks} onChangeText={(t) => set({ thanks: t.slice(0, 80) })} placeholder="Thank you, visit again!" placeholderTextColor={palette.neutral[500]} />

        <TouchableOpacity style={[sheet.primary, busy && { opacity: 0.5 }]} onPress={save} disabled={busy}>
          <Text style={sheet.primaryText}>{busy ? '…' : 'Save layout'}</Text>
        </TouchableOpacity>
      </ScrollView>
    </View>
  );
}

export function Toggle({ title, sub, on, onPress, disabled }: { title: string; sub: string; on: boolean; onPress: () => void; disabled?: boolean }) {
  return (
    <TouchableOpacity style={[st.toggleRow, disabled && { opacity: 0.6 }]} onPress={onPress} disabled={disabled} accessibilityRole="switch" accessibilityState={{ checked: on, disabled }}>
      <View style={{ flex: 1 }}>
        <Text style={st.name}>{title}</Text>
        <Text style={st.sub}>{sub}</Text>
      </View>
      <View style={[st.track, on ? st.trackOn : st.trackOff]}><View style={[st.knob, on ? st.knobOn : st.knobOff]} /></View>
    </TouchableOpacity>
  );
}

/* ---------- 6k Get ready to send bills ---------- */
export function BillSetupScreen({ onBack, onLayout, onBills, onProfile }: { onBack: () => void; onLayout: () => void; onBills: () => void; onProfile: () => void }) {
  const store = useStoreStore((x) => x.store);
  const settings = useStoreStore((x) => x.settings);
  const updateSettings = useStoreStore((x) => x.updateSettings);
  const [upi, setUpi] = useState(settings?.upiId || '');
  const [next, setNext] = useState<number | null>(null);
  const [nextIn, setNextIn] = useState('');
  const [latest, setLatest] = useState<BillRow | null>(null);

  useEffect(() => {
    api.getBills().then((r) => {
      setNext(r.nextNumber);
      setNextIn(String(r.nextNumber));
      setLatest(r.bills.find((b) => b.kind === 'BILL') || null);
    }).catch(() => {});
  }, []);

  const saveUpi = async () => {
    const v = upi.trim();
    if (!/^[\w.\-]{2,}@[a-zA-Z]{2,}$/.test(v)) { Alert.alert('Check the UPI ID', 'It looks like name@bank.'); return; }
    try { await updateSettings({ upiId: v }); } catch (e: any) { Alert.alert('Could not save', e?.message || 'Try again.'); }
  };
  const saveNext = async () => {
    try { const r = await api.setBillNumbering(Number(nextIn)); setNext(r.nextNumber); Alert.alert('Saved', `The next bill will be ${r.nextNumber}.`); }
    catch (e: any) { Alert.alert('Could not change bill numbers', e?.message || 'Try again.'); }
  };
  const testBill = () => {
    if (!latest) { Alert.alert('No bill yet', 'Make a sale, then tap Send bill. You can send it to your own number to see it.'); return; }
    openWhatsApp(store?.phone, `Test: ${api.publicUrl(latest.path)}`);
  };

  const gst = !!settings?.gst;
  const layoutSaved = !!settings?.servicePrefs?.bill?.saved;
  const steps = [
    { done: !!store?.address, title: 'Shop name, address and phone', sub: store?.address ? [store.name, store.address, store.city, store.phone].filter(Boolean).join(' · ') : 'Add your address so it prints on bills', onPress: onProfile },
    { done: true, title: 'Logo', sub: store?.imageUrl ? 'Using your shop photo' : `Using your initial "${(store?.name || 'f').trim().charAt(0).toUpperCase()}"` },
    { done: !!settings?.upiId, title: 'UPI ID for the pay QR', sub: settings?.upiId || 'So customers can pay a due bill by scanning', upi: true },
    { done: layoutSaved, title: 'Bill layout and paper size', sub: 'Pick phone / A4 or a 58 / 80 mm roll', onPress: onLayout },
    { done: gst || next != null, title: 'Bill numbers', sub: gst ? 'Your GST invoice numbers are in Settings, GST invoices.' : next != null ? `Next bill is ${next}. Carry on from your old bill book if you like.` : 'Loading…', numbers: !gst },
  ];
  const doneCount = steps.filter((x) => x.done).length;

  return (
    <View style={st.screen}>
      <Head title="Get ready to send bills" onBack={onBack} />
      <ScrollView contentContainerStyle={st.list} keyboardShouldPersistTaps="handled">
        <Text style={sheet.note}>{doneCount} of {steps.length} done. Bills go out from your own WhatsApp or email, so there is nothing to connect.</Text>
        {steps.map((x, i) => (
          <View key={i} style={st.card}>
            <TouchableOpacity style={st.rowTop} onPress={x.onPress} disabled={!x.onPress}>
              <Text style={[st.stepDot, x.done && st.stepDone]}>{x.done ? '✓' : String(i + 1)}</Text>
              <View style={{ flex: 1 }}>
                <Text style={st.name}>{x.title}</Text>
                <Text style={st.sub}>{x.sub}</Text>
              </View>
              {x.onPress ? <Text style={st.chev}>›</Text> : null}
            </TouchableOpacity>
            {x.upi && !x.done ? (
              <View style={st.inline}>
                <TextInput style={[sheet.input, { flex: 1 }]} value={upi} onChangeText={setUpi} placeholder="name@bank" autoCapitalize="none" autoCorrect={false} placeholderTextColor={palette.neutral[500]} />
                <Action label="Save" strong onPress={saveUpi} />
              </View>
            ) : null}
            {x.numbers && next != null ? (
              <View style={st.inline}>
                <TextInput style={[sheet.input, { flex: 1 }]} value={nextIn} onChangeText={setNextIn} keyboardType="number-pad" accessibilityLabel="Next bill number" />
                <Action label="Set" strong onPress={saveNext} />
              </View>
            ) : null}
          </View>
        ))}
        <TouchableOpacity style={sheet.primary} onPress={testBill}>
          <Text style={sheet.primaryText}>Send a test bill to myself</Text>
        </TouchableOpacity>
        <TouchableOpacity style={sheet.ghost} onPress={onBills}>
          <Text style={sheet.ghostText}>See all bills</Text>
        </TouchableOpacity>
      </ScrollView>
    </View>
  );
}

export const st = StyleSheet.create({
  screen: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: palette.bg, zIndex: 10 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingTop: 8, paddingBottom: 4 },
  back: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  backArrow: { fontFamily: fonts.semibold, fontSize: 24, color: palette.ink },
  title: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 24, color: palette.ink, flex: 1 },
  pad: { paddingHorizontal: 16, gap: 8, paddingBottom: 8 },
  list: { padding: 16, paddingTop: 4, gap: 10, paddingBottom: 40 },
  empty: { fontFamily: fonts.body, fontSize: 15, color: palette.neutral[600], textAlign: 'center', paddingVertical: 40 },
  card: { borderRadius: 14, backgroundColor: palette.card, overflow: 'hidden' },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, minHeight: 64 },
  name: { fontFamily: fonts.semibold, fontSize: 16, color: palette.ink },
  sub: { fontFamily: fonts.body, fontSize: 14, color: palette.neutral[600], lineHeight: 18 },
  amt: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 18, color: palette.ink },
  chip: { borderRadius: 8, fontFamily: fonts.semibold, fontSize: 12, paddingHorizontal: 8, paddingVertical: 2, overflow: 'hidden' },
  chipOk: { backgroundColor: palette.successBg, color: palette.success },
  chipDue: { backgroundColor: palette.accentRamp[100], color: palette.accentRamp[600] },
  chipMuted: { backgroundColor: palette.surface, color: palette.ink },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 14, paddingBottom: 14 },
  action: { borderRadius: 12, minHeight: 44, paddingHorizontal: 14, justifyContent: 'center', backgroundColor: palette.bg, borderWidth: 1, borderColor: palette.dividerFaint },
  actionStrong: { backgroundColor: palette.highlight, borderColor: palette.highlight },
  actionText: { fontFamily: fonts.semibold, fontSize: 15, color: palette.ink },
  checkRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 },
  check: { fontSize: 22, color: palette.ink },
  err: { fontFamily: fonts.semibold, fontSize: 14, color: palette.accentRamp[600] },
  label: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 13, letterSpacing: 0.3, color: palette.neutral[600], marginTop: 6 },
  preview: { borderRadius: 14, backgroundColor: palette.white, padding: 16, gap: 4, borderWidth: 1, borderColor: palette.dividerFaint },
  pvHead: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 6 },
  pvLogo: { width: 40, height: 40, borderRadius: 10 },
  pvInitial: { backgroundColor: palette.highlight, alignItems: 'center', justifyContent: 'center' },
  pvInitialText: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 20, color: palette.onHighlight },
  pvName: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 16, color: palette.ink },
  pvSmall: { fontFamily: fonts.body, fontSize: 12, color: palette.neutral[600] },
  pvLine: { flexDirection: 'row', justifyContent: 'space-between', gap: 8, paddingVertical: 3 },
  pvText: { fontFamily: fonts.body, fontSize: 13, color: palette.ink, flexShrink: 1 },
  pvTotal: { borderTopWidth: 1, borderTopColor: palette.surface, marginTop: 4, paddingTop: 6 },
  pvBold: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 15, color: palette.ink },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 12, minHeight: 64, borderBottomWidth: 1, borderBottomColor: palette.surface },
  track: { width: 52, height: 32, borderRadius: 14, justifyContent: 'center' },
  trackOn: { backgroundColor: palette.ink },
  trackOff: { backgroundColor: palette.surface, borderWidth: 2, borderColor: palette.neutral[600] },
  knob: { position: 'absolute', width: 24, height: 24, borderRadius: 8 },
  knobOn: { left: 24, backgroundColor: palette.highlight },
  knobOff: { left: 2, backgroundColor: palette.neutral[600] },
  stepDot: { width: 32, height: 32, borderRadius: 16, textAlign: 'center', lineHeight: 32, backgroundColor: palette.surface, fontFamily: fonts.heading, fontWeight: '800', fontSize: 15, color: palette.ink, overflow: 'hidden' },
  stepDone: { backgroundColor: palette.successBg, color: palette.success },
  chev: { fontFamily: fonts.semibold, fontSize: 22, color: palette.neutral[600] },
  inline: { flexDirection: 'row', gap: 8, paddingHorizontal: 14, paddingBottom: 14, alignItems: 'center' },
});
