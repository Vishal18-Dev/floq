import React, { useMemo, useState } from 'react';
import { View, Text, ScrollView, TextInput, TouchableOpacity, StyleSheet, Alert } from 'react-native';
import { Product } from '@floq/types';
import { palette, fonts } from '../../theme';
import { api } from '../../services/api';
import { salesReachedServer } from '../../services/sync';
import { entries, fmtG, num } from '../../services/retail';
import { useCatalogStore } from '../../store/useCatalogStore';

/** Type per SKU what came in, or with `count` what is really on the shelf: the
 *  way back from a mistyped delivery, breakage or loss. (The photograph-the-bill
 *  OCR version is a post-beta follow-up.) */
export function StockReceiveScreen({ products, count = false, onBack, onDone }: { products: Product[]; count?: boolean; onBack: () => void; onDone: () => void }) {
  const all = useMemo(() => entries(products), [products]);
  const applyReceipt = useCatalogStore((s) => s.applyStockReceipt);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const typed = all.filter((e) => (qty[e.key] || '').trim()).map((e) => ({ e, n: num(qty[e.key]) }));
  // Packs are whole; anything else typed is pointed out, never skipped quietly.
  const wrong = typed.find(({ e, n }) => isNaN(n) || (!e.loose && !Number.isInteger(n)));
  // A counted 0 is an answer; a delivery of 0 is not.
  const kept = typed.filter((x) => count || x.n > 0 || isNaN(x.n));

  const submit = async () => {
    if (!kept.length || busy) return;
    if (wrong) return Alert.alert('Check the number', `${wrong.e.name}: use ${wrong.e.loose ? 'kg, like 2.5' : 'a whole number, like 24'}.`);
    setBusy(true);
    try {
      // Loose received in kg → grams; packs in units.
      const lines = kept.map(({ e, n }) =>
        e.loose ? { productId: e.product.id, qty: Math.round(n * 1000) } : { packId: e.key, qty: n }
      );
      if (count) await salesReachedServer();
      if (count) await api.countStock(lines);
      else await api.receiveStock(lines);
      if (!count) applyReceipt(kept.map(({ e, n }) => ({ key: e.key, qty: e.loose ? Math.round(n * 1000) : n, loose: e.loose })));
      onDone();
    } catch (err: any) {
      Alert.alert('Stock not saved', err?.network ? `${err.message} Check the stock numbers before you enter it again.` : err?.message || 'Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.wrap}>
      <TouchableOpacity style={styles.back} onPress={onBack}><Text style={styles.backText}>← Stock</Text></TouchableOpacity>
      <Text style={styles.title}>{count ? 'Fix the count' : 'Stock arrived'}</Text>
      <Text style={styles.sub}>{count ? 'Count the shelf and type what is really there. Leave the rest blank.' : 'Type how much came in. Leave the rest blank.'}</Text>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 8, paddingBottom: 24 }} keyboardShouldPersistTaps="handled">
        {all.length === 0 ? <Text style={styles.unit}>No products yet. Add them in Stock first.</Text> : null}
        {all.map((e) => (
          <View key={e.key} style={styles.row}>
            <View style={{ flex: 1 }}>
              <Text style={styles.name}>{e.name}</Text>
              <Text style={styles.unit}>{e.loose ? fmtG(e.stock) : e.stock} now · {count ? (e.loose ? 'real kg' : 'real count') : e.loose ? 'add kg' : 'add units'}</Text>
            </View>
            <TextInput
              style={styles.input}
              value={qty[e.key] || ''}
              onChangeText={(v) => setQty((q) => ({ ...q, [e.key]: v }))}
              placeholder={count ? String(e.loose ? e.stock / 1000 : e.stock) : '0'}
              accessibilityLabel={`${count ? 'Counted' : 'Add'} ${e.name}`}
              placeholderTextColor={palette.neutral[500]}
              keyboardType="numeric"
            />
          </View>
        ))}
      </ScrollView>
      <View style={styles.footer}>
        <TouchableOpacity style={[styles.addBtn, (!kept.length || busy) && styles.addBtnOff]} disabled={!kept.length || busy} onPress={submit} activeOpacity={0.85}>
          <Text style={[styles.addText, (!kept.length || busy) && styles.addTextOff]}>
            {busy ? '…' : !kept.length ? (count ? 'Nothing changed' : 'Nothing to add') : count ? `Save ${kept.length} ${kept.length === 1 ? 'count' : 'counts'}` : `Add ${kept.length} ${kept.length === 1 ? 'line' : 'lines'} to stock`}
          </Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: palette.bg },
  back: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 16, paddingTop: 8 },
  backText: { fontFamily: fonts.semibold, fontSize: 16, color: palette.ink },
  title: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 30, color: palette.ink, paddingHorizontal: 16, letterSpacing: -0.5 },
  sub: { fontFamily: fonts.body, fontSize: 16, color: palette.neutral[600], paddingHorizontal: 16, marginTop: 4 },
  row: { borderRadius: 14, backgroundColor: palette.card, padding: 14, flexDirection: 'row', alignItems: 'center', gap: 12 },
  name: { fontFamily: fonts.semibold, fontSize: 16, color: palette.ink },
  unit: { fontFamily: fonts.body, fontSize: 14, color: palette.neutral[600] },
  input: { borderRadius: 14, width: 88, minHeight: 48, backgroundColor: palette.bg, paddingHorizontal: 12, fontFamily: fonts.heading, fontWeight: '800', fontSize: 20, color: palette.ink, textAlign: 'center', borderWidth: 1, borderColor: palette.dividerFaint },
  footer: { padding: 16 },
  addBtn: { borderRadius: 14, minHeight: 60, backgroundColor: palette.highlight, alignItems: 'center', justifyContent: 'center' },
  addBtnOff: { backgroundColor: palette.surface },
  addText: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 20, color: palette.onHighlight },
  addTextOff: { color: palette.neutral[600] },
});
