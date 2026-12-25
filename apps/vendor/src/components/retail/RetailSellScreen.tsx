import React, { useContext, useEffect, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { useAuthStore } from '../../store/useAuthStore';
import { canManage } from '../../services/team';
import { Product, Category, StoreSettings, CreditCustomer, Order } from '@floq/types';
import { palette, fonts } from '../../theme';
import { RetailCharge } from '../../services/retail';
import { CounterBill } from './CounterBill';
import { ShopOrder } from './ShopOrder';
import { StandardOnly, useBasicOnly } from '../subscription/StandardOnly';
import { BackScope } from '../../hooks/useBack';

type Mode = 'walkin' | 'shop';

/**
 * The retail Sell tab. A segmented Walk-in / Shop-order control sits above the
 * two shapes of selling a shop does — a walk-in counter bill, and a wholesale
 * order to another shop — both backed by the same catalogue and credit book.
 */
export function RetailSellScreen(props: {
  products: Product[];
  categories: Category[];
  settings: StoreSettings | null;
  customers: CreditCustomer[];
  onCharge: (charge: RetailCharge) => Promise<Order>;
  estimate?: { id: string; cart: Record<string, number> } | null;
  onEstimateUsed?: () => void;
}) {
  const manager = useAuthStore((s) => canManage(s.session?.role));
  const [picked, setMode] = useState<Mode>('walkin');
  const mode = manager ? picked : 'walkin'; // shop orders are a manager's job
  const basicOnly = useBasicOnly();
  const inFront = useContext(BackScope);
  useEffect(() => { if (props.estimate) setMode('walkin'); }, [props.estimate]);

  return (
    <View style={styles.wrap}>
      {manager ? (
        <View style={styles.toggle}>
          {(['walkin', 'shop'] as Mode[]).map((m) => {
            const on = mode === m;
            return (
              <TouchableOpacity key={m} style={[styles.seg, on && styles.segOn]} onPress={() => setMode(m)} activeOpacity={0.8}>
                <Text style={[styles.segText, on && styles.segTextOn]}>{m === 'walkin' ? 'Walk-in' : 'Shop order'}</Text>
              </TouchableOpacity>
            );
          })}
        </View>
      ) : null}

      {/* Both stay mounted, so switching over doesn't lose a half-made bill or order. */}
      <View style={mode === 'walkin' ? styles.wrap : styles.behind}>
        <BackScope.Provider value={inFront && mode === 'walkin'}>
        <CounterBill
          products={props.products}
          categories={props.categories}
          settings={props.settings}
          customers={props.customers}
          onCharge={props.onCharge}
          estimate={props.estimate}
          onEstimateUsed={props.onEstimateUsed}
        />
        </BackScope.Provider>
      </View>
      {manager ? (
        <View style={mode === 'shop' ? styles.wrap : styles.behind}>
          <BackScope.Provider value={inFront && mode === 'shop'}>
            {basicOnly ? <View style={styles.locked}><StandardOnly title="Sell to other shops" body="Take orders by the case at your wholesale price, for cash, UPI or credit." /></View> : <ShopOrder products={props.products} customers={props.customers} creditOn={props.settings?.creditEnabled !== false} onCharge={props.onCharge} />}
          </BackScope.Provider>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: palette.bg },
  locked: { padding: 16 },
  behind: { display: 'none' },
  toggle: { flexDirection: 'row', backgroundColor: palette.surface, margin: 12, padding: 4, gap: 4 },
  seg: { borderRadius: 8, flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', backgroundColor: 'transparent' },
  segOn: { backgroundColor: palette.card },
  segText: { fontFamily: fonts.semibold, fontSize: 16, color: palette.ink },
  segTextOn: { fontFamily: fonts.heading, fontWeight: '800', color: palette.ink },
});
