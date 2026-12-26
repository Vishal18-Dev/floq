/**
 * UI chrome strings for FLOQ Merchant.
 *
 * Every screen renders an English primary label and, when the store has a
 * secondary language configured, a local-language line beneath it — the
 * bilingual pattern from the design. Merchant-authored content (item names,
 * store name) is NOT here; those are bilingual data fields entered at
 * provisioning (see Product.nameLocal / Category.nameLocal).
 *
 * To add a language: add its code to SecondaryLanguage and fill the column.
 * A missing translation falls back to English so the UI never shows a blank.
 */

export type SecondaryLanguage = 'ta' | 'hi' | 'mr' | 'kn' | 'none';

export const SECONDARY_LANGUAGE_LABELS: Record<SecondaryLanguage, string> = {
  ta: 'தமிழ் (Tamil)',
  hi: 'हिन्दी (Hindi)',
  mr: 'मराठी (Marathi)',
  kn: 'ಕನ್ನಡ (Kannada)',
  none: 'English only',
};

type Row = { en: string; ta?: string; hi?: string; mr?: string; kn?: string };

export const STRINGS = {
  // Global / nav
  sell: { en: 'Sell', ta: 'விற்பனை', hi: 'बेचें', mr: 'विक्री', kn: 'ಮಾರಾಟ' },
  queue: { en: 'Queue', ta: 'வரிசை', hi: 'कतार', mr: 'रांग', kn: 'ಸರದಿ' },
  dues: { en: 'Dues', ta: 'நிலுவை', hi: 'उधार', mr: 'उधारी', kn: 'ಬಾಕಿ' },
  stock: { en: 'Stock', ta: 'சரக்கு', hi: 'स्टॉक', mr: 'साठा', kn: 'ಸ್ಟಾಕ್' },
  day: { en: 'Day', ta: 'நாள்', hi: 'दिन', mr: 'दिवस', kn: 'ದಿನ' },
  today: { en: 'Today', ta: 'இன்று', hi: 'आज', mr: 'आज', kn: 'ಇಂದು' },
  month: { en: 'Month', ta: 'மாதம்', hi: 'महीना', mr: 'महिना', kn: 'ತಿಂಗಳು' },
  regulars: { en: 'Regulars', ta: 'வாடிக்கை', hi: 'ग्राहक', mr: 'ग्राहक', kn: 'ಗ್ರಾಹಕರು' },
  week: { en: 'Week', ta: 'வாரம்', hi: 'हफ़्ता', mr: 'आठवडा', kn: 'ವಾರ' },
  orders: { en: 'orders', ta: 'ஆர்டர்கள்', hi: 'ऑर्डर', mr: 'ऑर्डर', kn: 'ಆರ್ಡರ್‌ಗಳು' },

  // Sell
  tapItemsToStart: { en: 'Tap items to build the order', ta: 'ஆர்டரைத் தொடங்க அயிட்டங்களைத் தட்டவும்', hi: 'ऑर्डर बनाने के लिए आइटम दबाएँ', mr: 'ऑर्डरसाठी आयटम दाबा', kn: 'ಆರ್ಡರ್ ಮಾಡಲು ಐಟಂಗಳನ್ನು ಒತ್ತಿ' },
  charge: { en: 'Charge', ta: 'கட்டணம்', hi: 'पैसे लें', mr: 'पैसे घ्या', kn: 'ಹಣ ಪಡೆಯಿರಿ' },
  clear: { en: 'Clear', ta: 'அழி', hi: 'हटाएँ', mr: 'रद्द', kn: 'ಅಳಿಸಿ' },
  soldOut: { en: 'Sold out', ta: 'விற்றுத் தீர்ந்தது', hi: 'ख़त्म', mr: 'संपले', kn: 'ಖಾಲಿಯಾಗಿದೆ' },
  amount: { en: 'Amount', ta: 'தொகை', hi: 'रकम', mr: 'रक्कम', kn: 'ಮೊತ್ತ' },
  quickCharge: { en: 'Quick charge', ta: 'விரைவு கட்டணம்', hi: 'तुरंत चार्ज', mr: 'झटपट चार्ज', kn: 'ತ್ವರಿತ ಬಿಲ್' },

  // Payment
  amountDue: { en: 'Amount due', ta: 'செலுத்த வேண்டியது', hi: 'कुल', mr: 'एकूण', kn: 'ಪಾವತಿಸಬೇಕಾದ ಮೊತ್ತ' },
  cash: { en: 'Cash', ta: 'ரொக்கம்', hi: 'नकद', mr: 'रोख', kn: 'ನಗದು' },
  upiQr: { en: 'UPI QR', ta: 'UPI கியூஆர்', hi: 'यूपीआई क्यूआर', mr: 'यूपीआय क्यूआर', kn: 'ಯುಪಿಐ ಕ್ಯೂಆರ್' },
  back: { en: 'Back', ta: 'பின்', hi: 'वापस', mr: 'मागे', kn: 'ಹಿಂದೆ' },
  cashReceived: { en: 'Cash received', ta: 'ரொக்கம் பெற்றது', hi: 'नकद मिला', mr: 'रोख मिळाले', kn: 'ನಗದು ಬಂದಿದೆ' },
  showToCustomer: { en: 'Show to customer', ta: 'வாடிக்கையாளரிடம் காட்டு', hi: 'ग्राहक को दिखाएँ', mr: 'ग्राहकाला दाखवा', kn: 'ಗ್ರಾಹಕರಿಗೆ ತೋರಿಸಿ' },
  waitingForPayment: { en: 'waiting for payment', ta: 'பணத்திற்காக காத்திருக்கிறது', hi: 'भुगतान का इंतज़ार', mr: 'पेमेंटची वाट', kn: 'ಪಾವತಿಗಾಗಿ ಕಾಯಲಾಗುತ್ತಿದೆ' },
  paymentReceived: { en: 'Payment received', ta: 'பணம் பெற்றது', hi: 'पैसा मिल गया', mr: 'पैसे मिळाले', kn: 'ಹಣ ಬಂದಿದೆ' },

  // Ticket
  paid: { en: 'Paid', ta: 'செலுத்தப்பட்டது', hi: 'भुगतान हुआ', mr: 'भरले', kn: 'ಪಾವತಿಯಾಗಿದೆ' },
  saleComplete: { en: 'Sale complete', ta: 'விற்பனை முடிந்தது', hi: 'बिक्री पूरी', mr: 'विक्री पूर्ण', kn: 'ಮಾರಾಟ ಪೂರ್ಣಗೊಂಡಿದೆ' },
  changeToReturn: { en: 'Change to return', ta: 'மீதம் கொடு', hi: 'वापस देना है', mr: 'परत द्यायचे', kn: 'ವಾಪಸ್ ಕೊಡಬೇಕಾದ ಚಿಲ್ಲರೆ' },
  token: { en: 'Token', ta: 'டோக்கன்', hi: 'टोकन', mr: 'टोकन', kn: 'ಟೋಕನ್' },
  tapToKeepSelling: { en: 'Tap anywhere to keep selling', ta: 'விற்பனையைத் தொடர எங்கும் தட்டவும்', hi: 'बेचना जारी रखने के लिए दबाएँ', mr: 'विक्री सुरू ठेवण्यासाठी दाबा', kn: 'ಮಾರಾಟ ಮುಂದುವರಿಸಲು ಎಲ್ಲಿಯಾದರೂ ಒತ್ತಿ' },

  // Queue
  liveTokens: { en: 'Live tokens', ta: 'நேரடி டோக்கன்கள்', hi: 'चालू टोकन', mr: 'चालू टोकन', kn: 'ಚಾಲ್ತಿಯಲ್ಲಿರುವ ಟೋಕನ್‌ಗಳು' },
  laneNew: { en: 'New', ta: 'புதியது', hi: 'नया', mr: 'नवीन', kn: 'ಹೊಸದು' },
  lanePreparing: { en: 'Preparing', ta: 'தயாராகிறது', hi: 'बन रहा है', mr: 'तयार होत आहे', kn: 'ತಯಾರಾಗುತ್ತಿದೆ' },
  laneReady: { en: 'Ready', ta: 'தயார்', hi: 'तैयार', mr: 'तयार', kn: 'ಸಿದ್ಧ' },
  accept: { en: 'Accept', ta: 'ஏற்று', hi: 'स्वीकारें', mr: 'स्वीकारा', kn: 'ಸ್ವೀಕರಿಸಿ' },
  startPreparing: { en: 'Start', ta: 'தொடங்கு', hi: 'शुरू करें', mr: 'सुरू करा', kn: 'ಶುರು ಮಾಡಿ' },
  markReady: { en: 'Mark ready', ta: 'தயார்', hi: 'तैयार', mr: 'तयार', kn: 'ಸಿದ್ಧವಾಗಿದೆ' },
  handOver: { en: 'Hand over', ta: 'கொடு', hi: 'दे दें', mr: 'द्या', kn: 'ಕೊಡಿ' },
  runningLate: { en: 'Running late', ta: 'தாமதமாகிறது', hi: 'देर हो रही है', mr: 'उशीर होत आहे', kn: 'ತಡವಾಗುತ್ತಿದೆ' },
  tokenReady: { en: 'Token ready', ta: 'டோக்கன் தயார்', hi: 'टोकन तैयार', mr: 'टोकन तयार', kn: 'ಟೋಕನ್ ಸಿದ್ಧ' },

  // Day
  todaysSales: { en: "TODAY'S SALES", ta: 'இன்றைய விற்பனை', hi: 'आज की बिक्री', mr: 'आजची विक्री', kn: 'ಇಂದಿನ ಮಾರಾಟ' },
  upi: { en: 'UPI', ta: 'UPI', hi: 'यूपीआई', mr: 'यूपीआय', kn: 'ಯುಪಿಐ' },
  topItems: { en: 'Top items', ta: 'அதிகம் விற்றவை', hi: 'सबसे ज़्यादा बिके', mr: 'सर्वाधिक विकले', kn: 'ಹೆಚ್ಚು ಮಾರಾಟವಾದವು' },
  closeTheDay: { en: 'Close the day', ta: 'நாளை முடி', hi: 'दिन बंद करें', mr: 'दिवस बंद करा', kn: 'ದಿನದ ಲೆಕ್ಕ ಮುಗಿಸಿ' },
  noSalesYet: { en: 'No sales yet today', ta: 'இன்று இன்னும் விற்பனை இல்லை', hi: 'आज अभी तक कोई बिक्री नहीं', mr: 'आज अजून विक्री नाही', kn: 'ಇಂದು ಇನ್ನೂ ಮಾರಾಟ ಆಗಿಲ್ಲ' },
  firstOrderHint: { en: 'Your first order will show here', ta: 'உங்கள் முதல் ஆர்டர் இங்கே தெரியும்', hi: 'आपका पहला ऑर्डर यहाँ दिखेगा', mr: 'तुमचा पहिला ऑर्डर इथे दिसेल', kn: 'ನಿಮ್ಮ ಮೊದಲ ಆರ್ಡರ್ ಇಲ್ಲಿ ಕಾಣಿಸುತ್ತದೆ' },

  // Subscription
  subscribe: { en: 'Subscribe', ta: 'சந்தா சேர்', hi: 'सब्सक्राइब करें', mr: 'सदस्यता घ्या', kn: 'ಚಂದಾದಾರರಾಗಿ' },
  monthlyPlan: { en: 'Monthly', ta: 'மாதம்', hi: 'मासिक', mr: 'मासिक', kn: 'ಮಾಸಿಕ' },
  annualPlan: { en: 'Yearly', ta: 'ஆண்டு', hi: 'सालाना', mr: 'वार्षिक', kn: 'ವಾರ್ಷಿಕ' },
  perMonth: { en: '/month', ta: '/மாதம்', hi: '/माह', mr: '/महिना', kn: '/ತಿಂಗಳು' },
  perYear: { en: '/year', ta: '/ஆண்டு', hi: '/साल', mr: '/वर्ष', kn: '/ವರ್ಷ' },
  scanToPay: { en: 'Scan & pay to floq', ta: 'FLOQ-க்கு ஸ்கேன் செய்து செலுத்து', hi: 'FLOQ को स्कैन करके भुगतान करें', mr: 'FLOQ ला स्कॅन करून पैसे द्या', kn: 'floq ಗೆ ಸ್ಕ್ಯಾನ್ ಮಾಡಿ ಪಾವತಿಸಿ' },
  iHavePaid: { en: 'I have paid', ta: 'நான் செலுத்திவிட்டேன்', hi: 'मैंने भुगतान कर दिया', mr: 'मी पैसे दिले', kn: 'ನಾನು ಪಾವತಿಸಿದ್ದೇನೆ' },
  paymentPending: { en: 'Payment received — activating soon', ta: 'பணம் பெறப்பட்டது — விரைவில் செயல்படுத்தப்படும்', hi: 'भुगतान मिला — जल्द चालू होगा', mr: 'पैसे मिळाले — लवकरच सुरू होईल', kn: 'ಹಣ ಬಂದಿದೆ — ಶೀಘ್ರದಲ್ಲೇ ಶುರುವಾಗುತ್ತದೆ' },
  trialDaysLeft: { en: 'days left in free trial', ta: 'நாட்கள் இலவச சோதனையில் மீதம்', hi: 'दिन मुफ़्त ट्रायल बाकी', mr: 'दिवस मोफत ट्रायल बाकी', kn: 'ದಿನಗಳು ಉಚಿತ ಟ್ರಯಲ್‌ನಲ್ಲಿ ಬಾಕಿ' },
  subscriptionEnded: { en: 'Subscription ended. Subscribe to keep selling', ta: 'சந்தா முடிந்தது. விற்க சந்தா சேரவும்', hi: 'सब्सक्रिप्शन ख़त्म. बेचने के लिए सब्सक्राइब करें', mr: 'सदस्यता संपली. विकण्यासाठी सदस्यता घ्या', kn: 'ಚಂದಾ ಮುಗಿದಿದೆ. ಮಾರಾಟ ಮುಂದುವರಿಸಲು ಚಂದಾದಾರರಾಗಿ' },
  subInactiveBody: { en: 'Your records are safe and you can still view them. New sales are paused.', ta: 'உங்கள் பதிவுகள் பாதுகாப்பாக உள்ளன, அவற்றைப் பார்க்கலாம். புதிய விற்பனை இப்போது நிறுத்தப்பட்டுள்ளது.', hi: 'आपका सारा रिकॉर्ड सुरक्षित है और आप उसे देख सकते हैं। नई बिक्री अभी रुकी हुई है।', mr: 'तुमच्या सर्व नोंदी सुरक्षित आहेत आणि तुम्ही त्या पाहू शकता. नवीन विक्री सध्या थांबली आहे.', kn: 'ನಿಮ್ಮ ದಾಖಲೆಗಳು ಸುರಕ್ಷಿತವಾಗಿವೆ, ಈಗಲೂ ಅವನ್ನು ನೋಡಬಹುದು. ಹೊಸ ಮಾರಾಟ ಸದ್ಯಕ್ಕೆ ನಿಂತಿದೆ.' },
  subEndedShort: { en: 'Subscription ended', ta: 'சந்தா முடிந்தது', hi: 'सब्सक्रिप्शन ख़त्म', mr: 'सदस्यता संपली', kn: 'ಚಂದಾ ಮುಗಿದಿದೆ' },
  enterUpiRef: { en: 'UPI reference / UTR (optional)', ta: 'UPI குறிப்பு / UTR (விருப்பம்)', hi: 'UPI रेफरेंस / UTR (वैकल्पिक)', mr: 'UPI संदर्भ / UTR (ऐच्छिक)', kn: 'ಯುಪಿಐ ರೆಫರೆನ್ಸ್ / UTR (ಐಚ್ಛಿಕ)' },

  // Login
  enterPin: { en: 'Enter your PIN', ta: 'உங்கள் பின்னை உள்ளிடவும்', hi: 'अपना पिन डालें', mr: 'तुमचा पिन टाका', kn: 'ನಿಮ್ಮ ಪಿನ್ ಹಾಕಿ' },
  wrongPin: { en: 'Wrong PIN — try again', ta: 'தவறான பின் — மீண்டும் முயற்சிக்கவும்', hi: 'ग़लत पिन — फिर कोशिश करें', mr: 'चुकीचा पिन — पुन्हा प्रयत्न करा', kn: 'ತಪ್ಪು ಪಿನ್ — ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ' },
  yourPhone: { en: 'Your phone number', ta: 'உங்கள் தொலைபேசி எண்', hi: 'आपका मोबाइल नंबर', mr: 'तुमचा मोबाइल नंबर', kn: 'ನಿಮ್ಮ ಮೊಬೈಲ್ ಸಂಖ್ಯೆ' },

  // Connectivity / misc
  offline: { en: 'Offline', ta: 'ஆஃப்லைன்', hi: 'ऑफ़लाइन', mr: 'ऑफलाइन', kn: 'ಆಫ್‌ಲೈನ್' },
  online: { en: 'Online', ta: 'ஆன்லைன்', hi: 'ऑनलाइन', mr: 'ऑनलाइन', kn: 'ಆನ್‌ಲೈನ್' },
  worksWithoutInternet: { en: 'Works without internet', ta: 'இணையம் இல்லாமலும் இயங்கும்', hi: 'बिना नेट भी चलेगा', mr: 'नेटशिवायही चालेल', kn: 'ಇಂಟರ್ನೆಟ್ ಇಲ್ಲದೆಯೂ ಕೆಲಸ ಮಾಡುತ್ತದೆ' },
  syncing: { en: 'Syncing…', ta: 'ஒத்திசைக்கிறது…', hi: 'सिंक हो रहा है…', mr: 'सिंक होत आहे…', kn: 'ಸಿಂಕ್ ಆಗುತ್ತಿದೆ…' },
} as const satisfies Record<string, Row>;

export type StringKey = keyof typeof STRINGS;
