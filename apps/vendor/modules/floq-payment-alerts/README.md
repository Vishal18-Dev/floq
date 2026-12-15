# floq-payment-alerts (local Expo module, Android only)

Reads "money received" notifications from the owner's UPI apps (PhonePe
Business, Paytm for Business, BharatPe, Google Pay, BHIM, ...) so floq can
confirm customer QR orders without a tap.

- `PaymentAlertListener` (NotificationListenerService) keeps only alerts from
  the allowed apps that mention a rupee amount, in a queue on the phone
  (`AlertStore`, SharedPreferences, 48 h / 300 items).
- JS (`src/services/paymentAlerts.ts`) parses each alert with
  `parseUpiAlert` from `@floq/utils`, sends real incoming payments to
  `POST /api/orders/upi-alert`, and removes them once the server answered.
  Offline, they wait and go when the network is back.
- The owner turns it on in Settings > QR ordering (Android's Notification
  access screen). Nothing is read until then.

Autolinked from `apps/vendor/modules` (no package.json on purpose). Needs a
native build (versionCode 10+); on older APKs and in Expo Go the module is
missing and the app falls back to "Mark paid".
