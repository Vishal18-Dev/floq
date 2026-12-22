import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { palette, fonts, shadow } from '../../theme';
import { HapticFeedback } from '../../services/haptics';
import { useT } from '../../i18n';
import type { StringKey } from '../../i18n/strings';
import { Icon, IconName } from '../common/Icon';

export type TabType = 'SELL' | 'QUEUE' | 'DUES' | 'STOCK' | 'DAY' | 'SETTINGS';

interface BottomNavProps {
  activeTab: TabType;
  onChangeTab: (tab: TabType) => void;
  /** FOOD shows Sell/Queue/Day; RETAIL shows Sell/Dues/Stock/Day. */
  mode: 'FOOD' | 'RETAIL';
  queueCount: number;
  /** Overdue credit accounts, badged on Dues (retail). */
  overdueCount?: number;
  /** When false (merchant chose cash/UPI only), the Dues tab is hidden. */
  creditEnabled?: boolean;
  /** Owner or manager. Staff don't get Dues or Day. */
  manager: boolean;
}

// v3 layout, floq v1.0 colours: floating charcoal bar; the active tab fills marigold.
export const BottomNav: React.FC<BottomNavProps> = ({ activeTab, onChangeTab, mode, queueCount, overdueCount = 0, creditEnabled = true, manager }) => {
  const { bi } = useT();

  type Tab = { key: TabType; k: StringKey; icon: IconName; badge?: number };
  const day: Tab[] = manager ? [{ key: 'DAY', k: 'day', icon: 'bar-chart' }] : [];
  const tabs: Tab[] =
    mode === 'RETAIL'
      ? [
          { key: 'SELL', k: 'sell', icon: 'shopping-bag' },
          ...(creditEnabled && manager ? [{ key: 'DUES' as TabType, k: 'dues' as StringKey, icon: 'receipt' as IconName, badge: overdueCount }] : []),
          { key: 'STOCK', k: 'stock', icon: 'package' },
          ...day,
        ]
      : [
          { key: 'SELL', k: 'sell', icon: 'shopping-bag' },
          { key: 'QUEUE', k: 'queue', icon: 'list-ordered', badge: queueCount },
          ...day,
        ];

  return (
    <View style={styles.container}>
      {tabs.map((tab) => {
        const active = activeTab === tab.key;
        return (
          <TouchableOpacity
            key={tab.key}
            style={[styles.tab, active && styles.tabOn]}
            activeOpacity={0.7}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            onPress={() => { HapticFeedback.light(); onChangeTab(tab.key); }}
          >
            <View style={styles.pill}>
              <Icon name={tab.icon} size={22} color={active ? palette.ink : palette.neutral[400]} />
              {tab.badge ? (
                <View style={styles.badge}><Text style={styles.badgeText}>{tab.badge}</Text></View>
              ) : null}
            </View>
            <Text style={[styles.label, active && styles.labelOn]}>{bi(tab.k).primary}</Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flexDirection: 'row', gap: 4, backgroundColor: palette.ink, borderRadius: 30, padding: 6, marginTop: 4, marginHorizontal: 12, marginBottom: 12, ...shadow.lg },
  tab: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 2, minHeight: 56, borderRadius: 24 },
  tabOn: { backgroundColor: palette.highlight },
  pill: { height: 24, alignItems: 'center', justifyContent: 'center' },
  label: { fontFamily: fonts.body, fontSize: 13, color: palette.neutral[400] },
  labelOn: { fontFamily: fonts.heading, fontWeight: '800', color: palette.ink },
  badge: { position: 'absolute', top: -6, right: -12, minWidth: 18, height: 18, paddingHorizontal: 4, borderRadius: 9, backgroundColor: palette.bg, borderWidth: 2, borderColor: palette.ink, alignItems: 'center', justifyContent: 'center' },
  badgeText: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 12, color: palette.ink },
});
