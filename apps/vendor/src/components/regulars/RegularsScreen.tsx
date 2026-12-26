import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, FlatList, TextInput, TouchableOpacity, ActivityIndicator, StyleSheet, Alert } from 'react-native';
import { Regular, RegularsSummary } from '@floq/types';
import { palette, fonts } from '../../theme';
import { api } from '../../services/api';
import { INR } from '../../services/retail';
import { HapticFeedback } from '../../services/haptics';
import { useStoreStore } from '../../store/useStoreStore';
import { openWhatsApp } from '../bills/SendSheet';
import { EmptyState } from '../common/ui';
import { Row, Sheet, s } from '../day/parts';
import { Consent, r } from './SaveCustomer';
import { MessageLanguage, agoWord, lastWord, messageText, prettyPhone, usualWord, visitsWord, who } from './regularsText';

type Show = 'quiet' | 'all';

/** Who comes back, who has stopped, and one tap to write to them. */
export function RegularsScreen() {
  const [data, setData] = useState<RegularsSummary | null>(null);
  const [error, setError] = useState('');
  const [picked, setShow] = useState<Show | null>(null);
  const [opened, setOpened] = useState<Regular | null>(null);
  const [writeTo, setWriteTo] = useState<Regular | null>(null);

  const load = useCallback(async () => {
    setError('');
    try {
      setData(await api.getRegulars());
    } catch (e: any) {
      setError(e?.message || 'Check your internet and try again.');
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  if (!data) {
    return error ? (
      <View style={s.center}>
        <EmptyState title="Could not load your regulars" subtitle={error} />
        <TouchableOpacity style={s.retry} onPress={load} accessibilityRole="button"><Text style={s.retryText}>Try again</Text></TouchableOpacity>
      </View>
    ) : <View style={s.center}><ActivityIndicator color={palette.ink} /></View>;
  }

  const { customers, winBack } = data;
  if (!customers.length) {
    return (
      <View style={{ padding: 16 }}>
        <View style={s.card}>
          <Text style={s.cardTitle}>Know who comes back</Text>
          <Text style={s.muted}>After a sale, tap “Save the customer” and type their number. Next time, floq shows how often they come and what they usually have.</Text>
          <Text style={s.muted}>When a regular stops coming, they show up here and you can write to them on WhatsApp.</Text>
        </View>
      </View>
    );
  }

  // Longest away first: they are the closest to being lost.
  const quiet = customers.filter((c) => c.quiet).sort((a, b) => (b.daysSince ?? 0) - (a.daysSince ?? 0));
  const regulars = customers.filter((c) => c.regular).length;
  const show: Show = picked ?? (quiet.length ? 'quiet' : 'all');
  // A Dues account gets its own id the first time something is saved about it: find it by number then.
  const open = opened && (customers.find((c) => c.id === opened.id) || customers.find((c) => c.phone && c.phone === opened.phone));

  return (
    <>
      <FlatList
        data={show === 'quiet' ? quiet : customers}
        keyExtractor={(c) => c.id}
        contentContainerStyle={{ padding: 16, paddingTop: 12, gap: 8 }}
        ListHeaderComponent={
          <View style={{ gap: 12, marginBottom: 4 }}>
            <View style={s.dark}>
              <Text style={x.big}>{regulars} {regulars === 1 ? 'regular' : 'regulars'}</Text>
              <Text style={s.findingText}>{quiet.length ? `${quiet.length} ${quiet.length === 1 ? 'has' : 'have'} gone quiet.` : regulars ? 'Nobody has gone quiet.' : 'A customer becomes a regular on their third visit.'}</Text>
              {winBack.messaged ? <Text style={x.won}>{winBack.cameBack} of {winBack.messaged} came back after your message</Text> : null}
            </View>
            <View style={x.tabs} accessibilityRole="tablist">
              {([['quiet', `Gone quiet · ${quiet.length}`], ['all', `Everyone · ${customers.length}`]] as const).map(([k, label]) => (
                <TouchableOpacity key={k} style={[x.tab, show === k && x.tabOn]} onPress={() => { HapticFeedback.light(); setShow(k); }} accessibilityRole="tab" accessibilityState={{ selected: show === k }}>
                  <Text style={s.link}>{label}</Text>
                </TouchableOpacity>
              ))}
            </View>
            {error ? <Text style={r.error}>{error}</Text> : null}
          </View>
        }
        ListEmptyComponent={
          <View style={s.card}>
            <Text style={s.muted}>Everyone who comes often has been here lately. A regular shows up here after being away about twice as long as usual.</Text>
          </View>
        }
        renderItem={({ item: c }) => (
          <View style={s.card}>
            <TouchableOpacity onPress={() => setOpened(c)} activeOpacity={0.7} accessibilityRole="button" accessibilityLabel={`Open ${who(c)}`}>
              <View style={s.between}>
                <Text style={[s.cardTitle, { flex: 1 }]} numberOfLines={1}>{who(c)}</Text>
                <Text style={s.strong}>{visitsWord(c.visits)}</Text>
              </View>
              <Text style={[s.muted, c.quiet && x.away]}>{capital(lastWord(c.daysSince))}</Text>
              {c.usual.length ? <Text style={s.muted} numberOfLines={1}>{usualWord(c.usual)}</Text> : null}
            </TouchableOpacity>
            {c.quiet ? (
              c.offersOk && c.phone ? (
                <TouchableOpacity style={[x.write, c.messagedAt ? x.wrote : null]} onPress={() => setWriteTo(c)} activeOpacity={0.85} accessibilityRole="button">
                  <Text style={x.writeText}>{c.messagedAt ? `Write again · last ${agoWord(c.messagedAt)}` : 'Write on WhatsApp'}</Text>
                </TouchableOpacity>
              ) : <Text style={s.hint}>{c.phone ? 'Has not said yes to messages yet.' : 'No mobile number. Add it in Dues.'}</Text>
            ) : null}
          </View>
        )}
      />
      {open ? <CustomerSheet c={open} onClose={() => setOpened(null)} onChanged={load} onWrite={() => { setOpened(null); setWriteTo(open); }} /> : null}
      {writeTo ? <WriteSheet c={writeTo} onClose={() => setWriteTo(null)} onSent={load} /> : null}
    </>
  );
}

const capital = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

function CustomerSheet({ c, onClose, onChanged, onWrite }: { c: Regular; onClose: () => void; onChanged: () => Promise<void>; onWrite: () => void }) {
  const [name, setName] = useState(c.name || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const run = async (work: () => Promise<unknown>, close = false) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await work();
      if (close) onClose();
      await onChanged();
    } catch (e: any) {
      setError(e?.message || 'Not saved. Try again.');
    }
    setBusy(false);
  };
  const remove = () =>
    Alert.alert(`Forget ${who(c)}?`, 'Their number, name and visits are removed. Your sales stay as they are.', [
      { text: 'Keep', style: 'cancel' },
      { text: 'Forget', style: 'destructive', onPress: () => run(() => api.removeRegular(c.id), true) },
    ]);

  return (
    <Sheet title={who(c)} onClose={onClose}>
      <View style={s.card}>
        <Row label="Visits in the last year" value={String(c.visits)} />
        <Row label="Last visit" value={capital(lastWord(c.daysSince).replace('last here ', '').replace('here ', ''))} rule />
        {c.spent !== undefined ? <Row label="Spent in the last year" value={INR(c.spent)} rule /> : null}
        {c.usual.length ? <Row label="Usually has" value={c.usual.join(', ')} rule /> : null}
        {c.phone ? <Row label="Mobile number" value={prettyPhone(c.phone)} rule /> : null}
      </View>
      {c.phone ? (
        <>
          <Consent on={c.offersOk} onChange={(v) => run(() => api.updateRegular(c.id, { offersOk: v }))} />
          <TouchableOpacity style={[r.primary, (!c.offersOk || busy) && { opacity: 0.5 }]} disabled={!c.offersOk || busy} onPress={onWrite} activeOpacity={0.85} accessibilityRole="button">
            <Text style={r.primaryText}>Write on WhatsApp</Text>
          </TouchableOpacity>
          <TextInput style={r.input} value={name} onChangeText={setName} maxLength={60} placeholder="Name" placeholderTextColor={palette.neutral[500]} accessibilityLabel="Name" />
          {name.trim() && name.trim() !== (c.name || '') ? (
            <TouchableOpacity style={r.ghost} disabled={busy} onPress={() => run(() => api.updateRegular(c.id, { name: name.trim() }))} accessibilityRole="button"><Text style={r.ghostText}>Save name</Text></TouchableOpacity>
          ) : null}
        </>
      ) : <Text style={s.muted}>There is no mobile number for this account. Add it in Dues to write to them.</Text>}
      {error ? <Text style={r.error}>{error}</Text> : null}
      {c.account ? <Text style={s.hint}>This customer has a credit account, so their bills count as visits. Change the account in Dues.</Text> : (
        <TouchableOpacity style={r.ghost} disabled={busy} onPress={remove} accessibilityRole="button"><Text style={[r.ghostText, x.away]}>Forget this customer</Text></TouchableOpacity>
      )}
    </Sheet>
  );
}

function WriteSheet({ c, onClose, onSent }: { c: Regular; onClose: () => void; onSent: () => void }) {
  const shop = useStoreStore((x) => x.store?.name) || 'our shop';
  const [offer, setOffer] = useState('');
  const [language, setLanguage] = useState<MessageLanguage>('en');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const message = messageText(c, shop, offer, language);

  const send = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await api.noteRegularMessage(c.id);
      await openWhatsApp(c.phone, message);
      onSent();
      onClose();
    } catch (e: any) {
      setError(e?.message || 'Check your internet and try again.');
      setBusy(false);
    }
  };

  return (
    <Sheet title={`Write to ${who(c)}`} onClose={onClose}>
      <Text style={s.label}>What will you give them? (optional)</Text>
      <TextInput style={r.input} value={offer} onChangeText={setOffer} maxLength={60} placeholder={`${c.usual[0] ? `a free ${c.usual[0]}` : '10% off'}`} placeholderTextColor={palette.neutral[500]} accessibilityLabel="Offer" />
      <View style={x.tabs}>
        {([['en', 'English'], ['hinglish', 'Hinglish']] as const).map(([k, label]) => (
          <TouchableOpacity key={k} style={[x.tab, language === k && x.tabOn]} onPress={() => setLanguage(k)} accessibilityRole="button" accessibilityState={{ selected: language === k }}><Text style={s.link}>{label}</Text></TouchableOpacity>
        ))}
      </View>
      <View style={s.card}><Text style={s.name}>{message}</Text></View>
      {error ? <Text style={r.error}>{error}</Text> : null}
      <TouchableOpacity style={[r.primary, busy && { opacity: 0.5 }]} disabled={busy} onPress={send} activeOpacity={0.85} accessibilityRole="button">
        <Text style={r.primaryText}>{busy ? '…' : 'Open WhatsApp'}</Text>
      </TouchableOpacity>
      <Text style={s.hint}>It goes from your own WhatsApp, and you can change it there before sending. If they reply STOP, open them here and turn messages off.</Text>
    </Sheet>
  );
}

const x = StyleSheet.create({
  big: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 32, lineHeight: 38, color: palette.bg },
  won: { fontFamily: fonts.semibold, fontSize: 16, lineHeight: 22, color: palette.highlight },
  tabs: { flexDirection: 'row', backgroundColor: palette.surface, borderRadius: 14, padding: 4, gap: 4 },
  tab: { flex: 1, minHeight: 44, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  tabOn: { backgroundColor: palette.card },
  away: { color: palette.accentRamp[600] },
  write: { borderRadius: 14, minHeight: 48, backgroundColor: palette.highlight, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  wrote: { backgroundColor: palette.bg, borderWidth: 1, borderColor: palette.dividerFaint },
  writeText: { fontFamily: fonts.semibold, fontSize: 16, color: palette.onHighlight },
});
