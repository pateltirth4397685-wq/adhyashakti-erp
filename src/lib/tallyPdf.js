// Tally Prime style GST invoice (sales / purchase / credit note / debit note)
import { jsPDF } from 'jspdf';
import { amountInWords, inr, num, qty as fq, stateName } from './format';
import { appContext } from './exporters';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const tdate = (d) => (d ? `${String(d).slice(8, 10)}-${MON[Number(String(d).slice(5, 7)) - 1]}-${String(d).slice(2, 4)}` : '');
const words = (v) => amountInWords(v).replace(/^Rupees /, 'INR ');
const TITLE = { sale: 'Tax Invoice', purchase: 'Purchase Invoice', sale_return: 'Credit Note', purchase_return: 'Debit Note' };

export const INVOICE_STYLE_KEY = 'aat_invoice_style';
export function invoiceStyle() {
  try { return localStorage.getItem(INVOICE_STYLE_KEY) || 'tally'; } catch { return 'tally'; }
}

export async function tallyInvoicePdf({ inv, lines, party, mode = 'save', itemById = {}, challanNo = '', font, win }) {
  const co = appContext.company || {};
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  doc.addFileToVFS('DejaVu.ttf', font.regular); doc.addFont('DejaVu.ttf', 'DejaVu', 'normal');
  doc.addFileToVFS('DejaVu-Bold.ttf', font.bold); doc.addFont('DejaVu-Bold.ttf', 'DejaVu', 'bold');
  const F = (w = 'normal', s = 8) => { doc.setFont('DejaVu', w); doc.setFontSize(s); };
  const L = 10, R = 200, W = R - L, MID = L + 104, RM = MID + (R - MID) / 2, BOTTOM = 287;
  const LH = 3.5;
  doc.setTextColor(0); doc.setDrawColor(0); doc.setLineWidth(0.25);
  const isPurchase = inv.doc_type.startsWith('purchase');
  const isSaleSide = !isPurchase;
  const wrap = (t, w) => doc.splitTextToSize(String(t || ''), w);

  // ---------- title ----------
  F('bold', 11); doc.text(TITLE[inv.doc_type] || 'Invoice', (L + R) / 2, 9, { align: 'center' });
  if (inv.doc_type === 'sale') { F('normal', 7); doc.text('(ORIGINAL FOR RECIPIENT)', R, 9, { align: 'right' }); }
  const top = 11;

  // ---------- left blocks ----------
  const partyAddr = [party?.address, [party?.city, party?.pincode].filter(Boolean).join(' - ')].filter(Boolean).join(', ');
  const coLines = (p) => {
    const out = [{ t: p.name, b: true, s: 9 }];
    F('normal', 7.8);
    wrap(p.address, MID - L - 4).forEach((t) => out.push({ t }));
    if (p.gstin) out.push({ t: `GSTIN/UIN: ${p.gstin}` });
    if (p.state_code) out.push({ t: `State Name : ${stateName(p.state_code)}, Code : ${p.state_code}` });
    if (p.phone) out.push({ t: `Contact : ${p.phone}` });
    if (p.email) out.push({ t: `E-Mail : ${p.email}` });
    return out;
  };
  const company = { name: co.name, address: co.address, gstin: co.gstin, state_code: co.state_code, phone: co.phone, email: co.email };
  const pty = { name: party?.name, address: partyAddr, gstin: party?.gstin, state_code: party?.state_code || inv.place_of_supply, phone: party?.phone, email: party?.email };
  const shipTo = inv.delivery_address ? { ...pty, address: inv.delivery_address } : pty;
  const blocks = isSaleSide
    ? [{ h: null, lines: coLines(company) }, { h: 'Consignee (Ship to)', lines: coLines(shipTo) }, { h: 'Buyer (Bill to)', lines: coLines(pty) }]
    : [{ h: null, lines: coLines(company) }, { h: 'Supplier (Bill from)', lines: coLines(pty) }, { h: 'Consignee (Ship to)', lines: coLines(company) }];
  const blockH = (b) => 2.5 + (b.h ? LH : 0) + b.lines.length * LH + 1.5;
  const leftH = blocks.reduce((a, b) => a + blockH(b), 0);

  // ---------- right grid ----------
  const due = inv.due_date && inv.doc_date ? Math.round((new Date(inv.due_date) - new Date(inv.doc_date)) / 86400000) : 0;
  const through = [inv.transporter, inv.transport_mode].filter(Boolean).join(' / ');
  const grid = isSaleSide ? [
    [['Invoice No.', inv.doc_no, true], ['Dated', tdate(inv.doc_date), true]],
    [['Delivery Note', challanNo], ['Mode/Terms of Payment', due > 0 ? `${due} Days` : '']],
    [['Reference No. & Date.', inv.doc_type === 'sale_return' && inv.against_no ? inv.against_no : ''], ['Other References', inv.eway_bill_no ? `e-Way Bill: ${inv.eway_bill_no}` : '']],
    [["Buyer's Order No.", inv.ref_no || ''], ['Dated', tdate(inv.ref_date)]],
    [['Dispatch Doc No.', ''], ['Delivery Note Date', '']],
    [['Dispatched through', through], ['Destination', party?.city || '']],
    [['Bill of Lading/LR-RR No.', inv.lr_no || ''], ['Motor Vehicle No.', inv.vehicle_no || '']],
  ] : [
    [['Voucher No.', inv.doc_no, true], ['Dated', tdate(inv.doc_date), true]],
    [["Supplier's Invoice No.", inv.ref_no || '', true], ['Dated', tdate(inv.ref_date), true]],
    [['Reference No. & Date.', inv.doc_type === 'purchase_return' && inv.against_no ? inv.against_no : ''], ['Other References', inv.eway_bill_no ? `e-Way Bill: ${inv.eway_bill_no}` : '']],
    [['Mode/Terms of Payment', due > 0 ? `${due} Days` : ''], ['Receipt Note No.', challanNo]],
    [['Dispatched through', through], ['Destination', '']],
    [['Bill of Lading/LR-RR No.', inv.lr_no || ''], ['Motor Vehicle No.', inv.vehicle_no || '']],
  ];
  const GH = 8.4;
  const headH = Math.max(leftH, grid.length * GH + 12);

  // outer header box
  doc.rect(L, top, W, headH);
  doc.line(MID, top, MID, top + headH);
  // left blocks
  let y = top;
  blocks.forEach((b, i) => {
    const h = i === blocks.length - 1 ? top + headH - y : blockH(b);
    if (i) doc.line(L, y, MID, y);
    let ty = y + 3.6;
    if (b.h) { F('normal', 7.5); doc.text(b.h, L + 1.5, ty); ty += LH; }
    for (const ln of b.lines) { F(ln.b ? 'bold' : 'normal', ln.s || 7.8); doc.text(String(ln.t || ''), L + 1.5, ty); ty += LH; }
    y += h;
  });
  // right grid
  let gy = top;
  grid.forEach((row) => {
    doc.line(MID, gy + GH, R, gy + GH);
    doc.line(RM, gy, RM, gy + GH);
    row.forEach(([k, v, bold], ci) => {
      const x = (ci ? RM : MID) + 1.5;
      F('normal', 7); doc.text(k, x, gy + 3);
      F(bold || v ? 'bold' : 'normal', 8); doc.text(String(v || ''), x, gy + 6.8, { maxWidth: (R - MID) / 2 - 3 });
    });
    gy += GH;
  });
  F('normal', 7); doc.text('Terms of Delivery', MID + 1.5, gy + 3);
  if (inv.terms && inv.terms.length < 120) { F('normal', 7.5); doc.text(wrap(inv.terms, R - MID - 3).slice(0, 3), MID + 1.5, gy + 6.6); }
  y = top + headH;

  // ---------- items table ----------
  const C = [ // x positions of column starts
    { k: 'sl', w: 8, h: 'Sl\nNo.', a: 'center' },
    { k: 'desc', w: 72, h: 'Description of Goods', a: 'left' },
    { k: 'hsn', w: 18, h: 'HSN/SAC', a: 'center' },
    { k: 'qty', w: 20, h: 'Quantity', a: 'right' },
    { k: 'rate', w: 18, h: 'Rate', a: 'right' },
    { k: 'per', w: 10, h: 'per', a: 'center' },
    { k: 'disc', w: 12, h: 'Disc. %', a: 'right' },
    { k: 'amt', w: 32, h: 'Amount', a: 'right' },
  ];
  let cx = L; C.forEach((c) => { c.x = cx; cx += c.w; });
  const cellX = (c) => (c.a === 'right' ? c.x + c.w - 1.5 : c.a === 'center' ? c.x + c.w / 2 : c.x + 1.5);
  const TH = 7.5;
  const drawHead = (yy) => {
    doc.rect(L, yy, W, TH);
    C.forEach((c, i) => { if (i) doc.line(c.x, yy, c.x, yy + TH); F('normal', 7.5); const t = c.h.split('\n'); doc.text(t, c.x + c.w / 2, yy + (t.length > 1 ? 3 : 4.8), { align: 'center' }); });
    return yy + TH;
  };
  const colLines = (y1, y2) => { doc.line(L, y1, L, y2); doc.line(R, y1, R, y2); C.forEach((c, i) => { if (i) doc.line(c.x, y1, c.x, y2); }); };

  y = drawHead(y);
  const bodyStart = y;
  let segStart = y;
  const newPage = () => {
    colLines(segStart, y); doc.line(L, y, R, y);
    F('normal', 7); doc.text('continued ...', R - 1.5, y + 4, { align: 'right' });
    doc.addPage(); y = 10; y = drawHead(y); segStart = y;
  };
  const units = new Set();
  let totalQty = 0;
  lines.forEach((l, i) => {
    const unit = l.unit || (l.item_id && itemById[l.item_id]?.unit) || 'NOS';
    units.add(unit); totalQty += num(l.qty);
    F('bold', 8);
    const desc = wrap(l.description, C[1].w - 3);
    const rh = Math.max(1, desc.length) * LH + 1.6;
    if (y + rh > BOTTOM - 12) newPage();
    const ty = y + 3.4;
    F('normal', 8); doc.text(String(i + 1), cellX(C[0]), ty, { align: 'center' });
    F('bold', 8); doc.text(desc, cellX(C[1]), ty);
    F('normal', 8); doc.text(l.hsn || '', cellX(C[2]), ty, { align: 'center' });
    F('bold', 8); doc.text(`${fq(l.qty)} ${unit}`, cellX(C[3]), ty, { align: 'right' });
    F('normal', 8); doc.text(inr(l.rate), cellX(C[4]), ty, { align: 'right' });
    doc.text(unit, cellX(C[5]), ty, { align: 'center' });
    if (num(l.discount_pct)) doc.text(`${num(l.discount_pct)} %`, cellX(C[6]), ty, { align: 'right' });
    F('bold', 8); doc.text(inr(num(l.amount) - num(l.discount)), cellX(C[7]), ty, { align: 'right' });
    y += rh;
  });

  // ledger lines under the items (taxes, charges, round off) - like Tally
  const lineDisc = lines.reduce((a, l) => a + num(l.discount), 0);
  const extraDisc = Math.round((num(inv.discount_total) - lineDisc) * 100) / 100;
  const rates = [...new Set(lines.map((l) => num(l.gst_rate)))];
  const one = rates.length === 1 ? rates[0] : null;
  const ledgers = [];
  if (extraDisc > 0.004) ledgers.push(['Less : Discount', '', `(-)${inr(extraDisc)}`]);
  if (num(inv.other_charges)) ledgers.push(['Packing & Forwarding', '', inr(inv.other_charges)]);
  if (inv.is_igst) ledgers.push([isPurchase ? 'Input IGST' : 'Output IGST', one !== null ? `${one}` : '', inr(inv.igst_total)]);
  else {
    ledgers.push([isPurchase ? 'Input CGST' : 'Output CGST', one !== null ? `${one / 2}` : '', inr(inv.cgst_total)]);
    ledgers.push([isPurchase ? 'Input SGST' : 'Output SGST', one !== null ? `${one / 2}` : '', inr(inv.sgst_total)]);
  }
  if (num(inv.round_off)) ledgers.push(['Round Off', '', (num(inv.round_off) < 0 ? '(-)' : '') + inr(Math.abs(num(inv.round_off)))]);
  y += 1.5;
  for (const [name, rate, amt] of ledgers) {
    if (y + LH + 1 > BOTTOM - 12) newPage();
    const ty = y + 3.4;
    F('bold', 8); doc.text(name, C[1].x + C[1].w - 1.5, ty, { align: 'right' });
    if (rate) { F('normal', 8); doc.text(rate, cellX(C[4]), ty, { align: 'right' }); doc.text('%', cellX(C[5]), ty, { align: 'center' }); }
    F('bold', 8); doc.text(amt, cellX(C[7]), ty, { align: 'right' });
    y += LH + 1;
  }
  // stretch the item area so the footer sits at the bottom of the page (as Tally does)
  const nHsn = new Set(lines.map((l) => (l.hsn || '-') + '|' + num(l.gst_rate))).size;
  F('bold', 7.8);
  const nBank = isSaleSide ? String(co.bank_details || '').split('\n').map((t) => t.trim()).filter((t) => t && !/:\s*$/.test(t))
    .reduce((a, t) => a + wrap(t.replace(/^[^:]+:\s*/, ': '), R - MID - 31).length, 0) : 0;
  const footNeed = 6 + 9 + 8 + 4.6 * (nHsn + 1) + 9 + (nBank ? nBank * LH + 5 : 0) + 22 + 6;
  if (doc.internal.getNumberOfPages() === 1 && y < BOTTOM - footNeed) y = BOTTOM - footNeed;
  else if (y + 8 > BOTTOM - 12) newPage();
  colLines(segStart, y);
  // total row
  doc.rect(L, y, W, 6);
  C.forEach((c, i) => { if (i) doc.line(c.x, y, c.x, y + 6); });
  F('normal', 8); doc.text('Total', C[1].x + C[1].w - 1.5, y + 4.2, { align: 'right' });
  F('bold', 8);
  if (units.size === 1) doc.text(`${fq(totalQty)} ${[...units][0]}`, cellX(C[3]), y + 4.2, { align: 'right' });
  F('bold', 9); doc.text(`\u20B9 ${inr(inv.grand_total)}`, cellX(C[7]), y + 4.2, { align: 'right' });
  y += 6;
  void bodyStart;

  // ---------- amount in words ----------
  const ensure = (h) => { if (y + h > BOTTOM) { doc.addPage(); y = 10; doc.line(L, y, R, y); } };
  ensure(10);
  doc.line(L, y, L, y + 9); doc.line(R, y, R, y + 9);
  F('normal', 7.5); doc.text('Amount Chargeable (in words)', L + 1.5, y + 3.2);
  doc.text('E. & O.E', R - 1.5, y + 3.2, { align: 'right' });
  F('bold', 8.5); doc.text(words(inv.grand_total), L + 1.5, y + 7.3);
  y += 9;

  // ---------- HSN / tax summary ----------
  const hsn = {};
  lines.forEach((l) => {
    const k = (l.hsn || '-') + '|' + num(l.gst_rate);
    hsn[k] = hsn[k] || { hsn: l.hsn || '-', rate: num(l.gst_rate), tv: 0, c: 0, s: 0, i: 0 };
    hsn[k].tv += num(l.taxable_value); hsn[k].c += num(l.cgst); hsn[k].s += num(l.sgst); hsn[k].i += num(l.igst);
  });
  const hrows = Object.values(hsn);
  const HC = inv.is_igst
    ? [{ h: 'HSN/SAC', w: 70 }, { h: 'Taxable\nValue', w: 35 }, { h: 'Integrated Tax\nRate', w: 20 }, { h: 'Integrated Tax\nAmount', w: 30 }, { h: 'Total\nTax Amount', w: 35 }]
    : [{ h: 'HSN/SAC', w: 52 }, { h: 'Taxable\nValue', w: 30 }, { h: 'Central Tax\nRate', w: 16 }, { h: 'Central Tax\nAmount', w: 24 }, { h: 'State/UT Tax\nRate', w: 16 }, { h: 'State/UT Tax\nAmount', w: 24 }, { h: 'Total\nTax Amount', w: 28 }];
  let hx = L; HC.forEach((c) => { c.x = hx; hx += c.w; });
  const hh = 8; const rh = 4.6;
  ensure(hh + rh * (hrows.length + 1) + 10);
  doc.rect(L, y, W, hh + rh * (hrows.length + 1));
  doc.line(L, y + hh, R, y + hh); doc.line(L, y + hh + rh * hrows.length, R, y + hh + rh * hrows.length);
  HC.forEach((c, i) => {
    if (i) doc.line(c.x, y, c.x, y + hh + rh * (hrows.length + 1));
    F('normal', 6.8); const t = c.h.split('\n'); doc.text(t, c.x + c.w / 2, y + 3.2, { align: 'center' });
  });
  const cellR = (i) => HC[i].x + HC[i].w - 1.5;
  const tot = { tv: 0, c: 0, s: 0, i: 0 };
  hrows.forEach((r, ri) => {
    const ty = y + hh + rh * ri + 3.3;
    F('normal', 7.8);
    doc.text(r.hsn, HC[0].x + 1.5, ty);
    doc.text(inr(r.tv), cellR(1), ty, { align: 'right' });
    if (inv.is_igst) {
      doc.text(`${r.rate}%`, cellR(2), ty, { align: 'right' }); doc.text(inr(r.i), cellR(3), ty, { align: 'right' }); doc.text(inr(r.i), cellR(4), ty, { align: 'right' });
    } else {
      doc.text(`${r.rate / 2}%`, cellR(2), ty, { align: 'right' }); doc.text(inr(r.c), cellR(3), ty, { align: 'right' });
      doc.text(`${r.rate / 2}%`, cellR(4), ty, { align: 'right' }); doc.text(inr(r.s), cellR(5), ty, { align: 'right' });
      doc.text(inr(r.c + r.s), cellR(6), ty, { align: 'right' });
    }
    tot.tv += r.tv; tot.c += r.c; tot.s += r.s; tot.i += r.i;
  });
  const ty2 = y + hh + rh * hrows.length + 3.3;
  F('bold', 7.8); doc.text('Total', HC[0].x + HC[0].w - 1.5, ty2, { align: 'right' });
  doc.text(inr(tot.tv), cellR(1), ty2, { align: 'right' });
  if (inv.is_igst) { doc.text(inr(tot.i), cellR(3), ty2, { align: 'right' }); doc.text(inr(tot.i), cellR(4), ty2, { align: 'right' }); }
  else { doc.text(inr(tot.c), cellR(3), ty2, { align: 'right' }); doc.text(inr(tot.s), cellR(5), ty2, { align: 'right' }); doc.text(inr(tot.c + tot.s), cellR(6), ty2, { align: 'right' }); }
  y += hh + rh * (hrows.length + 1);

  // ---------- tax in words, bank details, declaration, signature ----------
  const bank = isSaleSide ? String(co.bank_details || '').split('\n').map((t) => t.trim()).filter((t) => t && !/:\s*$/.test(t)) : [];
  const decl = isSaleSide
    ? 'We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.'
    : '';
  const declL = wrap(decl, MID - L - 4);
  F('bold', 7.8);
  const bankRows = bank.map((t) => { const m = t.match(/^([^:]+):\s*(.*)$/); return { k: m ? m[1].trim() : '', v: wrap(m ? ': ' + m[2] : t, R - MID - 31) }; });
  const bankH = bankRows.length ? bankRows.reduce((a, r) => a + r.v.length, 0) * LH + 5 : 0;
  const lowH = Math.max(declL.length * LH + 8, 20);
  ensure(9 + bankH + lowH + 6);
  doc.line(L, y, L, y + 9 + bankH); doc.line(R, y, R, y + 9 + bankH);
  F('normal', 7.5); doc.text('Tax Amount (in words) :', L + 1.5, y + 4);
  const tw = doc.getTextWidth('Tax Amount (in words) : ');
  F('bold', 8); doc.text(words(inv.is_igst ? tot.i : tot.c + tot.s), L + 1.5 + tw, y + 4, { maxWidth: W - tw - 3 });
  y += 9;
  if (bankRows.length) {
    F('normal', 7.5); doc.text("Company's Bank Details", MID + 1.5, y);
    let by = y + LH;
    for (const r of bankRows) {
      F('normal', 7.5); doc.text(r.k, MID + 1.5, by);
      F('bold', 7.8); doc.text(r.v, MID + 28, by);
      by += LH * r.v.length;
    }
    y += bankH;
  }
  // declaration | signature
  doc.rect(L, y, W, lowH); doc.line(MID, y, MID, y + lowH);
  if (decl) { F('normal', 7.5); doc.text('Declaration', L + 1.5, y + 3.5); F('normal', 7.3); doc.text(declL, L + 1.5, y + 3.5 + LH); }
  else if (inv.notes && !/^Entered from uploaded bill/i.test(inv.notes)) { F('normal', 7.3); doc.text(wrap('Narration: ' + inv.notes, MID - L - 4).slice(0, 4), L + 1.5, y + 3.5); }
  F('bold', 8); doc.text(`for ${co.name || ''}`, R - 1.5, y + 3.8, { align: 'right' });
  F('normal', 7.5); doc.text('Authorised Signatory', R - 1.5, y + lowH - 2, { align: 'right' });
  y += lowH;
  F('normal', 7); doc.text('This is a Computer Generated Invoice', (L + R) / 2, y + 4, { align: 'center' });

  if (inv.status === 'cancelled') {
    doc.setPage(1); doc.setTextColor(200, 0, 0); F('bold', 48); doc.text('CANCELLED', 105, 160, { align: 'center', angle: 30 }); doc.setTextColor(0);
  }
  const pages = doc.internal.getNumberOfPages();
  if (pages > 1) for (let i = 1; i <= pages; i++) { doc.setPage(i); F('normal', 7); doc.text(`Page ${i} of ${pages}`, R, 294, { align: 'right' }); }

  const fname = `${TITLE[inv.doc_type] || 'Invoice'} ${inv.doc_no}`.replace(/[\\/]+/g, '-');
  if (mode === 'print') {
    doc.autoPrint();
    const url = doc.output('bloburl');
    if (win) win.location.href = url; else window.open(url, '_blank');
    return null;
  }
  if (mode === 'blob') return doc.output('blob');
  doc.save(fname + '.pdf');
  return null;
}
