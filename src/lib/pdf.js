import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { amountInWords, DOC_TYPES, fmtDate, inr, num, qty, stateName } from './format';
import { appContext } from './exporters';
import { INVOICE_HEADER } from './invoiceConfig';
import { invoiceStyle, tallyInvoicePdf } from './tallyPdf';

const BLUE = [11, 79, 138];

function output(doc, filename, mode) {
  if (mode === 'print') {
    doc.autoPrint();
    const url = doc.output('bloburl');
    window.open(url, '_blank');
  } else if (mode === 'blob') {
    return doc.output('blob');
  } else {
    doc.save(filename.replace(/[\\/]+/g, '-') + '.pdf');
  }
  return null;
}

function companyBlock(doc, title, subtitle) {
  const co = appContext.company || {};
  const W = doc.internal.pageSize.getWidth();
  doc.setDrawColor(...BLUE); doc.setLineWidth(0.4);
  doc.rect(10, 10, W - 20, 277);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(16); doc.setTextColor(...BLUE);
  doc.text(co.name || 'Adhyashakti Air Technology', 14, 19);
  doc.setTextColor(20); doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5);
  const addr = doc.splitTextToSize(co.address || '', 110);
  doc.text(addr, 14, 24);
  let y = 24 + addr.length * 3.8;
  doc.text(`Phone: ${co.phone || ''}   Email: ${co.email || ''}`, 14, y); y += 3.8;
  doc.setFont('helvetica', 'bold');
  doc.text(`GSTIN: ${co.gstin || ''}   State: ${co.state || ''} (${co.state_code || ''})`, 14, y);
  doc.setFillColor(...BLUE); doc.rect(W - 72, 13, 58, 10, 'F');
  doc.setTextColor(255); doc.setFontSize(11);
  doc.text(title, W - 43, 19.6, { align: 'center' });
  doc.setTextColor(90); doc.setFont('helvetica', 'normal'); doc.setFontSize(7);
  if (subtitle) doc.text(subtitle, W - 43, 27, { align: 'center' });
  doc.setTextColor(20);
  doc.line(10, y + 3, W - 10, y + 3);
  return y + 3;
}

function keyVals(doc, x, y, pairs, width = 85) {
  doc.setFontSize(8.5);
  for (const [k, v] of pairs) {
    if (v === undefined || v === null || v === '') continue;
    doc.setFont('helvetica', 'bold'); doc.text(k, x, y);
    doc.setFont('helvetica', 'normal');
    const lines = doc.splitTextToSize(String(v), width - 30);
    doc.text(lines, x + 30, y);
    y += 4.2 * lines.length;
  }
  return y;
}

function partyBlock(doc, x, y, heading, party, width = 90) {
  doc.setFont('helvetica', 'bold'); doc.setFontSize(8); doc.setTextColor(...BLUE);
  doc.text(heading, x, y); doc.setTextColor(20);
  doc.setFontSize(10); doc.text(party?.name || '', x, y + 5);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5);
  const addr = [party?.address, [party?.city, party?.pincode].filter(Boolean).join(' - ')].filter(Boolean).join(', ');
  const lines = doc.splitTextToSize(addr, width);
  doc.text(lines, x, y + 9.5);
  let yy = y + 9.5 + lines.length * 3.8;
  if (party?.gstin) { doc.text(`GSTIN: ${party.gstin}`, x, yy); yy += 3.8; }
  doc.text(`State: ${stateName(party?.state_code)} (${party?.state_code || ''})`, x, yy); yy += 3.8;
  if (party?.phone) { doc.text(`Phone: ${party.phone}`, x, yy); yy += 3.8; }
  return yy;
}

// ---------------- Tax invoice (Adhyashakti format) ----------------
let fontCache = null;
let logoCache;
async function loadInvoiceAssets() {
  if (!fontCache) fontCache = await import('./invoiceFont.js');
  if (logoCache === undefined) {
    try {
      const res = await fetch(INVOICE_HEADER.logoUrl, { cache: 'no-cache' });
      if (!res.ok || !/image/.test(res.headers.get('content-type') || '')) throw new Error('no logo');
      const blob = await res.blob();
      logoCache = await new Promise((ok) => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.readAsDataURL(blob); });
      logoCache = await new Promise((ok) => { const img = new Image(); img.onload = () => ok({ data: logoCache, w: img.width, h: img.height }); img.onerror = () => ok(null); img.src = logoCache; });
    } catch { logoCache = null; }
  }
  return { font: fontCache, logo: logoCache };
}

const TITLES = { sale: 'Tax Invoice', sale_return: 'Credit Note', purchase: 'Purchase Invoice', purchase_return: 'Debit Note', quotation: 'Quotation', delivery_challan: 'Delivery Challan' };
const dmy = (d) => (d ? `${String(d).slice(8, 10)}/${String(d).slice(5, 7)}/${String(d).slice(0, 4)}` : '');
const rs = (v) => '₹' + inr(v);

export async function invoicePdf({ inv, lines, party, mode = 'save', itemById = {}, challanNo = '' }) {
  const win = mode === 'print' ? window.open('', '_blank') : null;   // open now, while the click is still "fresh"
  const { font, logo } = await loadInvoiceAssets();
  if (invoiceStyle() === 'tally' && ['sale', 'purchase', 'sale_return', 'purchase_return'].includes(inv.doc_type)) {
    return tallyInvoicePdf({ inv, lines, party, mode, itemById, challanNo, font, win });
  }
  const co = appContext.company || {};
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  doc.addFileToVFS('DejaVu.ttf', font.regular); doc.addFont('DejaVu.ttf', 'DejaVu', 'normal');
  doc.addFileToVFS('DejaVu-Bold.ttf', font.bold); doc.addFont('DejaVu-Bold.ttf', 'DejaVu', 'bold');
  const F = (w = 'normal', size = 8.5) => { doc.setFont('DejaVu', w); doc.setFontSize(size); };
  const L = 12, R = 198, W = R - L, LW = 120, LH = 4.1;
  const isPurchase = inv.doc_type.startsWith('purchase');
  doc.setTextColor(20); doc.setDrawColor(0); doc.setLineWidth(0.3);

  // ---- header: logo | contact + range of products
  if (logo) {
    const h = 25, w = Math.min(68, (logo.w / logo.h) * h);
    doc.addImage(logo.data, 'PNG', L, 8, w, h);
  } else {
    F('bold', 18); doc.setTextColor(200, 30, 45); doc.text((co.name || 'ADHYASHAKTI AIR TECHNOLOGY').toUpperCase(), L, 18);
    doc.setTextColor(20);
  }
  F('bold', 9); doc.text(INVOICE_HEADER.contactName || '', R, 13, { align: 'right' });
  F('bold', 8.5); doc.text(`M.: ${INVOICE_HEADER.contactPhone || co.phone || ''}`, R, 17.5, { align: 'right' });
  const px = 84;
  F('bold', 8); doc.setTextColor(200, 30, 45); doc.text(INVOICE_HEADER.productsTitle, px, 22);
  doc.setDrawColor(200, 30, 45); doc.line(px, 22.6, px + doc.getTextWidth(INVOICE_HEADER.productsTitle), 22.6);
  doc.setTextColor(20); doc.setDrawColor(0);
  F('normal', 7.3);
  const prodText = (INVOICE_HEADER.products || []).map((x) => '• ' + x).join('   ');
  doc.text(doc.splitTextToSize(prodText, R - px), px, 26.5);

  // ---- title
  let y = 37;
  doc.rect(L, y, W, 9); F('bold', 14); doc.text(TITLES[inv.doc_type] || 'Invoice', L + W / 2, y + 6.5, { align: 'center' });
  y += 9;

  // ---- seller / consignee / buyer blocks with details on the right
  const seller = isPurchase ? { name: party?.name, address: [party?.address, party?.city, party?.pincode].filter(Boolean).join(', '), gstin: party?.gstin }
    : { name: co.name, address: co.address, gstin: co.gstin };
  const buyer = isPurchase ? { name: co.name, address: co.address, gstin: co.gstin }
    : { name: party?.name, address: [party?.address, party?.city, party?.pincode].filter(Boolean).join(', ') + (party?.state ? ` ${party.state}-${party.state_code}` : ''), gstin: party?.gstin };
  const shipAddr = inv.delivery_address || '';
  const block = (title, p, addr, showAddr = true) => {
    const out = [];
    if (title) out.push({ t: title, b: false });
    out.push({ t: p.name || '', b: true });
    if (showAddr && addr) { F('normal', 8.5); doc.splitTextToSize(addr, LW - 4).forEach((t) => out.push({ t, b: false })); }
    out.push({ t: `${title ? 'GSTIN' : 'GST No'}: ${p.gstin || '-'}`, b: false, blankBefore: title && !showAddr });
    return out;
  };
  const row = (left, pairs) => {
    const lh = left.length * LH + (left.some((x) => x.blankBefore) ? LH : 0) + 4;
    const h = Math.max(lh, pairs.length * 8.5);
    doc.rect(L, y, LW, h); doc.rect(L + LW, y, W - LW, h);
    let ty = y + 4.5;
    for (const ln of left) { if (ln.blankBefore) ty += LH; F(ln.b ? 'bold' : 'normal', 8.5); doc.text(ln.t, L + 2, ty); ty += LH; }
    const ph = h / pairs.length;
    pairs.forEach(([k, v], i) => {
      if (i) doc.line(L + LW, y + ph * i, R, y + ph * i);
      const yy = y + ph * i + ph / 2 + 1.3;
      F('bold', 8.5); doc.text(k, L + LW + 2, yy); const kw = doc.getTextWidth(k);
      F('normal', 8.5); doc.text(String(v ?? ''), L + LW + 2.5 + kw, yy, { maxWidth: W - LW - 5 - kw });
    });
    y += h;
  };
  row(block(null, seller, seller.address), [['Invoice No: ', inv.doc_no], ['Date: ', dmy(inv.doc_date)]]);
  row(block(isPurchase ? 'Consignee (Ship To):' : 'Consignee (Ship To):', shipAddr ? { ...buyer } : buyer, shipAddr || buyer.address, Boolean(shipAddr)),
    isPurchase ? [['Supplier Bill No: ', inv.ref_no || ''], ['Bill Date: ', dmy(inv.ref_date)]] : [['Order No: ', inv.ref_no || ''], ['Order Date: ', dmy(inv.ref_date)]]);
  row(block('Buyer (Bill To):', buyer, buyer.address), [['Challan No: ', challanNo || ''], ['EwayBill No: ', inv.eway_bill_no || '']]);

  // ---- dispatch row
  y += 4;
  const tblBase = { theme: 'grid', margin: { left: L, right: 210 - R }, styles: { font: 'DejaVu', fontSize: 8.5, textColor: 20, lineColor: 0, lineWidth: 0.3, cellPadding: 1.6 },
    headStyles: { font: 'DejaVu', fontStyle: 'bold', fillColor: [255, 255, 255], textColor: 20, lineColor: 0, lineWidth: 0.3 } };
  autoTable(doc, { ...tblBase, startY: y,
    head: [['Des. Date', 'Through', 'L.R. No', 'Payment', 'GSTN No:']],
    body: [[dmy(inv.doc_date), [inv.transporter, inv.transport_mode, inv.vehicle_no].filter(Boolean).join(' / '), inv.lr_no || '', rs(inv.paid_amount), (isPurchase ? party?.gstin : party?.gstin) || '']],
    columnStyles: { 0: { cellWidth: 30 }, 1: { cellWidth: 38 }, 2: { cellWidth: 30 }, 3: { cellWidth: 30 } } });
  y = doc.lastAutoTable.finalY + 4;

  // ---- items
  autoTable(doc, { ...tblBase, startY: y,
    head: [['S. No', 'Description', 'Part No', 'Qty', 'HSN Code', 'Price (P/U)', 'Amount (INR)']],
    body: lines.map((l, i) => [i + 1, l.description, (l.item_id && itemById[l.item_id]?.sku) || '', qty(l.qty), l.hsn || '', rs(l.rate), rs(l.amount)]),
    headStyles: { ...tblBase.headStyles, halign: 'center', valign: 'middle' },
    columnStyles: { 0: { cellWidth: 13, halign: 'center' }, 1: { cellWidth: 58, halign: 'center' }, 2: { cellWidth: 22, halign: 'center' }, 3: { cellWidth: 13, halign: 'center' },
      4: { cellWidth: 24, halign: 'center' }, 5: { cellWidth: 27, halign: 'right' }, 6: { cellWidth: 29, halign: 'right' } },
    styles: { ...tblBase.styles, fontSize: 9, cellPadding: 1.8 } });
  y = doc.lastAutoTable.finalY + 3;

  // ---- totals grid
  const rates = [...new Set(lines.map((l) => num(l.gst_rate)))];
  const one = rates.length === 1 ? rates[0] : null;
  const right = inv.is_igst
    ? [[`IGST${one !== null ? ` (${one}%)` : ''}`, rs(inv.igst_total)]]
    : [[`CGST${one !== null ? ` (${one / 2}%)` : ''}`, rs(inv.cgst_total)], [`SGST${one !== null ? ` (${one / 2}%)` : ''}`, rs(inv.sgst_total)]];
  if (num(inv.round_off) !== 0) right.push(['Round Off', rs(inv.round_off)]);
  right.push(['Grand Total', rs(inv.grand_total)]);
  const left = [['Net Amount', rs(inv.subtotal)], ['Special Discount', rs(inv.discount_total)], ['Packaging & Forwarding', rs(inv.other_charges)]];
  const n = Math.max(left.length, right.length);
  while (left.length < n) left.splice(left.length, 0, ['', '']);
  while (right.length < n) right.splice(right.length - 1, 0, ['', '']);
  autoTable(doc, { ...tblBase, startY: y, showHead: false,
    body: left.map((lr, i) => [lr[0], lr[1], right[i][0], right[i][1]]),
    columnStyles: { 0: { cellWidth: 58, fontStyle: 'bold' }, 1: { cellWidth: 35, halign: 'right', fontStyle: 'bold' }, 2: { cellWidth: 58, fontStyle: 'bold' }, 3: { cellWidth: 35, halign: 'right', fontStyle: 'bold' } },
    didParseCell: (d) => { if (d.row.index === n - 1 && d.column.index >= 2) d.cell.styles.fontSize = 10; } });
  y = doc.lastAutoTable.finalY;
  autoTable(doc, { ...tblBase, startY: y, showHead: false, body: [[`Amount in Words: ${amountInWords(inv.grand_total)}`]], styles: { ...tblBase.styles, fontSize: 8 } });
  y = doc.lastAutoTable.finalY + 4;
  if (inv.notes && !/^Entered from uploaded bill/i.test(inv.notes)) { F('normal', 8); const nl = doc.splitTextToSize('Note: ' + inv.notes, W); doc.text(nl, L, y + 2); y += nl.length * 3.8 + 2; }

  // ---- footer: our bank details | for, company / Authorised Signatory
  F('normal', 8.5);
  const bankLines = isPurchase ? [] : String(co.bank_details || '').split('\n').map((t) => t.replace(/\s*:\s*/, ': ').trim()).filter((t) => t && !/:\s*$/.test(t));
  const fh = Math.max(30, (bankLines.length + 2) * LH + 5);
  const needed = fh + 22;
  if (y + needed > 287) { doc.addPage(); y = 15; }
  doc.rect(L, y, LW, fh); doc.rect(L + LW, y, W - LW, fh);
  let by = y + 4.5;
  F('bold', 8.5); doc.text(co.name || '', L + 2, by); by += LH;
  F('normal', 8.5);
  for (const t of bankLines) { doc.text(t.replace(/^bank name:\s*/i, ''), L + 2, by, { maxWidth: LW - 4 }); by += LH; }
  doc.text(`GST No: ${co.gstin || ''}`, L + 2, by);
  const cx = L + LW + (W - LW) / 2;
  F('normal', 8.5); const fw = doc.getTextWidth('for, '); F('bold', 8.5); const nw = doc.getTextWidth(co.name || '');
  const sx = cx - (fw + nw) / 2;
  F('normal', 8.5); doc.text('for, ', sx, y + 5); F('bold', 8.5); doc.text(co.name || '', sx + fw, y + 5);
  F('normal', 8.5); doc.text('Authorised Signatory', cx, y + fh / 2 + 4, { align: 'center' });
  y += fh + 4;
  if (inv.doc_type === 'delivery_challan') { F('normal', 8.5); doc.text("Receiver's Signature & Stamp: ______________________", L, y + 2); y += 6; }
  if (INVOICE_HEADER.showDeclaration && ['sale', 'sale_return'].includes(inv.doc_type)) {
    F('bold', 7.5); doc.text('Declaration:', L, y + 1); const dw = doc.getTextWidth('Declaration: ');
    F('normal', 7.5); doc.text('We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.', L + dw, y + 1, { maxWidth: W - dw });
    y += 6;
  }
  const terms = inv.terms || (['sale', 'quotation'].includes(inv.doc_type) ? co.invoice_terms : '');
  if (terms) {
    const tl = doc.splitTextToSize(terms, W);
    if (y + tl.length * 3.4 + 6 > 290) { doc.addPage(); y = 15; }
    F('bold', 7.5); doc.text('Terms & Conditions:', L, y + 1); F('normal', 7.2); doc.text(tl, L, y + 5);
  }
  if (inv.status === 'cancelled') {
    doc.setPage(1); doc.setTextColor(200, 0, 0); F('bold', 48); doc.text('CANCELLED', 105, 160, { align: 'center', angle: 30 }); doc.setTextColor(20);
  }
  const pages = doc.internal.getNumberOfPages();
  for (let i = 1; i <= pages; i++) { doc.setPage(i); F('normal', 7); doc.text(`${i}/${pages}`, R, 293, { align: 'right' }); }

  const fname = `${TITLES[inv.doc_type] || 'Invoice'} ${inv.doc_no}`.replace(/[\\/]+/g, '-');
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

export function paymentPdf({ pay, party, account, allocations, mode = 'save' }) {
  const isIn = pay.direction === 'in';
  const doc = new jsPDF({ unit: 'mm', format: 'a5', orientation: 'landscape' });
  const W = doc.internal.pageSize.getWidth();
  const co = appContext.company || {};
  doc.setDrawColor(...BLUE); doc.rect(6, 6, W - 12, 136);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(14); doc.setTextColor(...BLUE);
  doc.text(co.name || '', W / 2, 15, { align: 'center' });
  doc.setTextColor(20); doc.setFont('helvetica', 'normal'); doc.setFontSize(8);
  doc.text(`${co.address || ''}  GSTIN: ${co.gstin || ''}`, W / 2, 20, { align: 'center', maxWidth: W - 20 });
  doc.setFont('helvetica', 'bold'); doc.setFontSize(11);
  doc.text(isIn ? 'RECEIPT VOUCHER' : 'PAYMENT VOUCHER', W / 2, 30, { align: 'center' });
  let y = keyVals(doc, 12, 40, [['Voucher No:', pay.voucher_no], ['Date:', fmtDate(pay.pay_date)],
    [isIn ? 'Received from:' : 'Paid to:', party?.name], ['Amount:', 'Rs. ' + inr(pay.amount)], ['In words:', amountInWords(pay.amount)],
    ['Mode:', String(pay.mode || '').toUpperCase()], ['Account:', account?.name], ['Reference/UTR:', pay.reference_no],
    ['Cheque:', pay.cheque_no ? `${pay.cheque_no} ${pay.cheque_date ? 'dt ' + fmtDate(pay.cheque_date) : ''}` : ''], ['Notes:', pay.notes]], 180);
  if (allocations?.length) {
    autoTable(doc, { startY: y + 2, margin: { left: 12, right: 12 }, head: [['Against Document', 'Date', 'Doc Total', 'Adjusted']],
      body: allocations.map((a) => [a.invoice?.doc_no, fmtDate(a.invoice?.doc_date), inr(a.invoice?.grand_total), inr(a.amount)]),
      styles: { fontSize: 8, cellPadding: 1.2 }, headStyles: { fillColor: BLUE } });
    y = doc.lastAutoTable.finalY + 4;
  }
  const unalloc = num(pay.amount) - num(pay.allocated_amount);
  if (unalloc > 0) { doc.setFontSize(8.5); doc.text(`On account / Advance: Rs. ${inr(unalloc)}`, 12, y + 2); }
  doc.setFontSize(9); doc.setFont('helvetica', 'bold');
  doc.text(`For ${co.name || ''}`, W - 12, 120, { align: 'right' });
  doc.setFont('helvetica', 'normal'); doc.text('Authorised Signatory', W - 12, 135, { align: 'right' });
  doc.text(isIn ? "Payer's Signature" : "Receiver's Signature", 12, 135);
  if (pay.status === 'cancelled') { doc.setTextColor(200, 0, 0); doc.setFontSize(36); doc.text('CANCELLED', W / 2, 90, { align: 'center', angle: 20 }); }
  return output(doc, `${isIn ? 'Receipt' : 'Payment'} ${pay.voucher_no}`, mode);
}

export function servicePdf({ sr, party, mode = 'save' }) {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const W = doc.internal.pageSize.getWidth();
  let y = companyBlock(doc, 'SERVICE REPORT', '') + 6;
  const l = partyBlock(doc, 14, y, 'CUSTOMER', party);
  const r = keyVals(doc, 118, y, [['Report No:', sr.report_no], ['Service Date:', fmtDate(sr.service_date)], ['Technician:', sr.technician], ['Status:', sr.status]]);
  y = Math.max(l, r) + 3;
  autoTable(doc, { startY: y, margin: { left: 12, right: 12 }, theme: 'grid',
    body: [['Machine Make', sr.machine_make || '', 'Model', sr.machine_model || ''], ['Serial No', sr.serial_no || '', 'Running Hours', sr.running_hours || ''],
      ['Machine Details', { content: sr.machine_details || '', colSpan: 3 }]],
    styles: { fontSize: 8.5 }, columnStyles: { 0: { fontStyle: 'bold', cellWidth: 32 }, 2: { fontStyle: 'bold', cellWidth: 30 } } });
  y = doc.lastAutoTable.finalY + 4;
  for (const [h, t] of [['Complaint / Problem Reported', sr.complaint], ['Work Performed', sr.work_performed]]) {
    doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(...BLUE); doc.text(h, 14, y); doc.setTextColor(20);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5);
    const tl = doc.splitTextToSize(t || '-', W - 30); doc.text(tl, 14, y + 5); y += 7 + tl.length * 3.8;
  }
  const parts = sr.spare_parts || [];
  autoTable(doc, { startY: y, margin: { left: 12, right: 12 }, head: [['#', 'Spare Part', 'Qty', 'Rate', 'Amount']],
    body: [...parts.map((p, i) => [i + 1, p.name, qty(p.qty), inr(p.rate), inr(p.amount)]),
      [{ content: 'Spare parts total', colSpan: 4, styles: { halign: 'right', fontStyle: 'bold' } }, inr(sr.parts_total)],
      [{ content: 'Service charges', colSpan: 4, styles: { halign: 'right', fontStyle: 'bold' } }, inr(sr.service_charges)],
      [{ content: 'TOTAL (excl. GST)', colSpan: 4, styles: { halign: 'right', fontStyle: 'bold' } }, { content: inr(sr.total), styles: { fontStyle: 'bold' } }]],
    styles: { fontSize: 8.5 }, headStyles: { fillColor: BLUE }, columnStyles: { 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' } } });
  y = doc.lastAutoTable.finalY + 6;
  if (sr.remarks) { doc.text(doc.splitTextToSize('Remarks: ' + sr.remarks, W - 30), 14, y); y += 8; }
  const sy = Math.max(y, 235);
  if (sr.signature_data) { try { doc.addImage(sr.signature_data, 'PNG', 14, sy, 60, 24); } catch { /* ignore bad image */ } }
  doc.setFontSize(8.5);
  doc.text(`Customer Signature${sr.customer_rep ? ' (' + sr.customer_rep + ')' : ''}`, 14, sy + 30);
  doc.setFont('helvetica', 'bold'); doc.text(`For ${(appContext.company || {}).name || ''}`, W - 14, sy + 4, { align: 'right' });
  doc.setFont('helvetica', 'normal'); doc.text('Service Engineer', W - 14, sy + 30, { align: 'right' });
  return output(doc, `Service Report ${sr.report_no}`, mode);
}

// Party ledger / account statement
export function ledgerStatementPdf({ party, rows, from, to, pending = [], mode = 'save' }) {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const W = doc.internal.pageSize.getWidth();
  let y = companyBlock(doc, 'LEDGER STATEMENT', `${fmtDate(from)} to ${fmtDate(to)}`) + 6;
  const l = partyBlock(doc, 14, y, 'PARTY', party);
  const open = num(rows[0]?.balance);
  const last = rows.length ? num(rows[rows.length - 1].balance) : 0;
  const dr = rows.reduce((a, r) => a + num(r.debit), 0);
  const cr = rows.reduce((a, r) => a + num(r.credit), 0);
  const dc = (v) => `${inr(Math.abs(v))} ${v > 0 ? 'Dr' : v < 0 ? 'Cr' : ''}`;
  const r = keyVals(doc, 118, y, [['Period:', `${fmtDate(from)} - ${fmtDate(to)}`], ['Opening:', dc(open)], ['Total Debit:', inr(dr)],
    ['Total Credit:', inr(cr)], ['Closing:', dc(last)]]);
  y = Math.max(l, r) + 3;
  autoTable(doc, {
    startY: y, margin: { left: 12, right: 12 },
    head: [['Date', 'Voucher', 'Type', 'Particulars', 'Debit', 'Credit', 'Balance']],
    body: rows.map((x) => [fmtDate(x.entry_date), x.voucher_no || '', x.type_label || '', x.particulars || x.narration || '',
      x.debit ? inr(x.debit) : '', x.credit ? inr(x.credit) : '', dc(num(x.balance))]),
    foot: [['', '', '', 'Total / Closing balance', inr(dr), inr(cr), dc(last)]],
    styles: { fontSize: 7.8, cellPadding: 1.4 }, headStyles: { fillColor: BLUE }, footStyles: { fillColor: [230, 236, 245], textColor: 20 },
    columnStyles: { 0: { cellWidth: 19 }, 1: { cellWidth: 28 }, 2: { cellWidth: 20 }, 4: { halign: 'right', cellWidth: 23 }, 5: { halign: 'right', cellWidth: 23 }, 6: { halign: 'right', cellWidth: 27 } },
  });
  y = doc.lastAutoTable.finalY + 5;
  if (pending.length) {
    if (y > 240) { doc.addPage(); y = 18; }
    doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.text('Pending bills', 14, y);
    autoTable(doc, { startY: y + 2, margin: { left: 12, right: 12 }, head: [['Bill', 'Date', 'Due', 'Bill amount', 'Pending']],
      body: pending.map((p) => [p.doc_no, fmtDate(p.doc_date), fmtDate(p.due_date), inr(p.grand_total), inr(num(p.grand_total) - num(p.paid_amount))]),
      styles: { fontSize: 7.8, cellPadding: 1.3 }, headStyles: { fillColor: [90, 110, 140] }, columnStyles: { 3: { halign: 'right' }, 4: { halign: 'right' } } });
    y = doc.lastAutoTable.finalY + 5;
  }
  if (y > 255) { doc.addPage(); y = 18; }
  doc.setFont('helvetica', 'bold'); doc.setFontSize(9.5);
  doc.text(last > 0 ? `Balance receivable from ${party?.name}: Rs. ${inr(last)}` : last < 0 ? `Balance payable to ${party?.name}: Rs. ${inr(-last)}` : 'Account settled - no balance due', 14, y);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8);
  if (last) doc.text(amountInWords(Math.abs(last)), 14, y + 5);
  doc.text('Please verify this statement and report any difference within 7 days.', 14, y + 11);
  doc.setFont('helvetica', 'bold'); doc.text(`For ${(appContext.company || {}).name || ''}`, W - 14, y + 8, { align: 'right' });
  doc.setFont('helvetica', 'normal'); doc.text('Authorised Signatory', W - 14, y + 26, { align: 'right' });
  return output(doc, `Ledger ${party?.name || ''} ${from} to ${to}`, mode);
}
