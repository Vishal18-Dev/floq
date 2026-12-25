import React, { useMemo, useState } from 'react';
import { View, Text, ScrollView, TouchableOpacity, StyleSheet, Alert } from 'react-native';
import { Product, CreditCustomer, Order } from '@floq/types';
import { palette, fonts } from '../../theme';
import { INR, entries, cartLines, cartTotal, gstOnTop, retailPrefs, paisa, Cart, RetailCharge } from '../../services/retail';
import { SendSheet } from '../bills/SendSheet';
import { api } from '../../services/api';
import { billReachedServer } from '../../services/sync';
import { isQueued } from '../../services/offlineBills';
import { useBack } from '../../hooks/useBack';
import { AddCustomerSheet } from './DuesScreen';
import { useStoreStore } from '../../store/useStoreStore';

type Terms = 'CASH' | 'UPI' | 'CREDIT';

export function ShopOrder({
  products,
  customers,
  creditOn,
  onCharge,
}: {
  products: Product[];
  customers: CreditCustomer[];
  creditOn: boolean;
  onCharge: (charge: RetailCharge) => Promise<Order>;
}) {
  const shops = useMemo(() => customers.filter((c) => c.kind === 'SHOP'), [customers]);
  const packEntries = useMemo(() => entries(products).filter((e) => !e.loose && e.product.isAvailable), [products]);

  const CREDIT_DAYS = retailPrefs().termDays;

  // Nobody is picked to start with: a guessed shop could be billed by mistake.
  const [custId, setCustId] = useState<string | null>(null);
  const [picker, setPicker] = useState(false);
  const [adding, setAdding] = useState(false);
  const [cases, setCases] = useState<Record<string, number>>({}); // packKey -> cases
  const [picked, setTerms] = useState<Terms>('CREDIT');
  const terms: Terms = !creditOn && picked === 'CREDIT' ? 'UPI' : picked;
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ orderId: string; queued: boolean; invoice: string; cust: string; phone?: string; total: number; terms: Terms } | null>(null);
  const [sending, setSending] = useState(false);
  const shop = useStoreStore((st) => st.store?.name) || 'floq';

  const cust = shops.find((c) => c.id === custId) || null;

  useBack(() => {
    if (busy) return;
    if (adding) setAdding(false);
    else if (picker) setPicker(false);
    else setDone(null);
  }, adding || picker || !!done);

  // Units cart = cases × caseQty, priced at wholesale.
  const unitsCart: Cart = {};
  for (const e of packEntries) {
    const cs = cases[e.key] || 0;
    if (cs > 0) unitsCart[e.key] = cs * (e.pack?.caseQty || 1);
  }
  const lines = cartLines(products, unitsCart, true);
  const goods = cartTotal(lines);
  // Prices quoted plus GST: the server works out the same figure for the invoice.
  const gst = useStoreStore((st) => st.settings?.gst);
  const tax = gstOnTop(lines, cust);
  const total = paisa(goods + (tax || 0));
  const live = total > 0;

  const newOwes = paisa((cust?.owes || 0) + (terms === 'CREDIT' ? total : 0));
  const over = cust && cust.creditLimit > 0 ? paisa(newOwes - cust.creditLimit) : 0; // no limit set = never over

  const setCase = (key: string, n: number) => setCases((c) => ({ ...c, [key]: Math.max(0, n) }));

  const send = async () => {
    if (!live || busy) return;
    if (!cust) { setPicker(true); return; }
    setBusy(true);
    try {
      const items = packEntries
        .filter((e) => (cases[e.key] || 0) > 0)
        .map((e) => ({
          key: e.key,
          packId: e.key,
          productId: e.product.id,
          sellUnit: 'UNIT' as const,
          quantity: (cases[e.key] || 0) * (e.pack?.caseQty || 1),
          loose: false,
        }));
      const charge: RetailCharge = {
        items,
        method: terms,
        creditCustomerId: terms === 'CREDIT' ? cust.id : undefined,
        buyerId: cust.id,
        customerName: cust.name,
        isWholesale: true,
      };
      const order = await onCharge(charge);
      setDone({ orderId: order.id, queued: isQueued(order), invoice: order.invoiceNumber || '—', cust: cust.name, phone: cust.phone, total: order.total, terms });
      setCases({});
    } catch (e: any) {
      Alert.alert('Invoice not saved', `${e?.message || 'Try again.'}\n\nThe order is still here. Tap again when you are ready; it is never billed twice.`);
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <View style={styles.doneWrap}>
        <Text style={styles.doneTag}>{done.queued ? 'Saved on this phone' : `Invoice ${done.invoice}`}</Text>
        <View style={{ marginTop: 'auto', gap: 8 }}>
          <Text style={styles.doneCust}>{done.cust}</Text>
          <Text style={styles.doneTotal}>{INR(done.total)}</Text>
          <Text style={styles.doneNote}>
            {done.terms === 'CREDIT' ? `On their account. Due in ${CREDIT_DAYS} days.` : `Paid by ${done.terms === 'CASH' ? 'cash' : 'UPI'}.`} Stock is already reduced.
            {done.queued ? ' No internet right now: the invoice gets its number when it reaches floq, and then you can send it.' : ''}
          </Text>
          <TouchableOpacity style={styles.doneSend} onPress={() => setSending(true)}>
            <Text style={styles.doneSendText}>Send invoice</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.doneAgain} onPress={() => setDone(null)}>
            <Text style={styles.doneTap}>Start another shop order</Text>
          </TouchableOpacity>
        </View>
        {sending ? (
          <SendSheet
            title="Send the invoice"
            heading={done.queued ? done.cust : `Invoice ${done.invoice} · ${done.cust}`}
            amount={done.total}
            defaultPhone={done.phone}
            defaultName={done.cust}
            makeLink={async (c) => {
              await billReachedServer(done.orderId);
              const r = await api.shareBill(done.orderId, c);
              return { url: api.publicUrl(r.path), label: `${gst ? 'Invoice' : 'Bill'} ${r.number}` };
            }}
            message={(label, url) => `${shop}: ${label} for ${INR(done.total)}${done.terms === 'CREDIT' ? `, due in ${CREDIT_DAYS} days` : ''}. See or save it here: ${url}`}
            onClose={() => setSending(false)}
          />
        ) : null}
      </View>
    );
  }

  if (shops.length === 0) {
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyTitle}>No shops yet</Text>
        <Text style={styles.emptySub}>Add the shops you supply, then sell to them by the case here.</Text>
        <TouchableOpacity style={styles.addShop} onPress={() => setAdding(true)}><Text style={styles.addShopText}>+ Add a shop</Text></TouchableOpacity>
        {adding ? <AddCustomerSheet shop onClose={() => setAdding(false)} onAdded={(c) => setCustId(c.id)} /> : null}
      </View>
    );
  }

  return (
    <View style={styles.wrap}>
      {/* Customer */}
      <TouchableOpacity style={styles.custBar} onPress={() => setPicker(true)} activeOpacity={0.8}>
        <View style={{ flex: 1 }}>
          <Text style={styles.custName}>{cust?.name || 'Pick a shop'}</Text>
          {cust ? <Text style={styles.custLine}>Owes {INR(cust.owes)} · {cust.creditLimit > 0 ? `limit ${INR(cust.creditLimit)}` : 'no limit'}</Text> : null}
        </View>
        <Text style={styles.custChange}>{cust ? 'Change' : 'Choose'}</Text>
      </TouchableOpacity>

      {/* Wholesale rows */}
      <ScrollView contentContainerStyle={{ padding: 16, gap: 8, paddingBottom: 24 }}>
        {packEntries.length === 0 ? <Text style={styles.emptySub}>No packed products yet. Add them in Stock, then New product.</Text> : null}
        {packEntries.map((e) => {
          const cs = cases[e.key] || 0;
          const perCase = e.pack?.caseQty || 1;
          const byCase = perCase > 1;
          const units = cs * perCase;
          const each = e.pack?.wholesalePrice ?? e.pack?.price ?? 0;
          const short = units > e.stock;
          return (
            <View key={e.key} style={styles.row}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.rowName}>{e.name}</Text>
                <Text style={styles.rowTerms}>{byCase ? `Case of ${perCase} · ${INR(each)} each · ${INR(each * perCase)} a case` : `${INR(each)} each`}</Text>
                {cs > 0 ? <Text style={styles.rowAmount}>{units} {units === 1 ? 'unit' : 'units'} · {INR(units * each)}</Text> : null}
                {short ? <Text style={styles.shortChip}>Only {e.stock} in stock</Text> : null}
              </View>
              <TouchableOpacity style={styles.stepDown} accessibilityLabel={`Remove one ${e.name}`} onPress={() => setCase(e.key, cs - 1)}><Text style={styles.stepGlyph}>–</Text></TouchableOpacity>
              <View style={{ width: 44, alignItems: 'center' }}>
                <Text style={styles.caseN}>{cs}</Text>
                <Text style={styles.caseLabel}>{byCase ? (cs === 1 ? 'case' : 'cases') : 'qty'}</Text>
              </View>
              <TouchableOpacity style={styles.stepUp} accessibilityLabel={`Add one ${e.name}`} onPress={() => setCase(e.key, cs + 1)}><Text style={styles.stepGlyph}>+</Text></TouchableOpacity>
            </View>
          );
        })}
      </ScrollView>

      {/* Terms + send */}
      <View style={styles.footer}>
        <View style={styles.termsToggle}>
          {((creditOn ? ['CREDIT', 'CASH', 'UPI'] : ['CASH', 'UPI']) as Terms[]).map((tm) => {
            const on = terms === tm;
            return (
              <TouchableOpacity key={tm} style={[styles.termSeg, on && styles.termSegOn]} onPress={() => setTerms(tm)}>
                <Text style={[styles.termText, on && styles.termTextOn]}>{tm === 'CREDIT' ? `${CREDIT_DAYS} days credit` : tm === 'CASH' ? 'Paid cash' : 'Paid UPI'}</Text>
              </TouchableOpacity>
            );
          })}
        </View>
        <Text style={[styles.creditLine, over > 0 && terms === 'CREDIT' && live && styles.creditLineWarn]}>
          {!live
            ? 'Add items to build the order.'
            : !cust
            ? 'Choose the shop this order is for.'
            : terms !== 'CREDIT'
            ? 'Paid now, so nothing is added to their dues.'
            : over > 0
            ? `Over their credit limit by ${INR(over)}. Ask for part payment first.`
            : `After this order they owe ${INR(newOwes)}${cust.creditLimit > 0 ? ` of ${INR(cust.creditLimit)}` : ''}.`}
        </Text>
        {tax !== undefined && live ? <Text style={styles.creditLine}>{INR(goods)} + GST {INR(tax)}</Text> : null}
        <TouchableOpacity style={[styles.sendBtn, (!live || busy) && styles.sendBtnOff]} disabled={!live || busy} onPress={send} activeOpacity={0.85}>
          <Text style={[styles.sendLabel, (!live || busy) && styles.sendLabelOff]}>{busy ? '…' : cust ? 'Make invoice' : 'Choose shop'}</Text>
          <Text style={[styles.sendTotal, (!live || busy) && styles.sendLabelOff]}>{INR(total)}</Text>
        </TouchableOpacity>
      </View>

      {picker ? (
        <View style={styles.overlay}>
          <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={() => setPicker(false)} />
          <View style={styles.sheet}>
            <View style={styles.sheetGrip} />
            <Text style={styles.sheetTitle}>Which shop?</Text>
            <ScrollView contentContainerStyle={{ gap: 8 }}>
            {shops.map((s) => (
              <TouchableOpacity
                key={s.id}
                style={[styles.pickRow, s.id === custId && styles.pickRowOn]}
                onPress={() => { setCustId(s.id); setPicker(false); }}
              >
                <Text style={styles.pickName}>{s.name}</Text>
                <Text style={styles.pickOwes}>Owes {INR(s.owes)}</Text>
              </TouchableOpacity>
            ))}
            <TouchableOpacity style={styles.pickRow} onPress={() => { setPicker(false); setAdding(true); }}><Text style={styles.pickName}>+ New shop</Text></TouchableOpacity>
            </ScrollView>
          </View>
        </View>
      ) : null}
      {adding ? <AddCustomerSheet shop onClose={() => setAdding(false)} onAdded={(c) => setCustId(c.id)} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: palette.bg },
  custBar: { borderRadius: 14, backgroundColor: palette.card, margin: 12, marginBottom: 0, padding: 14, flexDirection: 'row', alignItems: 'center', gap: 12 },
  custName: { fontFamily: fonts.semibold, fontSize: 18, color: palette.ink },
  custLine: { fontFamily: fonts.body, fontSize: 14, color: palette.neutral[600] },
  custChange: { fontFamily: fonts.semibold, fontSize: 14, color: palette.link },
  row: { borderRadius: 14, backgroundColor: palette.card, padding: 12, paddingLeft: 14, flexDirection: 'row', alignItems: 'center', gap: 8 },
  rowName: { fontFamily: fonts.semibold, fontSize: 16, color: palette.ink },
  rowTerms: { fontFamily: fonts.body, fontSize: 14, color: palette.neutral[600] },
  rowAmount: { fontFamily: fonts.semibold, fontSize: 14, color: palette.ink, marginTop: 2 },
  shortChip: { alignSelf: 'flex-start', marginTop: 4, fontFamily: fonts.semibold, fontSize: 12, paddingHorizontal: 8, paddingVertical: 2, backgroundColor: palette.accentRamp[100], color: palette.accentRamp[600], overflow: 'hidden' },
  stepDown: { borderRadius: 8, width: 44, height: 44, backgroundColor: palette.bg, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: palette.dividerFaint },
  stepUp: { borderRadius: 8, width: 44, height: 44, backgroundColor: palette.bg, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: palette.dividerFaint },
  stepGlyph: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 22, color: palette.ink },
  caseN: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 20, color: palette.ink },
  caseLabel: { fontFamily: fonts.body, fontSize: 12, color: palette.neutral[600] },
  footer: { backgroundColor: palette.card, borderTopWidth: 1, borderTopColor: palette.surface, padding: 16, gap: 10 },
  termsToggle: { borderRadius: 14, flexDirection: 'row', backgroundColor: palette.bg, padding: 4, gap: 4 },
  termSeg: { borderRadius: 8, flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  termSegOn: { backgroundColor: palette.card },
  termText: { fontFamily: fonts.semibold, fontSize: 16, color: palette.ink },
  termTextOn: { fontFamily: fonts.heading, fontWeight: '800' },
  creditLine: { fontFamily: fonts.body, fontSize: 14, color: palette.neutral[600], lineHeight: 18 },
  creditLineWarn: { color: palette.accentRamp[600], fontFamily: fonts.semibold },
  sendBtn: { borderRadius: 14, minHeight: 64, backgroundColor: palette.highlight, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 18 },
  sendBtnOff: { backgroundColor: palette.surface },
  sendLabel: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 20, color: palette.onHighlight },
  sendLabelOff: { color: palette.neutral[600] },
  sendTotal: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 24, color: palette.onHighlight },
  overlay: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: 'rgba(16,19,23,0.45)', justifyContent: 'flex-end' },
  sheet: { borderTopLeftRadius: 28, borderTopRightRadius: 28, backgroundColor: palette.bg, padding: 16, gap: 8, maxHeight: '80%' },
  sheetGrip: { width: 40, height: 4, borderRadius: 2, backgroundColor: palette.surface, alignSelf: 'center' },
  sheetTitle: { fontFamily: fonts.semibold, fontSize: 20, color: palette.ink, marginBottom: 4 },
  pickRow: { borderRadius: 14, minHeight: 52, backgroundColor: palette.card, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14 },
  pickRowOn: { borderWidth: 2, borderColor: palette.ink },
  pickName: { flex: 1, fontFamily: fonts.semibold, fontSize: 16, color: palette.ink },
  pickOwes: { fontFamily: fonts.body, fontSize: 14, color: palette.neutral[600] },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 8 },
  emptyTitle: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 22, color: palette.ink },
  emptySub: { fontFamily: fonts.body, fontSize: 15, color: palette.neutral[600], textAlign: 'center', lineHeight: 22 },
  addShop: { borderRadius: 14, minHeight: 52, paddingHorizontal: 24, marginTop: 8, backgroundColor: palette.highlight, alignItems: 'center', justifyContent: 'center' },
  addShopText: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 17, color: palette.onHighlight },
  doneWrap: { flex: 1, backgroundColor: palette.highlight, padding: 24, paddingVertical: 32 },
  doneTag: { borderRadius: 8, alignSelf: 'flex-start', fontFamily: fonts.semibold, fontSize: 14, paddingHorizontal: 10, paddingVertical: 4, backgroundColor: palette.ink, color: palette.highlight },
  doneCust: { fontFamily: fonts.semibold, fontSize: 20, color: palette.ink },
  doneTotal: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 56, color: palette.ink, letterSpacing: -1.5 },
  doneNote: { fontFamily: fonts.body, fontSize: 16, color: palette.ink, lineHeight: 22 },
  doneSend: { borderRadius: 14, minHeight: 60, backgroundColor: palette.ink, alignItems: 'center', justifyContent: 'center', marginTop: 8 },
  doneSendText: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 19, color: palette.highlight },
  doneAgain: { minHeight: 48, justifyContent: 'center' },
  doneTap: { fontFamily: fonts.body, fontSize: 14, color: palette.ink, opacity: 0.8 },
});
