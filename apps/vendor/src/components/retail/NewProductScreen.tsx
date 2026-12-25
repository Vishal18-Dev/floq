import React, { useState } from 'react';
import { View, Text, ScrollView, TextInput, TouchableOpacity, StyleSheet, Alert } from 'react-native';
import { Category } from '@floq/types';
import { palette, fonts } from '../../theme';
import { api } from '../../services/api';
import { num } from '../../services/retail';
import { hsnValid } from '@floq/utils';
import { useStoreStore } from '../../store/useStoreStore';
import { RatePicker } from '../bills/GstScreens';

/** Manual new-product form (the OCR camera flow is a post-beta follow-up). */
export function NewProductScreen({
  categories,
  onBack,
  onSaved,
}: {
  categories: Category[];
  onBack: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState('');
  const [nameLocal, setNameLocal] = useState('');
  const [catId, setCatId] = useState(categories[0]?.id ?? '');
  const [newShelf, setNewShelf] = useState('');
  const [shelfOpen, setShelfOpen] = useState(categories.length === 0);
  const [loose, setLoose] = useState(false);
  const [busy, setBusy] = useState(false);

  // Packed fields
  const [size, setSize] = useState('');
  const [price, setPrice] = useState('');
  const [wholesale, setWholesale] = useState('');
  const [cost, setCost] = useState('');
  const [caseQty, setCaseQty] = useState('');
  const [stock, setStock] = useState('');
  // Loose fields
  const [perKg, setPerKg] = useState('');
  const [costKg, setCostKg] = useState('');
  const [stockKg, setStockKg] = useState('');

  // GST-registered shops: without these the product can't go on an invoice.
  const gst = useStoreStore((s) => s.settings?.gst);
  const [hsn, setHsn] = useState('');
  const [gstRate, setGstRate] = useState<number | undefined>();

  const ready = name.trim() && (shelfOpen ? newShelf.trim() : catId) && (loose ? perKg : size && price);

  const save = async () => {
    if (!ready || busy) return;
    // Blank is fine for the optional ones; anything typed has to be a number.
    const fields: [string, string, 'needed' | 'whole' | ''][] = loose
      ? [['Price per kg', perKg, 'needed'], ['Buying price per kg', costKg, ''], ['In stock now', stockKg, '']]
      : [['Your price', price, 'needed'], ['Wholesale', wholesale, ''], ['Buying price', cost, ''], ['Packs in a case', caseQty, 'whole'], ['In stock now', stock, 'whole']];
    for (const [label, v, rule] of fields) {
      const n = v.trim() ? num(v) : 0;
      if (isNaN(n) || (rule === 'needed' && !(n > 0)) || (rule === 'whole' && !Number.isInteger(n))) {
        return Alert.alert(`Check “${label}”`, rule === 'whole' ? 'Use a whole number, like 24.' : 'Use a number above 0, like 162.50.');
      }
    }
    const code = hsn.replace(/\s/g, '');
    if (gst && !hsnValid(code)) return Alert.alert('Check the HSN code', 'It has 4, 6 or 8 digits. It is on the invoice you got from your supplier.');
    if (gst?.scheme === 'REGULAR' && gstRate == null) return Alert.alert('Pick the GST rate', 'It is on the invoice you got from your supplier.');
    const or = (v: string) => (v.trim() ? num(v) || undefined : undefined);
    setBusy(true);
    try {
      let shelf = catId;
      if (shelfOpen) {
        const same = categories.find((c) => c.name.toLowerCase() === newShelf.trim().toLowerCase());
        shelf = same?.id || (await api.createCategory(newShelf.trim(), categories.length)).category.id;
        // Kept, so a retry after a failed product save doesn't make the shelf twice.
        setCatId(shelf);
        setShelfOpen(false);
      }
      await api.createRetailProduct({
        name: name.trim(),
        nameLocal: nameLocal.trim() || undefined,
        categoryId: shelf,
        isLoose: loose,
        perKg: loose ? num(perKg) : undefined,
        stockGrams: loose ? Math.round((or(stockKg) || 0) * 1000) : undefined,
        dailyGrams: undefined,
        costPerKg: loose ? or(costKg) : undefined,
        hsn: gst ? code : undefined,
        gstRate,
        pack: loose
          ? undefined
          : {
              size: size.trim(),
              price: num(price),
              wholesalePrice: or(wholesale),
              costPrice: or(cost),
              stock: or(stock) || 0,
              caseQty: or(caseQty),
              dailyRate: 0,
            },
      });
      onSaved();
    } catch (e: any) {
      Alert.alert('Could not save', e?.message || 'Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.wrap}>
      <TouchableOpacity style={styles.back} onPress={onBack}><Text style={styles.backText}>← Stock</Text></TouchableOpacity>
      <Text style={styles.title}>New product</Text>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 24 }} keyboardShouldPersistTaps="handled">
        <Field label="Name" value={name} onChange={setName} placeholder="e.g. Coconut sugar" />
        <Field label="Local name (optional)" value={nameLocal} onChange={setNameLocal} placeholder="in your second language" />

        <View>
          <Text style={styles.fieldLabel}>Shelf</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }} keyboardShouldPersistTaps="handled">
            {categories.map((c) => {
              const on = !shelfOpen && catId === c.id;
              return (
                <TouchableOpacity key={c.id} onPress={() => { setCatId(c.id); setShelfOpen(false); }} style={[styles.catChip, on && styles.catChipOn]}>
                  <Text style={[styles.catText, on && styles.catTextOn]}>{c.name}</Text>
                </TouchableOpacity>
              );
            })}
            <TouchableOpacity onPress={() => setShelfOpen(true)} style={[styles.catChip, shelfOpen && styles.catChipOn]}>
              <Text style={[styles.catText, shelfOpen && styles.catTextOn]}>+ New shelf</Text>
            </TouchableOpacity>
          </ScrollView>
          {shelfOpen ? (
            <TextInput style={[styles.input, { marginTop: 8 }]} value={newShelf} onChangeText={setNewShelf} placeholder="Shelf name, e.g. Oils" placeholderTextColor={palette.neutral[500]} accessibilityLabel="Shelf name" />
          ) : null}
        </View>

        <View style={styles.typeToggle}>
          {[{ k: false, l: 'Sold in packs' }, { k: true, l: 'Sold loose (by weight)' }].map((o) => {
            const on = loose === o.k;
            return (
              <TouchableOpacity key={String(o.k)} style={[styles.typeSeg, on && styles.typeSegOn]} onPress={() => setLoose(o.k)}>
                <Text style={[styles.typeText, on && styles.typeTextOn]}>{o.l}</Text>
              </TouchableOpacity>
            );
          })}
        </View>

        {!loose ? (
          <>
            <Field label="Pack size" value={size} onChange={setSize} placeholder="e.g. 250 g" />
            <View style={styles.row2}>
              <Field label="Your price ₹" value={price} onChange={setPrice} numeric half />
              <Field label="Wholesale ₹" value={wholesale} onChange={setWholesale} numeric half />
            </View>
            <View style={styles.row2}>
              <Field label="Buying price ₹" value={cost} onChange={setCost} numeric half />
              <Field label="Packs in a case" value={caseQty} onChange={setCaseQty} numeric half />
            </View>
            <Field label="In stock now (packs)" value={stock} onChange={setStock} numeric />
            <Text style={styles.hint}>Prices and stock are for one pack. “Packs in a case” lets shop orders count in cases; leave it blank if you don’t sell by the case.</Text>
          </>
        ) : (
          <>
            <View style={styles.row2}>
              <Field label="Price per kg ₹" value={perKg} onChange={setPerKg} numeric half />
              <Field label="Buying price per kg ₹" value={costKg} onChange={setCostKg} numeric half />
            </View>
            <Field label="In stock now (kg)" value={stockKg} onChange={setStockKg} numeric />
          </>
        )}
        {gst ? <Field label="HSN code" value={hsn} onChange={setHsn} placeholder="On your supplier's invoice, like 1513" numeric /> : null}
        {gst?.scheme === 'REGULAR' ? (
          <View>
            <Text style={styles.fieldLabel}>GST rate</Text>
            <RatePicker value={gstRate} onChange={setGstRate} />
          </View>
        ) : null}
      </ScrollView>
      <View style={styles.footer}>
        <TouchableOpacity style={[styles.saveBtn, (!ready || busy) && styles.saveBtnOff]} disabled={!ready || busy} onPress={save} activeOpacity={0.85}>
          <Text style={[styles.saveText, (!ready || busy) && styles.saveTextOff]}>{busy ? '…' : 'Save product'}</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

function Field({
  label,
  value,
  onChange,
  placeholder,
  numeric,
  half,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  numeric?: boolean;
  half?: boolean;
}) {
  return (
    <View style={half ? { flex: 1 } : undefined}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        style={styles.input}
        value={value}
        onChangeText={onChange}
        accessibilityLabel={label}
        placeholder={placeholder}
        placeholderTextColor={palette.neutral[500]}
        keyboardType={numeric ? 'numeric' : 'default'}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: palette.bg },
  back: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 16, paddingTop: 8 },
  backText: { fontFamily: fonts.semibold, fontSize: 16, color: palette.ink },
  title: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 30, color: palette.ink, paddingHorizontal: 16, letterSpacing: -0.5 },
  fieldLabel: { fontFamily: fonts.semibold, fontSize: 14, color: palette.neutral[600], marginBottom: 6 },
  input: { borderRadius: 14, minHeight: 48, backgroundColor: palette.card, paddingHorizontal: 14, fontFamily: fonts.semibold, fontSize: 16, color: palette.ink, borderWidth: 1, borderColor: palette.dividerFaint },
  catChip: { borderRadius: 8, minHeight: 40, paddingHorizontal: 14, justifyContent: 'center', backgroundColor: palette.card },
  catChipOn: { backgroundColor: palette.ink },
  catText: { fontFamily: fonts.semibold, fontSize: 15, color: palette.ink },
  catTextOn: { color: palette.bg },
  typeToggle: { borderRadius: 14, flexDirection: 'row', backgroundColor: palette.surface, padding: 4, gap: 4 },
  typeSeg: { borderRadius: 8, flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  typeSegOn: { backgroundColor: palette.card },
  typeText: { fontFamily: fonts.semibold, fontSize: 14, color: palette.ink, textAlign: 'center' },
  typeTextOn: { fontFamily: fonts.heading, fontWeight: '800' },
  hint: { fontFamily: fonts.body, fontSize: 14, lineHeight: 20, color: palette.neutral[600] },
  row2: { flexDirection: 'row', gap: 10 },
  footer: { padding: 16 },
  saveBtn: { borderRadius: 14, minHeight: 60, backgroundColor: palette.highlight, alignItems: 'center', justifyContent: 'center' },
  saveBtnOff: { backgroundColor: palette.surface },
  saveText: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 20, color: palette.onHighlight },
  saveTextOff: { color: palette.neutral[600] },
});
