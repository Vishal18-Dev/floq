import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { View, Text, TextInput, TouchableOpacity, ScrollView, StyleSheet, Alert, Linking, Share, ActivityIndicator } from 'react-native';
import type { Product } from '@floq/types';
import { GST_RATES, GST_STATES, hsnValid } from '@floq/utils';
import { palette, fonts } from '../../theme';
import { api, BillRow, GstInvoice, GstNote, GstReport, GstStatus } from '../../services/api';
import { INR, num, paisa } from '../../services/retail';
import { StandardOnly, useBasicOnly } from '../subscription/StandardOnly';
import { useBack } from '../../hooks/useBack';
import { useAuthStore } from '../../store/useAuthStore';
import { useCatalogStore } from '../../store/useCatalogStore';
import { useStoreStore } from '../../store/useStoreStore';
import { SendSheet, s as sheet } from './SendSheet';
import { Action, Head, Toggle, st } from './BillsScreens';

const fail = (title: string) => (e: any) => Alert.alert(title, e?.message || 'Check your internet connection and try again.');

/** GST rates to pick from. */
export function RatePicker({ value, onChange }: { value?: number; onChange: (v: number) => void }) {
  return (
    <View style={gs.chips}>
      {GST_RATES.map((r) => (
        <TouchableOpacity key={r} style={[gs.chip, value === r && gs.chipOn]} onPress={() => onChange(r)} accessibilityRole="button" accessibilityState={{ selected: value === r }}>
          <Text style={[gs.chipText, value === r && gs.chipTextOn]}>{r}%</Text>
        </TouchableOpacity>
      ))}
    </View>
  );
}

/** The buyer's state, for a customer without a GSTIN. */
export function StatePicker({ value, onChange }: { value?: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <View style={{ gap: 8 }}>
      <TouchableOpacity style={[sheet.input, gs.pick]} onPress={() => setOpen((x) => !x)} accessibilityRole="button" accessibilityLabel="State">
        <Text style={st.name}>{value ? GST_STATES[value] : 'Same state as my shop'}</Text>
        <Text style={st.chev}>{open ? '⌃' : '⌄'}</Text>
      </TouchableOpacity>
      {open ? (
        <View style={gs.chips}>
          {['', ...Object.keys(GST_STATES).sort((a, b) => GST_STATES[a].localeCompare(GST_STATES[b]))].map((c) => (
            <TouchableOpacity key={c || 'same'} style={[gs.chip, (value || '') === c && gs.chipOn]} onPress={() => { onChange(c); setOpen(false); }}>
              <Text style={[gs.chipText, (value || '') === c && gs.chipTextOn]}>{c ? GST_STATES[c] : 'Same state as my shop'}</Text>
            </TouchableOpacity>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const itemReady = (p: Product, composition: boolean) => !!p.hsn && (composition || p.gstRate != null);

/* ---------- Setup, items and the month's report ---------- */
export function GstScreen({ onBack, onProfile }: { onBack: () => void; onProfile: () => void }) {
  const store = useStoreStore((x) => x.store);
  const loadStore = useStoreStore((x) => x.loadStore);
  const basicOnly = useBasicOnly();
  const products = useCatalogStore((x) => x.products);
  const owner = useAuthStore((x) => x.session?.role) === 'OWNER';
  const [g, setG] = useState<GstStatus | null>(null);
  const [error, setError] = useState('');
  const [items, setItems] = useState(false);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<{ scheme?: GstStatus['scheme']; wholesaleExtra?: boolean; legalName?: string; prefix?: string; next?: string }>({});
  useBack(() => (items ? setItems(false) : onBack()));

  const load = useCallback(() => {
    setError('');
    api.getGst().then((r) => setG(r.gst)).catch((e) => setError(e?.message || 'Check your internet connection and try again.'));
  }, []);
  // Again when the shop details change: the owner may have gone to add the GSTIN.
  useEffect(load, [load, store?.gstin, store?.address]);

  if (items) return <GstItems composition={(draft.scheme ?? g?.scheme) === 'COMPOSITION'} onBack={() => { setItems(false); load(); }} />;
  if (!g) {
    return (
      <View style={st.screen}>
        <Head title="GST invoices" onBack={onBack} />
        {error ? <View style={st.list}><Text style={st.empty}>{error}</Text><Action label="Try again" onPress={load} /></View> : <ActivityIndicator color={palette.ink} style={{ marginTop: 40 }} />}
      </View>
    );
  }

  if (basicOnly && !g.on) {
    return (
      <View style={st.screen}>
        <Head title="GST invoices" onBack={onBack} />
        <View style={st.list}><StandardOnly title="Make GST invoices" body="Every sale gets a numbered GST invoice, and your CA gets a ready file each month." /></View>
      </View>
    );
  }

  const v = {
    scheme: draft.scheme ?? g.scheme,
    wholesaleExtra: draft.wholesaleExtra ?? g.wholesaleExtra,
    legalName: draft.legalName ?? g.legalName ?? '',
    prefix: draft.prefix ?? g.prefix,
    next: draft.next ?? String(g.next),
  };
  const composition = v.scheme === 'COMPOSITION';
  const left = products.filter((p) => !itemReady(p, composition)).length;
  const dirty = Object.keys(draft).length > 0;

  const save = async (on: boolean) => {
    if (busy) return;
    if (on && !(num(v.next) >= 1)) return Alert.alert('Check the next number', 'Use a whole number, like 1.');
    setBusy(true);
    try {
      const r = await api.saveGst({ on, scheme: v.scheme, wholesaleExtra: v.wholesaleExtra, legalName: v.legalName, prefix: v.prefix, next: num(v.next) });
      setG(r.gst);
      setDraft({});
      loadStore();
      if (on && !g.on) Alert.alert('GST invoices are on', `Every sale now gets a GST invoice. The next one is ${r.gst.nextNumber}.`);
    } catch (e: any) {
      fail(on ? 'Not saved' : 'Could not turn it off')(e);
    } finally {
      setBusy(false);
    }
  };
  const turnOff = () =>
    Alert.alert('Turn off GST invoices?', 'New sales get a plain bill again. Invoices you already made stay as they are, and you can still send them.', [
      { text: 'Keep on', style: 'cancel' },
      { text: 'Turn off', style: 'destructive', onPress: () => save(false) },
    ]);

  return (
    <View style={st.screen}>
      <Head title="GST invoices" onBack={onBack} />
      <ScrollView contentContainerStyle={st.list} keyboardShouldPersistTaps="handled">
        <Text style={sheet.note}>
          {g.on
            ? `On. Every sale gets a GST invoice. The next one is ${g.nextNumber}.`
            : 'For shops registered under GST. Every sale then gets a numbered GST invoice, and your CA gets a ready file each month.'}
        </Text>
        {!owner ? <Text style={sheet.note}>Only the owner can turn this on or change how it works.</Text> : null}
        {g.pending ? <Text style={gs.warn}>{g.pending} {g.pending === 1 ? 'sale is' : 'sales are'} waiting for an invoice. Add the missing HSN code or GST rate below.</Text> : null}

        {g.on ? <Report /> : null}

        <View style={st.card}>
          <Row done={!!g.gstin && !!g.address} title="GSTIN and shop address" sub={g.gstin && g.address ? `${g.gstin} · ${g.address}` : `Add your ${[!g.gstin && 'GSTIN', !g.address && 'address'].filter(Boolean).join(' and ')} in Shop details`} onPress={onProfile} />
          <Row done={!left && products.length > 0} title={composition ? 'HSN code of each item' : 'HSN code and GST rate of each item'} sub={left ? `${left} of ${products.length} still to do` : products.length ? 'All items are done' : 'Add your products first'} onPress={() => setItems(true)} />
        </View>

        {owner ? (
          <>
            <Text style={st.label}>How you pay GST</Text>
            <View style={sheet.seg}>
              {([['REGULAR', 'Regular'], ['COMPOSITION', 'Composition']] as const).map(([k, l]) => (
                <TouchableOpacity key={k} style={[sheet.segBtn, v.scheme === k && sheet.segOn]} onPress={() => setDraft((d) => ({ ...d, scheme: k }))} accessibilityState={{ selected: v.scheme === k }}>
                  <Text style={[sheet.segText, v.scheme === k && sheet.segTextOn]}>{l}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <Text style={sheet.note}>{composition ? 'You make a bill of supply, with no GST shown. Your GST certificate says if you are under composition.' : 'You charge GST and file GSTR-1. Most distributors are regular.'}</Text>

            {!composition ? (
              <View style={st.card}>
                <Toggle title="Add GST on top in shop orders" sub={v.wholesaleExtra ? 'Wholesale prices are before GST. It is added to the order.' : 'Off. Wholesale prices already include GST.'} on={v.wholesaleExtra} onPress={() => setDraft((d) => ({ ...d, wholesaleExtra: !v.wholesaleExtra }))} />
              </View>
            ) : null}
            {!composition ? <Text style={sheet.note}>Counter prices always include GST.</Text> : null}

            <Text style={st.label}>Name on your GST certificate</Text>
            <TextInput style={sheet.input} value={v.legalName} onChangeText={(t) => setDraft((d) => ({ ...d, legalName: t }))} maxLength={120} placeholder={`If it is not ${store?.name || 'your shop name'}`} placeholderTextColor={palette.neutral[500]} accessibilityLabel="Name on your GST certificate" />

            <Text style={st.label}>Invoice numbers</Text>
            {g.seriesLocked ? (
              <Text style={sheet.note}>Next is {g.nextNumber}. Numbers start again from 1 on 1 April, and can be changed then.</Text>
            ) : (
              <>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <View style={{ flex: 1, gap: 4 }}>
                    <Text style={st.sub}>Starts with</Text>
                    <TextInput style={sheet.input} value={v.prefix} onChangeText={(t) => setDraft((d) => ({ ...d, prefix: t.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3) }))} autoCapitalize="characters" autoCorrect={false} accessibilityLabel="Invoice number starts with" />
                  </View>
                  <View style={{ flex: 1, gap: 4 }}>
                    <Text style={st.sub}>Next number</Text>
                    <TextInput style={sheet.input} value={v.next} onChangeText={(t) => setDraft((d) => ({ ...d, next: t }))} keyboardType="number-pad" accessibilityLabel="Next invoice number" />
                  </View>
                </View>
                <Text style={sheet.note}>If you already made GST invoices this year, carry on from your last one. This can’t change after the first invoice.</Text>
              </>
            )}

            {!g.on || dirty ? (
              <TouchableOpacity style={[sheet.primary, busy && { opacity: 0.5 }]} onPress={() => save(true)} disabled={busy}>
                <Text style={sheet.primaryText}>{busy ? '…' : g.on ? 'Save changes' : 'Turn on GST invoices'}</Text>
              </TouchableOpacity>
            ) : null}
            {!g.on ? <Text style={sheet.note}>Show your CA the first invoice before you send many.</Text> : null}
            {g.on ? (
              <TouchableOpacity style={sheet.ghost} onPress={turnOff} disabled={busy}><Text style={sheet.ghostText}>Turn off GST invoices</Text></TouchableOpacity>
            ) : null}
          </>
        ) : null}
      </ScrollView>
    </View>
  );
}

function Row({ done, title, sub, onPress }: { done: boolean; title: string; sub: string; onPress: () => void }) {
  return (
    <TouchableOpacity style={st.rowTop} onPress={onPress} accessibilityRole="button">
      <Text style={[st.stepDot, done && st.stepDone]}>{done ? '✓' : '!'}</Text>
      <View style={{ flex: 1 }}>
        <Text style={st.name}>{title}</Text>
        <Text style={st.sub}>{sub}</Text>
      </View>
      <Text style={st.chev}>›</Text>
    </TouchableOpacity>
  );
}

/** This and last month, and the same for the quarter, for shops that file quarterly. */
function periods(now = new Date()): [string, string][] {
  const ym = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  const name = (d: Date) => d.toLocaleDateString('en-IN', { month: 'short' });
  const at = (m: number) => new Date(now.getFullYear(), m, 1);
  const m = now.getMonth();
  const end = m - (m % 3) + 2;
  return [
    [ym(at(m)), name(at(m))],
    [ym(at(m - 1)), name(at(m - 1))],
    [`${ym(at(end))}q`, `${name(at(end - 2))} to ${name(at(end))}`],
    [`${ym(at(end - 3))}q`, `${name(at(end - 5))} to ${name(at(end - 3))}`],
  ];
}

function Report() {
  const shop = useStoreStore((x) => x.store?.name) || 'floq';
  const list = useMemo(() => periods(), []);
  const [period, setPeriod] = useState(list[0][0]);
  const [r, setR] = useState<GstReport | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    setR(null);
    setError('');
    api.getGstReport(period).then((x) => { if (live) setR(x.report); }).catch((e) => { if (live) setError(e?.message || 'Could not load this month.'); });
    return () => { live = false; };
  }, [period]);
  return (
    <View style={[st.card, { padding: 14, gap: 10 }]}>
      <Text style={st.name}>For your CA</Text>
      <View style={gs.chips}>
        {list.map(([k, l]) => (
          <TouchableOpacity key={k} style={[gs.chip, period === k && gs.chipOn]} onPress={() => setPeriod(k)} accessibilityState={{ selected: period === k }}>
            <Text style={[gs.chipText, period === k && gs.chipTextOn]}>{l}</Text>
          </TouchableOpacity>
        ))}
      </View>
      {error ? <Text style={st.sub}>{error}</Text> : !r ? <ActivityIndicator color={palette.ink} /> : (
        <>
          <Text style={st.amt}>{INR(r.total)}</Text>
          <Text style={st.sub}>
            {r.invoices} {r.invoices === 1 ? 'invoice' : 'invoices'}{r.creditNotes ? `, ${r.creditNotes} credit ${r.creditNotes === 1 ? 'note' : 'notes'}` : ''}{r.tax ? `. GST in it: ${INR(r.tax)}` : ''}
          </Text>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Action label="Send to my CA" strong onPress={() => Share.share({ message: `GST sales of ${shop} for ${r.label}, with the GSTR-1 file and sales register: ${api.publicUrl(r.path)}` }).catch(() => {})} />
            <Action label="Open" onPress={() => Linking.openURL(api.publicUrl(r.path)).catch(fail('Could not open it'))} />
          </View>
          <Text style={st.sub}>floq prepares the figures. Your CA checks and files them.</Text>
        </>
      )}
    </View>
  );
}

/* ---------- HSN code and rate of each item ---------- */
function GstItems({ composition, onBack }: { composition: boolean; onBack: () => void }) {
  const products = useCatalogStore((x) => x.products);
  const categories = useCatalogStore((x) => x.categories);
  const loadCatalog = useCatalogStore((x) => x.loadCatalog);
  const [open, setOpen] = useState<string | null>(null);
  const [hsn, setHsn] = useState('');
  const [rate, setRate] = useState<number | undefined>();
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);

  const shelves = categories.map((c) => ({ c, items: products.filter((p) => p.categoryId === c.id) })).filter((x) => x.items.length);
  const edit = (p: Product) => {
    if (open === p.id) return setOpen(null);
    setOpen(p.id);
    setHsn(p.hsn || '');
    setRate(p.gstRate);
    setAll(false);
  };
  const save = async (p: Product, others: Product[]) => {
    const code = hsn.replace(/\s/g, '');
    if (!hsnValid(code)) return Alert.alert('Check the HSN code', 'It has 4, 6 or 8 digits. It is on the invoice you got from your supplier.');
    if (!composition && rate == null) return Alert.alert('Pick the GST rate', 'It is on the invoice you got from your supplier.');
    setBusy(true);
    try {
      await api.setProductsGst([p.id, ...(all ? others.map((o) => o.id) : [])], code, rate);
      await loadCatalog();
      setOpen(null);
    } catch (e: any) {
      fail('Not saved')(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={st.screen}>
      <Head title="HSN codes" onBack={onBack} />
      <ScrollView contentContainerStyle={st.list} keyboardShouldPersistTaps="handled">
        <Text style={sheet.note}>Copy the HSN code{composition ? '' : ' and GST rate'} from the invoice your supplier gave you, or ask your CA.</Text>
        {shelves.length === 0 ? <Text style={st.empty}>No products yet. Add them in Stock, then New product.</Text> : null}
        {shelves.map(({ c, items }) => (
          <View key={c.id} style={{ gap: 6 }}>
            <Text style={st.label}>{c.name}</Text>
            <View style={st.card}>
              {items.map((p) => {
                const others = items.filter((o) => o.id !== p.id && !itemReady(o, composition));
                return (
                  <View key={p.id}>
                    <TouchableOpacity style={st.rowTop} onPress={() => edit(p)} accessibilityRole="button">
                      <View style={{ flex: 1 }}>
                        <Text style={st.name}>{p.name}</Text>
                        <Text style={st.sub}>{p.hsn ? `HSN ${p.hsn}${!composition && p.gstRate != null ? ` · GST ${p.gstRate}%` : ''}` : 'Not added yet'}</Text>
                      </View>
                      <Text style={[st.chip, itemReady(p, composition) ? st.chipOk : st.chipDue]}>{itemReady(p, composition) ? 'Done' : 'Add'}</Text>
                    </TouchableOpacity>
                    {open === p.id ? (
                      <View style={gs.editor}>
                        <TextInput style={sheet.input} value={hsn} onChangeText={setHsn} keyboardType="number-pad" maxLength={10} placeholder="HSN code, like 1513" placeholderTextColor={palette.neutral[500]} accessibilityLabel={`HSN code of ${p.name}`} autoFocus />
                        {!composition ? <RatePicker value={rate} onChange={setRate} /> : null}
                        {others.length ? (
                          <TouchableOpacity style={st.checkRow} onPress={() => setAll((x) => !x)} accessibilityRole="checkbox" accessibilityState={{ checked: all }}>
                            <Text style={st.check}>{all ? '☑' : '☐'}</Text>
                            <Text style={[sheet.note, { flex: 1 }]}>Use it for the {others.length === 1 ? 'other item' : `${others.length} other items`} on this shelf without one</Text>
                          </TouchableOpacity>
                        ) : null}
                        <TouchableOpacity style={[sheet.primary, busy && { opacity: 0.5 }]} disabled={busy} onPress={() => save(p, others)}>
                          <Text style={sheet.primaryText}>{busy ? '…' : 'Save'}</Text>
                        </TouchableOpacity>
                      </View>
                    ) : null}
                  </View>
                );
              })}
            </View>
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

/* ---------- Goods came back: credit note ---------- */
export function ReturnSheet({ bill, phone, onClose, onSaved }: { bill: BillRow; phone?: string; onClose: () => void; onSaved: () => void }) {
  const shop = useStoreStore((x) => x.store?.name) || 'floq';
  const [inv, setInv] = useState<GstInvoice | null>(null);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [restock, setRestock] = useState(true);
  const [refund, setRefund] = useState<'CASH' | 'UPI'>(bill.payMethod === 'UPI' ? 'UPI' : 'CASH');
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState<Pick<GstNote, 'number' | 'total' | 'path'> | null>(null);
  // One id for this sheet, so a retry after a lost answer never makes a second note.
  const [id] = useState(() => `cn_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`);
  useBack(() => { if (!busy) onClose(); }, !sending);

  useEffect(() => {
    api.getGstInvoice(bill.id).then((r) => setInv(r.invoice)).catch((e) => { fail('Could not open the invoice')(e); onClose(); });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bill.id]);

  if (sending) {
    return (
      <SendSheet
        title="Send the credit note"
        heading={`Credit note ${sending.number}`}
        amount={sending.total}
        defaultPhone={phone}
        defaultName={bill.name}
        askName={false}
        makeLink={async () => ({ url: api.publicUrl(sending.path), label: `Credit note ${sending.number}` })}
        message={(label, url) => `${shop}: ${label} for ${INR(sending.total)}, against invoice ${bill.number}. See or save it here: ${url}`}
        onClose={onClose}
      />
    );
  }

  const lines = (inv?.lines || []).map((l) => ({ ...l, left: Math.round((l.qty - l.returned) * 1000) / 1000, back: qty[l.itemId]?.trim() ? num(qty[l.itemId]) : 0 }));
  const bad = lines.find((l) => isNaN(l.back) || l.back > l.left || (l.unit === 'NOS' && !Number.isInteger(l.back)));
  const total = bad ? 0 : paisa(lines.reduce((a, l) => a + (l.amount * l.back) / l.qty, 0));
  const nothingLeft = !!inv && lines.every((l) => l.left <= 0);
  const paidBack = bill.payMethod !== 'CREDIT' || total > bill.due;

  const save = async () => {
    if (busy || !(total > 0)) return;
    setBusy(true);
    try {
      const { note } = await api.returnGoods(bill.id, { id, restock, refund, lines: lines.filter((l) => l.back > 0).map((l) => ({ itemId: l.itemId, qty: l.back })) });
      onSaved();
      const what = [
        note.offDues ? `${INR(note.offDues)} is off their dues.` : '',
        note.refund ? `Give ${INR(note.refund)} back by ${refund === 'CASH' ? 'cash' : 'UPI'}.` : '',
      ].filter(Boolean).join(' ');
      Alert.alert(`Credit note ${note.number} is made`, what, [
        { text: 'Done', onPress: onClose },
        { text: 'Send it', onPress: () => setSending(note) },
      ]);
    } catch (e: any) {
      fail('Credit note not made')(e);
      setBusy(false);
    }
  };

  return (
    <View style={sheet.overlay}>
      <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={() => { if (!busy) onClose(); }} />
      <View style={[sheet.sheet, { maxHeight: '88%' }]}>
        <View style={sheet.grip} />
        <Text style={sheet.title}>What came back?</Text>
        <Text style={sheet.note}>Invoice {bill.number} · {bill.name || 'Walk-in customer'}</Text>
        {!inv ? <ActivityIndicator color={palette.ink} style={{ marginVertical: 24 }} /> : (
          <ScrollView contentContainerStyle={{ gap: 10 }} keyboardShouldPersistTaps="handled">
            {lines.map((l) => (
              <View key={l.itemId} style={gs.line}>
                <View style={{ flex: 1 }}>
                  <Text style={st.name}>{l.name}</Text>
                  <Text style={st.sub}>{l.left <= 0 ? 'All returned' : `Up to ${l.left}${l.unit === 'KGS' ? ' kg' : ''}`}</Text>
                </View>
                {l.left > 0 ? (
                  <TextInput style={[sheet.input, gs.qty]} value={qty[l.itemId] || ''} onChangeText={(t) => setQty((q) => ({ ...q, [l.itemId]: t }))} keyboardType={l.unit === 'KGS' ? 'decimal-pad' : 'number-pad'} placeholder="0" placeholderTextColor={palette.neutral[500]} accessibilityLabel={`How many ${l.name} came back`} />
                ) : null}
              </View>
            ))}
            {inv.notes.map((n) => (
              <View key={n.id} style={gs.line}>
                <View style={{ flex: 1 }}>
                  <Text style={st.name}>Credit note {n.number}</Text>
                  <Text style={st.sub}>{INR(n.total)}, made earlier</Text>
                </View>
                <Action label="Send" onPress={() => setSending(n)} />
              </View>
            ))}
            {nothingLeft ? null : (
              <>
                <View style={st.card}>
                  <Toggle title="Put back in stock" sub={restock ? 'The goods can be sold again' : 'Damaged or expired goods stay out of stock'} on={restock} onPress={() => setRestock((x) => !x)} />
                </View>
                {total > 0 && paidBack ? (
                  <>
                    <Text style={st.label}>{bill.payMethod === 'CREDIT' ? 'If money goes back to them' : 'Money goes back by'}</Text>
                    <View style={sheet.seg}>
                      {(['CASH', 'UPI'] as const).map((m) => (
                        <TouchableOpacity key={m} style={[sheet.segBtn, refund === m && sheet.segOn]} onPress={() => setRefund(m)}>
                          <Text style={[sheet.segText, refund === m && sheet.segTextOn]}>{m === 'CASH' ? 'Cash' : 'UPI'}</Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  </>
                ) : null}
                {bad ? <Text style={st.err}>Check {bad.name}: up to {bad.left}{bad.unit === 'KGS' ? ' kg' : ', in whole pieces'}.</Text> : null}
                <TouchableOpacity style={[sheet.primary, (!(total > 0) || busy) && { opacity: 0.5 }]} disabled={!(total > 0) || busy} onPress={save}>
                  <Text style={sheet.primaryText}>{busy ? '…' : total > 0 ? `Make credit note for ${INR(total)}` : 'Make credit note'}</Text>
                </TouchableOpacity>
                <Text style={sheet.note}>It comes off what they owe first. This can’t be undone.</Text>
              </>
            )}
          </ScrollView>
        )}
      </View>
    </View>
  );
}

const gs = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: { borderRadius: 10, minHeight: 44, paddingHorizontal: 14, justifyContent: 'center', backgroundColor: palette.bg, borderWidth: 1, borderColor: palette.dividerFaint },
  chipOn: { backgroundColor: palette.ink, borderColor: palette.ink },
  chipText: { fontFamily: fonts.semibold, fontSize: 15, color: palette.ink },
  chipTextOn: { color: palette.bg },
  pick: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  warn: { borderRadius: 14, overflow: 'hidden', padding: 14, backgroundColor: palette.accentRamp[100], color: palette.accentRamp[600], fontFamily: fonts.semibold, fontSize: 15, lineHeight: 20 },
  editor: { padding: 14, paddingTop: 0, gap: 10 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  qty: { width: 92, textAlign: 'center' },
});
