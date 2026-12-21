import React, { useEffect, useRef, useState } from 'react';
import { View, Text, TouchableOpacity, ScrollView, StyleSheet, RefreshControl } from 'react-native';
import { Order, OrderStatus } from '@floq/types';
import { formatINR, getElapsedMinutes } from '@floq/utils';
import { palette, fonts } from '../../theme';
import { useT } from '../../i18n';
import type { StringKey } from '../../i18n/strings';
import { Icon } from '../common/Icon';

interface Props {
  /** Pull down to fetch the latest orders from the server. */
  onRefresh?: () => Promise<void>;
  orders: Order[];
  typicalPrepMinutes: number;
  /** Kitchen autopilot: orders start, turn ready and clear on their own. */
  kitchenAuto?: boolean;
  /** How many orders the kitchen makes at once (autopilot). */
  kitchenSlots?: number;
  /** This order needs 3 more minutes. */
  onMoreTime?: (orderId: string) => void;
  /** The whole kitchen is running behind: push every order back 5 minutes. */
  onKitchenBehind?: () => void;
  onAdvance: (orderId: string, current: OrderStatus) => void;
  /** QR order's money is in: UPI (alert / soundbox) or cash at the counter. */
  onQrPaid?: (orderId: string, method: 'UPI' | 'CASH') => void;
  onCancel?: (orderId: string) => void;
}

/** A customer QR order that hasn't been paid or accepted yet: it stays out of the kitchen. */
export const isWaitingQr = (o: Order) => o.source === 'CUSTOMER_QR' && o.status === 'NEW' && o.paymentStatus !== 'SUCCESS';
const money = (n?: number) => (n === undefined ? '' : Number.isInteger(n) ? `₹${n}` : `₹${n.toFixed(2)}`);
const minsLeft = (o: Order) => (o.expiresAt ? Math.max(0, Math.ceil((new Date(o.expiresAt).getTime() - Date.now()) / 60000)) : null);

const WAITING: OrderStatus[] = ['NEW', 'ACCEPTED'];

function actionFor(status: OrderStatus): StringKey {
  if (status === 'NEW') return 'accept';
  if (status === 'ACCEPTED') return 'startPreparing';
  if (status === 'PREPARING') return 'markReady';
  return 'handOver';
}

// Live queue — design 4b. One list: ready on top, then late, preparing, new.
// State is always a word plus a colour.
/** Minutes until an autopilot order should be ready (0 = any moment). */
const minsTo = (iso?: string) => (iso ? Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 60000)) : null);

export const LiveQueueScreen: React.FC<Props> = ({ orders, typicalPrepMinutes, kitchenAuto = false, kitchenSlots = 2, onMoreTime, onKitchenBehind, onAdvance, onQrPaid, onCancel, onRefresh }) => {
  const [refreshing, setRefreshing] = React.useState(false);
  const pull = async () => {
    if (!onRefresh) return;
    setRefreshing(true);
    try { await onRefresh(); } finally { setRefreshing(false); }
  };
  const { bi, localFont } = useT();
  const [announce, setAnnounce] = useState<string | null>(null);
  const annT = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(annT.current), []);

  const startedAt = (o: Order) => o.preparingAt || o.acceptedAt || o.createdAt;
  // On autopilot an order is late only once its own ready time has passed
  // (it is called ready then anyway); otherwise, past the usual prep time.
  const isLate = (o: Order) =>
    o.status !== 'READY' && (kitchenAuto && o.readyEta ? Date.now() - new Date(o.readyEta).getTime() > 60000 : !kitchenAuto && getElapsedMinutes(startedAt(o)) >= typicalPrepMinutes);
  const rank = (o: Order) => (o.status === 'READY' ? 0 : isLate(o) ? 1 : o.status === 'PREPARING' ? 2 : 3);
  // Re-render so waits, ready times and expiry minutes stay current.
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), kitchenAuto ? 10000 : 30000);
    return () => clearInterval(t);
  }, [kitchenAuto]);
  const waitingQr = orders.filter(isWaitingQr).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  // Expired unpaid in the last 30 min: a customer may still walk up with proof.
  const lapsed = orders.filter(
    (o) => o.source === 'CUSTOMER_QR' && o.status === 'CANCELLED' && o.cancellationReason === 'QR_EXPIRED' && o.cancelledAt && Date.now() - new Date(o.cancelledAt).getTime() < 30 * 60000
  );
  const active = orders
    .filter((o) => ['NEW', 'ACCEPTED', 'PREPARING', 'READY'].includes(o.status) && !isWaitingQr(o))
    .sort((a, b) => rank(a) - rank(b) || a.ticketNumber.localeCompare(b.ticketNumber, undefined, { numeric: true }));

  const advance = (o: Order) => {
    // On autopilot the Ready tap also covers an order still in line.
    if (o.status === 'PREPARING' || (kitchenAuto && o.status === 'ACCEPTED')) {
      clearTimeout(annT.current);
      setAnnounce(`Token ${o.ticketNumber} is ready.`);
      annT.current = setTimeout(() => setAnnounce(null), 4000);
    }
    onAdvance(o.id, o.status);
  };

  // Batch: the item most waiting tokens share, if more than one needs it.
  const waiting = active.filter((o) => WAITING.includes(o.status));
  const tally: Record<string, { name: string; q: number; tokens: string[] }> = {};
  waiting.forEach((o) =>
    o.items.forEach((i) => {
      const key = i.productId || i.productNameSnapshot;
      const t = tally[key] || (tally[key] = { name: i.productNameSnapshot, q: 0, tokens: [] });
      t.q += i.quantity;
      if (!t.tokens.includes(o.ticketNumber)) t.tokens.push(o.ticketNumber);
    })
  );
  const bestKey = Object.keys(tally).filter((k) => tally[k].tokens.length > 1).sort((a, b) => tally[b].q - tally[a].q)[0];
  const best = bestKey ? tally[bestKey] : null;

  const readyN = active.filter((o) => o.status === 'READY').length;
  const lateN = active.filter(isLate).length;
  const cookingN = active.filter((o) => o.status === 'ACCEPTED' || o.status === 'PREPARING').length;
  const summary = active.length === 0 ? 'Nothing waiting' : `${active.length} waiting · ${readyN} ready${lateN ? ` · ${lateN} running late` : ''}`;
  const local = bi('liveTokens').secondary;

  return (
    <View style={styles.screen}>
      <View style={styles.head}>
        <Text style={styles.title}>Live queue</Text>
        {local ? <Text style={[styles.muted14, { fontFamily: localFont() }]}>{local}</Text> : null}
        <Text style={styles.summary}>{summary}</Text>
        {kitchenAuto ? (
          <View style={styles.autoRow}>
            <Text style={[styles.muted14, { flex: 1 }]}>
              Autopilot on · {kitchenSlots} at a time. Orders start and turn ready on their own.
            </Text>
            {cookingN > 0 && onKitchenBehind ? (
              <TouchableOpacity style={styles.behindBtn} activeOpacity={0.85} onPress={onKitchenBehind} accessibilityLabel="Kitchen is behind, add 5 minutes to every order">
                <Text style={styles.behindText}>Kitchen behind +5 min</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        ) : null}
      </View>

      {announce ? (
        <View style={styles.announce} accessibilityLiveRegion="polite">
          <Icon name="volume-2" size={20} color={palette.highlight} />
          <Text style={styles.announceText}>{announce}</Text>
        </View>
      ) : null}

      {best ? (
        <TouchableOpacity
          style={styles.batch}
          disabled={kitchenAuto}
          onPress={() => waiting.filter((o) => o.items.some((i) => (i.productId || i.productNameSnapshot) === bestKey)).forEach((o) => onAdvance(o.id, o.status))}
        >
          <Icon name="sparkles" size={20} color={palette.link} />
          <View style={{ flex: 1 }}>
            <Text style={styles.batchTitle}>Make {best.q} {best.name.toLowerCase()} together</Text>
            <Text style={styles.muted14}>Tokens {best.tokens.join(', ')} all need it</Text>
          </View>
          {kitchenAuto ? null : <Text style={styles.batchCta}>Start all</Text>}
        </TouchableOpacity>
      ) : null}

      <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.list} refreshControl={onRefresh ? <RefreshControl refreshing={refreshing} onRefresh={pull} /> : undefined}>
        {active.length === 0 && waitingQr.length === 0 && lapsed.length === 0 ? (
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>Queue is clear.</Text>
            <Text style={styles.summary}>New orders appear here.</Text>
          </View>
        ) : (
          active.map((o) => {
            const late = isLate(o);
            const ready = o.status === 'READY';
            const chip = late
              ? 'Running late'
              : ready
                ? kitchenAuto && o.readyBy === 'AUTO' ? 'Ready (timer)' : 'Ready'
                : o.status === 'PREPARING'
                  ? kitchenAuto ? 'Cooking' : 'Preparing'
                  : kitchenAuto ? 'In line' : 'New';
            const chipStyle = late ? styles.chipLate : ready ? styles.chipReady : o.status === 'PREPARING' ? styles.chipPrep : styles.chipNew;
            const k = actionFor(o.status);
            // Autopilot: one tap, Ready, for anything still in the kitchen.
            const autoCooking = kitchenAuto && (o.status === 'ACCEPTED' || o.status === 'PREPARING');
            const eta = autoCooking ? minsTo(o.readyEta) : null;
            const timeLabel = autoCooking
              ? eta === null ? '…' : eta === 0 ? 'any moment' : `ready in ${eta} min`
              : `${getElapsedMinutes(startedAt(o))} min`;
            return (
              <View key={o.id} style={styles.card}>
                <View style={styles.cardTop}>
                  <Text style={styles.token}>{o.ticketNumber}</Text>
                  <Text style={[styles.chip, chipStyle]}>{chip}</Text>
                  {o.source === 'CUSTOMER_QR' ? <Text style={[styles.chip, styles.chipQr]}>QR</Text> : null}
                  <View style={styles.time}>
                    <Icon name="clock" size={16} color={late ? palette.accentRamp[600] : palette.neutral[600]} />
                    <Text style={[styles.timeText, late && styles.timeLate]}>{timeLabel}</Text>
                  </View>
                </View>
                <View style={styles.cardMid}>
                  <Text style={styles.items}>
                    {o.items.map((i) => `${i.quantity} ${i.productNameSnapshot}`).join(', ')}
                    {o.customerName ? ` · ${o.customerName}` : ''}
                  </Text>
                  <Text style={styles.amount}>{formatINR(o.total)}{o.payMethod ? ` · ${o.payMethod === 'UPI' ? 'UPI' : 'Cash'}` : ''}</Text>
                </View>
                {autoCooking ? (
                  <View style={styles.qrBtns}>
                    <TouchableOpacity style={[styles.btn, styles.btnReady, { flex: 1 }]} activeOpacity={0.85} onPress={() => advance(o)}>
                      <Text style={styles.btnText}>{bi('markReady').primary}</Text>
                      {bi('markReady').secondary ? <Text style={[styles.muted14, { color: palette.ink, fontFamily: localFont() }]}>{bi('markReady').secondary}</Text> : null}
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.btn} activeOpacity={0.85} onPress={() => onMoreTime?.(o.id)} accessibilityLabel={`Token ${o.ticketNumber} needs 3 more minutes`}>
                      <Text style={styles.btnText}>+3 min</Text>
                    </TouchableOpacity>
                  </View>
                ) : (
                  <TouchableOpacity style={[styles.btn, ready && styles.btnReady]} activeOpacity={0.85} onPress={() => advance(o)}>
                    <Text style={styles.btnText}>{bi(k).primary}</Text>
                    {bi(k).secondary ? <Text style={[styles.muted14, { color: palette.ink, fontFamily: localFont() }]}>{bi(k).secondary}</Text> : null}
                  </TouchableOpacity>
                )}
              </View>
            );
          })
        )}

        {waitingQr.length > 0 ? (
          <View style={{ gap: 8, marginTop: active.length ? 8 : 0 }}>
            <Text style={styles.section}>NOT YET IN KITCHEN · {waitingQr.length}</Text>
            {waitingQr.map((o) => {
              const upi = o.qrPayMode !== 'COUNTER';
              const left = minsLeft(o);
              return (
                <View key={o.id} style={[styles.card, styles.cardWaiting]}>
                  <View style={styles.cardTop}>
                    <Text style={styles.token}>{o.ticketNumber}</Text>
                    <Text style={[styles.chip, styles.chipQr]}>QR</Text>
                    <Text style={[styles.chip, styles.chipUnpaid]}>{upi ? 'Waiting for UPI' : 'Pays at counter'}</Text>
                  </View>
                  <Text style={styles.items}>
                    {o.items.map((i) => `${i.quantity} ${i.productNameSnapshot}`).join(', ')}
                    {o.customerName ? ` · ${o.customerName}` : ''}
                  </Text>
                  <Text style={styles.muted14}>
                    {upi ? `Expect exactly ${money(o.qrExpectedAmount)} · note FLOQ-${o.ticketNumber.replace(/\W/g, '')}` : `Collect ${money(o.total)} at the counter`}
                    {left !== null ? ` · cancels in ${left} min` : ''}
                  </Text>
                  {upi ? (
                    <Text style={styles.muted14}>Only your soundbox, UPI app or bank counts. Never a customer's screenshot.</Text>
                  ) : null}
                  <View style={styles.qrBtns}>
                    {upi ? (
                      <TouchableOpacity style={[styles.btn, styles.btnReady, { flex: 1 }]} activeOpacity={0.85} onPress={() => onQrPaid?.(o.id, 'UPI')}>
                        <Text style={styles.btnText}>Got {money(o.qrExpectedAmount)}, mark paid</Text>
                      </TouchableOpacity>
                    ) : (
                      <>
                        <TouchableOpacity style={[styles.btn, styles.btnReady, { flex: 1 }]} activeOpacity={0.85} onPress={() => onQrPaid?.(o.id, 'CASH')}>
                          <Text style={styles.btnText}>Got cash</Text>
                        </TouchableOpacity>
                        <TouchableOpacity style={[styles.btn, styles.btnReady, { flex: 1 }]} activeOpacity={0.85} onPress={() => onQrPaid?.(o.id, 'UPI')}>
                          <Text style={styles.btnText}>Got UPI</Text>
                        </TouchableOpacity>
                      </>
                    )}
                    <TouchableOpacity style={styles.btn} activeOpacity={0.85} onPress={() => onCancel?.(o.id)}>
                      <Text style={styles.btnText}>Cancel</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              );
            })}
            <Text style={styles.muted14}>Unpaid QR orders stay out of the kitchen and cancel themselves when time runs out.</Text>
          </View>
        ) : null}

        {lapsed.length > 0 ? (
          <View style={{ gap: 8, marginTop: 8 }}>
            <Text style={styles.section}>EXPIRED UNPAID · LAST 30 MIN</Text>
            {lapsed.map((o) => (
              <View key={o.id} style={[styles.card, { gap: 8 }]}>
                <View style={styles.cardTop}>
                  <Text style={[styles.token, { fontSize: 22, lineHeight: 26 }]}>{o.ticketNumber}</Text>
                  <Text style={[styles.muted14, { flex: 1 }]}>
                    {o.items.map((i) => `${i.quantity} ${i.productNameSnapshot}`).join(', ')} · {money(o.qrExpectedAmount ?? o.total)}
                  </Text>
                </View>
                <Text style={styles.muted14}>Paid late? If your soundbox or UPI app shows {money(o.qrExpectedAmount ?? o.total)}, send it to the kitchen.</Text>
                <TouchableOpacity style={styles.btn} activeOpacity={0.85} onPress={() => onQrPaid?.(o.id, 'UPI')}>
                  <Text style={styles.btnText}>Got {money(o.qrExpectedAmount ?? o.total)}, mark paid</Text>
                </TouchableOpacity>
              </View>
            ))}
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: palette.bg },
  head: { paddingHorizontal: 16, paddingVertical: 12 },
  title: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 30, lineHeight: 34, color: palette.ink },
  summary: { fontFamily: fonts.body, fontSize: 16, color: palette.neutral[600], marginTop: 6 },
  muted14: { fontFamily: fonts.body, fontSize: 14, color: palette.neutral[600] },
  announce: { borderRadius: 14, marginHorizontal: 16, marginBottom: 8, paddingHorizontal: 14, paddingVertical: 12, backgroundColor: palette.ink, flexDirection: 'row', alignItems: 'center', gap: 12 },
  announceText: { fontFamily: fonts.semibold, fontSize: 16, color: palette.bg },
  batch: { borderRadius: 14, marginHorizontal: 16, marginBottom: 8, paddingHorizontal: 14, paddingVertical: 12, backgroundColor: palette.card, borderWidth: 1.5, borderColor: palette.surface, flexDirection: 'row', alignItems: 'center', gap: 12 },
  batchTitle: { fontFamily: fonts.semibold, fontSize: 16, lineHeight: 20, color: palette.ink },
  batchCta: { fontFamily: fonts.semibold, fontSize: 14, color: palette.link },
  list: { paddingHorizontal: 16, paddingBottom: 12, gap: 8 },
  empty: { paddingVertical: 40, paddingHorizontal: 8, gap: 4 },
  emptyTitle: { fontFamily: fonts.semibold, fontSize: 20, color: palette.ink },
  card: { borderRadius: 14, backgroundColor: palette.card, paddingHorizontal: 14, paddingTop: 14, paddingBottom: 12, gap: 10 },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  token: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 30, lineHeight: 34, color: palette.ink },
  chip: { fontFamily: fonts.semibold, fontSize: 14, paddingHorizontal: 10, paddingVertical: 3, overflow: 'hidden', color: palette.ink },
  chipNew: { borderRadius: 8, borderWidth: 1.5, borderColor: palette.neutral[600], backgroundColor: palette.bg },
  chipPrep: { borderRadius: 8, backgroundColor: palette.surface },
  chipReady: { borderRadius: 8, backgroundColor: palette.highlight },
  chipLate: { backgroundColor: palette.accentRamp[100], color: palette.accentRamp[600] },
  time: { marginLeft: 'auto', flexDirection: 'row', alignItems: 'center', gap: 4 },
  timeText: { fontFamily: fonts.body, fontSize: 16, color: palette.neutral[600] },
  timeLate: { fontFamily: fonts.heading, fontWeight: '800', color: palette.accentRamp[600] },
  cardMid: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
  items: { flex: 1, fontFamily: fonts.body, fontSize: 16, lineHeight: 22, color: palette.ink },
  amount: { fontFamily: fonts.body, fontSize: 14, color: palette.neutral[600] },
  btn: { borderRadius: 14, minHeight: 52, backgroundColor: palette.bg, justifyContent: 'center', paddingHorizontal: 16 },
  btnReady: { borderRadius: 14, backgroundColor: palette.highlight },
  btnText: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 16, color: palette.ink },
  section: { fontFamily: fonts.semibold, fontSize: 13, letterSpacing: 0.8, color: palette.neutral[600], paddingTop: 4 },
  cardWaiting: { borderWidth: 1.5, borderColor: palette.surface, borderStyle: 'dashed' },
  chipQr: { borderRadius: 8, backgroundColor: palette.ink, color: palette.bg },
  chipUnpaid: { borderRadius: 8, backgroundColor: palette.accentRamp[100], color: palette.accentRamp[600] },
  qrBtns: { flexDirection: 'row', gap: 8 },
  autoRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 8 },
  behindBtn: { borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, backgroundColor: palette.accentRamp[100] },
  behindText: { fontFamily: fonts.semibold, fontSize: 14, color: palette.accentRamp[600] },
});
