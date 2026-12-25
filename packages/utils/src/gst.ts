/**
 * GST arithmetic shared by the server (which issues the invoice) and the app
 * (which shows the same total before the sale is saved). Everything is worked
 * out in whole paise, line by line, so the lines always add up to the invoice.
 */

/** Rates in force for goods since 22 Sep 2025. */
export const GST_RATES = [0, 0.25, 3, 5, 18, 40] as const;

/** Above this, a sale to an unregistered buyer must name the buyer (rule 46). */
export const GST_NAME_BUYER_FROM = 50000;
/** Above this, a sale to an unregistered buyer in another state is reported invoice by invoice. */
export const GST_B2CL_OVER = 100000;

/** First two digits of a GSTIN. */
export const GST_STATES: Record<string, string> = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand',
  '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim',
  '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya',
  '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh',
  '24': 'Gujarat', '26': 'Dadra and Nagar Haveli and Daman and Diu', '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa',
  '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry', '35': 'Andaman and Nicobar Islands',
  '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh',
};
/** Union territories without their own legislature charge UTGST in place of SGST. */
export const isUtgst = (state: string): boolean => ['04', '26', '31', '35', '38'].includes(state);

const GSTIN_SHAPE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** Shape, state code and check digit: the last character catches a mistyped one. */
export function gstinValid(gstin: string): boolean {
  if (!GSTIN_SHAPE.test(gstin) || !GST_STATES[gstin.slice(0, 2)]) return false;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const n = CHARS.indexOf(gstin[i]) * (i % 2 ? 2 : 1);
    sum += Math.floor(n / 36) + (n % 36);
  }
  return CHARS[(36 - (sum % 36)) % 36] === gstin[14];
}

/** HSN codes on invoices have 4, 6 or 8 digits. */
export const hsnValid = (hsn: string): boolean => /^(\d{4}|\d{6}|\d{8})$/.test(hsn);

export interface GstLineIn {
  /** Line amount in rupees, before any bill discount. */
  amount: number;
  rate: number;
}
export interface GstLineOut {
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
}
export interface GstTotals extends GstLineOut {
  roundOff: number;
  total: number;
}
export interface GstBreakup extends GstTotals {
  lines: GstLineOut[];
}

/**
 * Split lines into taxable value and tax.
 * extra = false: amounts already include GST, so the total is what was charged.
 * extra = true: GST is added on top and the total is rounded to the rupee.
 */
export function gstBreakup(items: GstLineIn[], o: { extra: boolean; interState: boolean; discount?: number }): GstBreakup {
  const gross = items.map((i) => Math.round(i.amount * 100));
  const sum = gross.reduce((a, b) => a + b, 0);
  const off = Math.min(sum, Math.round((o.discount || 0) * 100));
  let given = 0;
  let before = 0;
  const paise = items.map((item, i) => {
    // Share the discount by amount; running totals keep the shares adding up.
    before += gross[i];
    const upto = sum ? Math.round((off * before) / sum) : 0;
    const net = gross[i] - (upto - given);
    given = upto;
    if (o.interState) {
      const igst = Math.round(o.extra ? (net * item.rate) / 100 : (net * item.rate) / (100 + item.rate));
      return { taxable: o.extra ? net : net - igst, cgst: 0, sgst: 0, igst };
    }
    // The two halves are always equal.
    const half = Math.round(o.extra ? (net * item.rate) / 200 : (net * item.rate) / (2 * (100 + item.rate)));
    return { taxable: o.extra ? net : net - 2 * half, cgst: half, sgst: half, igst: 0 };
  });
  const add = (k: 'taxable' | 'cgst' | 'sgst' | 'igst') => paise.reduce((a, l) => a + l[k], 0);
  const [taxable, cgst, sgst, igst] = [add('taxable'), add('cgst'), add('sgst'), add('igst')];
  const exact = taxable + cgst + sgst + igst;
  const total = o.extra ? Math.round(exact / 100) * 100 : exact;
  const rs = (n: number) => n / 100;
  return {
    lines: paise.map((l) => ({ taxable: rs(l.taxable), cgst: rs(l.cgst), sgst: rs(l.sgst), igst: rs(l.igst) })),
    taxable: rs(taxable),
    cgst: rs(cgst),
    sgst: rs(sgst),
    igst: rs(igst),
    roundOff: rs(total - exact),
    total: rs(total),
  };
}

/** Calendar date in India, YYYY-MM-DD. An invoice carries this, not the 4 am business day. */
export const indiaDate = (d: Date = new Date()): string => new Date(d.getTime() + 330 * 60 * 1000).toISOString().slice(0, 10);

/** Financial year of a YYYY-MM-DD date as "26-27" (April to March). */
export function financialYear(date: string): string {
  const y = Number(date.slice(0, 4)) - (Number(date.slice(5, 7)) < 4 ? 1 : 0);
  return `${String(y % 100).padStart(2, '0')}-${String((y + 1) % 100).padStart(2, '0')}`;
}

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
function words(n: number): string {
  if (n < 20) return ONES[n];
  if (n < 100) return `${TENS[Math.floor(n / 10)]} ${ONES[n % 10]}`.trim();
  for (const [size, name] of [[10000000, 'Crore'], [100000, 'Lakh'], [1000, 'Thousand'], [100, 'Hundred']] as const) {
    if (n >= size) return `${words(Math.floor(n / size))} ${name} ${words(n % size)}`.trim();
  }
  return '';
}
/** 1234.5 -> "Rupees One Thousand Two Hundred Thirty Four and Fifty Paise only" */
export function rupeesInWords(amount: number): string {
  const p = Math.round(amount * 100);
  const rupees = Math.floor(p / 100);
  const paise = p % 100;
  return `Rupees ${rupees ? words(rupees) : 'Zero'}${paise ? ` and ${words(paise)} Paise` : ''} only`;
}
