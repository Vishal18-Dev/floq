import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, ScrollView, TextInput, TouchableOpacity, StyleSheet, ActivityIndicator } from 'react-native';
import { MissingCost, MonthSummary } from '@floq/types';
import { palette, fonts } from '../../theme';
import { api } from '../../services/api';
import { INR } from '../../services/retail';
import { useCatalogStore } from '../../store/useCatalogStore';
import { useStoreStore } from '../../store/useStoreStore';
import { openWhatsApp } from '../bills/SendSheet';
import { EmptyState } from '../common/ui';
import { Arrow, BAR, Row, Sheet, s } from './parts';
import { countWord } from './weekText';
import { leftWord, monthCompareWord, monthMessage, monthWord } from './monthText';

const shift = (month: string, by: number) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
};

/** The owner's month: sales, and for shops with stock, profit, dues and goods that don't move. */
export function MonthScreen({ food }: { food: boolean }) {
  const shop = useStoreStore((x) => x.store?.name) || 'My shop';
  const [month, setMonth] = useState<MonthSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [pricing, setPricing] = useState(false);
  const asked = useRef<string | undefined>(undefined);
  const latest = useRef(0);

  const load = useCallback(async (which?: string) => {
    const mine = ++latest.current;
    asked.current = which;
    setLoading(true);
    setError(null);
    try {
      const m = await api.getMonth(which);
      if (mine === latest.current) setMonth(m);
    } catch (e: any) {
      if (mine === latest.current) setError(e?.message || 'Check your internet and try again.');
    } finally {
      if (mine === latest.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    return () => { latest.current++; };
  }, [load]);

  if (error) {
    return (
      <View style={s.center}>
        <EmptyState title="Could not load the month" subtitle={error} />
        <TouchableOpacity style={s.retry} onPress={() => load(asked.current)} accessibilityRole="button"><Text style={s.retryText}>Try again</Text></TouchableOpacity>
      </View>
    );
  }
  if (!month) return <View style={s.center}><ActivityIndicator color={palette.ink} /></View>;

  const cmp = monthCompareWord(month);
  const max = Math.max(1, ...month.days.map((d) => d.revenue));
  const best = month.days.find((d) => d.revenue === max);
  const { profit, dues, slow } = month;
  const missing = profit?.missing || [];
  const grew = dues ? dues.given - dues.collected : 0;

  return (
    <ScrollView contentContainerStyle={s.body}>
      <View style={[{ gap: 12 }, loading && { opacity: 0.5 }]}>
        <View>
          <View style={s.between}>
            <Text style={s.label}>{monthWord(month.month)}{month.current ? ', so far' : ''}</Text>
            <View style={s.arrows}>
              <Arrow label="Month before" text="‹" off={!month.hasEarlier || loading} onPress={() => load(shift(month.month, -1))} />
              <Arrow label="Next month" text="›" off={month.current || loading} onPress={() => load(shift(month.month, 1))} />
            </View>
          </View>
          <Text style={s.total}>{INR(month.revenue)}</Text>
          <Text style={s.muted}>{countWord(month.orders, food)}</Text>
          {cmp ? <Text style={[s.chip, s.chipLeft, cmp.up ? s.up : s.down]}>{cmp.text}</Text> : null}
        </View>

        {month.orders ? (
          <View style={s.card}>
            <View
              style={m.bars}
              accessible
              accessibilityLabel={best ? `Sales for each day. The best day was the ${Number(best.businessDate.slice(8))}, with ${INR(best.revenue)}.` : 'Sales for each day'}
            >
              {month.days.map((d) => (
                <View key={d.businessDate} style={m.barCol}>
                  <View style={[m.bar, d.revenue > 0 ? { height: Math.max(3, (d.revenue / max) * BAR) } : s.barNone]} />
                </View>
              ))}
            </View>
            <View style={m.axis}>
              {month.days.map((d, i) => <View key={d.businessDate} style={m.barCol}>{i % 7 === 0 ? <Text style={m.axisText}>{i + 1}</Text> : null}</View>)}
            </View>
            {best ? <Text style={s.hint}>Best day: the {ordinal(Number(best.businessDate.slice(8)))}, {INR(best.revenue)}</Text> : null}
          </View>
        ) : null}

        {profit && (profit.profit !== null || missing.length) ? (
          <View style={s.card}>
            <Text style={s.cardTitle}>{profit.profit !== null && profit.profit < 0 ? 'Loss' : 'Profit'}</Text>
            {profit.profit !== null ? (
              <>
                <Text style={m.big}>{INR(Math.abs(profit.profit))}</Text>
                <Text style={s.muted}>On {INR(profit.onSales)} of sales, before rent, salaries and other costs.</Text>
              </>
            ) : <Text style={s.muted}>Add buying prices to see your profit.</Text>}
            {missing.length ? (
              <TouchableOpacity style={[s.between, s.rule, m.tap]} onPress={() => setPricing(true)} accessibilityRole="button">
                <Text style={[s.name, { flex: 1 }]}>{missing.length === 1 ? '1 item has no buying price, so it is left out.' : `${missing.length} items have no buying price, so they are left out.`}</Text>
                <Text style={m.add}>Add ›</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        ) : null}

        {dues && (dues.given || dues.collected) ? (
          <View style={s.card}>
            <Text style={s.cardTitle}>Dues this month</Text>
            <Row label="Given on credit" value={INR(dues.given)} />
            <Row label="Came back" value={INR(dues.collected)} rule />
            {grew ? <Row label={grew > 0 ? 'Your dues grew by' : 'Your dues came down by'} value={INR(Math.abs(grew))} rule /> : null}
            {month.current ? <Row label="Customers owe you now" value={INR(dues.owedNow)} rule /> : null}
          </View>
        ) : null}

        {slow?.count ? (
          <View style={s.card}>
            <Text style={s.cardTitle}>Not sold in 30 days</Text>
            <Text style={s.name}>
              {slow.value ? <><Text style={s.strong}>{INR(slow.value)}</Text> of your money is sitting in </> : null}
              {slow.count === 1 ? '1 item' : `${slow.count} items`}{slow.value ? '.' : ' on your shelf.'}
            </Text>
            {slow.items.map((i, n) => <Row key={i.id} label={`${i.name}, ${leftWord(i.stock, i.loose)}`} value={i.value === null ? '' : INR(i.value)} rule={n > 0} />)}
            <Text style={s.hint}>Try a small discount, or order less of these next time.</Text>
          </View>
        ) : null}

        {month.top.length ? (
          <View style={s.card}>
            <Text style={s.cardTitle}>Best sellers</Text>
            {month.top.map((t, i) => <Row key={t.productId} label={t.name} value={INR(t.revenue)} rule={i > 0} />)}
          </View>
        ) : null}

        {month.orders ? (
          <TouchableOpacity style={m.share} onPress={() => openWhatsApp(undefined, monthMessage(shop, month, food))} accessibilityRole="button">
            <Text style={m.shareText}>Share on WhatsApp</Text>
          </TouchableOpacity>
        ) : null}
      </View>

      {pricing ? (
        <PriceSheet
          items={missing}
          onClose={(saved) => {
            setPricing(false);
            if (!saved) return;
            load(asked.current);
            useCatalogStore.getState().loadCatalog();
            useCatalogStore.getState().loadAnalytics();
          }}
        />
      ) : null}
    </ScrollView>
  );
}

const ordinal = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;

/** Type what the shop pays for each item. Saves the filled ones; the rest can wait. */
function PriceSheet({ items, onClose }: { items: MissingCost[]; onClose: (saved: boolean) => void }) {
  const [text, setText] = useState<Record<string, string>>({});
  const [done, setDone] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const filled = items.filter((i) => !done.includes(i.id) && Number(text[i.id]) > 0);

  const save = async () => {
    if (busy || !filled.length) return;
    setBusy(true);
    setError(null);
    const saved = [...done];
    try {
      for (const i of filled) {
        await api.setBuyingPrice(i.id, i.loose, Number(text[i.id]));
        saved.push(i.id);
      }
      onClose(true);
    } catch (e: any) {
      // What went through stays saved; only the rest is tried again.
      setDone(saved);
      setError(e?.message || 'Check your internet and try again.');
      setBusy(false);
    }
  };

  return (
    <Sheet title="Buying prices" onClose={() => onClose(done.length > 0)}>
      <Text style={s.muted}>What do you pay for these? Your earlier sales of them are counted too.</Text>
      <View style={s.card}>
        {items.filter((i) => !done.includes(i.id)).map((i, n) => (
          <View key={i.id} style={[s.between, s.change, n > 0 && s.rule]}>
            <View style={{ flex: 1 }}>
              <Text style={s.name}>{i.name}</Text>
              <Text style={s.hint}>{i.loose ? '₹ per kg' : '₹ for one'}, sold {INR(i.sold)}</Text>
            </View>
            <TextInput
              style={m.input}
              value={text[i.id] || ''}
              onChangeText={(v) => setText((t) => ({ ...t, [i.id]: v.replace(/[^0-9.]/g, '') }))}
              placeholder="₹"
              placeholderTextColor={palette.neutral[500]}
              keyboardType="numeric"
              accessibilityLabel={`Buying price of ${i.name}`}
            />
          </View>
        ))}
      </View>
      {error ? <Text style={[s.name, { color: palette.accentRamp[600] }]}>{error}</Text> : null}
      <TouchableOpacity style={[s.retry, m.save, !filled.length && { opacity: 0.45 }]} disabled={!filled.length || busy} onPress={save} accessibilityRole="button">
        <Text style={s.retryText}>{busy ? 'Saving…' : filled.length > 1 ? `Save ${filled.length} prices` : 'Save price'}</Text>
      </TouchableOpacity>
    </Sheet>
  );
}

const m = StyleSheet.create({
  bars: { flexDirection: 'row', alignItems: 'flex-end', height: BAR, gap: 2 },
  axis: { flexDirection: 'row', gap: 2 },
  barCol: { flex: 1, alignItems: 'center' },
  bar: { width: '100%', borderTopLeftRadius: 3, borderTopRightRadius: 3, backgroundColor: palette.highlight },
  axisText: { width: 28, textAlign: 'center', fontFamily: fonts.body, fontSize: 14, color: palette.neutral[700] },
  big: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 32, lineHeight: 38, color: palette.ink },
  tap: { minHeight: 48, paddingTop: 8 },
  add: { flexShrink: 0, minWidth: 48, textAlign: 'right', fontFamily: fonts.semibold, fontSize: 16, color: palette.link },
  share: { minHeight: 52, borderRadius: 14, backgroundColor: palette.surface, alignItems: 'center', justifyContent: 'center' },
  shareText: { fontFamily: fonts.semibold, fontSize: 18, color: palette.ink },
  input: { width: 96, minHeight: 48, borderRadius: 14, borderWidth: 1, borderColor: palette.neutral[300], backgroundColor: palette.bg, paddingHorizontal: 10, textAlign: 'center', fontFamily: fonts.semibold, fontSize: 18, color: palette.ink },
  save: { alignItems: 'center' },
});
