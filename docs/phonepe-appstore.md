# Launching floq on PhonePe Appstore (formerly Indus Appstore)

PhonePe renamed Indus Appstore to **PhonePe Appstore** on 28 Oct 2026. The developer console moved to `developer.phonepeappstore.com` (the old `developer.indusappstore.com` links redirect there). Facts below were checked against the official developer docs on 25 Nov 2026.

## What the store needs

| Item | Requirement (official docs) | floq status |
|---|---|---|
| Developer account | Free registration with email; free for the first year, then a "nominal annual fee" | Vishal creates it |
| Verification (KYC) | Mobile number. **Individual:** personal details, PAN, date of birth (more ID or address checks may apply). **Organisation:** GSTIN, PAN, CIN or LLP details. GSTIN is not always required | Vishal, as an individual (the legal pages name an individual operator) |
| Build | APK, AAB or APKS. **AAB needs the signing keystore uploaded with every release** (PhonePe doesn't keep it) | Use an **APK** from the new `phonepe` EAS profile, so the keystore never leaves you |
| Signing | Properly signed release build; keep the key for every update | Same EAS keystore as the beta APK and Play, so beta merchants can update in place |
| Title, type, category, age group | Required | Apps → **Business**, age group **18+** |
| Icon | 512 × 512 PNG (32-bit), ≤ 1024 KB, no rounded corners or masks | `store/phonepe-appstore/icon-512.png` |
| Screenshots | 2–8, PNG or JPEG, ≤ 8 MB each, must show the **real current app** | `store/phonepe-appstore/screenshots/` (6, see below) |
| Feature graphic | 1024 × 500 PNG/JPEG, ≤ 5 MB (promotional placements) | `store/phonepe-appstore/feature-graphic-1024x500.png` |
| Short description | Up to **200** characters | Below |
| Long description | Up to 4,000 characters | Below |
| Languages | Auto-translates the listing into 12 Indian languages; you review and edit each one | Paste our Hindi text over the auto-translation; check Tamil, Marathi and Kannada with a native speaker |
| Privacy policy | Mandatory, must be reachable | `https://floqapp.in/privacy/` |
| Support | Support email and contact details | `hello@floqapp.in`. Confirm it receives mail first |
| Reviewer login | Test credentials if sign-in is needed | Text in `docs/store-review-setup.md` §1e |
| Billing | Zero commission; any third-party payment method is allowed | The in-app UPI subscription stays in this build |
| Review time | Usually 24–72 hours; blocked until KYC is done | |

## Build

```bash
cd apps/vendor
eas build -p android --profile phonepe   # signed release APK, update channel "production"
```

The `phonepe` profile is `production` with an APK instead of an AAB. It uses the `production` update channel, so it has the full in-app subscription (`IS_PLAY_BUILD` is false) and gets the same OTA updates as before:

```bash
eas update --channel production --message "..."
```

### The console's upload checklist

| Console asks | floq's APK |
|---|---|
| Target SDK 34 or higher | Expo SDK 54 targets API 36 |
| 64-bit and 32-bit | The release APK holds arm64-v8a, armeabi-v7a, x86 and x86_64 (no `abiFilters` set) |
| APK, AAB or APKS | APK from the `phonepe` profile |
| Unencrypted files | EAS output is a plain signed APK |
| Lineage and new signature | "Lineage" only matters after a signing-key rotation. floq has never rotated its EAS key, so the normal v2/v3 signature is all there is |

Before each new store upload, bump `android.versionCode` in `app.json`. The store refuses a version code it has already seen, and Android refuses to update to a lower one.

### Google Play Protect blocks this APK outside a store

The APK can read UPI payment alerts (`apps/vendor/modules/floq-payment-alerts`). Google [blocks apps with notification access](https://developers.google.com/android/play-protect/warning-dev-guidance) in some countries, [India included](https://blog.google/intl/en-in/products/launching-enhanced-fraud-protection-pilot-in-india/), when they are downloaded from a browser, a messaging app or a file manager. This most likely blocked an install on Dec 24 2026, and the same app without that module installed. So send shops to the store listing, not an APK link.

## Screenshots

`store/phonepe-appstore/screenshots/` holds six 1080 × 2160 screenshots of the current app with sample shops: counter bill, shop order, dues, stock, day and food counter. They come from the app's own code running in a browser (Dec 24 2026), so check them against your phone before you upload. If anything looks different, take your own instead: sign in with the reviewer demo shop (`docs/store-review-setup.md` §1), never a real merchant's shop.

Retake them whenever the app's look changes. The store rejects screenshots that don't show the real app.

## Listing text

**App title**
```
floq: Billing, Stock & Khata
```

**Short description** (177 of 200 characters)
```
Fast billing, stock and khata (credit book) for kirana shops, distributors, tea stalls and food counters. UPI QR and WhatsApp reminders. English, Hindi, Tamil, Marathi, Kannada.
```

**Short description, Hindi**
```
किराना दुकान, चाय की टपरी और खाने के काउंटर के लिए तेज़ बिलिंग, स्टॉक और खाता (उधार)। UPI QR, WhatsApp पर याद दिलाना।
```

**Long description:** the English and Hindi full descriptions in `docs/store-listing.md` §3, plus the pricing line from §4 at the end. PhonePe allows the price and the in-app UPI payment to be mentioned.

**App website:** `https://floqapp.in`

## Steps only Vishal can do

1. **Register** at `developer.phonepeappstore.com` → Register Free, and verify the email.
2. **Verify identity:** Manage Profile → Start Verification, with mobile number, PAN and date of birth. Do this first; review can't finish without it.
3. **Confirm `hello@floqapp.in` receives mail** (Cloudflare Email Routing), because it is the support address on the listing.
4. **Reviewer account:** add the Firebase test number and seed the demo shop (`docs/store-review-setup.md` §1a–1c), if not done already.
5. **Build:** `eas build -p android --profile phonepe` and download the APK. Install it on your own phone over the beta APK once, to check it updates in place and signs in.
6. **Screenshots:** take them as listed above.
7. **Create the listing:** List New App → Upload File Directly. Fill in the details from this page, upload the icon, screenshots, feature graphic and APK, paste the reviewer text into the testing credentials field, and review the auto-translations.
8. **Submit**, then send the listing link so the landing page buttons can point to it.

## Landing page badge

The site now says "PhonePe Appstore" instead of "Indus Appstore". PhonePe's developer docs don't publish an official "Get it on" badge yet, so the site keeps its own text button. Once the app is live, replace `href="#get"` on that button with the listing link (search for `aria-label="Get it on PhonePe Appstore"` in `apps/web/index.html` and `apps/web/hi/index.html`).
