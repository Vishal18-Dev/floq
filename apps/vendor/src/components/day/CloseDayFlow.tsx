import React, { useEffect, useState } from 'react';
import { View, Text, Modal, ScrollView, TouchableOpacity, StyleSheet, SafeAreaView, StatusBar, Platform, Alert } from 'react-native';
import { DayStatus, DailySalesSummary } from '@floq/types';
import { palette, fonts } from '../../theme';
import { api, CloseDayInput } from '../../services/api';
import { INR } from '../../services/retail';
import { syncEngine } from '../../services/sync';
import { useCatalogStore } from '../../store/useCatalogStore';
import { useOrdersStore } from '../../store/useOrdersStore';
import { useStoreStore } from '../../store/useStoreStore';
import { Numpad } from '../common/ui';
import { openWhatsApp } from '../bills/SendSheet';
import { cashWord, clock, dayWord, summaryText, weekCompare } from './dayText';

/**
 * The end-of-day wrap-up: open tokens, count the cash, tomorrow, summary.
 * Steps with nothing to do are skipped. Amounts are typed on floq's own keypad,
 * so the phone's keyboard never covers the sum.
 */

export type DayView = 'close' | 'cashout' | 'summary';
type Step = 'tokens' | 'cash' | 'tomorrow' | 'summary' | 'cashout';

const REASONS = ['Milk', 'Gas', 'Stock', 'Wages', 'Home', 'Other'];
const MAX_DIGITS = 7;
const typed = (v: string, d: string) => (v + d).replace(/^0+(?=\d)/, '').slice(0, MAX_DIGITS);
const amount = (v: string) => parseInt(v || '0', 10);

export function CloseDayFlow({ view, status, summary, restock, onClose }: {
  view: DayView;
  status: DayStatus;
  summary: DailySalesSummary | null;
  /** What to buy or restock, ready to read. */
  restock: string[];
  onClose: () => void;
}) {
  const setDayStatus = useCatalogStore((s) => s.setDayStatus);
  const loadAnalytics = useCatalogStore((s) => s.loadAnalytics);
  const loadOrders = useOrdersStore((s) => s.loadOrders);
  const loadStore = useStoreStore((s) => s.loadStore);
  const shop = useStoreStore((s) => s.store?.name) || 'floq';

  const first: Step = view === 'close' ? (status.openTokens.length ? 'tokens' : 'cash') : view;
  const [step, setStep] = useState<Step>(first);
  const [cameFrom, setCameFrom] = useState<Step | null>(null);
  const [busy, setBusy] = useState(false);
  const [field, setField] = useState<'counted' | 'opening'>('counted');
  const [counted, setCounted] = useState('');
  const [opening, setOpening] = useState(String(Math.round(status.cash.opening)));
  const [kept, setKept] = useState('');
  // A filled-in amount is replaced by the first digit typed, not added to.
  const [fresh, setFresh] = useState(false);
  const [pauseQr, setPauseQr] = useState(true);
  const [pending, setPending] = useState(0);

  useEffect(() => syncEngine.subscribe(({ pendingCount }) => setPending(pendingCount)), []);
  // Bills that were waiting on the phone just went up: count with fresh totals.
  useEffect(() => {
    if (view !== 'close') return;
    api.getDayStatus().then(setDayStatus).catch(() => {});
    loadAnalytics();
  }, [pending]);

  const { cash, qr } = status;
  const should = amount(opening) + cash.sales + cash.dues - cash.takenOut;
  const isCounted = counted !== '';
  const hasTomorrow = isCounted || (qr.enabled && !qr.paused);

  const put = (set: React.Dispatch<React.SetStateAction<string>>, d: string) => {
    set((v) => typed(fresh ? '' : v, d));
    setFresh(false);
  };

  const run = async (job: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try { await job(); }
    catch (e: any) { Alert.alert('That did not save', e?.message || 'Check your internet and try again.'); }
    finally { setBusy(false); }
  };

  const finishTokens = () => run(async () => {
    setDayStatus(await api.finishTokens());
    loadOrders();
    setStep('cash');
  });

  const cancelToken = (id: string, ticket: string, total: number, paid: boolean) =>
    Alert.alert(`Cancel token ${ticket}?`, paid ? `Give ${INR(total)} back to the customer. It comes off today's sales.` : 'Nobody has paid for it yet.', [
      { text: 'Keep it', style: 'cancel' },
      {
        text: 'Cancel token', style: 'destructive',
        onPress: () => run(async () => {
          await api.updateOrderStatus(id, 'CANCELLED', 'Cancelled at day close');
          const s = await api.getDayStatus();
          setDayStatus(s);
          loadOrders();
          loadAnalytics();
          if (!s.openTokens.length) setStep('cash');
        }),
      },
    ]);

  const close = () => run(async () => {
    const input: CloseDayInput = { openingCash: amount(opening) };
    if (isCounted) { input.countedCash = amount(counted); input.keptForTomorrow = amount(kept); }
    if (qr.enabled && !qr.paused) input.pauseQr = pauseQr;
    const res = await api.closeDay(input);
    if (res.status) setDayStatus(res.status);
    if (input.pauseQr) loadStore();
    await loadAnalytics();
    setStep('summary');
  });

  const back = () => {
    if (busy) return;
    if (step === 'cashout' && cameFrom) { setCameFrom(null); setStep(cameFrom); }
    else if (step === 'tomorrow') setStep('cash');
    else onClose();
  };

  const title = { tokens: 'Open tokens', cash: 'Count the cash', tomorrow: 'For tomorrow', summary: 'Your day', cashout: 'Cash taken out' }[step];

  return (
    <Modal visible animationType="slide" onRequestClose={back}>
      <SafeAreaView style={s.screen}>
        <View style={s.head}>
          <Text style={s.title}>{title}</Text>
          <TouchableOpacity onPress={back} style={s.headBtn} accessibilityRole="button">
            <Text style={s.headBtnText}>{step === 'summary' || (step === 'cashout' && !cameFrom) ? 'Done' : step === 'tomorrow' || step === 'cashout' ? 'Back' : 'Not yet'}</Text>
          </TouchableOpacity>
        </View>

        {step === 'tokens' ? (
          <>
            <ScrollView contentContainerStyle={s.body}>
              <Text style={s.lead}>
                {status.openTokens.length === 1 ? '1 token is' : `${status.openTokens.length} tokens are`} still open. Did the customers get their orders?
              </Text>
              {status.openTokens.map((t) => (
                <View key={t.id} style={s.card}>
                  <View style={s.between}>
                    <Text style={s.token}>{t.ticketNumber}</Text>
                    <Text style={s.strong}>{INR(t.total)}</Text>
                  </View>
                  <View style={s.between}>
                    <Text style={s.muted} numberOfLines={2}>{t.items}</Text>
                    <TouchableOpacity style={s.smallBtn} disabled={busy} onPress={() => cancelToken(t.id, t.ticketNumber, t.total, t.status !== 'NEW')}>
                      <Text style={s.link}>Cancel</Text>
                    </TouchableOpacity>
                  </View>
                  {t.status === 'NEW' || t.carried ? <Text style={s.note}>{t.status === 'NEW' ? 'QR order, not paid yet' : 'From an earlier day'}</Text> : null}
                </View>
              ))}
            </ScrollView>
            <View style={s.footer}>
              {status.openTokens.some((t) => t.status !== 'NEW') ? (
                <Big label="Yes, all handed over" busy={busy} onPress={finishTokens} />
              ) : (
                <Big label="Next" busy={busy} onPress={() => setStep('cash')} />
              )}
              {status.openTokens.some((t) => t.status !== 'NEW') ? <Quiet label="Leave them for tomorrow" onPress={() => setStep('cash')} /> : null}
            </View>
          </>
        ) : null}

        {step === 'cash' ? (
          <>
            <ScrollView contentContainerStyle={s.body}>
              {pending > 0 ? (
                <Text style={s.warn}>
                  {pending === 1 ? '1 bill is' : `${pending} bills are`} still on this phone and not in this total. They go up when the internet is back.
                </Text>
              ) : null}
              <View style={s.card}>
                <TouchableOpacity style={s.between} onPress={() => { setField('opening'); setFresh(true); }} accessibilityLabel="Cash at the start of the day">
                  <Text style={s.line}>In the box this morning</Text>
                  <Text style={[s.editable, field === 'opening' && s.editing]}>{INR(amount(opening))}</Text>
                </TouchableOpacity>
                <Line label="Cash sales" value={`+ ${INR(cash.sales)}`} />
                {cash.dues > 0 ? <Line label="Dues paid in cash" value={`+ ${INR(cash.dues)}`} /> : null}
                <TouchableOpacity style={s.between} onPress={() => { setCameFrom('cash'); setStep('cashout'); }}>
                  <Text style={s.line}>Taken out</Text>
                  <Text style={s.link}>{cash.takenOut > 0 ? `− ${INR(cash.takenOut)}  ›` : 'Add  ›'}</Text>
                </TouchableOpacity>
                <View style={[s.between, s.sum]}>
                  <Text style={s.strong}>You should have</Text>
                  <Text style={s.should}>{INR(should)}</Text>
                </View>
              </View>
            </ScrollView>
            {/* Pinned over the keypad, so it stays in view on small phones. */}
            <View style={s.pinned}>
              <TouchableOpacity style={[s.entry, field === 'counted' && s.entryOn]} activeOpacity={0.8} onPress={() => setField('counted')} accessibilityLabel="Cash in the box now">
                <View style={{ flex: 1 }}>
                  <Text style={s.line}>In the box now · should be {INR(should)}</Text>
                  <Text style={isCounted ? s.entryAmt : s.entryEmpty}>{isCounted ? INR(amount(counted)) : 'Count it and type'}</Text>
                </View>
                {isCounted ? <CashChip diff={amount(counted) - should} /> : null}
              </TouchableOpacity>
            </View>
            <Numpad
              minHeight={0}
              onKey={(d) => (field === 'counted' ? setCounted((v) => typed(v, d)) : put(setOpening, d))}
              onBackspace={() => (field === 'counted' ? setCounted((v) => v.slice(0, -1)) : (setFresh(false), setOpening((v) => v.slice(0, -1))))}
            />
            <View style={s.footer}>
              <Big
                label={hasTomorrow ? (isCounted ? 'Next' : 'Skip the count') : isCounted ? 'Close the day' : 'Close without counting'}
                tone={isCounted ? 'main' : 'plain'}
                busy={busy}
                onPress={() => {
                  if (!hasTomorrow) { close(); return; }
                  // Start from this morning's amount, as most shops keep the same change.
                  setKept(String(Math.min(amount(opening), amount(counted))));
                  setFresh(true);
                  setStep('tomorrow');
                }}
              />
            </View>
          </>
        ) : null}

        {step === 'tomorrow' ? (
          <>
            <ScrollView contentContainerStyle={s.body}>
              {isCounted ? (
                <View style={[s.entry, s.entryOn]}>
                  <View style={{ flex: 1 }}>
                    <Text style={s.line}>Leave in the box for tomorrow</Text>
                    <Text style={s.entryAmt}>{INR(amount(kept))}</Text>
                    <Text style={s.note}>
                      {amount(kept) > amount(counted) ? `Only ${INR(amount(counted))} is in the box.` : `Take ${INR(amount(counted) - amount(kept))} with you tonight.`}
                    </Text>
                  </View>
                </View>
              ) : null}
              {qr.enabled && !qr.paused ? (
                <TouchableOpacity style={[s.card, s.between]} onPress={() => setPauseQr((v) => !v)} accessibilityRole="switch" accessibilityState={{ checked: pauseQr }}>
                  <View style={{ flex: 1 }}>
                    <Text style={s.strong}>Pause QR orders tonight</Text>
                    <Text style={s.note}>They come back by themselves at {clock(qr.resumesAt)}.</Text>
                  </View>
                  <View style={[s.track, pauseQr && s.trackOn]}><View style={[s.knob, pauseQr && s.knobOn]} /></View>
                </TouchableOpacity>
              ) : null}
            </ScrollView>
            {isCounted ? <Numpad minHeight={0} onKey={(d) => put(setKept, d)} onBackspace={() => { setFresh(false); setKept((v) => v.slice(0, -1)); }} /> : null}
            <View style={s.footer}>
              <Big label="Close the day" busy={busy} disabled={isCounted && amount(kept) > amount(counted)} onPress={close} />
            </View>
          </>
        ) : null}

        {step === 'cashout' ? <CashOut status={status} busy={busy} run={run} /> : null}

        {step === 'summary' ? (
          <>
            <ScrollView contentContainerStyle={s.body}>
              <View style={s.hero}>
                <Text style={s.heroLabel}>{dayWord(status.businessDate)}{status.closure ? ` · closed at ${clock(status.closure.closedAt)}` : ''}</Text>
                <Text style={s.heroAmt}>{INR(summary?.revenue || 0)}</Text>
                <Text style={s.heroLabel}>{summary?.orders || 0} {summary?.orders === 1 ? 'bill' : 'bills'} · Cash {INR(summary?.cashRevenue || 0)} · UPI {INR(summary?.upiRevenue || 0)}</Text>
                {summary && status.lastWeek ? <Text style={s.heroChip}>{weekCompare(summary.revenue, status.lastWeek)}</Text> : null}
              </View>
              {status.closure?.countedCash !== undefined && status.closure.expectedCash !== undefined ? (
                <View style={[s.card, s.between]}>
                  <View style={{ flex: 1 }}>
                    <Text style={s.strong}>Cash in the box</Text>
                    <Text style={s.note}>Counted {INR(status.closure.countedCash)}, should be {INR(status.closure.expectedCash)}</Text>
                  </View>
                  <CashChip diff={status.closure.countedCash - status.closure.expectedCash} />
                </View>
              ) : null}
              {summary?.topProducts?.[0] ? (
                <View style={s.card}>
                  <Text style={s.note}>Best seller</Text>
                  <Text style={s.strong}>{summary.topProducts[0].name}</Text>
                </View>
              ) : null}
              {restock.length ? (
                <View style={s.card}>
                  <Text style={s.note}>Restock for tomorrow</Text>
                  <Text style={s.strong}>{restock.slice(0, 5).join(', ')}{restock.length > 5 ? ` and ${restock.length - 5} more` : ''}</Text>
                </View>
              ) : null}
            </ScrollView>
            <View style={s.footer}>
              <Big label="Share on WhatsApp" onPress={() => openWhatsApp(undefined, summaryText(shop, status, summary, restock))} />
            </View>
          </>
        ) : null}
      </SafeAreaView>
    </Modal>
  );
}

function CashOut({ status, busy, run }: { status: DayStatus; busy: boolean; run: (job: () => Promise<void>) => Promise<void> }) {
  const setDayStatus = useCatalogStore((x) => x.setDayStatus);
  const [amt, setAmt] = useState('');
  const [reason, setReason] = useState(REASONS[0]);
  const add = () => run(async () => {
    setDayStatus(await api.addCashOut(amount(amt), reason));
    setAmt('');
  });
  return (
    <>
      <ScrollView contentContainerStyle={s.body}>
        <Text style={s.lead}>Note money you take from the box, so the count at night comes out right.</Text>
        {status.cashOuts.map((c) => (
          <View key={c.id} style={[s.card, s.between]}>
            <Text style={s.line}>{c.reason || 'Taken out'} · {clock(c.createdAt)}</Text>
            <Text style={s.strong}>{INR(c.amount)}</Text>
            <TouchableOpacity style={s.smallBtn} disabled={busy} onPress={() => run(async () => setDayStatus(await api.removeCashOut(c.id)))} accessibilityLabel={`Remove ${c.reason || 'entry'} ${INR(c.amount)}`}>
              <Text style={s.link}>Remove</Text>
            </TouchableOpacity>
          </View>
        ))}
        <View style={s.chips}>
          {REASONS.map((r) => (
            <TouchableOpacity key={r} style={[s.chip, reason === r && s.chipOn]} onPress={() => setReason(r)} accessibilityRole="radio" accessibilityState={{ checked: reason === r }}>
              <Text style={[s.chipText, reason === r && s.chipTextOn]}>{r}</Text>
            </TouchableOpacity>
          ))}
        </View>
      </ScrollView>
      <View style={s.pinned}>
        <View style={[s.entry, s.entryOn]}>
          <View style={{ flex: 1 }}>
            <Text style={s.line}>How much?</Text>
            <Text style={amt ? s.entryAmt : s.entryEmpty}>{amt ? INR(amount(amt)) : 'Type the amount'}</Text>
          </View>
        </View>
      </View>
      <Numpad minHeight={0} onKey={(d) => setAmt((v) => typed(v, d))} onBackspace={() => setAmt((v) => v.slice(0, -1))} />
      <View style={s.footer}>
        <Big label={amount(amt) > 0 ? `Note ${INR(amount(amt))} for ${reason.toLowerCase()}` : 'Note it'} busy={busy} disabled={!(amount(amt) > 0)} onPress={add} />
      </View>
    </>
  );
}

export function CashChip({ diff }: { diff: number }) {
  const w = cashWord(diff);
  return <Text style={[s.diff, w.tone === 'ok' ? s.diffOk : w.tone === 'short' ? s.diffShort : s.diffExtra]}>{w.text}</Text>;
}

function Line({ label, value }: { label: string; value: string }) {
  return <View style={s.between}><Text style={s.line}>{label}</Text><Text style={s.strong}>{value}</Text></View>;
}

function Big({ label, onPress, busy, disabled, tone = 'main' }: { label: string; onPress: () => void; busy?: boolean; disabled?: boolean; tone?: 'main' | 'plain' }) {
  const off = busy || disabled;
  return (
    <TouchableOpacity style={[s.big, tone === 'plain' && s.bigPlain, off && { opacity: 0.5 }]} disabled={off} onPress={onPress} activeOpacity={0.85} accessibilityRole="button">
      <Text style={s.bigText}>{busy ? '…' : label}</Text>
    </TouchableOpacity>
  );
}

function Quiet({ label, onPress }: { label: string; onPress: () => void }) {
  return <TouchableOpacity style={s.quiet} onPress={onPress} accessibilityRole="button"><Text style={s.link}>{label}</Text></TouchableOpacity>;
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: palette.bg, paddingTop: Platform.OS === 'android' ? StatusBar.currentHeight ?? 0 : 0 },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 8 },
  title: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 24, color: palette.ink },
  headBtn: { minHeight: 44, justifyContent: 'center', paddingLeft: 16 },
  headBtnText: { fontFamily: fonts.semibold, fontSize: 16, color: palette.link },
  body: { padding: 16, paddingTop: 4, gap: 10 },
  lead: { fontFamily: fonts.body, fontSize: 17, lineHeight: 23, color: palette.ink },
  card: { borderRadius: 14, backgroundColor: palette.card, padding: 14, gap: 8 },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, minHeight: 28 },
  sum: { borderTopWidth: 1, borderTopColor: palette.surface, paddingTop: 8 },
  line: { flexShrink: 1, fontFamily: fonts.body, fontSize: 16, color: palette.neutral[700] },
  strong: { fontFamily: fonts.semibold, fontSize: 17, color: palette.ink },
  should: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 24, color: palette.ink },
  muted: { flex: 1, fontFamily: fonts.body, fontSize: 15, color: palette.neutral[600] },
  note: { fontFamily: fonts.body, fontSize: 14, color: palette.neutral[600] },
  token: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 20, color: palette.ink },
  link: { fontFamily: fonts.semibold, fontSize: 16, color: palette.link },
  smallBtn: { minHeight: 36, justifyContent: 'center', paddingLeft: 10 },
  editable: { fontFamily: fonts.semibold, fontSize: 17, color: palette.ink, backgroundColor: palette.surface, borderRadius: 8, overflow: 'hidden', paddingHorizontal: 10, paddingVertical: 4, borderWidth: 2, borderColor: palette.surface },
  editing: { borderColor: palette.highlight, backgroundColor: palette.bg },
  entry: { flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 14, backgroundColor: palette.card, padding: 14, borderWidth: 2, borderColor: palette.card },
  entryOn: { borderColor: palette.highlight },
  entryAmt: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 34, lineHeight: 40, color: palette.ink },
  entryEmpty: { fontFamily: fonts.body, fontSize: 20, lineHeight: 40, color: palette.neutral[500] },
  warn: { fontFamily: fonts.body, fontSize: 15, lineHeight: 20, color: palette.accentRamp[700], backgroundColor: palette.accentRamp[100], borderRadius: 14, overflow: 'hidden', padding: 12 },
  diff: { fontFamily: fonts.semibold, fontSize: 16, borderRadius: 8, overflow: 'hidden', paddingHorizontal: 10, paddingVertical: 5 },
  diffOk: { color: palette.success, backgroundColor: palette.successBg },
  diffShort: { color: palette.accentRamp[600], backgroundColor: palette.accentRamp[100] },
  diffExtra: { color: palette.ink, backgroundColor: palette.surface },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { minHeight: 44, justifyContent: 'center', borderRadius: 8, backgroundColor: palette.card, paddingHorizontal: 16 },
  chipOn: { backgroundColor: palette.ink },
  chipText: { fontFamily: fonts.semibold, fontSize: 16, color: palette.ink },
  chipTextOn: { color: palette.onAccent },
  track: { width: 52, height: 32, borderRadius: 16, backgroundColor: palette.neutral[400], padding: 3 },
  trackOn: { backgroundColor: palette.success },
  knob: { width: 26, height: 26, borderRadius: 13, backgroundColor: palette.white },
  knobOn: { marginLeft: 20 },
  hero: { borderRadius: 22, backgroundColor: palette.ink, padding: 18, gap: 4 },
  heroLabel: { fontFamily: fonts.semibold, fontSize: 15, color: palette.neutral[300] },
  heroAmt: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 46, lineHeight: 54, color: palette.bg },
  heroChip: { alignSelf: 'flex-start', marginTop: 8, fontFamily: fonts.semibold, fontSize: 15, color: palette.ink, backgroundColor: palette.highlight, borderRadius: 8, overflow: 'hidden', paddingHorizontal: 10, paddingVertical: 4 },
  pinned: { paddingHorizontal: 16, paddingVertical: 8 },
  footer: { paddingHorizontal: 16, paddingVertical: 12, gap: 4 },
  big: { borderRadius: 14, minHeight: 60, backgroundColor: palette.highlight, alignItems: 'center', justifyContent: 'center' },
  bigPlain: { backgroundColor: palette.surface },
  bigText: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 20, color: palette.onHighlight },
  quiet: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
});
