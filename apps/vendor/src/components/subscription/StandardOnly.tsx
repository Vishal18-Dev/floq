import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { palette, fonts } from '../../theme';
import { useStoreStore } from '../../store/useStoreStore';
import { IS_PLAY_BUILD } from '../../services/storeBuild';

/** True when this shop pays for Basic, so Standard features are locked. An
 *  unknown plan is not locked: the server has the last word. */
export const useBasicOnly = (): boolean => useStoreStore((s) => (s.subscription ? s.subscription.hasStandard === false : s.basicOnly));

/** Stands where a Standard feature would be. The Play build may not point to a way to pay. */
export function StandardOnly({ title, body }: { title: string; body: string }) {
  const openPlans = useStoreStore((s) => s.openPlans);
  return (
    <View style={s.card}>
      <Text style={s.tag}>Standard plan</Text>
      <Text style={s.title}>{title}</Text>
      <Text style={s.body}>{body}</Text>
      {IS_PLAY_BUILD ? null : (
        <TouchableOpacity style={s.btn} onPress={() => openPlans('standard')} activeOpacity={0.85} accessibilityRole="button">
          <Text style={s.btnText}>See Standard</Text>
        </TouchableOpacity>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  card: { borderRadius: 14, backgroundColor: palette.card, padding: 16, gap: 8 },
  tag: { alignSelf: 'flex-start', borderRadius: 8, overflow: 'hidden', paddingHorizontal: 10, paddingVertical: 3, backgroundColor: palette.ink, color: palette.highlight, fontFamily: fonts.semibold, fontSize: 13 },
  title: { fontFamily: fonts.semibold, fontSize: 20, color: palette.ink },
  body: { fontFamily: fonts.body, fontSize: 16, lineHeight: 23, color: palette.neutral[600] },
  btn: { marginTop: 4, borderRadius: 14, minHeight: 52, backgroundColor: palette.highlight, alignItems: 'center', justifyContent: 'center' },
  btnText: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 17, color: palette.onHighlight },
});
