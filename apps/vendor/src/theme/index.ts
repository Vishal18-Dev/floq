/**
 * floq design tokens: the lime palette of the v3 designs (Onboarding v3 /
 * Retail v3), the same one floqapp.in, the QR ordering page, shared bills and
 * the admin dashboard use. It replaced the marigold/milk palette on Dec 24 2026.
 *
 * Character: Paper ground (#F4F5F1), Charcoal text (#101317), Lime as the
 * signature highlight / primary action (#C9F158, charcoal text on it),
 * Charcoal for structure / secondary action (Paper text on it), Blue for links
 * and charts (#2B4BEB), Paid green (#1E7A46) and Late red (#B42318) for states,
 * which always carry a word.
 *
 * Lime is only ever a fill, or text on charcoal. On white or paper it is too
 * faint for text, thin borders or bars: use ink, link or chart there.
 */

export const palette = {
  bg: '#F4F5F1', // paper
  surface: '#E4E7E1', // grey: segment / track / inset surface
  ink: '#101317', // charcoal
  accent: '#101317', // charcoal: structure / secondary action (takes paper text)
  accent2: '#1E7A46', // paid green: positive / success
  highlight: '#C9F158', // lime: signature highlight / primary CTA (takes charcoal text)
  onHighlight: '#101317',

  // divider = charcoal at alpha
  divider: 'rgba(16,19,23,0.22)',
  dividerFaint: 'rgba(16,19,23,0.08)',

  // Cool "slate" neutral scale
  neutral: {
    100: '#F9FAF7',
    200: '#ECEEE8',
    300: '#CDD2D9',
    400: '#A9AFB8',
    500: '#7A818B',
    600: '#5B626C', // slate
    700: '#3D434B',
    800: '#22262C',
    900: '#101317',
  },

  // Alert/danger ramp (late red #B42318). Errors, "running late", delete and
  // warnings stay red regardless of branding.
  accentRamp: {
    100: '#FDECEA',
    200: '#F8D2CD',
    300: '#F0ADA4',
    400: '#E07A6E',
    500: '#CF4436',
    600: '#B42318', // error
    700: '#8E1C13',
    800: '#6A160F',
    900: '#45130E',
  },

  white: '#ffffff',
  onAccent: '#F4F5F1', // paper text on charcoal

  // Retail surfaces: white cards on the paper ground, and the paid-green pair
  // for positive states (stock received, paid, UPI confirmed).
  card: '#FFFFFF',
  success: '#1E7A46',
  successBg: '#E7F4EC',
  link: '#2B4BEB', // blue: links / text affordances on light grounds
  chart: '#2B4BEB', // bars and graphs: lime is too faint on white
  onDarkMuted: '#C4C9D1', // secondary text on charcoal
} as const;

/**
 * Back-compat semantic aliases. Existing screens import { colors } — keep the
 * same keys so nothing breaks, but repoint them at the Modernist palette.
 */
export const colors = {
  primary: palette.accent,
  primaryDark: palette.accentRamp[700],
  primaryLight: palette.accentRamp[100],
  primaryMuted: palette.accentRamp[100],

  background: palette.bg,
  surface: palette.surface,
  surfaceSubtle: palette.neutral[100],
  border: palette.divider,
  borderDark: palette.neutral[700],

  textPrimary: palette.ink,
  textSecondary: palette.neutral[700],
  textMuted: palette.neutral[600],
  textWhite: palette.white,

  accent: palette.accent,
  onAccent: palette.onAccent,

  // Payment channels: keep cash/UPI legible but within the single-accent system.
  upi: palette.accent,
  upiBg: palette.accentRamp[100],
  upiDark: palette.accentRamp[700],
  cash: palette.ink,
  cashBg: palette.neutral[200],

  // Order lifecycle. The design signals state with ink vs accent + fill, not a
  // rainbow: outlined = waiting, accent = live/ready, red text = late.
  status: {
    new: palette.ink,
    newBg: palette.bg,
    newBorder: palette.divider,
    preparing: palette.ink,
    preparingBg: palette.surface,
    preparingBorder: palette.divider,
    ready: palette.onHighlight, // v1.0: Ready = charcoal text on a lime fill
    readyBg: palette.highlight,
    readyBorder: palette.highlight,
    completed: palette.neutral[600],
    completedBg: palette.neutral[100],
    completedBorder: palette.divider,
    delayed: palette.accentRamp[700],
    delayedBg: palette.accentRamp[100],
    delayedBorder: palette.accent,
  },
} as const;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
} as const;

// floq v1.0: chips/segments 8, cards/buttons/fields 14, sheet tops 22.
export const radius = {
  sm: 4,
  md: 8,
  lg: 14,
  xl: 22,
  full: 9999,
} as const;

export const borders = {
  hair: 1,
  rule: 2, // the signature 2px ink divider
  ruleColor: palette.divider,
  hairColor: palette.dividerFaint,
} as const;

// Anek Latin is loaded via expo-font (see theme/fonts.ts). Falls back to the
// platform sans if the face hasn't loaded yet.
export const fonts = {
  heading: 'AnekLatin_700Bold', // v1.0 headings are Anek Bold 700
  body: 'AnekLatin_400Regular',
  semibold: 'AnekLatin_600SemiBold',
} as const;

export const typography = {
  display: { fontFamily: fonts.heading, fontSize: 52, fontWeight: '800' as const, letterSpacing: -1.5, color: palette.ink },
  header: { fontFamily: fonts.heading, fontSize: 26, fontWeight: '800' as const, letterSpacing: -0.4, color: palette.ink },
  subHeader: { fontFamily: fonts.heading, fontSize: 20, fontWeight: '800' as const, color: palette.ink },
  title: { fontFamily: fonts.heading, fontSize: 16, fontWeight: '800' as const, color: palette.ink },
  amount: { fontFamily: fonts.heading, fontSize: 32, fontWeight: '800' as const, letterSpacing: -0.6, color: palette.ink },
  body: { fontFamily: fonts.body, fontSize: 14, fontWeight: '400' as const, color: palette.neutral[700] },
  bodyStrong: { fontFamily: fonts.semibold, fontSize: 14, fontWeight: '600' as const, color: palette.ink },
  // The all-caps tracked kicker used above section headers everywhere in the design.
  kicker: { fontFamily: fonts.heading, fontSize: 11, fontWeight: '800' as const, letterSpacing: 1.5, color: palette.neutral[700] },
  caption: { fontFamily: fonts.body, fontSize: 12, fontWeight: '400' as const, color: palette.neutral[600] },
} as const;

// floq v1.0: cards are flat (separated by space, not shadow). Only floating
// bars, sheets and dialogs lift (sm / md / lg).
export const shadow = {
  card: { shadowColor: '#101317', shadowOffset: { width: 0, height: 0 }, shadowOpacity: 0, shadowRadius: 0, elevation: 0 },
  cta: { shadowColor: '#101317', shadowOffset: { width: 0, height: 0 }, shadowOpacity: 0, shadowRadius: 0, elevation: 0 },
  sm: { shadowColor: palette.ink, shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.06, shadowRadius: 2, elevation: 1 },
  md: { shadowColor: palette.ink, shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.08, shadowRadius: 4, elevation: 2 },
  lg: { shadowColor: palette.ink, shadowOffset: { width: 0, height: 6 }, shadowOpacity: 0.12, shadowRadius: 12, elevation: 4 },
} as const;
