import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { friendlyError, qAll, rpc, useQuery } from '../lib/api';
import { DOC_TYPES, fmtDate, inr, num, r2, todayISO } from '../lib/format';
import { Badge, DateRange, ErrorBox, Loading, PageHeader, Tabs, useConfirm, useDateRange, useToast } from '../components/ui';
import { useMasters } from '../components/Masters';
import DataTable from '../components/DataTable';
import { PaymentForm } from './Payments';
import { downloadInvoicesZip } from '../lib/bulkPdf';

export default function DocList() {
  const { type } = useParams();
  const meta = DOC_TYPES[type];
  const nav = useNavigate();
  const { canWrite, isAdmin, partyById, itemById } = useMasters();
  const [zipBusy, setZipBusy] = useState('');
  const pdfAll = async (list, label) => {
    const ids = list.filter((r) => r.status !== 'cancelled').map((r) => r.id);
    if (!ids.length) { toast('No bills to download', 'error'); return; }
    setZipBusy('0 / ' + ids.length);
    try {
      const n = await downloadInvoicesZip({ ids, title: label, partyById, itemById, onProgress: (d, t) => setZipBusy(d + ' / ' + t) });
      toast(n + ' PDF downloaded in one ZIP file');
    } catch (e) { toast(friendlyError(e), 'error'); }
    setZipBusy('');
  };
  const toast = useToast();
  const confirm = useConfirm();
  const [range, setRange] = useDateRange('fy');
  const [status, setStatus] = useState('all');
  const [view, setView] = useState(() => (['sale', 'purchase'].includes(type) ? 'month' : 'list'));
  const [payFor, setPayFor] = useState(null);
  const [openMonths, setOpenMonths] = useState({});
  const toggleMonth = (k) => setOpenMonths((o) => ({ ...o, [k]: !o[k] }));
  const [sortBy, setSortBy] = useState(() => { try { return localStorage.getItem('aat_doc_sort') || 'no_asc'; } catch { return 'no_asc'; } });
  const changeSort = (v) => { setSortBy(v); try { localStorage.setItem('aat_doc_sort', v); } catch { /* ignore */ } };
  const { data, loading, error, reload } = useQuery(() => qAll(() => supabase.from('invoices')
    .select('id, party_id, doc_no, doc_date, due_date, ref_no, taxable_total, cgst_total, sgst_total, igst_total, grand_total, paid_amount, status, parties(name, gstin)')
    .eq('doc_type', type).gte('doc_date', range.from).lte('doc_date', range.to)
    .order('doc_date', { ascending: false }).order('doc_no', { ascending: false })), [type, range.from, range.to]);
  const today = todayISO();
  const noCmp = (a, b) => String(a.doc_no || '').localeCompare(String(b.doc_no || ''), 'en', { numeric: true, sensitivity: 'base' });
  const dateCmp = (a, b) => (a.doc_date < b.doc_date ? -1 : a.doc_date > b.doc_date ? 1 : noCmp(a, b));
  const sorters = { no_asc: noCmp, no_desc: (a, b) => noCmp(b, a), date_asc: dateCmp, date_desc: (a, b) => dateCmp(b, a) };
  const rows = (data || []).filter((r) => {
    if (status === 'all') return true;
    if (status === 'pending') return ['open', 'partial'].includes(r.status);
    if (status === 'overdue') return ['open', 'partial'].includes(r.status) && r.due_date && r.due_date < today;
    return r.status === status;
  }).sort(sorters[sortBy] || noCmp);
  const money = meta?.accounting;
  const months = useMemo(() => {
    const m = {};
    for (const r of data || []) {
      if (r.status === 'cancelled') continue;
      const k = String(r.doc_date).slice(0, 7);
      m[k] = m[k] || { id: k, month: k, count: 0, taxable: 0, gst: 0, total: 0, paid: 0, bills: [] };
      const x = m[k];
      x.bills.push(r);
      x.count += 1; x.taxable += num(r.taxable_total); x.gst += num(r.cgst_total) + num(r.sgst_total) + num(r.igst_total);
      x.total += num(r.grand_total); x.paid += num(r.paid_amount);
    }
    const nc = (a, b) => String(a.doc_no || '').localeCompare(String(b.doc_no || ''), 'en', { numeric: true, sensitivity: 'base' });
    Object.values(m).forEach((x) => x.bills.sort((a, b) => (a.doc_date < b.doc_date ? -1 : a.doc_date > b.doc_date ? 1 : nc(a, b))));
    return Object.values(m).sort((a, b) => (a.month < b.month ? 1 : -1)); // latest month first
  }, [data]);
  if (!meta) return <div className="error-box">Unknown document type</div>;
  const monthLabel = (k) => new Date(k + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
  const openMonth = (k) => {
    const [y, mo] = k.split('-').map(Number);
    const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    setRange({ from: `${k}-01`, to: `${k}-${String(last).padStart(2, '0')}` });
    setView('list');
  };
  const cancelledCount = (data || []).filter((r) => r.status === 'cancelled').length;
  const payDir = ['sale', 'purchase_return'].includes(type) ? 'in' : 'out';
  const canPay = canWrite && ['sale', 'purchase'].includes(type);
  const delSale = async (r) => {
    if (!(await confirm({ title: `Delete ${r.doc_no} permanently?`, danger: true, confirmText: 'Delete invoice',
      message: 'This sale invoice and all its ledger / GST / stock entries will be removed for ever. Payments linked to it stay saved as advance (on-account) for the party. This cannot be undone.' }))) return;
    try {
      if (r.status !== 'cancelled') await rpc('cancel_invoice', { p_id: r.id, p_reason: 'Deleted by user' });
      await rpc('delete_cancelled_invoice', { p_id: r.id });
      toast(`${r.doc_no} deleted`); reload();
    } catch (e) { toast(friendlyError(e), 'error'); }
  };
  const delOne = async (r) => {
    if (!(await confirm({ title: `Delete ${r.doc_no} permanently?`, danger: true, confirmText: 'Delete permanently',
      message: 'This cancelled document and all its ledger / GST / stock entries will be removed for ever. This cannot be undone.' }))) return;
    try { await rpc('delete_cancelled_invoice', { p_id: r.id }); toast(`${r.doc_no} deleted`); reload(); } catch (e) { toast(friendlyError(e), 'error'); }
  };
  const delAll = async () => {
    if (!(await confirm({ title: `Delete all ${cancelledCount} cancelled ${meta.plural.toLowerCase()}?`, danger: true, confirmText: 'Delete all cancelled',
      message: 'All CANCELLED documents of this type (all dates) will be removed permanently with their entries. Active documents are not touched.' }))) return;
    try { const nDel = await rpc('delete_all_cancelled', { p_doc_type: type }); toast(`${nDel} cancelled document(s) deleted`); reload(); } catch (e) { toast(friendlyError(e), 'error'); }
  };
  return (
    <div>
      <PageHeader title={meta.plural} sub={`${fmtDate(range.from)} to ${fmtDate(range.to)}`}>
        <DateRange value={range} onChange={setRange} />
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="all">All status</option>
          {money && <><option value="pending">Pending</option><option value="overdue">Overdue</option><option value="open">Unpaid</option>
            <option value="partial">Partly paid</option><option value="paid">Paid</option></>}
          {type === 'quotation' && <><option value="sent">Sent</option><option value="accepted">Accepted</option><option value="rejected">Rejected</option><option value="converted">Converted</option></>}
          {type === 'delivery_challan' && <><option value="open">Open</option><option value="delivered">Delivered</option><option value="converted">Invoiced</option></>}
          <option value="cancelled">Cancelled</option>
        </select>
        <select value={sortBy} onChange={(e) => changeSort(e.target.value)} title="Sort bills">
          <option value="no_asc">Number: 001 → 999</option>
          <option value="no_desc">Number: 999 → 001</option>
          <option value="date_asc">Date: old → new</option>
          <option value="date_desc">Date: new → old</option>
        </select>
        {isAdmin && cancelledCount > 0 && <button className="btn danger" onClick={delAll}>🗑 Delete cancelled ({cancelledCount})</button>}
        {['sale', 'purchase', 'sale_return', 'purchase_return'].includes(type) && (
          <button className="btn" disabled={!!zipBusy} onClick={() => pdfAll(rows, `${meta.plural} ${range.from} to ${range.to}`)} title="Every bill in this list as PDF, in one ZIP file">
            {zipBusy ? 'Making PDFs ' + zipBusy : 'Download all PDF'}
          </button>
        )}
        {canWrite && ['sale', 'purchase'].includes(type) && <Link className="btn" to={`/bill-upload?type=${type}`}>⬆ Upload bill (auto entry)</Link>}
        {canWrite && <Link className="btn primary" to={`/docs/${type}/new`}>+ New {meta.label}</Link>}
      </PageHeader>
      <Tabs tabs={[['list', 'Bill list'], ['month', 'Month-wise']]} value={view} onChange={setView} />
      <ErrorBox error={error} onRetry={reload} />
      {!loading && view === 'month' && (
        <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
          {months.length === 0 && <div className="empty">No bills in this period.</div>}
          {months.map((m) => {
            const open = !!openMonths[m.month];
            return (
              <div key={m.month} style={{ borderBottom: '1px solid #e6eaf0' }}>
                <div role="button" tabIndex={0} onClick={() => toggleMonth(m.month)} onKeyDown={(e) => { if (e.key === 'Enter') toggleMonth(m.month); }}
                  style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '16px 20px', cursor: 'pointer', background: open ? '#f1f4f9' : '#fff' }}>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="3" y="4" width="18" height="18" rx="2" /><line x1="16" y1="2" x2="16" y2="6" /><line x1="8" y1="2" x2="8" y2="6" /><line x1="3" y1="10" x2="21" y2="10" />
                  </svg>
                  <b style={{ fontSize: 16 }}>{monthLabel(m.month)}</b>
                  <span className="muted">({m.count})</span>
                  <span style={{ flex: 1 }} />
                  <b style={{ fontSize: 16 }}>{'\u20B9'}{inr(m.total)}</b>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" style={{ transform: open ? 'rotate(90deg)' : 'none', transition: 'transform .15s' }} aria-hidden="true"><polyline points="9 6 15 12 9 18" /></svg>
                </div>
                {open && (
                  <div style={{ padding: '0 20px 14px', background: '#f8fafc' }}>
                    <div className="dt-wrap"><table className="table">
                      <thead><tr><th>Date</th><th>Number</th><th>{meta.partyType === 'supplier' ? 'Supplier' : 'Customer'}</th><th className="r">Taxable</th><th className="r">GST</th><th className="r">Total</th>{money && <><th className="r">{type.endsWith('return') ? 'Adjusted' : 'Paid'}</th><th className="r">Balance</th></>}<th>Status</th></tr></thead>
                      <tbody>
                        {m.bills.map((r) => (
                          <tr key={r.id} style={{ cursor: 'pointer' }} onClick={() => nav(`/docs/${type}/${r.id}`)}>
                            <td>{fmtDate(r.doc_date)}</td><td><b>{r.doc_no}</b></td><td>{r.parties?.name}</td>
                            <td className="r">{inr(r.taxable_total)}</td><td className="r">{inr(num(r.cgst_total) + num(r.sgst_total) + num(r.igst_total))}</td>
                            <td className="r"><b>{inr(r.grand_total)}</b></td>
                            {money && <><td className="r">{inr(r.paid_amount)}</td><td className="r">{inr(num(r.grand_total) - num(r.paid_amount))}</td></>}
                            <td><Badge status={r.status} /></td>
                          </tr>
                        ))}
                        <tr style={{ fontWeight: 700 }}><td colSpan={3}>Total {monthLabel(m.month)}</td><td className="r">{inr(m.taxable)}</td><td className="r">{inr(m.gst)}</td><td className="r">{inr(m.total)}</td>
                          {money && <><td className="r">{inr(m.paid)}</td><td className="r">{inr(m.total - m.paid)}</td></>}<td /></tr>
                      </tbody>
                    </table></div>
                    <button className="btn small" style={{ marginTop: 8 }} onClick={() => openMonth(m.month)}>Open in bill list (Excel / PDF)</button>{' '}
                    <button className="btn small primary" style={{ marginTop: 8 }} disabled={!!zipBusy} onClick={() => pdfAll(m.bills, `${meta.plural} ${monthLabel(m.month)}`)}>
                      {zipBusy ? 'Making PDFs ' + zipBusy : `Download ${monthLabel(m.month)} PDF`}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
          {months.length > 0 && (
            <div style={{ display: 'flex', padding: '14px 20px', fontWeight: 700, background: '#f1f4f9' }}>
              <span>Total ({months.reduce((a, x) => a + x.count, 0)} bills)</span><span style={{ flex: 1 }} /><span>{'\u20B9'}{inr(months.reduce((a, x) => a + x.total, 0))}</span>
            </div>
          )}
        </div>
      )}
      {false && !loading && view === 'month' && (
        <div className="card">
          <DataTable title={`${meta.plural} - Month-wise`} subtitle={`${fmtDate(range.from)} to ${fmtDate(range.to)}`} rows={months} searchable={false}
            onRowClick={(r) => openMonth(r.month)} emptyText="No bills in this period."
            columns={[
              { key: 'month', label: 'Month (click to see bills)', value: (r) => monthLabel(r.month) },
              { key: 'count', label: 'Bills', align: 'right', sum: true, type: 'qty' },
              { key: 'taxable', label: 'Taxable', type: 'money', sum: true },
              { key: 'gst', label: 'GST', type: 'money', sum: true },
              { key: 'total', label: 'Total', type: 'money', sum: true },
              ...(money ? [{ key: 'paid', label: type.endsWith('return') ? 'Adjusted' : 'Paid', type: 'money', sum: true },
                { key: 'bal', label: 'Balance', type: 'money', sum: true, value: (r) => r.total - r.paid }] : []),
            ]} />
          <p className="muted">Cancelled bills are not counted. Click a month to open its bills.</p>
        </div>
      )}
      {payFor && (
        <PaymentForm direction={payDir} initial={{ party_id: payFor.party_id, amount: r2(num(payFor.grand_total) - num(payFor.paid_amount)), allocations: { [payFor.id]: r2(num(payFor.grand_total) - num(payFor.paid_amount)) } }}
          onClose={() => setPayFor(null)} onSaved={() => { setPayFor(null); reload(); }} />
      )}
      {loading ? <Loading /> : view === 'list' && (
        <div className="card">
          <DataTable title={meta.plural} subtitle={`${fmtDate(range.from)} to ${fmtDate(range.to)}`} rows={rows}
            onRowClick={(r) => nav(`/docs/${type}/${r.id}`)} rowClass={(r) => (r.status === 'cancelled' ? 'cancelled' : '')}
            columns={[
              { key: 'doc_date', label: 'Date', type: 'date' },
              { key: 'doc_no', label: 'Number' },
              { key: 'party', label: meta.partyType === 'supplier' ? 'Supplier' : 'Customer', value: (r) => r.parties?.name },
              { key: 'ref_no', label: type === 'purchase' ? 'Supplier Bill No' : 'Ref' },
              { key: 'taxable_total', label: 'Taxable', type: 'money', sum: true, value: (r) => (r.status === 'cancelled' ? 0 : r.taxable_total) },
              { key: 'tax', label: 'GST', type: 'money', sum: true, value: (r) => (r.status === 'cancelled' ? 0 : num(r.cgst_total) + num(r.sgst_total) + num(r.igst_total)) },
              { key: 'grand_total', label: 'Total', type: 'money', sum: true, value: (r) => (r.status === 'cancelled' ? 0 : r.grand_total) },
              ...(money ? [
                { key: 'paid_amount', label: type.endsWith('return') ? 'Adjusted' : 'Paid', type: 'money', sum: true, value: (r) => (r.status === 'cancelled' ? 0 : r.paid_amount) },
                { key: 'bal', label: 'Balance', type: 'money', sum: true, value: (r) => (r.status === 'cancelled' ? 0 : num(r.grand_total) - num(r.paid_amount)) },
                { key: 'due_date', label: 'Due', type: 'date' },
              ] : []),
              { key: 'status', label: 'Status', value: (r) => r.status, render: (r) => <Badge status={r.status} /> },
              ...(canPay ? [{ key: 'pay', label: '', export: false, sortable: false,
                render: (r) => !['cancelled', 'paid'].includes(r.status) && num(r.grand_total) - num(r.paid_amount) > 0.009
                  && <button className="btn tiny primary" onClick={(e) => { e.stopPropagation(); setPayFor(r); }}>{payDir === 'in' ? 'Payment In' : 'Payment Out'}</button> }] : []),
              ...((isAdmin && (cancelledCount || type === 'sale')) ? [{ key: 'del', label: '', export: false, sortable: false,
                render: (r) => (r.status === 'cancelled' || type === 'sale')
                  && <button className="btn tiny danger" onClick={(e) => { e.stopPropagation(); if (type === 'sale') delSale(r); else delOne(r); }}>Delete</button> }] : []),
            ]} />
        </div>
      )}
    </div>
  );
}
