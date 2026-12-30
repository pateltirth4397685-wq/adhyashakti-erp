// Reads bank statements (CSV / Excel / text PDF) into a grid of rows,
// guesses the column mapping and converts mapped rows into transactions.
import Papa from 'papaparse';
import * as XLSX from 'xlsx';

export async function readStatementFile(file) {
  const name = file.name.toLowerCase();
  if (name.endsWith('.csv') || name.endsWith('.txt')) {
    const text = await file.text();
    const res = Papa.parse(text, { skipEmptyLines: true });
    return res.data.map((r) => r.map((c) => String(c ?? '').trim()));
  }
  if (name.endsWith('.xls') || name.endsWith('.xlsx')) {
    const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
    return rows.map((r) => r.map((c) => (c instanceof Date ? c.toISOString().slice(0, 10) : String(c ?? '').trim())))
      .filter((r) => r.some((c) => c !== ''));
  }
  if (name.endsWith('.pdf')) return readPdf(file);
  throw new Error('Unsupported file type. Upload PDF, Excel (.xls/.xlsx) or CSV.');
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

// PDF statements: put every word under the header column it sits below (empty Debit / Credit cells
// would otherwise shift amounts into the wrong column), on every page.
export function alignPdfPages(pages) {
  const toLines = (items) => {
    const lines = [];
    for (const it of [...items].sort((a, b) => b.y - a.y || a.x - b.x)) {
      const line = lines.find((l) => Math.abs(l.y - it.y) <= 3);
      if (line) line.items.push(it); else lines.push({ y: it.y, items: [it] });
    }
    lines.forEach((l) => l.items.sort((a, b) => a.x - b.x));
    return lines;
  };
  const cellsOf = (l) => {
    const cells = []; let last = null;
    for (const it of l.items) {
      if (last && it.x - (last.x + last.w) < 4) { const c = cells[cells.length - 1]; c.s += ' ' + it.s; c.x2 = it.x + it.w; }
      else cells.push({ s: it.s, x1: it.x, x2: it.x + it.w });
      last = it;
    }
    return cells;
  };
  const isHead = (t) => /date/i.test(t) && /(debit|withdrawal|dr\b)/i.test(t) && /(credit|deposit|cr\b)/i.test(t);
  const pageLines = pages.map(toLines);
  let head = null;
  for (const lines of pageLines) { for (const l of lines) { const c = cellsOf(l); if (isHead(c.map((x) => x.s).join(' | '))) { head = c; break; } } if (head) break; }
  if (!head) return pageLines.flatMap((lines) => lines.map((l) => cellsOf(l).map((c) => c.s)));
  const isNum = (s) => /^[-(]?[\d,]+\.\d{1,2}\)?\s*(cr|dr)?$/i.test(s.trim());
  // each column owns the space up to half-way to its neighbour headings
  const spans = head.map((h, i) => [i === 0 ? -1e9 : (head[i - 1].x2 + h.x1) / 2, i === head.length - 1 ? 1e9 : (h.x2 + head[i + 1].x1) / 2]);
  const pick = (cell) => {
    let best = 0; let bd = Infinity;
    if (isNum(cell.s)) { // amounts are right-aligned: match them by right edge
      head.forEach((h, i) => { const d = Math.abs(cell.x2 - h.x2); if (d < bd) { bd = d; best = i; } });
      return best;
    }
    // text: the column it overlaps most (headings may be centred over the column)
    let bo = -1;
    spans.forEach(([l, r], i) => {
      const o = Math.min(cell.x2, r) - Math.max(cell.x1, l);
      const d = Math.abs((cell.x1 + cell.x2) / 2 - (head[i].x1 + head[i].x2) / 2);
      if (o > bo + 0.5 || (Math.abs(o - bo) <= 0.5 && d < bd)) { bo = o; bd = d; best = i; }
    });
    return best;
  };
  const headText = head.map((h) => h.s).join('|').toLowerCase();
  const rows = [head.map((h) => h.s)];
  for (const lines of pageLines) {
    for (const l of lines) {
      const cells = cellsOf(l);
      if (cells.map((c) => c.s).join('|').toLowerCase() === headText) continue; // header repeated on next pages
      const row = head.map(() => '');
      for (const c of cells) { const i = pick(c); row[i] = row[i] ? row[i] + ' ' + c.s : c.s; }
      rows.push(row);
    }
  }
  return rows;
}

async function readPdf(file) {
  const pdfjs = await import('pdfjs-dist');
  const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const pdf = await openPdf(pdfjs, file);
  const pages = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const content = await (await pdf.getPage(p)).getTextContent();
    pages.push(content.items.filter((i) => i.str && i.str.trim()).map((i) => ({ x: i.transform[4], y: Math.round(i.transform[5]), s: i.str.trim(), w: i.width })));
  }
  const rows = alignPdfPages(pages);
  if (!rows.length) throw new Error('No text found in this PDF. Scanned/image PDFs cannot be read — download the Excel/CSV statement from net banking instead.');
  return rows;
}

const H = {
  date: /^(txn |transaction |tran |value )?date|^date$|txn dt|tran dt/i,
  value_date: /value\s*d(ate|t)/i,
  description: /narration|description|particulars|details|remarks/i,
  debit: /debit|withdrawal|dr\.?$|^dr |paid out|withdrawl/i,
  credit: /credit|deposit|cr\.?$|^cr |paid in/i,
  balance: /balance|bal\.?$/i,
  reference: /ref|chq|cheque|utr|instrument/i,
  amount: /^amount|txn amount|transaction amount/i,
  drcr: /^(dr\s*\/\s*cr|cr\s*\/\s*dr|type|d\/c)$/i,
};

export function detectHeader(rows) {
  let best = { idx: -1, score: 0 };
  rows.slice(0, 40).forEach((r, idx) => {
    const t = r.join(' | ').toLowerCase();
    let s = 0;
    if (/date/.test(t)) s += 2;
    if (/narration|description|particulars|details/.test(t)) s += 2;
    if (/debit|withdrawal/.test(t)) s += 2;
    if (/credit|deposit/.test(t)) s += 2;
    if (/balance/.test(t)) s += 1;
    if (s > best.score) best = { idx, score: s };
  });
  return best.score >= 4 ? best.idx : -1;
}

export function guessMapping(header) {
  const map = {};
  header.forEach((h, i) => {
    const t = String(h).trim();
    if (map.value_date === undefined && H.value_date.test(t)) { map.value_date = i; return; }
    if (map.date === undefined && H.date.test(t)) { map.date = i; return; }
    if (map.description === undefined && H.description.test(t)) { map.description = i; return; }
    if (map.balance === undefined && H.balance.test(t)) { map.balance = i; return; }
    if (map.debit === undefined && H.debit.test(t)) { map.debit = i; return; }
    if (map.credit === undefined && H.credit.test(t)) { map.credit = i; return; }
    if (map.reference === undefined && H.reference.test(t)) { map.reference = i; return; }
    if (map.drcr === undefined && H.drcr.test(t)) { map.drcr = i; return; }
    if (map.amount === undefined && H.amount.test(t)) { map.amount = i; }
  });
  if (map.date === undefined && map.value_date !== undefined) { map.date = map.value_date; delete map.value_date; }
  return map;
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
export function parseDate(v) {
  if (v === null || v === undefined) return null;
  let s = String(v).trim();
  if (!s) return null;
  if (/^\d{5}(\.\d+)?$/.test(s)) { // Excel serial
    const d = new Date(Math.round((Number(s) - 25569) * 86400000));
    return d.toISOString().slice(0, 10);
  }
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[\/\-. ](\d{1,2})[\/\-. ](\d{2,4})/);
  if (m) return iso(year(m[3]), +m[2], +m[1]); // Indian dd/mm/yyyy
  m = s.match(/^(\d{1,2})[\/\-. ]?([A-Za-z]{3})[A-Za-z]*[\/\-. ,]*(\d{2,4})/);
  if (m && MONTHS[m[2].toLowerCase()]) return iso(year(m[3]), MONTHS[m[2].toLowerCase()], +m[1]);
  return null;
}
const year = (y) => (String(y).length === 2 ? 2000 + Number(y) : Number(y));
function iso(y, mo, d) {
  if (!y || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function parseAmount(v) {
  if (v === null || v === undefined) return 0;
  let s = String(v).replace(/[₹,\s]|INR|Rs\.?/gi, '').trim();
  if (!s || s === '-') return 0;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (/cr$/i.test(s)) s = s.slice(0, -2);
  if (/dr$/i.test(s)) { s = s.slice(0, -2); }
  const n = Number(s);
  if (!Number.isFinite(n)) return 0;
  return neg ? -n : n;
}

export function extractUtr(desc) {
  const s = String(desc || '');
  let m = s.match(/\b(?:UTR|UPI|IMPS|NEFT|RTGS|REF)[\s:\/\-#NO.]*([A-Z]{4}[A-Z0-9]{10,18}|\d{12,16})/i);
  if (m) return m[1].toUpperCase();
  m = s.match(/\b([A-Z]{4}[0RH][A-Z0-9]{11,17})\b/); // NEFT/RTGS UTR shape e.g. HDFCR52026...
  if (m) return m[1].toUpperCase();
  m = s.match(/\b(\d{12})\b/); // UPI RRN
  return m ? m[1] : null;
}

export function toTransactions(rows, headerIdx, map) {
  const out = [];
  const errors = [];
  rows.slice(headerIdx + 1).forEach((r, i) => {
    const date = parseDate(r[map.date]);
    if (!date) {
      // narration that wraps onto the next line(s): add it to the previous transaction
      const prev = out[out.length - 1];
      const extra = map.description !== undefined ? String(r[map.description] || '').trim() : '';
      const others = r.filter((c, ci) => ci !== map.description && String(c || '').trim() !== '').length;
      if (prev && extra && !others && !/page|total|balance|statement|opening|closing|generated|computer/i.test(extra)) {
        prev.description = (prev.description + ' ' + extra).trim();
        if (!prev.utr) prev.utr = extractUtr(prev.description);
      }
      return; // skip non-transaction lines (totals, headers, footers)
    }
    let debit = map.debit !== undefined ? Math.abs(parseAmount(r[map.debit])) : 0;
    let credit = map.credit !== undefined ? Math.abs(parseAmount(r[map.credit])) : 0;
    if (map.amount !== undefined && !debit && !credit) {
      const raw = String(r[map.amount] || '');
      const amt = parseAmount(raw);
      const flag = map.drcr !== undefined ? String(r[map.drcr] || '') : raw;
      if (/cr/i.test(flag) && !/dr/i.test(flag)) credit = Math.abs(amt);
      else if (/dr/i.test(flag)) debit = Math.abs(amt);
      else if (amt < 0) debit = -amt; else credit = amt;
    }
    if (!debit && !credit) { errors.push(`Row ${headerIdx + i + 2}: no amount`); return; }
    let description = map.description !== undefined ? String(r[map.description] || '').trim() : '';
    if (!description) { // narration printed in the date column (e.g. "13-04-2026 NEFT-...")
      const m = String(r[map.date] || '').match(/^\s*(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[\/\-. ]\d{1,2}[\/\-. ]\d{2,4}|\d{1,2}[\/\-. ]?[A-Za-z]{3}[A-Za-z]*[\/\-. ,]*\d{2,4})\s+(.*\S)/);
      if (m && /[A-Za-z]{3}/.test(m[2])) description = m[2];
    }
    const reference = map.reference !== undefined ? r[map.reference] : '';
    out.push({
      txn_date: date,
      value_date: map.value_date !== undefined ? parseDate(r[map.value_date]) : null,
      description,
      debit: Math.round(debit * 100) / 100,
      credit: Math.round(credit * 100) / 100,
      balance: map.balance !== undefined && String(r[map.balance] || '').trim() !== '' ? parseAmount(r[map.balance]) : null,
      reference: reference || null,
      utr: extractUtr(`${reference || ''} ${description || ''}`),
    });
  });
  return { txns: out, errors };
}

// ---- suggestions (never auto-applied; the user must confirm) ----
const words = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length >= 4);
const STOP = new Set(['NEFT', 'RTGS', 'IMPS', 'TRANSFER', 'PAYMENT', 'BANK', 'LIMITED', 'PRIVATE', 'INDIA', 'TECHNOLOGY', 'ENTERPRISE', 'ENTERPRISES', 'INDUSTRIES', 'TRADERS', 'COMPANY']);

export function partyNameScore(desc, name) {
  const d = String(desc || '').toUpperCase();
  const ws = words(name).filter((w) => !STOP.has(w));
  if (!ws.length) return 0;
  const hit = ws.filter((w) => d.includes(w)).length;
  return hit / ws.length;
}

export function suggestFor(line, ctx) {
  const { payments, expenses, transfers, invoices, parties, accounts } = ctx;
  const amt = line.credit > 0 ? line.credit : line.debit;
  const isCredit = line.credit > 0;
  const days = (d) => Math.abs((new Date(d) - new Date(line.txn_date)) / 86400000);
  const utr = (line.utr || '').toUpperCase();
  const out = [];

  for (const p of payments) {
    if (p.bank_line_id || p.account_id !== line.account_id || Number(p.amount) !== amt) continue;
    if ((isCredit && p.direction !== 'in') || (!isCredit && p.direction !== 'out')) continue;
    const refHit = utr && p.reference_no && p.reference_no.toUpperCase() === utr;
    if (!refHit && days(p.pay_date) > 10) continue;
    out.push({ kind: 'match', type: 'payment', id: p.id, score: refHit ? 100 : 80 - days(p.pay_date),
      label: `Existing ${p.direction === 'in' ? 'receipt' : 'payment'} ${p.voucher_no} – ${p.party_name} (${p.pay_date})${refHit ? ' • UTR match' : ''}` });
  }
  if (!isCredit) for (const e of expenses) {
    if (e.bank_line_id || Number(e.total) !== amt || (e.account_id !== line.account_id && e.settled_account_id !== line.account_id)) continue;
    if (days(e.exp_date) > 10) continue;
    out.push({ kind: 'match', type: 'expense', id: e.id, score: 75 - days(e.exp_date), label: `Existing expense ${e.voucher_no} – ${e.paid_to} (${e.exp_date})` });
  }
  for (const t of transfers) {
    if (t.bank_line_id || Number(t.amount) !== amt || days(t.tr_date) > 10) continue;
    if ((isCredit && t.to_account_id === line.account_id) || (!isCredit && t.from_account_id === line.account_id)) {
      out.push({ kind: 'match', type: 'transfer', id: t.id, score: 70 - days(t.tr_date), label: `Existing contra ${t.voucher_no} (${t.tr_date})` });
    }
  }
  const wantType = isCredit ? 'sale' : 'purchase';
  for (const inv of invoices) {
    if (inv.doc_type !== wantType) continue;
    const bal = Math.round((Number(inv.grand_total) - Number(inv.paid_amount)) * 100) / 100;
    const nameScore = partyNameScore(line.description, inv.party_name);
    if (bal === amt || (nameScore >= 0.5 && bal >= amt)) {
      out.push({ kind: isCredit ? 'payment_in' : 'payment_out', party_id: inv.party_id, invoice_id: inv.id, amount: Math.min(amt, bal),
        score: (bal === amt ? 50 : 30) + nameScore * 30,
        label: `${isCredit ? 'Receive from' : 'Pay to'} ${inv.party_name} against ${inv.doc_no} (balance ${bal.toFixed(2)})` });
    }
  }
  for (const p of parties) {
    const s = partyNameScore(line.description, p.name);
    if (s >= 0.5 && !out.some((o) => o.party_id === p.id)) {
      out.push({ kind: isCredit ? 'payment_in' : 'payment_out', party_id: p.id, score: 20 + s * 30,
        label: `${isCredit ? 'Receipt from' : 'Payment to'} ${p.name} (on account)` });
    }
  }
  const d = String(line.description || '').toUpperCase();
  if (!isCredit && Number(line.debit || 0) <= 5000 && /CHRG|CHARGE|COMMISSION|\bFEE|SMS ALERT|GST ON|MIN BAL|AMC|PROCESSING/.test(d)) {
    out.push({ kind: 'expense', category: 'Bank Charges', score: 60, label: 'Bank charges expense' });
  }
  if (/ATM|CASH WDL|CASH WITHDRAWAL|SELF|CASH DEP|BY CASH/.test(d)) {
    const cash = accounts.find((a) => a.subtype === 'cash');
    if (cash) out.push({ kind: 'transfer', other_account_id: cash.id, score: 55, label: isCredit ? 'Cash deposited into bank (contra)' : 'Cash withdrawn from bank (contra)' });
  }
  if (/ELECTRIC|TORRENT|UGVCL|DGVCL|MGVCL|PGVCL/.test(d) && !isCredit) out.push({ kind: 'expense', category: 'Electricity', score: 58, label: 'Electricity expense' });
  if (/AIRTEL|JIO|VODAFONE|BSNL|\bVI\b/.test(d) && !isCredit) out.push({ kind: 'expense', category: 'Telephone', score: 56, label: 'Telephone / Internet expense' });
  if (/SALARY|SAL /.test(d) && !isCredit) out.push({ kind: 'expense', category: 'Salary', score: 56, label: 'Salary expense' });
  const fuel = /PETROL|FUEL|HPCL|BPCL|IOCL|INDIAN OIL|DIESEL|\bCNG\b|FILLING|SERVICE STATION/.test(d);
  if (fuel && !isCredit) out.push({ kind: 'expense', category: 'Petrol', score: 58, label: 'Fuel expense' });
  // debit-card / POS / online card purchase (e.g. "PRCR/SHOP NAME/CITY") = direct expense
  // every UPI / debit-card / POS payment out of the bank = direct expense (fuel ones go to Petrol)
  if (!fuel && !isCredit && /^(PRCR|PCD|POS|VPS|VIN|ECOM|MPS|UPI)\b|\bUPI\b|\bPOS\s|DEBIT CARD|CARD PUR/.test(d)) out.push({ kind: 'expense', category: 'Other Expenses', score: 57, label: 'UPI / card payment expense' });
  return out.sort((a, b) => b.score - a.score).slice(0, 6);
}
