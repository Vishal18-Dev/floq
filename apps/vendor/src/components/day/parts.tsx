import React from 'react';
import { View, Text, ScrollView, TouchableOpacity, StyleSheet, Modal, SafeAreaView, Platform, StatusBar } from 'react-native';
import { palette, fonts, borders } from '../../theme';

/** Pieces the Week and Month views share. */

export const BAR = 96;

export function Arrow({ label, text, off, onPress }: { label: string; text: string; off: boolean; onPress: () => void }) {
  return (
    <TouchableOpacity style={[s.arrow, off && { opacity: 0.35 }]} disabled={off} onPress={onPress} accessibilityRole="button" accessibilityLabel={label}>
      <Text style={s.arrowText}>{text}</Text>
    </TouchableOpacity>
  );
}

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={s.sheet}>
        <View style={s.head}>
          <Text style={s.headTitle}>{title}</Text>
          <TouchableOpacity style={s.done} onPress={onClose} accessibilityRole="button"><Text style={s.doneText}>Done</Text></TouchableOpacity>
        </View>
        <ScrollView contentContainerStyle={s.body} keyboardShouldPersistTaps="handled">{children}</ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

export function Row({ label, value, rule }: { label: string; value: string; rule?: boolean }) {
  return <View style={[s.between, s.change, rule && s.rule]}><Text style={s.name} numberOfLines={2}>{label}</Text><Text style={s.strong}>{value}</Text></View>;
}

export const s = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 16 },
  body: { padding: 16, paddingTop: 12, gap: 12 },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  label: { flex: 1, fontFamily: fonts.semibold, fontSize: 16, color: palette.neutral[600] },
  muted: { fontFamily: fonts.body, fontSize: 16, color: palette.neutral[600] },
  hint: { fontFamily: fonts.body, fontSize: 14, color: palette.neutral[600] },
  total: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 44, lineHeight: 50, color: palette.ink },
  arrows: { flexDirection: 'row', gap: 8 },
  arrow: { width: 44, height: 44, borderRadius: 14, backgroundColor: palette.surface, alignItems: 'center', justifyContent: 'center' },
  arrowText: { fontFamily: fonts.semibold, fontSize: 24, lineHeight: 28, color: palette.ink },
  chip: { fontFamily: fonts.semibold, fontSize: 15, borderRadius: 8, overflow: 'hidden', paddingHorizontal: 8, paddingVertical: 3 },
  chipLeft: { alignSelf: 'flex-start', marginTop: 8 },
  up: { color: palette.success, backgroundColor: palette.successBg },
  down: { color: palette.accentRamp[600], backgroundColor: palette.accentRamp[100] },
  card: { borderRadius: 14, backgroundColor: palette.card, padding: 14, gap: 8 },
  cardTitle: { fontFamily: fonts.semibold, fontSize: 20, lineHeight: 24, color: palette.ink },
  bars: { flexDirection: 'row', alignItems: 'flex-end', height: BAR + 48 },
  barCol: { flex: 1, height: '100%', alignItems: 'center', justifyContent: 'flex-end', gap: 4 },
  // Wider than its column, so a five-figure day still fits on one line.
  barTop: { width: 72, textAlign: 'center', fontFamily: fonts.semibold, fontSize: 14, color: palette.ink },
  bar: { width: 24, borderTopLeftRadius: 4, borderTopRightRadius: 4, backgroundColor: palette.chart },
  barNone: { height: 2, backgroundColor: palette.neutral[300] },
  barDay: { fontFamily: fonts.body, fontSize: 14, color: palette.neutral[700] },
  dark: { borderRadius: 14, backgroundColor: palette.ink, padding: 16, gap: 4 },
  darkTitle: { fontFamily: fonts.semibold, fontSize: 18, color: palette.highlight },
  finding: { paddingVertical: 8 },
  findingRule: { borderTopWidth: 1, borderTopColor: 'rgba(244,245,241,0.16)' },
  findingText: { fontFamily: fonts.body, fontSize: 16, lineHeight: 22, color: palette.bg },
  see: { minHeight: 44, justifyContent: 'center' },
  seeText: { fontFamily: fonts.semibold, fontSize: 16, color: palette.highlight },
  change: { paddingVertical: 6 },
  changeNums: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  rule: { borderTopWidth: 1, borderTopColor: palette.surface },
  name: { flexShrink: 1, fontFamily: fonts.body, fontSize: 16, lineHeight: 22, color: palette.ink },
  strong: { fontFamily: fonts.semibold, fontSize: 16, color: palette.ink },
  link: { fontFamily: fonts.semibold, fontSize: 16, color: palette.ink },
  retry: { minHeight: 48, borderRadius: 14, backgroundColor: palette.highlight, paddingHorizontal: 24, justifyContent: 'center' },
  retryText: { fontFamily: fonts.semibold, fontSize: 18, color: palette.onHighlight },
  sheet: { flex: 1, backgroundColor: palette.bg, paddingTop: Platform.OS === 'android' ? StatusBar.currentHeight ?? 0 : 0 },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 16, paddingVertical: 6, borderBottomWidth: borders.rule, borderBottomColor: palette.divider },
  headTitle: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 22, color: palette.ink },
  done: { minHeight: 44, paddingHorizontal: 16, justifyContent: 'center' },
  doneText: { fontFamily: fonts.semibold, fontSize: 16, color: palette.link },
  heatRow: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  heatDay: { width: 36, fontFamily: fonts.body, fontSize: 14, color: palette.neutral[600] },
  heatCell: { flex: 1, height: 24, borderRadius: 3 },
  heatLabelBox: { flex: 1, overflow: 'visible' },
  heatLabel: { width: 48, fontFamily: fonts.body, fontSize: 13, color: palette.neutral[600] },
  key: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  keyCell: { width: 20, height: 12, borderRadius: 3 },
});
