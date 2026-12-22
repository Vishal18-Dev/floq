import React, { useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Alert } from 'react-native';
import { DailySalesSummary } from '@floq/types';
import { palette, fonts } from '../../theme';
import { useT } from '../../i18n';
import { api } from '../../services/api';
import { INR } from '../../services/retail';
import { useCatalogStore } from '../../store/useCatalogStore';
import { useStoreStore } from '../../store/useStoreStore';
import { CashChip, CloseDayFlow, DayView } from './CloseDayFlow';
import { HistoryModal } from './HistoryModal';
import { clock } from './dayText';

/** Shared by the food and retail Day screens: the closed state, the wrap-up and past days. */
export function useDayClose(summary: DailySalesSummary | null, restock: string[]) {
  const { bi, localFont } = useT();
  const status = useCatalogStore((x) => x.dayStatus);
  const setDayStatus = useCatalogStore((x) => x.setDayStatus);
  const loadDayStatus = useCatalogStore((x) => x.loadDayStatus);
  const loadStore = useStoreStore((x) => x.loadStore);
  const [view, setView] = useState<DayView | null>(null);
  const [history, setHistory] = useState(false);
  const [busy, setBusy] = useState(false);

  const open = async (v: DayView) => {
    if (busy) return;
    // Closing needs the queue and the cash as they are now, not as last seen.
    if (v === 'close' || !useCatalogStore.getState().dayStatus) {
      setBusy(true);
      await loadDayStatus();
      setBusy(false);
    }
    if (useCatalogStore.getState().dayStatus) setView(v);
    else Alert.alert('Could not load today', 'Check your internet and try again.');
  };

  const reopen = () =>
    Alert.alert('Reopen the day?', status?.qr.enabled ? 'QR orders come back on too. Your count is kept.' : 'Your count is kept. Close again when you are done.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Reopen',
        onPress: async () => {
          try { setDayStatus(await api.reopenDay()); loadStore(); }
          catch (e: any) { Alert.alert('Could not reopen', e?.message || 'Try again.'); }
        },
      },
    ]);

  const c = status?.closure;
  const localClose = bi('closeTheDay').secondary;

  const closedCard = c ? (
    <View style={s.closed}>
      <View style={s.between}>
        <Text style={s.closedTitle}>✓ Closed at {clock(c.closedAt)}</Text>
        {c.countedCash !== undefined && c.expectedCash !== undefined ? <CashChip diff={c.countedCash - c.expectedCash} /> : null}
      </View>
      {status?.qr.enabled && status.qr.pausedUntil ? <Text style={s.closedText}>QR orders are back at {clock(status.qr.pausedUntil)}.</Text> : null}
      {c.ordersSince > 0 ? (
        <TouchableOpacity style={s.again} onPress={() => open('close')} accessibilityRole="button">
          <Text style={s.againText}>{INR(c.revenueSince)} sold after closing. Count again ›</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  ) : null;

  const rows = (
    <>
      <TouchableOpacity style={s.row} onPress={() => open('cashout')} accessibilityRole="button">
        <Text style={s.rowText}>Cash taken out today</Text>
        <Text style={s.rowText}>{status?.cash.takenOut ? `${INR(status.cash.takenOut)}  ` : ''}<Text style={s.chev}>›</Text></Text>
      </TouchableOpacity>
      <TouchableOpacity style={[s.row, s.rule]} onPress={() => setHistory(true)} accessibilityRole="button">
        <Text style={s.rowText}>{bi('viewHistory').primary}</Text>
        <Text style={s.chev}>›</Text>
      </TouchableOpacity>
    </>
  );

  const footer = c ? (
    <View style={[s.footer, s.footerRow]}>
      <TouchableOpacity style={[s.btn, s.half, s.plain]} onPress={reopen} accessibilityRole="button"><Text style={s.btnText}>Reopen</Text></TouchableOpacity>
      <TouchableOpacity style={[s.btn, s.half]} onPress={() => open('summary')} accessibilityRole="button"><Text style={s.btnText}>Summary</Text></TouchableOpacity>
    </View>
  ) : (
    <View style={s.footer}>
      <TouchableOpacity style={[s.btn, busy && { opacity: 0.5 }]} disabled={busy} onPress={() => open('close')} activeOpacity={0.85} accessibilityRole="button">
        <Text style={s.btnText}>{busy ? '…' : bi('closeTheDay').primary}</Text>
        {localClose ? <Text style={[s.btnSub, { fontFamily: localFont() }]}>{localClose}</Text> : null}
      </TouchableOpacity>
    </View>
  );

  const modals = (
    <>
      {view && status ? <CloseDayFlow view={view} status={status} summary={summary} restock={restock} onClose={() => setView(null)} /> : null}
      <HistoryModal visible={history} onClose={() => setHistory(false)} />
    </>
  );

  // Keys the screen's scroll view: closing or reopening starts it from the top,
  // where the closed state shows.
  return { closedCard, rows, footer, modals, scrollKey: c ? c.closedAt : 'open' };
}

const s = StyleSheet.create({
  closed: { borderRadius: 14, backgroundColor: palette.card, padding: 14, gap: 8 },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  closedTitle: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 20, color: palette.success },
  closedText: { fontFamily: fonts.body, fontSize: 16, color: palette.neutral[700] },
  again: { minHeight: 44, justifyContent: 'center', borderTopWidth: 1, borderTopColor: palette.surface },
  againText: { fontFamily: fonts.semibold, fontSize: 16, color: palette.link },
  row: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  rule: { borderTopWidth: 1, borderTopColor: palette.surface },
  rowText: { fontFamily: fonts.semibold, fontSize: 16, color: palette.ink },
  chev: { fontFamily: fonts.semibold, fontSize: 22, color: palette.neutral[600] },
  footer: { paddingHorizontal: 16, paddingBottom: 12, paddingTop: 4, gap: 8 },
  footerRow: { flexDirection: 'row' },
  half: { flex: 1 },
  btn: { borderRadius: 14, minHeight: 60, backgroundColor: palette.highlight, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 },
  plain: { backgroundColor: palette.surface },
  btnText: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 20, lineHeight: 24, color: palette.onHighlight },
  btnSub: { fontSize: 14, color: palette.onHighlight },
});
