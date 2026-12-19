// Reads a GST tax invoice (text PDF, scanned PDF or photo) and extracts
// party (GSTIN, name, address), bill number, date, GST totals and item lines.
// Everything extracted is only a suggestion: the user reviews it before saving.
import { parseDate } from './bankParser.js';

const GSTIN_G = /\b[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/g;
const VALID_RATES = [0, 0.25, 3, 5, 12, 18, 28];

// ---------- text extraction ----------
async function loadPdfjs() {
  const pdfjs = await import('pdfjs-dist');
  const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  return pdfjs;
}

export function groupTextItems(items) {
  // items: [{x, y, w, s}] -> lines of text; big horizontal gaps become "  "
  const lines = [];
  for (const it of [...items].sort((a, b) => b.y - a.y || a.x - b.x)) {
    const line = lines.find((l) => Math.abs(l.y - it.y) <= 3);
    if (line) line.items.push(it); else lines.push({ y: it.y, items: [it] });
  }
  return lines.map((l) => {
    let out = '', last = null;
    for (const it of l.items.sort((a, b) => a.x - b.x)) {
      if (last) out += it.x - (last.x + last.w) > 12 ? '   ' : ' ';
      out += it.s; last = it;
    }
    return out.replace(/\s+$/, '');
  }).filter((s) => s.trim());
}

// Opens a PDF; asks for the password when the PDF is password-protected (e.g. bank statements)
async function openPdf(pdfjs, file) {
  const task = pdfjs.getDocument({ data: await file.arrayBuffer() });
  let cancelled = false;
  task.onPassword = (update, reason) => {
    const msg = reason === 2 ? 'Wrong password. Enter the PDF password again for ' + file.name
      : file.name + ' is password protected. Enter the PDF password (bank statements: usually given in the bank email):';
    const pw = window.prompt(msg);
    if (pw === null) { cancelled = true; task.destroy(); } else update(pw);
  };
  try { return await task.promise; } catch (e) {
    if (cancelled || /password/i.test(String(e && (e.name + ' ' + e.message)))) throw new Error('PDF password not entered or wrong - ' + file.name);
    throw e;
  }
}

async function pdfText(file, onStatus) {
  const pdfjs = await loadPdfjs();
  const pdf = await openPdf(pdfjs, file);
  const lines = [];
  for (let p = 1; p <= Math.min(pdf.numPages, 5); p++) {
    const page = await pdf.getPage(p);
    const tc = await page.getTextContent();
    lines.push(...groupTextItems(tc.items.filter((i) => i.str && i.str.trim())
      .map((i) => ({ x: i.transform[4], y: Math.round(i.transform[5]), w: i.width, s: i.str.trim() }))));
  }
  if (lines.join('').replace(/\s/g, '').length > 60) return { lines, method: 'text' };
  // scanned PDF: render pages and OCR them
  onStatus?.('Scanned PDF — reading with OCR (first time may take 20-40 seconds)…');
  const ocrLines = [];
  for (let p = 1; p <= Math.min(pdf.numPages, 2); p++) {
    const page = await pdf.getPage(p);
    const vp = page.getViewport({ scale: 2.2 });
    const canvas = document.createElement('canvas');
    canvas.width = vp.width; canvas.height = vp.height;
    await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
    ocrLines.push(...(await ocr(canvas)));
  }
  return { lines: ocrLines, method: 'ocr' };
}

async function ocr(source) {
  const { createWorker } = await import('tesseract.js');
  const worker = await createWorker('eng');
  try {
    const { data } = await worker.recognize(source);
    return data.text.split('\n').map((s) => s.replace(/\s+$/, '')).filter((s) => s.trim());
  } finally { await worker.terminate(); }
}

export async function extractInvoiceText(file, onStatus) {
  const name = file.name.toLowerCase();
  if (name.endsWith('.pdf') || file.type === 'application/pdf') {
    onStatus?.('Reading PDF…');
    return pdfText(file, onStatus);
  }
  if (/^image\//.test(file.type) || /\.(png|jpe?g|webp|bmp)$/.test(name)) {
    onStatus?.('Reading photo with OCR (first time may take 20-40 seconds)…');
    return { lines: await ocr(file), method: 'ocr' };
  }
  throw new Error('Upload a PDF or a photo (JPG / PNG) of the tax invoice.');
}

// ---------- parsing helpers ----------
const NUM_RE = /(?<![\w.])(?:\d{1,3}(?:,\d{2,3})+|\d+)(?:\.\d{1,2})?(?![\d%])(?!\s*%)/g;
export const toNum = (s) => Number(String(s).replace(/,/g, ''));
function numbersIn(line) {
  const out = [];
  for (const m of line.matchAll(NUM_RE)) {
    const v = toNum(m[0]);
    if (Number.isFinite(v)) out.push(v);
  }
  return out;
}
const r2 = (v) => Math.round(v * 100) / 100;
const nearestRate = (v) => VALID_RATES.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a), 18);

function amountsFor(lines, kw, { not } = {}) {
  const c = [];
  for (const l of lines) {
    if (!kw.test(l) || (not && not.test(l))) continue;
    // ignore the part before the keyword (e.g. item columns), take numbers after it
    const idx = l.search(kw);
    const nums = numbersIn(l.slice(idx)).filter((n) => !(n < 30 && Number.isInteger(n) && /%/.test(l)));
    if (nums.length) c.push(nums[nums.length - 1]);
  }
  return c;
}

const COMPANY_WORDS = /(pvt|private|ltd|limited|llp|enterprise|enterprises|traders|trading|industries|industry|corporation|company|\bco\.|agenc|services|solutions|engineer|works|associates|sons|brothers|technolog|mart|store|stores|systems|equipment|compressor|pneumatic|machiner|hardware|electric|motors|automation|& co)/i;
const NOT_NAME = /(tax\s*invoice|invoice|original|duplicate|triplicate|recipient|gstin|gst\s*no|phone|ph\.|mob|tel|email|e-mail|@|www\.|http|cin\b|pan\b|state\s*code|page\b|bill\s*to|ship\s*to|buyer|consignee|details|date|address|place of supply|irn|ack|e-way)/i;

function cleanName(s) {
  return s.replace(/^(m\/s\.?|messrs\.?|name\s*:|bill(ed)?\s*to\s*:?|buyer\s*:?|supplier\s*:?|seller\s*:?|sold\s*by\s*:?|consignee\s*:?|customer\s*:?|party\s*:?)\s*/i, '')
    .split(/\s{3,}/)[0].replace(/[,:;.\-]+$/, '').trim();
}

// numeric dates: 12/08/2026 (Indian D/M/Y) or 10/19/2026 (US M/D/Y, used by some old software)
const DATE_TOK = /\b(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})\b/g;
export function detectDateFormat(text) {
  let dmy = 0, mdy = 0;
  for (const m of text.matchAll(DATE_TOK)) {
    const a = Number(m[1]), b = Number(m[2]);
    if (a > 12 && b <= 12) dmy++;
    if (b > 12 && a <= 12) mdy++;
  }
  if (mdy > dmy) return 'mdy';
  if (dmy > mdy) return 'dmy';
  // Old Adhyashakti app invoices always print dates as M/D/YYYY (e.g. 4/12/2026 = 12 April)
  if (/Des\.?\s*Date\s+Through/i.test(text) && /Packaging\s*&\s*Forwarding/i.test(text)) return 'mdy';
  return null;
}
function makeDateParser(fmt) {
  return (s) => {
    const m = String(s || '').match(/^\s*(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})/);
    if (!m) return parseDate(s);
    let a = Number(m[1]), b = Number(m[2]);
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    let d = a, mo = b;
    if (fmt === 'mdy' || (a <= 12 && b > 12)) { d = b; mo = a; }
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  };
}

// ---------- main parser ----------
export function parseInvoice(rawLines, { ourGstin = '', ourName = '', type = 'purchase', dateFormat = 'auto' } = {}) {
  const lines = rawLines.map((l) => l.replace(/\u00a0/g, ' ')).filter((l) => l.trim());
  const text = lines.join('\n');
  const notes = [];
  const detected = detectDateFormat(text);
  const usedFormat = dateFormat === 'auto' ? (detected || 'dmy') : dateFormat;
  const pd = makeDateParser(usedFormat);
  const our = ourGstin.toUpperCase();
  const ourWord = (ourName || '').split(/\s+/)[0]?.toUpperCase() || '###';

  // GSTINs
  const all = [...new Set((text.toUpperCase().match(GSTIN_G) || []))];
  const others = all.filter((g) => g !== our);
  const gstin = others[0] || '';
  if (!gstin) notes.push('No party GSTIN found — check party details (unregistered party?).');

  // party name & address
  let name = '', address = '';
  const gIdx = gstin ? lines.findIndex((l) => l.toUpperCase().includes(gstin)) : -1;
  const isOurs = (l) => l.toUpperCase().includes(ourWord) || (our && l.toUpperCase().includes(our));
  const candidate = (l) => l && !NOT_NAME.test(l) && /[A-Za-z]{3}/.test(l) && !isOurs(l) && numbersIn(l).join('').length < 6;
  if (gIdx >= 0) {
    for (let i = gIdx - 1; i >= Math.max(0, gIdx - 7); i--) {
      const l = cleanName(lines[i]);
      if (candidate(l) && COMPANY_WORDS.test(l)) { name = l; break; }
    }
    if (!name) {
      for (let i = gIdx - 1; i >= Math.max(0, gIdx - 5); i--) {
        const l = cleanName(lines[i]);
        if (candidate(l) && l.length <= 60 && /^[A-Z0-9 &.,'()\/-]+$/i.test(l) && !/\d{6}/.test(l)) { name = l; }
      }
    }
  }
  if (!name) {
    if (type === 'sale') {
      const bi = lines.findIndex((l) => /(bill(ed)?\s*to|buyer|consignee|customer|party\s*name|m\/s)/i.test(l));
      if (bi >= 0) {
        const same = cleanName(lines[bi].replace(/.*?(bill(ed)?\s*to|buyer|consignee|customer|party\s*name)\s*[:\-]?/i, ''));
        name = candidate(same) && same.length > 2 ? same : cleanName(lines[bi + 1] || '');
      }
    } else {
      for (const l0 of lines.slice(0, 10)) {
        const l = cleanName(l0);
        if (candidate(l)) { name = l; break; }
      }
    }
  }
  if (name) {
    const ni = lines.findIndex((l) => l.includes(name));
    const end = gIdx > ni ? gIdx : ni + 4;
    address = lines.slice(ni + 1, Math.min(end, ni + 5)).map((l) => l.split(/\s{3,}/)[0])
      .filter((l) => !/(gstin|phone|ph\.|mob|email|@|state\s*code|pan\b|invoice|date|consignee|buyer|bill\s*to|ship\s*to|order|challan|e-?way)/i.test(l) && /[A-Za-z]/.test(l) && !isOurs(l))
      .slice(0, 3).join(', ');
  }
  const pin = (address.match(/\b\d{6}\b/) || [])[0] || '';
  if (!name) notes.push('Party name not found — please type it.');

  // bill number
  let billNo = '';
  for (const l of lines) {
    const m = l.match(/(?:invoice|inv|bill|voucher)\s*(?:no|number|#)\.?\s*[:\-.]?\s*([A-Za-z0-9][A-Za-z0-9\/\-_.]{0,30})/i);
    if (m && !/^(date|dated|dt)$/i.test(m[1])) { billNo = m[1].replace(/[.\-]+$/, ''); break; }
  }
  if (!billNo) notes.push('Bill number not found — please type it.');

  // bill date
  let billDate = '';
  for (const l of lines) {
    if (/due/i.test(l)) continue;
    const m = l.match(/(?:invoice\s*date|bill\s*date|dated|date|dt\.?)\s*[:\-]?\s*([0-9]{1,2}[\/\-. ](?:[0-9]{1,2}|[A-Za-z]{3,9})[\/\-., ]\s?[0-9]{2,4})/i);
    if (m && !/order|challan|po\b/i.test(l.slice(0, l.search(/date|dt/i)))) { billDate = pd(m[1].replace(/,/g, ' ').replace(/\s+/g, '-')); if (billDate) break; }
  }
  if (!billDate) {
    const m = text.match(/\b([0-9]{1,2}[\/\-.][0-9]{1,2}[\/\-.][0-9]{2,4})\b/);
    if (m) billDate = pd(m[1]);
  }
  if (!billDate) notes.push('Bill date not found — please select it.');

  // order / challan / e-way details (sales invoices)
  const grab = (re) => { for (const l of lines) { const m = l.match(re); if (m && m[1] && /\d/.test(m[1]) && !/^(order|date|dated|null|na|n\/a|-+|nil)$/i.test(m[1])) return m[1].replace(/[.,]+$/, ''); } return ''; };
  const orderNo = grab(/(?:order|p\.?\s*o\.?|purchase\s*order)\s*(?:no|number|#)\.?\s*[:\-]?\s*([A-Za-z0-9][A-Za-z0-9\/\-_.]{0,30})/i);
  const orderDateRaw = grab(/(?:order|p\.?\s*o\.?)\s*date\s*[:\-]?\s*(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4})/i);
  const challanNo = grab(/challan\s*(?:no|number)\.?\s*[:\-]?\s*([A-Za-z0-9][A-Za-z0-9\/\-_.]{0,30})/i);
  const eway = grab(/e-?\s*way\s*bill\s*(?:no|number)?\.?\s*[:\-]?\s*(\d{10,14})/i);
  const lrNo = grab(/l\.?\s*r\.?\s*(?:no|number)\.?\s*[:\-]?\s*([A-Za-z0-9][A-Za-z0-9\/\-]{1,20})/i);

  // totals
  const max = (a) => (a.length ? Math.max(...a) : 0);
  let cgst = max(amountsFor(lines, /\bcgst\b|central\s*(gst|tax)/i, { not: /%\s*$/ }));
  let sgst = max(amountsFor(lines, /\b(sgst|utgst)\b|state\s*(gst|tax)/i, { not: /%\s*$/ }));
  let igst = max(amountsFor(lines, /\bigst\b|integrated\s*(gst|tax)/i, { not: /%\s*$/ }));
  let total = max(amountsFor(lines, /grand\s*total|invoice\s*(total|value|amount)|total\s*(amount|invoice|value)?\s*(payable|after\s*tax)?|net\s*(amount|payable|total)|amount\s*payable|bill\s*amount/i,
    { not: /total\s*tax|tax\s*total|taxable|qty|quantity/i }));
  let taxable = max(amountsFor(lines, /taxable\s*(value|amount|amt)?|sub\s*-?\s*total|total\s*before\s*tax|assessable/i));
  const roundOffs = amountsFor(lines, /round(ed)?\s*(off|-off)/i);
  let roundOff = roundOffs.length ? roundOffs[roundOffs.length - 1] : 0;
  if (roundOff && /round(ed)?\s*(off|-off)[^0-9]*-\s*\d/i.test(text)) roundOff = -roundOff;
  // keep only taxes that are smaller than taxable / total (avoid grabbing a GSTIN-row number)
  const cap = taxable || total;
  if (cap) { if (cgst > cap) cgst = 0; if (sgst > cap) sgst = 0; if (igst > cap) igst = 0; }
  if (!sgst && cgst) sgst = cgst;
  const tax = r2(cgst + sgst + igst);
  if (!taxable && total && tax) taxable = r2(total - tax - roundOff);
  if (!total && taxable) total = r2(taxable + tax + roundOff);
  if (taxable && total && !tax && total - taxable > 0.5) notes.push('GST amounts not found separately — calculated from total.');
  if (total && taxable && Math.abs(total - (taxable + tax)) > 10 && tax) {
    // a common mistake: "total" picked from a quantity row; prefer taxable+tax
    if (total < taxable) total = r2(taxable + tax);
  }
  const effTax = tax || (taxable && total ? r2(total - taxable - roundOff) : 0);
  const pcts = [...text.matchAll(/(\d{1,2}(?:\.\d+)?)\s*%/g)].map((m) => Number(m[1])).filter((v) => VALID_RATES.includes(v) || VALID_RATES.includes(v * 2));
  let rate = taxable ? nearestRate((effTax / taxable) * 100) : (pcts.length ? nearestRate(pcts[0]) : 18);
  const isIgst = igst > 0 || (gstin && our && gstin.slice(0, 2) !== our.slice(0, 2));

  // item lines (best effort). Works with or without an HSN column, units between
  // numbers ("2.00 Nos"), serial numbers, and descriptions on the line above the figures.
  const items = [];
  const SKIP = /(gstin|phone|mobile|pin\s*code|e-?mail|sub\s*total|grand\s*total|total|taxable\s*value|cgst|sgst|igst|round|invoice\s*(no|date)|bank|ifsc|a\/c|account|declaration|amount\s*in\s*words|rupees|state\s*code|place of supply|due date|terms)/i;
  const HEADER = /(description|particulars|item\s*name|hsn|qty|quantity|rate|amount)/i;
  const headIdx = lines.findIndex((l) => (l.match(HEADER) ? l.match(new RegExp(HEADER.source, 'gi')).length : 0) >= 3);
  const startAt = headIdx >= 0 ? headIdx + 1 : 0;
  let pendingDesc = '';
  for (let li = startAt; li < lines.length; li++) {
    const l = lines[li];
    if (SKIP.test(l)) { if (items.length && /total|taxable/i.test(l)) break; pendingDesc = ''; continue; }
    const tokens = [...l.matchAll(/(?<![\w.\/-])(?:\d{1,3}(?:,\d{2,3})+|\d+)(?:\.\d{1,3})?(?![\w\/-])/g)].map((m) => ({ s: m[0], v: toNum(m[0]), i: m.index }));
    const letters = l.replace(/\d|[.,%\/\-()]/g, '').trim();
    if (tokens.length < 2) { if (letters.length >= 3 && li > startAt - 1) pendingDesc = (pendingDesc ? pendingDesc + ' ' : '') + l.trim(); continue; }
    // HSN: a 4/6/8 digit whole number (not a money value with decimals)
    // ignore a leading serial number: only numbers after the description text count
    const letterIdx = l.search(/[A-Za-z]/);
    const after = letterIdx >= 0 ? tokens.filter((t) => t.i > letterIdx) : tokens;
    const hsnTok = after.find((t) => /^\d{4}$|^\d{6}$|^\d{8}$/.test(t.s));
    const nums = after.filter((t) => t !== hsnTok);
    let found = null;
    for (let qi = 0; qi < nums.length - 1 && !found; qi++) {
      for (let ri = qi + 1; ri < nums.length - 1 && !found; ri++) {
        const q = nums[qi].v, r = nums[ri].v, amt = r2(q * r);
        if (amt <= 0 || q > 100000) continue;
        for (let ai = ri + 1; ai < nums.length; ai++) {
          const a = nums[ai].v;
          // allow a discount column between rate and amount
          if (Math.abs(a - amt) <= Math.max(1, amt * 0.002) || (a < amt && a > amt * 0.5 && ai > ri + 1 && nums[ri + 1].v <= 100 && Math.abs(a - amt * (1 - nums[ri + 1].v / 100)) <= 1)) {
            found = { qi, q, r, a, disc: a < amt - 1 ? nums[ri + 1].v : 0 }; break;
          }
        }
      }
    }
    if (!found) { if (letters.length >= 3 && !/\d{2,}/.test(letters)) pendingDesc = l.trim(); continue; }
    const firstNumAt = Math.min(...[hsnTok, nums[found.qi]].filter(Boolean).map((t) => t.i));
    let desc = l.slice(0, firstNumAt).replace(/\s{2,}/g, ' ').trim();
    // drop a leading serial number (1, 2, 3 ...) but keep names like '20 LTR OIL'
    { const mm = desc.match(/^(\d{1,3})[.)]?\s+(.*[A-Za-z].*)$/); if (mm && Number(mm[1]) === items.length + 1) desc = mm[2]; }
    // serial number only, or empty: use text from the line(s) above
    if (!/[A-Za-z]{2}/.test(desc)) desc = pendingDesc;
    else if (pendingDesc) desc = pendingDesc + ' ' + desc;   // description continued from the line above
    desc = desc.replace(/\s*(nos|pcs)\.?\s*$/i, '').trim();
    if (!desc) continue;
    const lr = (l.match(/(\d{1,2}(?:\.\d+)?)\s*%/) || [])[1];
    const unit = (l.match(/\b(nos|no|pcs|pc|set|sets|kg|kgs|ltr|litre|mtr|meter|box|pair|hrs|job|each|unit)\b\.?/i) || [])[1];
    items.push({ description: desc.slice(0, 120), hsn: hsnTok ? hsnTok.s : '', qty: found.q, rate: found.r, amount: found.a,
      discount_pct: found.disc, unit: unit ? unit.toUpperCase().replace(/^NO$/, 'NOS').replace(/^PC$/, 'PCS') : '',
      gst_rate: lr ? nearestRate(Number(lr) * (Number(lr) <= 14 && !isIgst && !VALID_RATES.includes(Number(lr)) ? 2 : 1)) : rate });
    pendingDesc = '';
  }
  // single-item bill: if figures were not on one line but the description was found, still name the item
  if (!items.length && headIdx >= 0) {
    const descLine = lines.slice(headIdx + 1, headIdx + 6).find((l) => /[A-Za-z]{3}/.test(l) && !SKIP.test(l));
    if (descLine) items.push({ description: descLine.split(/\s{3,}/).find((x) => /[A-Za-z]{3}/.test(x))?.replace(/^\s*\d{1,3}[.)]?\s+/, '').trim().slice(0, 120) || '',
      hsn: (descLine.match(/\b(\d{4}|\d{6}|\d{8})\b/) || [])[1] || '', qty: 1, rate: taxable, amount: taxable, gst_rate: rate, nameOnly: true });
  }
  const itemsTaxable = r2(items.reduce((a, i) => a + i.amount, 0));
  const itemsOk = items.length > 0 && taxable && (items[0].nameOnly || Math.abs(itemsTaxable - taxable) <= Math.max(2, taxable * 0.01));
  if (items.length && !itemsOk) notes.push('Item rows could not be matched exactly; one summary line is used. Edit lines if needed.');

  return {
    party: { gstin, name, address, pincode: pin, state_code: gstin ? gstin.slice(0, 2) : '', pan: gstin ? gstin.slice(2, 12) : '' },
    bill: { no: billNo, date: billDate, orderNo, orderDate: orderDateRaw ? pd(orderDateRaw) : '', challanNo, eway, lrNo, dateFormat: usedFormat, dateFormatDetected: detected },
    totals: { taxable: r2(taxable), cgst: r2(cgst), sgst: r2(sgst), igst: r2(igst), roundOff: r2(roundOff), total: r2(total) },
    rate, isIgst, items: itemsOk ? items : [], allGstins: all, notes,
  };
}
