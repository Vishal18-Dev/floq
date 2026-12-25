import React, { useState, useEffect } from 'react';
import { View, Text, ScrollView, TouchableOpacity, TextInput, StyleSheet, Linking, Alert } from 'react-native';
import { formatINR } from '@floq/utils';
import { palette, fonts, borders, spacing } from '../../theme';
import { api, BuyableTier, PlanOffer, SubscriptionStatus } from '../../services/api';
import { useT } from '../../i18n';
import { Kicker, PrimaryBar } from '../common/ui';
import { UpiQr, buildUpiUri } from '../sell/UpiQr';

type Plan = 'monthly' | 'annual';

/** Play build only: the shop's subscription has lapsed. No price, QR, link or
 *  "how to renew" text — Play's anti-steering rule. Other tabs stay usable. */
export function SubscriptionInactive() {
  const { t } = useT();
  return (
    <View style={styles.pendingWrap}>
      <Text style={styles.pendingTitle}>{t('subEndedShort')}</Text>
      <Text style={styles.pendingSub}>{t('subInactiveBody')}</Text>
    </View>
  );
}

export function SubscribeScreen({
  subscription,
  pick,
  pending,
  onPendingChange,
  onSubmitted,
  onClose,
}: {
  subscription: SubscriptionStatus;
  /** The plan to start on, when a locked feature opened this screen. */
  pick?: PlanOffer['tier'];
  /** A payment was sent from this phone and is waiting to be confirmed. Kept by
   *  the app, so closing and reopening this screen doesn't ask to pay again. */
  pending: boolean;
  onPendingChange: (pending: boolean) => void;
  onSubmitted: () => void;
  onClose?: () => void;
}) {
  const { t, bi } = useT();
  const [plan, setPlan] = useState<Plan>('monthly');
  // A server older than this app sends no plans: show its one price.
  const plans: PlanOffer[] = subscription.plans || [{ tier: 'early', name: 'floq', promise: 'Everything in the app', prices: subscription.prices, features: [] }];
  const buyable = plans.filter((p) => p.prices);
  const [picked, setPicked] = useState<PlanOffer['tier'] | null>(pick || null);
  const chosen = buyable.find((p) => p.tier === (picked || subscription.tier)) || buyable[0];
  const [ref, setRef] = useState('');
  const [busy, setBusy] = useState(false);

  const [checked, setChecked] = useState<string | null>(null);

  const amount = chosen.prices![plan];
  // Changing plan mid-way: the server keeps the value of the days left (carryOver).
  const mine = subscription.status === 'active' ? buyable.find((p) => p.tier === subscription.tier && p.tier !== 'early') : undefined;
  const kept = mine && mine.tier !== chosen.tier && chosen.tier !== 'early'
    ? Math.floor((subscription.daysLeft * mine.prices!.monthly) / chosen.prices!.monthly) : null;
  const note = `floq ${chosen.tier === 'early' ? '' : `${chosen.name} `}${plan}`;

  const headline =
    subscription.status === 'expired'
      ? t('subscriptionEnded')
      : subscription.status === 'active'
      ? 'Your subscription is active'
      : `${subscription.daysLeft} ${t('trialDaysLeft')}`;

  // Open the amount in the user's own UPI app (GPay/PhonePe/Paytm chooser) —
  // you can't scan a QR on the same phone that's showing it.
  const openUpiApp = async () => {
    if (!subscription.collectionUpiId) return;
    const uri = buildUpiUri({ upiId: subscription.collectionUpiId, name: subscription.collectionUpiName || "floq", amount, note });
    try {
      await Linking.openURL(uri);
    } catch {
      Alert.alert('No UPI app found', 'Install GPay, PhonePe or Paytm — or scan the QR from another phone.');
    }
  };

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await api.submitSubscriptionPayment(plan, ref.trim() || undefined, subscription.plans ? (chosen.tier as BuyableTier) : undefined);
      onPendingChange(true);
      onSubmitted();
    } catch (e: any) {
      Alert.alert('Could not submit', e?.message || 'Try again.');
    } finally {
      setBusy(false);
    }
  };

  // While awaiting manual activation, quietly poll so the screen flips to
  // "active" on its own — no restart, no manual refresh.
  useEffect(() => {
    if (!pending || subscription.status === 'active') return;
    const id = setInterval(() => onSubmitted(), 15000);
    return () => clearInterval(id);
  }, [pending, subscription.status, onSubmitted]);

  if (pending) {
    const activated = subscription.status === 'active';
    return (
      <View style={styles.pendingWrap}>
        <Text style={styles.pendingTick}>✓</Text>
        <Text style={styles.pendingTitle}>{activated ? "You're all set" : t('paymentPending')}</Text>
        <Text style={styles.pendingSub}>
          {activated
            ? 'Your subscription is now active. Thank you!'
            : subscription.canSell
              ? "We'll confirm your payment and activate your account, usually within a few hours. Keep using floq in the meantime. This updates on its own, no need to restart."
              : "We'll confirm your payment and activate your account, usually within a few hours. New sales start again as soon as it is confirmed. This updates on its own, no need to restart."}
        </Text>
        {checked && !activated ? <Text style={styles.pendingSub}>Checked at {checked}. Not confirmed yet.</Text> : null}
        <TouchableOpacity
          style={[styles.refreshBtn, activated && styles.refreshBtnActive]}
          onPress={() => {
            if (activated) onPendingChange(false);
            if (onClose) onClose();
            else if (!activated) {
              onSubmitted();
              setChecked(new Date().toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', second: '2-digit' }));
            }
          }}
        >
          <Text style={[styles.refreshText, activated && styles.refreshTextActive]}>
            {activated ? 'CONTINUE' : onClose ? 'DONE' : 'CHECK AGAIN'}
          </Text>
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={{ paddingBottom: 40 }}>
      <View style={styles.head}>
        {onClose ? <TouchableOpacity onPress={onClose}><Text style={styles.back}>← Back</Text></TouchableOpacity> : null}
        <Kicker>floq {bi('subscribe').primary}</Kicker>
        <Text style={styles.headline}>{headline}</Text>
      </View>

      <View style={styles.choose}>
        {subscription.plans ? (
          <Text style={styles.forWho}>{subscription.business === 'RETAIL' ? 'Plans for shops and distributors' : 'Plans for food businesses'}</Text>
        ) : null}
        <View style={styles.seg}>
          {(['monthly', 'annual'] as Plan[]).map((p) => (
            <TouchableOpacity key={p} style={[styles.segBtn, plan === p && styles.segOn]} onPress={() => setPlan(p)} accessibilityRole="button" accessibilityState={{ selected: plan === p }}>
              <Text style={[styles.segText, plan === p && styles.segTextOn]}>{p === 'annual' ? bi('annualPlan').primary : bi('monthlyPlan').primary}</Text>
            </TouchableOpacity>
          ))}
        </View>

        {plans.map((p) => {
          const on = p.tier === chosen.tier;
          const saved = p.prices ? p.prices.monthly * 12 - p.prices.annual : 0;
          return (
            <TouchableOpacity
              key={p.tier}
              style={[styles.plan, on && styles.planOn]}
              onPress={() => setPicked(p.tier)}
              disabled={!p.prices}
              activeOpacity={0.85}
              accessibilityRole="radio"
              accessibilityState={{ checked: on, disabled: !p.prices }}
            >
              <View style={styles.planTop}>
                <Text style={[styles.planName, on && styles.onDark]}>{p.name}</Text>
                {!p.prices ? <Text style={styles.soon}>Coming soon</Text> : on ? <Text style={styles.picked}>Picked</Text> : null}
              </View>
              <Text style={[styles.planPromise, on && styles.onDarkMuted]}>{p.promise}</Text>
              {p.prices ? (
                <View style={styles.priceRow}>
                  <Text style={[styles.planPrice, on && styles.onDark]}>{formatINR(p.prices[plan])}</Text>
                  <Text style={[styles.planUnit, on && styles.onDarkMuted]}>
                    {plan === 'annual' ? t('perYear') : t('perMonth')}{plan === 'annual' && saved > 0 ? ` · save ${formatINR(saved)}` : ''}
                  </Text>
                </View>
              ) : null}
              {p.features.map((f) => (
                <View key={f} style={styles.feature}>
                  <Text style={[styles.tick, on && styles.tickOn]}>✓</Text>
                  <Text style={[styles.featureText, on && styles.onDark]}>{f}</Text>
                </View>
              ))}
            </TouchableOpacity>
          );
        })}
      </View>

      {kept !== null ? (
        <Text style={styles.kept}>
          Your {subscription.daysLeft} {subscription.daysLeft === 1 ? 'day' : 'days'} left on {mine!.name} count as {kept} {kept === 1 ? 'day' : 'days'} of {chosen.name}. We add them to your new plan.
        </Text>
      ) : null}

      {/* Pay via a UPI app on this phone */}
      <TouchableOpacity style={styles.payBtn} onPress={openUpiApp} activeOpacity={0.85} disabled={!subscription.collectionUpiId}>
        <Text style={styles.payBtnText}>PAY {formatINR(amount)} VIA UPI APP</Text>
        <Text style={styles.payBtnSub}>GPay · PhonePe · Paytm · any UPI app</Text>
      </TouchableOpacity>

      {/* Or scan from another phone */}
      <View style={styles.qrBlock}>
        <Text style={styles.scanLabel}>OR SCAN FROM ANOTHER PHONE</Text>
        <View style={{ marginVertical: spacing.md }}>
          <UpiQr upiId={subscription.collectionUpiId} name={subscription.collectionUpiName} amount={amount} note={note} />
        </View>
        <Text style={styles.payee}>{subscription.collectionUpiId || '—'}</Text>
      </View>

      {/* Reference + confirm */}
      <View style={styles.refBlock}>
        <TextInput
          style={styles.input}
          value={ref}
          onChangeText={setRef}
          placeholder={t('enterUpiRef')}
          placeholderTextColor={palette.neutral[500]}
          autoCapitalize="characters"
        />
      </View>
      <View style={{ paddingHorizontal: 16 }}>
        <PrimaryBar label={busy ? '…' : bi('iHavePaid').primary} sub={bi('iHavePaid').secondary || undefined} disabled={busy} onPress={submit} />
      </View>
      <Text style={styles.note}>
        Pay the exact amount, then tap “{bi('iHavePaid').primary}”. We verify manually and activate your account, usually within a few hours.
      </Text>
      <Text style={styles.note}>
        No auto-renewal: floq never charges you on its own. When your plan or free trial ends, new sales pause until you pay again. Nothing to cancel.
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: palette.bg },
  head: { padding: 16, borderBottomWidth: borders.rule, borderBottomColor: palette.divider },
  back: { fontFamily: fonts.semibold, fontSize: 14, color: palette.neutral[700], marginBottom: 10 },
  headline: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 24, letterSpacing: -0.6, color: palette.ink, marginTop: 6 },
  choose: { padding: 16, gap: 12 },
  forWho: { fontFamily: fonts.semibold, fontSize: 18, color: palette.ink },
  seg: { borderRadius: 8, flexDirection: 'row', padding: 4, gap: 4, backgroundColor: palette.surface },
  segBtn: { borderRadius: 8, flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  segOn: { backgroundColor: palette.card },
  segText: { fontFamily: fonts.body, fontSize: 16, color: palette.ink },
  segTextOn: { fontFamily: fonts.heading, fontWeight: '800' },
  plan: { borderRadius: 14, backgroundColor: palette.card, padding: 16, gap: 6 },
  planOn: { backgroundColor: palette.ink },
  planTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  planName: { flexShrink: 1, fontFamily: fonts.heading, fontWeight: '800', fontSize: 20, color: palette.ink },
  planPromise: { fontFamily: fonts.body, fontSize: 15, color: palette.neutral[600] },
  priceRow: { flexDirection: 'row', alignItems: 'baseline', gap: 6, marginBottom: 4 },
  planPrice: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 34, letterSpacing: -1, color: palette.ink },
  planUnit: { fontFamily: fonts.body, fontSize: 15, color: palette.neutral[600] },
  picked: { borderRadius: 8, overflow: 'hidden', paddingHorizontal: 10, paddingVertical: 3, backgroundColor: palette.highlight, color: palette.onHighlight, fontFamily: fonts.semibold, fontSize: 13 },
  soon: { borderRadius: 8, overflow: 'hidden', paddingHorizontal: 10, paddingVertical: 3, backgroundColor: palette.surface, color: palette.ink, fontFamily: fonts.semibold, fontSize: 13 },
  feature: { flexDirection: 'row', gap: 8 },
  tick: { fontFamily: fonts.semibold, fontSize: 15, lineHeight: 21, color: palette.success },
  tickOn: { color: palette.highlight },
  featureText: { flex: 1, fontFamily: fonts.body, fontSize: 15, lineHeight: 21, color: palette.ink },
  onDark: { color: palette.bg },
  onDarkMuted: { color: palette.onDarkMuted },
  kept: { fontFamily: fonts.semibold, fontSize: 15, lineHeight: 21, color: palette.ink, paddingHorizontal: 16 },
  payBtn: { margin: 16, backgroundColor: palette.accent, paddingVertical: 18, alignItems: 'center' },
  payBtnText: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 18, letterSpacing: 0.3, color: palette.onAccent },
  payBtnSub: { fontFamily: fonts.body, fontSize: 12, color: palette.onAccent, opacity: 0.85, marginTop: 3 },
  qrBlock: { alignItems: 'center', paddingVertical: 14 },
  scanLabel: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 12, letterSpacing: 1, color: palette.neutral[700] },
  payee: { fontFamily: fonts.semibold, fontSize: 14, color: palette.ink, marginTop: 4 },
  amountLine: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 28, letterSpacing: -0.8, color: palette.accent, marginTop: 2 },
  refBlock: { paddingHorizontal: 16, paddingBottom: 12 },
  input: { borderRadius: 14, borderWidth: borders.rule, borderColor: palette.divider, paddingHorizontal: 12, paddingVertical: 12, fontFamily: fonts.semibold, fontSize: 15, color: palette.ink, backgroundColor: palette.surface },
  note: { fontFamily: fonts.body, fontSize: 12, color: palette.neutral[600], paddingHorizontal: 16, paddingTop: 12, lineHeight: 18 },
  // pending
  pendingWrap: { flex: 1, backgroundColor: palette.bg, alignItems: 'center', justifyContent: 'center', padding: 30 },
  pendingTick: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 64, color: palette.accent },
  pendingTitle: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 22, color: palette.ink, textAlign: 'center', marginTop: 10 },
  pendingSub: { fontFamily: fonts.body, fontSize: 14, color: palette.neutral[700], textAlign: 'center', marginTop: 10, lineHeight: 20 },
  refreshBtn: { marginTop: 24, borderWidth: borders.rule, borderColor: palette.divider, paddingHorizontal: 28, paddingVertical: 14 },
  refreshText: { fontFamily: fonts.heading, fontWeight: '800', fontSize: 13, letterSpacing: 1, color: palette.ink },
  refreshBtnActive: { backgroundColor: palette.accent, borderColor: palette.accent },
  refreshTextActive: { color: palette.onAccent },
});
