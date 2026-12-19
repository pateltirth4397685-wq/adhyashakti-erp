import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { friendlyError, qAll, rpc, useQuery } from '../lib/api';
import { DOC_TYPES, fmtDate, num, todayISO } from '../lib/format';
import { Badge, DateRange, ErrorBox, Loading, PageHeader, Tabs, useConfirm, useDateRange, useToast } from '../components/ui';
import { useMasters } from '../components/Masters';
import DataTable from '../components/DataTable';

export default function DocList() {
  const { type } = useParams();
  const meta = DOC_TYPES[type];
  const nav = useNavigate();
  const { canWrite, isAdmin } = useMasters();
  const toast = useToast();
  const confirm = useConfirm();
  const [range, setRange] = useDateRange('fy');
  const [status, setStatus] = useState('all');
  const [view, setView] = useState('list');
  const [sortBy, setSortBy] = useState(() => { try { return localStorage.getItem('aat_doc_sort') || 'no_asc'; } catch { return 'no_asc'; } });
  const changeSort = (v) => { setSortBy(v); try { localStorage.setItem('aat_doc_sort', v); } catch { /* ignore */ } };
  const { data, loading, error, reload } = useQuery(() => qAll(() => supabase.from('invoices')
    .select('id, doc_no, doc_date, due_date, ref_no, taxable_total, cgst_total, sgst_total, igst_total, grand_total, paid_amount, status, parties(name, gstin)')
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
      m[k] = m[k] || { id: k, month: k, count: 0, taxable: 0, gst: 0, total: 0, paid: 0 };
      const x = m[k];
      x.count += 1; x.taxable += num(r.taxable_total); x.gst += num(r.cgst_total) + num(r.sgst_total) + num(r.igst_total);
      x.total += num(r.grand_total); x.paid += num(r.paid_amount);
    }
    return Object.values(m).sort((a, b) => (a.month < b.month ? -1 : 1));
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
          <option value="no_asc">Number: 001 to 999</option>
          <option value="no_desc">Number: 999 to 001</option>
          <option value="date_asc">Date: old to new</option>
          <option value="date_desc">Date: new to old</option>
        </select>
        {isAdmin && cancelledCount > 0 && <button className="btn danger" onClick={delAll}>🗑 Delete cancelled ({cancelledCount})</button>}
        {canWrite && ['sale', 'purchase'].includes(type) && <Link className="btn" to={`/bill-upload?type=${type}`}>⬆ Upload bill (auto entry)</Link>}
        {canWrite && <Link className="btn primary" to={`/docs/${type}/new`}>+ New {meta.label}</Link>}
      </PageHeader>
      <Tabs tabs={[['list', 'Bill list'], ['month', 'Month-wise']]} value={view} onChange={setView} />
      <ErrorBox error={error} onRetry={reload} />
      {!loading && view === 'month' && (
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
              ...(isAdmin && cancelledCount ? [{ key: 'del', label: '', export: false, sortable: false,
                render: (r) => r.status === 'cancelled' && <button className="btn tiny danger" onClick={(e) => { e.stopPropagation(); delOne(r); }}>Delete</button> }] : []),
            ]} />
        </div>
      )}
    </div>
  );
}
