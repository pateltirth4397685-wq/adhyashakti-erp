import { useState } from 'react';
import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { supabase } from '../lib/supabase';
import { qAll, useQuery } from '../lib/api';
import { buildGstr1, buildGstr3b, gstDate } from '../lib/gst';
import { fmtDate, inr, todayISO } from '../lib/format';
import { pdfHeader } from '../lib/exporters';
import { ErrorBox, Field, Loading, Tabs } from '../components/ui';
import { useMasters } from '../components/Masters';
import DataTable from '../components/DataTable';

// ---------- period ----------
function prevMonth() {
  const [y, m] = todayISO().split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return d.toISOString().slice(0, 7);
}
function periodRange(kind, value) {
  if (kind === 'month') {
    const [y, m] = value.split('-').map(Number);
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return { from: `${value}-01`, to: `${value}-${String(last).padStart(2, '0')}`, label: new Date(`${value}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }), fp: `${String(m).padStart(2, '0')}${y}` };
  }
  const [y, q] = value.split('-Q').map(Number); // FY start year, quarter 1..4 (Apr-Jun = Q1)
  const sm = [4, 7, 10, 1][q - 1]; const sy = q === 4 ? y + 1 : y;
  const em = sm + 2; const last = new Date(Date.UTC(sy, em, 0)).getUTCDate();
  return { from: `${sy}-${String(sm).padStart(2, '0')}-01`, to: `${sy}-${String(em).padStart(2, '0')}-${last}`, label: `Q${q} FY ${y}-${String(y + 1).slice(2)}`, fp: `${String(em).padStart(2, '0')}${sy}` };
}

function PeriodPicker({ value, onChange }) {
  const [y, m] = todayISO().split('-').map(Number);
  const fy = m >= 4 ? y : y - 1;
  const quarters = [];
  for (const f of [fy, fy - 1]) for (let q = 4; q >= 1; q--) quarters.push(`${f}-Q${q}`);
  return (
    <div className="toolbar">
      <Field label="Return type">
        <select value={value.kind} onChange={(e) => onChange({ kind: e.target.value, value: e.target.value === 'month' ? prevMonth() : `${fy}-Q${Math.floor(((m - 4 + 12) % 12) / 3) + 1}` })}>
          <option value="month">Monthly</option><option value="quarter">Quarterly (QRMP)</option>
        </select>
      </Field>
      <Field label="Return period">
        {value.kind === 'month'
          ? <input type="month" value={value.value} onChange={(e) => onChange({ ...value, value: e.target.value })} />
          : <select value={value.value} onChange={(e) => onChange({ ...value, value: e.target.value })}>
              {quarters.map((qq) => { const r = periodRange('quarter', qq); return <option key={qq} value={qq}>{r.label} ({fmtDate(r.from)} – {fmtDate(r.to)})</option>; })}
            </select>}
      </Field>
    </div>
  );
}

async function fetchGstData(from, to) {
  const all = await qAll(() => supabase.from('invoices')
    .select('id, doc_type, doc_no, doc_date, status, place_of_supply, is_igst, grand_total, other_charges, itc_eligible, invoice_lines(description, hsn, qty, unit, gst_rate, taxable_value, cgst, sgst, igst, total), parties(name, gstin, state_code)')
    .in('doc_type', ['sale', 'sale_return', 'purchase', 'purchase_return']).gte('doc_date', from).lte('doc_date', to).order('doc_date').order('doc_no'));
  const expenses = await qAll(() => supabase.from('expenses').select('status, itc_eligible, amount, igst, cgst, sgst').eq('status', 'active').gte('exp_date', from).lte('exp_date', to));
  return { invoices: all.filter((i) => i.status !== 'cancelled'), cancelled: all.filter((i) => i.status === 'cancelled'), expenses };
}

// ---------- Excel helpers (GST offline tool layout: summary rows 1-3, headers row 4) ----------
function sheet(title, headers, rows, summary = []) {
  const aoa = [[`Summary For ${title}`], summary.map((s) => s[0]), summary.map((s) => s[1]), headers, ...rows];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = headers.map((h) => ({ wch: Math.max(12, Math.min(40, h.length + 4)) }));
  return ws;
}
const sum = (rows, k) => Math.round(rows.reduce((a, r) => a + (Number(r[k]) || 0), 0) * 100) / 100;

function downloadGstr1Excel(g, period, company) {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet('B2B,SEZ,DE(4A,4B,6B,6C)',
    ['GSTIN/UIN of Recipient', 'Receiver Name', 'Invoice Number', 'Invoice date', 'Invoice Value', 'Place Of Supply', 'Reverse Charge', 'Applicable % of Tax Rate', 'Invoice Type', 'E-Commerce GSTIN', 'Rate', 'Taxable Value', 'Cess Amount'],
    g.b2b.map((r) => [r.gstin, r.name, r.inv_no, gstDate(r.date), r.value, r.pos, 'N', '', r.type, '', r.rate, r.taxable, 0]),
    [['No. of Recipients', new Set(g.b2b.map((r) => r.gstin)).size], ['No. of Invoices', new Set(g.b2b.map((r) => r.inv_no)).size],
     ['Total Invoice Value', sum([...new Map(g.b2b.map((r) => [r.inv_no, r])).values()], 'value')], ['Total Taxable Value', sum(g.b2b, 'taxable')]]), 'b2b,sez,de');
  XLSX.utils.book_append_sheet(wb, sheet('B2CL(5)', ['Invoice Number', 'Invoice date', 'Invoice Value', 'Place Of Supply', 'Applicable % of Tax Rate', 'Rate', 'Taxable Value', 'Cess Amount', 'E-Commerce GSTIN'],
    g.b2cl.map((r) => [r.inv_no, gstDate(r.date), r.value, r.pos, '', r.rate, r.taxable, 0, '']),
    [['No. of Invoices', new Set(g.b2cl.map((r) => r.inv_no)).size], ['Total Taxable Value', sum(g.b2cl, 'taxable')]]), 'b2cl');
  XLSX.utils.book_append_sheet(wb, sheet('B2CS(7)', ['Type', 'Place Of Supply', 'Applicable % of Tax Rate', 'Rate', 'Taxable Value', 'Cess Amount', 'E-Commerce GSTIN'],
    g.b2cs.map((r) => [r.type, r.pos, '', r.rate, r.taxable, 0, '']), [['Total Taxable Value', sum(g.b2cs, 'taxable')]]), 'b2cs');
  XLSX.utils.book_append_sheet(wb, sheet('CDNR(9B)', ['GSTIN/UIN of Recipient', 'Receiver Name', 'Note Number', 'Note Date', 'Note Type', 'Place Of Supply', 'Reverse Charge', 'Note Supply Type', 'Note Value', 'Applicable % of Tax Rate', 'Rate', 'Taxable Value', 'Cess Amount'],
    g.cdnr.map((r) => [r.gstin, r.name, r.note_no, gstDate(r.date), r.type, r.pos, 'N', r.supply, r.value, '', r.rate, r.taxable, 0]), [['No. of Notes', new Set(g.cdnr.map((r) => r.note_no)).size], ['Total Taxable Value', sum(g.cdnr, 'taxable')]]), 'cdnr');
  XLSX.utils.book_append_sheet(wb, sheet('CDNUR(9B)', ['UR Type', 'Note Number', 'Note Date', 'Note Type', 'Place Of Supply', 'Note Value', 'Applicable % of Tax Rate', 'Rate', 'Taxable Value', 'Cess Amount'],
    g.cdnur.map((r) => [r.ur_type, r.note_no, gstDate(r.date), r.type, r.pos, r.value, '', r.rate, r.taxable, 0]), [['Total Taxable Value', sum(g.cdnur, 'taxable')]]), 'cdnur');
  XLSX.utils.book_append_sheet(wb, sheet('Nil rated, exempted and non GST outward supplies (8)', ['Description', 'Nil Rated Supplies', 'Exempted(other than nil rated/non GST supply)', 'Non-GST Supplies'],
    g.nil.map((r) => [r.desc, r.nil, 0, 0]), [['Total Nil Rated', sum(g.nil, 'nil')]]), 'exemp');
  const hsnHead = ['HSN', 'Description', 'UQC', 'Total Quantity', 'Total Value', 'Rate', 'Taxable Value', 'Integrated Tax Amount', 'Central Tax Amount', 'State/UT Tax Amount', 'Cess Amount'];
  const hsnRow = (h) => [h.hsn, h.description, h.uqc, h.qty, h.value, h.rate, h.taxable, h.igst, h.cgst, h.sgst, 0];
  XLSX.utils.book_append_sheet(wb, sheet('HSN(12) - B2B', hsnHead, g.hsnB2b.map(hsnRow), [['No. of HSN', g.hsnB2b.length], ['Total Taxable Value', sum(g.hsnB2b, 'taxable')]]), 'hsn(b2b)');
  XLSX.utils.book_append_sheet(wb, sheet('HSN(12) - B2C', hsnHead, g.hsnB2c.map(hsnRow), [['No. of HSN', g.hsnB2c.length], ['Total Taxable Value', sum(g.hsnB2c, 'taxable')]]), 'hsn(b2c)');
  XLSX.utils.book_append_sheet(wb, sheet('documents issued(13)', ['Nature of Document', 'Sr. No. From', 'Sr. No. To', 'Total Number', 'Cancelled'],
    g.docs.map((d) => [d.nature, d.from, d.to, d.total, d.cancelled]), [['Total Number', sum(g.docs, 'total')], ['Total Cancelled', sum(g.docs, 'cancelled')]]), 'docs');
  XLSX.writeFile(wb, `GSTR1_${company?.gstin || ''}_${period.fp}.xlsx`);
}

function downloadGstr3bExcel(g, period, company) {
  const aoa = [
    ['GSTR-3B', company?.name, `GSTIN ${company?.gstin}`, `Period: ${period.label}`], [],
    ['3.1 Details of outward supplies and inward supplies liable to reverse charge'], ['Nature of supplies', 'Total taxable value', 'Integrated tax', 'Central tax', 'State/UT tax', 'Cess'],
    ...g.t31.map((r) => [r.desc, r.taxable, r.igst, r.cgst, r.sgst, 0]), [],
    ['3.2 Inter-State supplies made to unregistered persons'], ['Place of supply', 'Total taxable value', 'Amount of integrated tax'],
    ...g.t32.map((r) => [r.pos, r.taxable, r.igst]), [],
    ['4. Eligible ITC'], ['Details', 'Integrated tax', 'Central tax', 'State/UT tax', 'Cess'],
    ...g.t4.map((r) => [r.desc, r.igst, r.cgst, r.sgst, 0]), [],
    ['5. Values of exempt, nil-rated and non-GST inward supplies'], ['Nature of supplies', 'Inter-State supplies', 'Intra-State supplies'],
    ...g.t5.map((r) => [r.desc, r.inter, r.intra]), [],
    ['6.1 Payment of tax'], ['Description', 'Tax payable', 'Paid through ITC - Integrated', 'Paid through ITC - Central', 'Paid through ITC - State/UT', 'Tax paid in cash'],
    ...g.payment.map((r) => [r.head, r.payable, r.byIgst, r.byCgst, r.bySgst, r.cash]),
    ['Total cash payable', '', '', '', '', g.cashTotal], [],
    ['ITC balance carried forward', 'IGST', g.carryForward.igst, 'CGST', g.carryForward.cgst, 'SGST', g.carryForward.sgst],
  ];
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [{ wch: 75 }, { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 18 }];
  XLSX.utils.book_append_sheet(wb, ws, 'GSTR-3B');
  XLSX.writeFile(wb, `GSTR3B_${company?.gstin || ''}_${period.fp}.xlsx`);
}

function pdfTables(title, period, tables) {
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'landscape' });
  let y = pdfHeader(doc, title, `Return period: ${period.label} (${fmtDate(period.from)} to ${fmtDate(period.to)})`);
  for (const t of tables) {
    if (y > 170) { doc.addPage(); y = 15; }
    doc.setFont('helvetica', 'bold'); doc.setFontSize(9.5); doc.text(t.title, 12, y + 4);
    autoTable(doc, { startY: y + 6, head: [t.head], body: t.body.length ? t.body : [[{ content: 'Nil', colSpan: t.head.length }]],
      styles: { fontSize: 7.8, cellPadding: 1.4 }, headStyles: { fillColor: [11, 79, 138] }, margin: { left: 12, right: 12 } });
    y = doc.lastAutoTable.finalY + 4;
  }
  doc.save(`${title.replace(/\W+/g, '_')}_${period.fp}.pdf`);
}
const m = (v) => inr(v);

// ---------- GSTR-1 ----------
export function Gstr1() {
  const { company } = useMasters();
  const [p, setP] = useState({ kind: 'month', value: prevMonth() });
  const period = periodRange(p.kind, p.value);
  const [tab, setTab] = useState('summary');
  const { data, loading, error, reload } = useQuery(() => fetchGstData(period.from, period.to), [period.from, period.to]);
  const g = data ? buildGstr1(data, company) : null;
  const money = (k, label) => ({ key: k, label, type: 'money', sum: true });
  return (
    <div>
      <PeriodPicker value={p} onChange={setP} />
      <ErrorBox error={error} onRetry={reload} />
      {loading && <Loading />}
      {g && (
        <>
          <div className="page-actions" style={{ marginBottom: 10 }}>
            <button className="btn primary" onClick={() => downloadGstr1Excel(g, period, company)}>⬇ GSTR-1 Excel (offline tool format)</button>
            <button className="btn" onClick={() => pdfTables('GSTR-1 Summary', period, [
              { title: 'Summary', head: ['Table', 'Documents', 'Taxable', 'IGST', 'CGST', 'SGST'], body: g.summary.map((r) => [r.table, r.docs, m(r.taxable), m(r.igst), m(r.cgst), m(r.sgst)]) },
              { title: '4A - B2B Invoices', head: ['GSTIN', 'Receiver', 'Invoice No', 'Date', 'Value', 'POS', 'Rate', 'Taxable', 'IGST', 'CGST', 'SGST'], body: g.b2b.map((r) => [r.gstin, r.name, r.inv_no, gstDate(r.date), m(r.value), r.pos, r.rate, m(r.taxable), m(r.igst), m(r.cgst), m(r.sgst)]) },
              { title: '5 - B2C Large', head: ['Invoice No', 'Date', 'Value', 'POS', 'Rate', 'Taxable', 'IGST'], body: g.b2cl.map((r) => [r.inv_no, gstDate(r.date), m(r.value), r.pos, r.rate, m(r.taxable), m(r.igst)]) },
              { title: '7 - B2C Others', head: ['Type', 'POS', 'Supply', 'Rate', 'Taxable', 'IGST', 'CGST', 'SGST'], body: g.b2cs.map((r) => [r.type, r.pos, r.supply, r.rate, m(r.taxable), m(r.igst), m(r.cgst), m(r.sgst)]) },
              { title: '9B - Credit Notes (Registered)', head: ['GSTIN', 'Receiver', 'Note No', 'Date', 'Value', 'Rate', 'Taxable', 'IGST', 'CGST', 'SGST'], body: g.cdnr.map((r) => [r.gstin, r.name, r.note_no, gstDate(r.date), m(r.value), r.rate, m(r.taxable), m(r.igst), m(r.cgst), m(r.sgst)]) },
              { title: '12 - HSN Summary (B2B)', head: ['HSN', 'Description', 'UQC', 'Qty', 'Value', 'Rate', 'Taxable', 'IGST', 'CGST', 'SGST'], body: g.hsnB2b.map((h) => [h.hsn, h.description, h.uqc, h.qty, m(h.value), h.rate, m(h.taxable), m(h.igst), m(h.cgst), m(h.sgst)]) },
              { title: '12 - HSN Summary (B2C)', head: ['HSN', 'Description', 'UQC', 'Qty', 'Value', 'Rate', 'Taxable', 'IGST', 'CGST', 'SGST'], body: g.hsnB2c.map((h) => [h.hsn, h.description, h.uqc, h.qty, m(h.value), h.rate, m(h.taxable), m(h.igst), m(h.cgst), m(h.sgst)]) },
              { title: '13 - Documents Issued', head: ['Nature', 'From', 'To', 'Total', 'Cancelled', 'Net issued'], body: g.docs.map((d) => [d.nature, d.from, d.to, d.total, d.cancelled, d.net]) },
            ])}>⬇ PDF</button>
            <span className="muted">GSTIN {company.gstin} • {period.label} • monthly GSTR-1 is due by the 11th of the next month</span>
          </div>
          {g.checks.length > 0 && <div className="alert" style={{ marginBottom: 12, textAlign: 'left' }}><b>Please check before filing ({g.checks.length}):</b>{g.checks.slice(0, 12).map((c) => <div key={c}>⚠ {c}</div>)}{g.checks.length > 12 && <div>…and {g.checks.length - 12} more</div>}</div>}
          <Tabs tabs={[['summary', 'Summary'], ['b2b', `B2B (${g.b2b.length})`], ['b2cl', `B2CL (${g.b2cl.length})`], ['b2cs', `B2CS (${g.b2cs.length})`], ['cdnr', `CDNR (${g.cdnr.length})`], ['cdnur', `CDNUR (${g.cdnur.length})`], ['hsn', 'HSN'], ['nil', 'Nil rated'], ['docs', 'Documents']]} value={tab} onChange={setTab} />
          <div className="card">
            {tab === 'summary' && <>
              <DataTable title="GSTR-1 Summary" subtitle={period.label} rows={g.summary.map((r, i) => ({ ...r, id: i }))} searchable={false}
                columns={[{ key: 'table', label: 'Table' }, { key: 'docs', label: 'Documents', align: 'right' }, money('taxable', 'Taxable value'), money('igst', 'IGST'), money('cgst', 'CGST'), money('sgst', 'SGST')]} />
              <div className="alloc-summary">Net output tax for the period (after credit notes): IGST ₹{m(g.netLiability.igst)} • CGST ₹{m(g.netLiability.cgst)} • SGST ₹{m(g.netLiability.sgst)} • Taxable ₹{m(g.netLiability.taxable)}</div>
            </>}
            {tab === 'b2b' && <DataTable title="GSTR-1 B2B" subtitle={period.label} rows={g.b2b.map((r, i) => ({ ...r, id: i }))} landscape
              columns={[{ key: 'gstin', label: 'GSTIN of recipient' }, { key: 'name', label: 'Receiver name' }, { key: 'inv_no', label: 'Invoice no.' }, { key: 'date', label: 'Date', value: (r) => gstDate(r.date) },
                { key: 'value', label: 'Invoice value', type: 'money' }, { key: 'pos', label: 'Place of supply' }, { key: 'rate', label: 'Rate', align: 'right' }, money('taxable', 'Taxable'), money('igst', 'IGST'), money('cgst', 'CGST'), money('sgst', 'SGST')]} />}
            {tab === 'b2cl' && <DataTable title="GSTR-1 B2CL" subtitle={period.label} rows={g.b2cl.map((r, i) => ({ ...r, id: i }))} emptyText={`No inter-state B2C invoice above ₹1,00,000.`}
              columns={[{ key: 'inv_no', label: 'Invoice no.' }, { key: 'date', label: 'Date', value: (r) => gstDate(r.date) }, { key: 'value', label: 'Invoice value', type: 'money' }, { key: 'pos', label: 'Place of supply' }, { key: 'rate', label: 'Rate', align: 'right' }, money('taxable', 'Taxable'), money('igst', 'IGST')]} />}
            {tab === 'b2cs' && <DataTable title="GSTR-1 B2CS" subtitle={period.label} rows={g.b2cs.map((r, i) => ({ ...r, id: i }))}
              columns={[{ key: 'type', label: 'Type' }, { key: 'pos', label: 'Place of supply' }, { key: 'supply', label: 'Supply' }, { key: 'rate', label: 'Rate', align: 'right' }, money('taxable', 'Taxable'), money('igst', 'IGST'), money('cgst', 'CGST'), money('sgst', 'SGST')]} />}
            {tab === 'cdnr' && <DataTable title="GSTR-1 CDNR" subtitle={period.label} rows={g.cdnr.map((r, i) => ({ ...r, id: i }))} landscape
              columns={[{ key: 'gstin', label: 'GSTIN' }, { key: 'name', label: 'Receiver' }, { key: 'note_no', label: 'Note no.' }, { key: 'date', label: 'Date', value: (r) => gstDate(r.date) }, { key: 'type', label: 'Type' }, { key: 'pos', label: 'POS' },
                { key: 'value', label: 'Note value', type: 'money' }, { key: 'rate', label: 'Rate', align: 'right' }, money('taxable', 'Taxable'), money('igst', 'IGST'), money('cgst', 'CGST'), money('sgst', 'SGST')]} />}
            {tab === 'cdnur' && <DataTable title="GSTR-1 CDNUR" subtitle={period.label} rows={g.cdnur.map((r, i) => ({ ...r, id: i }))}
              columns={[{ key: 'ur_type', label: 'UR type' }, { key: 'note_no', label: 'Note no.' }, { key: 'date', label: 'Date', value: (r) => gstDate(r.date) }, { key: 'pos', label: 'POS' }, { key: 'value', label: 'Note value', type: 'money' }, { key: 'rate', label: 'Rate', align: 'right' }, money('taxable', 'Taxable'), money('igst', 'IGST')]} />}
            {tab === 'hsn' && ['hsnB2b', 'hsnB2c'].map((k) => (
              <div key={k} style={{ marginBottom: 14 }}><h3>{k === 'hsnB2b' ? 'HSN summary — B2B (registered)' : 'HSN summary — B2C (unregistered)'}</h3>
                <DataTable title={`GSTR-1 ${k === 'hsnB2b' ? 'HSN B2B' : 'HSN B2C'}`} subtitle={period.label} rows={g[k].map((r, i) => ({ ...r, id: i }))} landscape
                  columns={[{ key: 'hsn', label: 'HSN' }, { key: 'description', label: 'Description' }, { key: 'uqc', label: 'UQC' }, { key: 'qty', label: 'Qty', type: 'qty', sum: true }, money('value', 'Total value'), { key: 'rate', label: 'Rate', align: 'right' }, money('taxable', 'Taxable'), money('igst', 'IGST'), money('cgst', 'CGST'), money('sgst', 'SGST')]} /></div>))}
            {tab === 'nil' && <DataTable title="GSTR-1 Nil rated" subtitle={period.label} rows={g.nil.map((r, i) => ({ ...r, id: i }))} searchable={false}
              columns={[{ key: 'desc', label: 'Description' }, money('nil', 'Nil rated supplies')]} />}
            {tab === 'docs' && <DataTable title="GSTR-1 Documents issued" subtitle={period.label} rows={g.docs.map((r, i) => ({ ...r, id: i }))} searchable={false}
              columns={[{ key: 'nature', label: 'Nature of document' }, { key: 'from', label: 'Sr. no. from' }, { key: 'to', label: 'Sr. no. to' }, { key: 'total', label: 'Total', align: 'right' }, { key: 'cancelled', label: 'Cancelled', align: 'right' }, { key: 'net', label: 'Net issued', align: 'right' }]} />}
          </div>
          <p className="muted">How to file: GST portal → Returns → GSTR-1 → “Prepare offline” → use the GST Offline Tool to import this Excel and generate the JSON, or enter the figures table by table. Have your CA/GST practitioner verify before submitting.</p>
        </>
      )}
    </div>
  );
}

// ---------- GSTR-3B ----------
export function Gstr3b() {
  const { company } = useMasters();
  const [p, setP] = useState({ kind: 'month', value: prevMonth() });
  const [open, setOpen] = useState({ igst: '', cgst: '', sgst: '' });
  const period = periodRange(p.kind, p.value);
  const { data, loading, error, reload } = useQuery(() => fetchGstData(period.from, period.to), [period.from, period.to]);
  const g = data ? buildGstr3b(data, company, { igst: Number(open.igst) || 0, cgst: Number(open.cgst) || 0, sgst: Number(open.sgst) || 0 }) : null;
  const money = (k, label) => ({ key: k, label, type: 'money' });
  return (
    <div>
      <PeriodPicker value={p} onChange={setP} />
      <div className="toolbar">
        <span className="muted">ITC balance brought forward from previous return (electronic credit ledger), if any:</span>
        {['igst', 'cgst', 'sgst'].map((h) => <Field key={h} label={h.toUpperCase()}><input className="w120 r" type="number" step="0.01" value={open[h]} onChange={(e) => setOpen({ ...open, [h]: e.target.value })} placeholder="0" /></Field>)}
      </div>
      <ErrorBox error={error} onRetry={reload} />
      {loading && <Loading />}
      {g && (
        <>
          <div className="page-actions" style={{ marginBottom: 10 }}>
            <button className="btn primary" onClick={() => downloadGstr3bExcel(g, period, company)}>⬇ GSTR-3B Excel</button>
            <button className="btn" onClick={() => pdfTables('GSTR-3B', period, [
              { title: '3.1 Outward supplies and inward supplies liable to reverse charge', head: ['Nature of supplies', 'Taxable value', 'IGST', 'CGST', 'SGST', 'Cess'], body: g.t31.map((r) => [r.desc, m(r.taxable), m(r.igst), m(r.cgst), m(r.sgst), '0.00']) },
              { title: '3.2 Inter-State supplies to unregistered persons', head: ['Place of supply', 'Taxable value', 'IGST'], body: g.t32.map((r) => [r.pos, m(r.taxable), m(r.igst)]) },
              { title: '4. Eligible ITC', head: ['Details', 'IGST', 'CGST', 'SGST', 'Cess'], body: g.t4.map((r) => [r.desc, m(r.igst), m(r.cgst), m(r.sgst), '0.00']) },
              { title: '5. Exempt, nil-rated and non-GST inward supplies', head: ['Nature', 'Inter-State', 'Intra-State'], body: g.t5.map((r) => [r.desc, m(r.inter), m(r.intra)]) },
              { title: '6.1 Payment of tax', head: ['Tax', 'Payable', 'Paid by IGST ITC', 'Paid by CGST ITC', 'Paid by SGST ITC', 'Paid in cash'], body: [...g.payment.map((r) => [r.head, m(r.payable), m(r.byIgst), m(r.byCgst), m(r.bySgst), m(r.cash)]), ['TOTAL CASH', '', '', '', '', m(g.cashTotal)]] },
            ])}>⬇ PDF</button>
            <span className="muted">GSTIN {company.gstin} • {period.label} • monthly GSTR-3B is due by the 20th of the next month</span>
          </div>
          <div className="stats">
            <div className="stat red"><div className="stat-label">Tax to pay in cash</div><div className="stat-value">₹ {m(g.cashTotal)}</div></div>
            <div className="stat"><div className="stat-label">Output tax</div><div className="stat-value">₹ {m(g.liability.igst + g.liability.cgst + g.liability.sgst)}</div></div>
            <div className="stat green"><div className="stat-label">ITC available</div><div className="stat-value">₹ {m(g.credit.igst + g.credit.cgst + g.credit.sgst)}</div></div>
            <div className="stat"><div className="stat-label">ITC carried forward</div><div className="stat-sub">IGST ₹{m(g.carryForward.igst)} • CGST ₹{m(g.carryForward.cgst)} • SGST ₹{m(g.carryForward.sgst)}</div></div>
          </div>
          {[
            ['3.1 Details of outward supplies and inward supplies liable to reverse charge', g.t31, [{ key: 'desc', label: 'Nature of supplies' }, money('taxable', 'Total taxable value'), money('igst', 'Integrated tax'), money('cgst', 'Central tax'), money('sgst', 'State/UT tax')]],
            ['3.2 Inter-State supplies made to unregistered persons', g.t32, [{ key: 'pos', label: 'Place of supply' }, money('taxable', 'Total taxable value'), money('igst', 'Integrated tax')]],
            ['4. Eligible ITC', g.t4, [{ key: 'desc', label: 'Details' }, money('igst', 'Integrated tax'), money('cgst', 'Central tax'), money('sgst', 'State/UT tax')]],
            ['5. Values of exempt, nil-rated and non-GST inward supplies', g.t5, [{ key: 'desc', label: 'Nature of supplies' }, money('inter', 'Inter-State'), money('intra', 'Intra-State')]],
            ['6.1 Payment of tax', g.payment, [{ key: 'head', label: 'Tax' }, money('payable', 'Tax payable'), money('byIgst', 'Paid through ITC: IGST'), money('byCgst', 'ITC: CGST'), money('bySgst', 'ITC: SGST'), { ...money('cash', 'Tax paid in cash'), sum: true }]],
          ].map(([t, rows, cols]) => (
            <div className="card" key={t}><h3 style={{ marginBottom: 8 }}>{t}</h3>
              <DataTable title={`GSTR-3B ${t.split(' ')[0]}`} subtitle={period.label} rows={rows.map((r, i) => ({ ...r, id: i }))} columns={cols} searchable={false} exportable={false} emptyText="Nil" /></div>
          ))}
          <p className="muted">ITC set-off follows the GST rules: IGST credit is used first (IGST → CGST → SGST), then CGST credit (CGST → IGST) and SGST credit (SGST → IGST); CGST and SGST credit cannot be used for each other. Reverse-charge, ITC reversals and interest/late fee are not calculated — add them on the portal if applicable. Verify with your CA before filing.</p>
        </>
      )}
    </div>
  );
}
