import React, { useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { palette, fonts } from '../../theme';
import { useT } from '../../i18n';
import { useAuthStore } from '../../store/useAuthStore';
import { HapticFeedback } from '../../services/haptics';
import { WeekScreen } from './WeekScreen';

/** The Day tab: today's live screen, and the week for the people who run the shop. */
export function DayTab({ food, children }: { food: boolean; children: React.ReactNode }) {
  const { bi, localFont } = useT();
  const role = useAuthStore((x) => x.session?.role);
  const [view, setView] = useState<'today' | 'week'>('today');

  if (role !== 'OWNER' && role !== 'MANAGER') return <>{children}</>;

  return (
    <View style={s.screen}>
      <View style={s.seg} accessibilityRole="tablist">
        {(['today', 'week'] as const).map((k) => {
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
              <Text style={[s.segText, on && s.segTextOn]}>
                {primary}
                {secondary ? <Text style={{ fontFamily: localFont() }}> · {secondary}</Text> : null}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>
      <View style={s.fill}>{view === 'week' ? <WeekScreen food={food} /> : children}</View>
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: palette.bg },
  fill: { flex: 1 },
  seg: { flexDirection: 'row', marginHorizontal: 16, marginTop: 12, backgroundColor: palette.surface, borderRadius: 14, padding: 4 },
  segBtn: { flex: 1, minHeight: 44, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  segOn: { backgroundColor: palette.ink },
  segText: { fontFamily: fonts.semibold, fontSize: 16, color: palette.ink },
  segTextOn: { color: palette.onAccent },
});
