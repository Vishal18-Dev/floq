import React, { useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { palette, fonts } from '../../theme';
import { useT } from '../../i18n';
import { useAuthStore } from '../../store/useAuthStore';
import { HapticFeedback } from '../../services/haptics';
import { WeekScreen } from './WeekScreen';
import { StandardOnly, useBasicOnly } from '../subscription/StandardOnly';
import { MonthScreen } from './MonthScreen';
import { RegularsScreen } from '../regulars/RegularsScreen';

/** The Day tab: today's live screen, and the week, month and regulars for the people who run the shop. */
export function DayTab({ food, children }: { food: boolean; children: React.ReactNode }) {
  const { bi, localFont } = useT();
  const role = useAuthStore((x) => x.session?.role);
  const basicOnly = useBasicOnly();
  const [view, setView] = useState<'today' | 'week' | 'month' | 'regulars'>('today');

  if (role !== 'OWNER' && role !== 'MANAGER') return <>{children}</>;

  return (
    <View style={s.screen}>
      <View style={s.seg} accessibilityRole="tablist">
        {(['today', 'week', 'month', 'regulars'] as const).map((k) => {
          const on = view === k;
          const { primary, secondary } = bi(k);
          return (
            <TouchableOpacity
              key={k}
              style={[s.segBtn, on && s.segOn]}
              activeOpacity={0.8}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
              onPress={() => { HapticFeedback.light(); setView(k); }}
            >
              <Text style={[s.segText, on && s.segTextOn]}>{primary}</Text>
              {/* Below, not beside: four names in two languages don't fit on a small phone. */}
              {secondary ? <Text style={[s.segLocal, { fontFamily: localFont() }, on && s.segTextOn]} numberOfLines={1}>{secondary}</Text> : null}
            </TouchableOpacity>
          );
        })}
      </View>
      <View style={s.fill}>{view === 'week' ? <WeekScreen food={food} /> : view === 'month' ? (
        basicOnly ? <View style={s.locked}><StandardOnly title="See your whole month" body="Sales for every day, best sellers, and your profit after what you paid for the goods." /></View> : <MonthScreen food={food} />
      ) : view === 'regulars' ? (
        basicOnly ? <View style={s.locked}><StandardOnly title="Bring your regulars back" body="See who comes often, who has stopped coming, and write to them on WhatsApp in one tap." /></View> : <RegularsScreen />
      ) : children}</View>
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: palette.bg },
  fill: { flex: 1 },
  locked: { padding: 16 },
  seg: { flexDirection: 'row', marginHorizontal: 16, marginTop: 12, backgroundColor: palette.surface, borderRadius: 14, padding: 4 },
  segBtn: { flex: 1, minHeight: 44, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  segOn: { backgroundColor: palette.ink },
  segText: { fontFamily: fonts.semibold, fontSize: 15, color: palette.ink },
  segLocal: { fontSize: 14, color: palette.ink },
  segTextOn: { color: palette.onAccent },
});
