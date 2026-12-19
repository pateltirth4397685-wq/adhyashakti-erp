import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { inr, num } from './format';

export const appContext = { company: null };

const safe = (s) => String(s || 'report').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '_');

// columns: [{key,label,type:'money'|'qty'|'text', value:(row)=>any}]
const cellValue = (c, row) => (c.value ? c.value(row) : row[c.key]);

export function exportExcel(filename, sheets) {
  const wb = XLSX.utils.book_new();
  for (const s of sheets) {
    const aoa = [];
    if (s.title) aoa.push([s.title], []);
    aoa.push(s.columns.map((c) => c.label));
    for (const row of s.rows) {
      aoa.push(s.columns.map((c) => {
        const v = cellValue(c, row);
        return c.type === 'money' || c.type === 'qty' ? (v === null || v === undefined || v === '' ? '' : num(v)) : v ?? '';
      }));
    }
    if (s.totals) aoa.push(s.columns.map((c) => (s.totals[c.key] !== undefined ? s.totals[c.key] : '')));
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = s.columns.map((c) => ({ wch: c.type === 'money' ? 16 : Math.min(45, Math.max(10, String(c.label).length + 4)) }));
    XLSX.utils.book_append_sheet(wb, ws, safe(s.name).slice(0, 31) || 'Sheet1');
  }
  XLSX.writeFile(wb, safe(filename) + '.xlsx');
}

export function pdfHeader(doc, title, subtitle) {
  const co = appContext.company || {};
  const w = doc.internal.pageSize.getWidth();
  doc.setFont('helvetica', 'bold'); doc.setFontSize(14);
  doc.text(co.name || 'Adhyashakti Air Technology', w / 2, 14, { align: 'center' });
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8);
  doc.text([co.address || '', `GSTIN: ${co.gstin || ''}  |  Ph: ${co.phone || ''}  |  ${co.email || ''}`], w / 2, 19, { align: 'center' });
  doc.setFont('helvetica', 'bold'); doc.setFontSize(11);
  doc.text(title, w / 2, 30, { align: 'center' });
  if (subtitle) { doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.text(subtitle, w / 2, 35, { align: 'center' }); }
  return subtitle ? 39 : 34;
}

export function exportPdf({ title, subtitle, columns, rows, totals, landscape, filename }) {
  const doc = new jsPDF({ orientation: landscape ? 'landscape' : 'portrait', unit: 'mm', format: 'a4' });
  const y = pdfHeader(doc, title, subtitle);
  const body = rows.map((r) => columns.map((c) => {
    const v = cellValue(c, r);
    if (c.type === 'money') return v === null || v === undefined || v === '' ? '' : inr(v);
    return v ?? '';
  }));
  const foot = totals ? [columns.map((c) => (totals[c.key] !== undefined ? (c.type === 'money' ? inr(totals[c.key]) : totals[c.key]) : ''))] : undefined;
  autoTable(doc, {
    startY: y, head: [columns.map((c) => c.label)], body, foot,
    styles: { fontSize: 7.5, cellPadding: 1.5 }, headStyles: { fillColor: [11, 79, 138] },
    footStyles: { fillColor: [230, 236, 245], textColor: 20, fontStyle: 'bold' },
    columnStyles: Object.fromEntries(columns.map((c, i) => [i, c.type === 'money' || c.type === 'qty' ? { halign: 'right' } : {}])),
    didDrawPage: () => {
      const n = doc.internal.getNumberOfPages();
      doc.setFontSize(7); doc.text(`Page ${n}  •  Generated ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}`,
        doc.internal.pageSize.getWidth() - 10, doc.internal.pageSize.getHeight() - 6, { align: 'right' });
    },
  });
  doc.save(safe(filename || title) + '.pdf');
}
