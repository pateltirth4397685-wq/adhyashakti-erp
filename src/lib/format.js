// Formatting & shared constants
const inrFmt = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qtyFmt = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 });

export const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
export const r2 = (v) => Math.round((num(v) + Number.EPSILON) * 100) / 100;
export const inr = (v) => inrFmt.format(num(v));
export const rupee = (v) => '₹ ' + inrFmt.format(num(v));
export const qty = (v) => qtyFmt.format(num(v));
export const drcr = (v) => (num(v) === 0 ? '0.00' : `${inr(Math.abs(num(v)))} ${num(v) > 0 ? 'Dr' : 'Cr'}`);

export const todayISO = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
export const fmtDate = (d) => {
  if (!d) return '';
  const s = String(d).slice(0, 10);
  const [y, m, dd] = s.split('-');
  return dd && m && y ? `${dd}-${m}-${y}` : s;
};
export const fmtDateTime = (d) =>
  d ? new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) : '';
export const addDays = (iso, days) => {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + Number(days || 0));
  return d.toISOString().slice(0, 10);
};
export const daysBetween = (a, b) => Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 86400000);

export function fyRange(iso = todayISO()) {
  const [y, m] = iso.split('-').map(Number);
  const start = m >= 4 ? y : y - 1;
  return { from: `${start}-04-01`, to: `${start + 1}-03-31`, label: `FY ${start}-${String(start + 1).slice(2)}` };
}
export function monthRange(iso = todayISO()) {
  const [y, m] = iso.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${y}-${String(m).padStart(2, '0')}-01`, to: `${y}-${String(m).padStart(2, '0')}-${last}` };
}

// Indian numbering amount in words
const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve',
  'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
function two(n) { return n < 20 ? ONES[n] : TENS[Math.floor(n / 10)] + (n % 10 ? ' ' + ONES[n % 10] : ''); }
function three(n) {
  const h = Math.floor(n / 100), r = n % 100;
  return (h ? ONES[h] + ' Hundred' + (r ? ' ' : '') : '') + (r ? two(r) : '');
}
export function amountInWords(amount) {
  const a = Math.abs(r2(amount));
  let rupees = Math.floor(a);
  const paise = Math.round((a - rupees) * 100);
  if (rupees === 0 && paise === 0) return 'Rupees Zero Only';
  const parts = [];
  const crore = Math.floor(rupees / 10000000); rupees %= 10000000;
  const lakh = Math.floor(rupees / 100000); rupees %= 100000;
  const thousand = Math.floor(rupees / 1000); rupees %= 1000;
  if (crore) parts.push(three(crore) + ' Crore');
  if (lakh) parts.push(two(lakh) + ' Lakh');
  if (thousand) parts.push(two(thousand) + ' Thousand');
  if (rupees) parts.push(three(rupees));
  let s = 'Rupees ' + (parts.join(' ') || 'Zero');
  if (paise) s += ' and ' + two(paise) + ' Paise';
  return s + ' Only';
}

export const DOC_TYPES = {
  sale: { label: 'Sales Invoice', plural: 'Sales Invoices', partyType: 'customer', pdfTitle: 'TAX INVOICE', priceField: 'sale_rate', accounting: true, docCategory: 'sales_invoice' },
  sale_return: { label: 'Credit Note', plural: 'Sales Returns / Credit Notes', partyType: 'customer', pdfTitle: 'CREDIT NOTE', priceField: 'sale_rate', accounting: true, against: 'sale', docCategory: 'sales_invoice' },
  purchase: { label: 'Purchase Bill', plural: 'Purchase Bills', partyType: 'supplier', pdfTitle: 'PURCHASE BILL', priceField: 'purchase_rate', accounting: true, docCategory: 'purchase_bill' },
  purchase_return: { label: 'Debit Note', plural: 'Purchase Returns / Debit Notes', partyType: 'supplier', pdfTitle: 'DEBIT NOTE', priceField: 'purchase_rate', accounting: true, against: 'purchase', docCategory: 'purchase_bill' },
  quotation: { label: 'Quotation', plural: 'Quotations', partyType: 'customer', pdfTitle: 'QUOTATION', priceField: 'sale_rate', accounting: false, docCategory: 'quotation' },
  delivery_challan: { label: 'Delivery Challan', plural: 'Delivery Challans', partyType: 'customer', pdfTitle: 'DELIVERY CHALLAN', priceField: 'sale_rate', accounting: false, docCategory: 'delivery_challan' },
};

export const PAY_MODES = [
  ['cash', 'Cash'], ['upi', 'UPI'], ['neft', 'NEFT'], ['rtgs', 'RTGS'], ['imps', 'IMPS'],
  ['cheque', 'Cheque'], ['card', 'Card'], ['bank', 'Bank (other)'], ['other', 'Other'],
];
export const GST_RATES = [0, 0.25, 3, 5, 12, 18, 28];
export const UNITS = ['NOS', 'PCS', 'SET', 'KG', 'LTR', 'MTR', 'BOX', 'PAIR', 'HRS', 'JOB'];

export const STATES = [
  ['01', 'Jammu & Kashmir'], ['02', 'Himachal Pradesh'], ['03', 'Punjab'], ['04', 'Chandigarh'], ['05', 'Uttarakhand'],
  ['06', 'Haryana'], ['07', 'Delhi'], ['08', 'Rajasthan'], ['09', 'Uttar Pradesh'], ['10', 'Bihar'], ['11', 'Sikkim'],
  ['12', 'Arunachal Pradesh'], ['13', 'Nagaland'], ['14', 'Manipur'], ['15', 'Mizoram'], ['16', 'Tripura'],
  ['17', 'Meghalaya'], ['18', 'Assam'], ['19', 'West Bengal'], ['20', 'Jharkhand'], ['21', 'Odisha'],
  ['22', 'Chhattisgarh'], ['23', 'Madhya Pradesh'], ['24', 'Gujarat'], ['26', 'Dadra & Nagar Haveli and Daman & Diu'],
  ['27', 'Maharashtra'], ['29', 'Karnataka'], ['30', 'Goa'], ['31', 'Lakshadweep'], ['32', 'Kerala'],
  ['33', 'Tamil Nadu'], ['34', 'Puducherry'], ['35', 'Andaman & Nicobar'], ['36', 'Telangana'], ['37', 'Andhra Pradesh'],
  ['38', 'Ladakh'], ['97', 'Other Territory'],
];
export const stateName = (code) => (STATES.find((s) => s[0] === code) || [null, code || ''])[1];

export const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

// Mirror of the database line calculation (DB recomputes on save)
export function calcLine(l, isIgst) {
  const amount = r2(num(l.qty) * num(l.rate));
  const discount = r2((amount * num(l.discount_pct)) / 100);
  const taxable = r2(amount - discount);
  const tax = r2((taxable * num(l.gst_rate)) / 100);
  const cgst = isIgst ? 0 : r2(tax / 2);
  const sgst = isIgst ? 0 : r2(tax - cgst);
  const igst = isIgst ? tax : 0;
  return { amount, discount, taxable, tax, cgst, sgst, igst, total: r2(taxable + tax) };
}

export const STATUS_LABEL = {
  open: 'Unpaid', partial: 'Partly Paid', paid: 'Paid', cancelled: 'Cancelled', converted: 'Converted',
  delivered: 'Delivered', sent: 'Sent', accepted: 'Accepted', rejected: 'Rejected', active: 'Active',
  payable: 'Payable', matched: 'Matched', unmatched: 'Unmatched', ignored: 'Ignored', completed: 'Completed', billed: 'Billed',
};

export const SOURCE_LABEL = {
  sale: 'Sales', sale_return: 'Credit Note', purchase: 'Purchase', purchase_return: 'Debit Note',
  payment_in: 'Receipt', payment_out: 'Payment', expense: 'Expense', expense_settle: 'Expense Payment',
  transfer: 'Contra', journal: 'Journal', opening: 'Opening', opening_stock: 'Opening Stock',
};

// link to the screen that owns a journal source
export function sourceLink(type, id) {
  if (!id) return null;
  if (DOC_TYPES[type]) return `/docs/${type}/${id}`;
  if (type === 'payment_in') return `/payments/in/${id}`;
  if (type === 'payment_out') return `/payments/out/${id}`;
  if (type === 'expense' || type === 'expense_settle') return `/expenses?open=${id}`;
  if (type === 'transfer') return `/transfers`;
  if (type === 'journal') return `/journals`;
  return null;
}
