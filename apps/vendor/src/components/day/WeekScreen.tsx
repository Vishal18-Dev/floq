import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, ScrollView, TouchableOpacity, StyleSheet, ActivityIndicator, Modal, SafeAreaView, Platform, StatusBar } from 'react-native';
import { DailySalesSummary, ItemChange, WeekDay, WeekFinding, WeekSummary } from '@floq/types';
import { shiftDate } from '@floq/utils';
import { palette, fonts, borders } from '../../theme';
import { api } from '../../services/api';
import { INR } from '../../services/retail';
import { EmptyState } from '../common/ui';
import { CashChip } from './CloseDayFlow';
import { dayWord } from './dayText';
import { SHORT_DAYS, amountWord, compareWord, countWord, findingText, hourColumns, hourWord, hoursWord, rangeWord } from './weekText';

const BAR = 96;

/** The owner's week: one number, what floq noticed, and what is selling more or less. Tap a day to open it. */
export function WeekScreen({ food }: { food: boolean }) {
  const [week, setWeek] = useState<WeekSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [day, setDay] = useState<WeekDay | null>(null);
  const [hours, setHours] = useState(false);
  const asked = useRef<string | undefined>(undefined);
  const latest = useRef(0);

  const load = useCallback(async (date?: string) => {
    const mine = ++latest.current;
    asked.current = date;
    setLoading(true);
    setError(null);
    try {
      const w = await api.getWeek(date);
      // Two quick taps on the arrows: only the last one counts.
      if (mine === latest.current) setWeek(w);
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
        <EmptyState title="Could not load the week" subtitle={error} />
        <TouchableOpacity style={s.retry} onPress={() => load(asked.current)} accessibilityRole="button"><Text style={s.retryText}>Try again</Text></TouchableOpacity>
      </View>
    );
  }
  if (!week) return <View style={s.center}><ActivityIndicator color={palette.ink} /></View>;

  const cmp = compareWord(week);
  const max = Math.max(1, ...week.days.map((d) => d.revenue));
  const top = week.days.findIndex((d) => d.revenue === max);
  const quiet = week.findings.find((f): f is Extract<WeekFinding, { kind: 'QUIET_HOURS' }> => f.kind === 'QUIET_HOURS');

  return (
    <ScrollView contentContainerStyle={s.body}>
      <View style={[{ gap: 12 }, loading && { opacity: 0.5 }]}>
        <View>
          <View style={s.between}>
            <Text style={s.label}>{week.current ? 'This week' : 'Week'} · {rangeWord(week.start, week.end)}</Text>
            <View style={s.arrows}>
              <Arrow label="Week before" text="‹" off={!week.hasEarlier || loading} onPress={() => load(shiftDate(week.start, -7))} />
              <Arrow label="Next week" text="›" off={week.current || loading} onPress={() => load(shiftDate(week.start, 7))} />
            </View>
          </View>
          <Text style={s.total}>{INR(week.revenue)}</Text>
          <Text style={s.muted}>{countWord(week.orders, food)}</Text>
          {cmp ? <Text style={[s.chip, s.chipLeft, cmp.up ? s.up : s.down]}>{cmp.text}</Text> : null}
        </View>

        <View style={s.card}>
          <View style={s.bars}>
            {week.days.map((d, i) => (
              <TouchableOpacity
                key={d.businessDate}
                style={s.barCol}
                disabled={d.future}
                onPress={() => setDay(d)}
                accessibilityRole="button"
                accessibilityLabel={d.future ? `${dayWord(d.businessDate)}, still to come` : `${dayWord(d.businessDate)}, ${INR(d.revenue)}`}
              >
                {i === top && d.revenue > 0 ? <Text style={s.barTop}>{INR(d.revenue)}</Text> : null}
                <View style={[s.bar, d.revenue > 0 ? { height: Math.max(4, (d.revenue / max) * BAR) } : s.barNone]} />
                <Text style={[s.barDay, d.future && { color: palette.neutral[500] }]}>{SHORT_DAYS[i]}</Text>
              </TouchableOpacity>
            ))}
          </View>
          <Text style={s.hint}>Tap a day to open it</Text>
        </View>

        {week.findings.length ? (
          <View style={s.dark}>
            <Text style={s.darkTitle}>floq noticed</Text>
            {week.findings.map((f, i) => (
              <View key={f.kind} style={[s.finding, i > 0 && s.findingRule]}>
                <Text style={s.findingText}>{findingText(f, week.current)}</Text>
                {week.hours && (f.kind === 'QUIET_HOURS' || f.kind === 'BUSY_HOURS') ? (
                  <TouchableOpacity style={s.see} onPress={() => setHours(true)} accessibilityRole="button"><Text style={s.seeText}>See hours ›</Text></TouchableOpacity>
                ) : null}
              </View>
            ))}
          </View>
        ) : null}

        {week.up.length ? <Changes title="Selling more" items={week.up} /> : null}
        {week.down.length ? <Changes title="Selling less" items={week.down} /> : null}

        {week.returning ? (
          <View style={s.card}>
            <Text style={s.cardTitle}>Coming back</Text>
            {week.returning.ready ? (
              <>
                <Text style={s.name}><Text style={s.strong}>{week.returning.returned} of {week.returning.customers}</Text> QR customers had ordered before.</Text>
                {week.returning.missingRegulars ? (
                  <Text style={[s.name, s.change, s.rule]}>About {week.returning.missingRegulars} {week.returning.missingRegulars === 1 ? 'regular has' : 'regulars have'} not ordered by QR for 3 weeks.</Text>
                ) : null}
                <Text style={s.hint}>Counts phones that order by QR, so the real number may be a little higher.</Text>
              </>
            ) : (
              <Text style={s.muted}>floq has started counting QR customers who return. You will see it here from {dayWord(week.returning.readyOn)}.</Text>
            )}
          </View>
        ) : null}

        {week.previous === null && week.current ? (
          <View style={s.card}>
            <Text style={s.cardTitle}>More after two weeks</Text>
            <Text style={s.muted}>Once you have two weeks of sales, floq compares them and shows your busy hours and what sells more or less.</Text>
          </View>
        ) : null}
        {week.hours && !week.findings.some((f) => f.kind === 'QUIET_HOURS' || f.kind === 'BUSY_HOURS') ? (
          <TouchableOpacity style={[s.card, s.between]} onPress={() => setHours(true)} accessibilityRole="button">
            <Text style={s.link}>Your busy hours</Text><Text style={s.link}>›</Text>
          </TouchableOpacity>
        ) : null}
      </View>

      {day ? <DaySheet day={day} food={food} onClose={() => setDay(null)} /> : null}
      {hours && week.hours ? <HoursSheet grid={week.hours} quiet={quiet} food={food} onClose={() => setHours(false)} /> : null}
    </ScrollView>
  );
}

function Arrow({ label, text, off, onPress }: { label: string; text: string; off: boolean; onPress: () => void }) {
  return (
    <TouchableOpacity style={[s.arrow, off && { opacity: 0.35 }]} disabled={off} onPress={onPress} accessibilityRole="button" accessibilityLabel={label}>
      <Text style={s.arrowText}>{text}</Text>
    </TouchableOpacity>
  );
}

function Changes({ title, items }: { title: string; items: ItemChange[] }) {
  return (
    <View style={s.card}>
      <Text style={s.cardTitle}>{title}</Text>
      {items.map((c, i) => {
        const more = c.now > c.before;
        return (
          <View key={c.name + i} style={[s.between, s.change, i > 0 && s.rule]}>
            <Text style={s.name} numberOfLines={2}>{c.name}</Text>
            <View style={s.changeNums}>
              <Text style={s.strong}>{amountWord(c.now, c.unit)}</Text>
              <Text style={[s.chip, more ? s.up : s.down]}>{more ? '+' : '−'}{amountWord(Math.abs(c.now - c.before), c.unit)}</Text>
            </View>
          </View>
        );
      })}
    </View>
  );
}

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={s.sheet}>
        <View style={s.head}>
          <Text style={s.headTitle}>{title}</Text>
          <TouchableOpacity style={s.done} onPress={onClose} accessibilityRole="button"><Text style={s.doneText}>Done</Text></TouchableOpacity>
        </View>
        <ScrollView contentContainerStyle={s.body}>{children}</ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

/** One past day: what Past days used to show, plus what sold. */
function DaySheet({ day, food, onClose }: { day: WeekDay; food: boolean; onClose: () => void }) {
  const [sum, setSum] = useState<DailySalesSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api.getDailyAnalytics(day.businessDate)
      .then((r) => { if (live) setSum(r); })
      .catch((e: any) => { if (live) setError(e?.message || 'Check your internet and try again.'); });
    return () => { live = false; };
  }, [day.businessDate]);

  return (
    <Sheet title={dayWord(day.businessDate)} onClose={onClose}>
      <View>
        <Text style={s.total}>{INR(day.revenue)}</Text>
        <Text style={s.muted}>{countWord(day.orders, food)}</Text>
      </View>
      {day.countedCash !== undefined && day.expectedCash !== undefined ? (
        <View style={[s.card, s.between]}><Text style={s.name}>Cash count</Text><CashChip diff={day.countedCash - day.expectedCash} /></View>
      ) : null}
      {error ? <Text style={s.muted}>{error}</Text> : !sum ? <ActivityIndicator color={palette.ink} /> : (
        <>
          <View style={s.card}>
            <Row label="Cash" value={INR(sum.cashRevenue)} />
            <Row label="UPI" value={INR(sum.upiRevenue)} rule />
            {sum.creditRevenue ? <Row label="On credit" value={INR(sum.creditRevenue)} rule /> : null}
            {sum.duesCollected ? <Row label="Dues collected" value={INR(sum.duesCollected)} rule /> : null}
          </View>
          {sum.topProducts.length ? (
            <View style={s.card}>
              <Text style={s.cardTitle}>Best sellers</Text>
              {sum.topProducts.map((p, i) => <Row key={p.productId + p.name} label={p.name} value={INR(p.revenue)} rule={i > 0} />)}
            </View>
          ) : null}
        </>
      )}
    </Sheet>
  );
}

function Row({ label, value, rule }: { label: string; value: string; rule?: boolean }) {
  return <View style={[s.between, s.change, rule && s.rule]}><Text style={s.name} numberOfLines={2}>{label}</Text><Text style={s.strong}>{value}</Text></View>;
}

const HEAT = ['#FFF1D2', '#FFDC98', palette.highlight, '#C67A00', '#7A4700'];

function HoursSheet({ grid, quiet, food, onClose }: { grid: number[][]; quiet?: Extract<WeekFinding, { kind: 'QUIET_HOURS' }>; food: boolean; onClose: () => void }) {
  const cols = hourColumns(grid);
  const max = Math.max(1, ...cols.flatMap((c) => c.values));
  const shade = (v: number) => HEAT[Math.min(HEAT.length - 1, Math.floor((v / max) * HEAT.length))];
  const word = food ? 'orders' : 'bills';
  // A label under every column runs together on a long day.
  const every = cols.length > 6 ? 2 : 1;
  return (
    <Sheet title="Your hours" onClose={onClose}>
      {quiet ? (
        <View style={s.card}>
          <Text style={s.cardTitle}>{hoursWord(quiet.from, quiet.to)} is quiet on weekdays</Text>
          <Text style={s.name}>About {Math.round(quiet.perHour)} {word} an hour. Your other hours average {Math.round(quiet.otherPerHour)}.</Text>
        </View>
      ) : null}
      <View style={s.card}>
        <Text style={s.cardTitle}>{food ? 'Orders' : 'Bills'} an hour, last 4 weeks</Text>
        <View style={{ gap: 2 }}>
          {SHORT_DAYS.map((d, i) => (
            <View key={d} style={s.heatRow}>
              <Text style={s.heatDay}>{d}</Text>
              {cols.map((c) => (
                <View key={c.hour} style={[s.heatCell, { backgroundColor: shade(c.values[i]) }]} accessible accessibilityLabel={`${d} from ${hourWord(c.hour)}, about ${Math.round(c.values[i])} an hour`} />
              ))}
            </View>
          ))}
          <View style={s.heatRow}>
            <Text style={s.heatDay} />
            {cols.map((c, i) => <View key={c.hour} style={s.heatLabelBox}>{i % every === 0 ? <Text style={s.heatLabel} numberOfLines={1}>{hourWord(c.hour).replace(' ', '')}</Text> : null}</View>)}
          </View>
        </View>
        <View style={s.key}>
          <Text style={s.hint}>Fewer</Text>
          {HEAT.map((c) => <View key={c} style={[s.keyCell, { backgroundColor: c }]} />)}
          <Text style={s.hint}>More</Text>
        </View>
      </View>
      {quiet ? (
        <View style={s.card}>
          <Text style={s.cardTitle}>What you could try</Text>
          <Text style={[s.name, s.change]}>{food ? `A small combo only from ${hoursWord(quiet.from, quiet.to)}, like a drink with a snack.` : `Send dues reminders and check your stock from ${hoursWord(quiet.from, quiet.to)}.`}</Text>
          <Text style={[s.name, s.change, s.rule]}>{food ? 'Do the prep for the next rush in this gap.' : 'Take deliveries in this gap, away from the rush.'}</Text>
        </View>
      ) : null}
    </Sheet>
  );
}

const s = StyleSheet.create({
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
  bar: { width: 24, borderTopLeftRadius: 4, borderTopRightRadius: 4, backgroundColor: palette.highlight },
  barNone: { height: 2, backgroundColor: palette.neutral[300] },
  barDay: { fontFamily: fonts.body, fontSize: 14, color: palette.neutral[700] },
  dark: { borderRadius: 14, backgroundColor: palette.ink, padding: 16, gap: 4 },
  darkTitle: { fontFamily: fonts.semibold, fontSize: 18, color: palette.highlight },
  finding: { paddingVertical: 8 },
  findingRule: { borderTopWidth: 1, borderTopColor: 'rgba(255,246,227,0.16)' },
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
