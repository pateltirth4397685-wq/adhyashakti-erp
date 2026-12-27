import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { friendlyError, newId, q, qAll, rpc, useQuery } from '../lib/api';
import { DOC_TYPES, fmtDate, fmtDateTime, inr, num, PAY_MODES, r2, todayISO } from '../lib/format';
import { paymentPdf } from '../lib/pdf';
import { downloadPaymentsZip } from '../lib/bulkPdf';
import { uploadFiles } from '../lib/storage';
import { Badge, DateRange, ErrorBox, Field, FilePicker, Loading, Modal, PageHeader, useConfirm, useDateRange, useToast } from '../components/ui';
import { AccountSelect, PartySelect, useMasters } from '../components/Masters';
import DataTable from '../components/DataTable';
import Attachments from '../components/Attachments';

const pendingTypes = (dir) => (dir === 'in' ? ['sale', 'purchase_return'] : ['purchase', 'sale_return']);

export function PaymentForm({ direction, initial = {}, onClose, onSaved, lockAmount, lockAccount }) {
  const { cashBank, partyById } = useMasters();
  const toast = useToast();
  const confirm = useConfirm();
  const reqId = useRef(newId());
  const [busy, setBusy] = useState(false);
  const [files, setFiles] = useState([]);
  const [docs, setDocs] = useState([]);
  const defaultAcc = cashBank.find((a) => a.subtype === 'bank') || cashBank[0];
  const [f, setF] = useState({
    pay_date: initial.pay_date || todayISO(), party_id: initial.party_id || null, account_id: initial.account_id || defaultAcc?.id || null,
    mode: initial.mode || 'neft', reference_no: initial.reference_no || '', cheque_no: '', cheque_date: '', amount: initial.amount ?? '', notes: initial.notes || '',
  });
  const [alloc, setAlloc] = useState(initial.allocations || {});
  const [autoMark, setAutoMark] = useState(true);
  const toggleFull = (d, on) => {
    const bal = r2(num(d.grand_total) - num(d.paid_amount));
    const next = { ...alloc };
    if (on) next[d.id] = bal; else delete next[d.id];
    setAlloc(next);
    const tot = r2(Object.values(next).reduce((a, v) => a + num(v), 0));
    if (on && num(f.amount) < tot) set('amount', tot);
  };
  const set = (k, v) => setF((s) => ({ ...s, [k]: v }));

  useEffect(() => {
    if (!f.party_id) { setDocs([]); return; }
    q(supabase.from('invoices').select('id, doc_no, doc_type, doc_date, due_date, grand_total, paid_amount').eq('party_id', f.party_id)
      .in('doc_type', pendingTypes(direction)).in('status', ['open', 'partial']).order('doc_date'))
      .then(setDocs).catch((e) => toast(friendlyError(e), 'error'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [f.party_id, direction]);

  const allocated = useMemo(() => r2(Object.values(alloc).reduce((a, v) => a + num(v), 0)), [alloc]);
  const advance = r2(num(f.amount) - allocated);
  const autoAllocate = () => {
    let left = num(f.amount);
    const next = {};
    for (const d of docs) {
      if (left <= 0) break;
      const bal = r2(num(d.grand_total) - num(d.paid_amount));
      const a = Math.min(bal, left);
      if (a > 0) { next[d.id] = r2(a); left = r2(left - a); }
    }
    setAlloc(next);
  };
  const acc = cashBank.find((a) => a.id === f.account_id);

  const save = async (allowDup = false) => {
    if (!f.party_id) { toast('Select a party', 'error'); return; }
    if (!(num(f.amount) > 0)) { toast('Enter amount', 'error'); return; }
    if (!f.account_id) { toast('Select cash/bank account', 'error'); return; }
    if (advance < -0.001) { toast('Allocated amount is more than the payment amount', 'error'); return; }
    for (const d of docs) if (num(alloc[d.id]) > r2(num(d.grand_total) - num(d.paid_amount)) + 0.001) { toast(`Allocation for ${d.doc_no} exceeds its balance`, 'error'); return; }
    setBusy(true);
    try {
      const res = await rpc('save_payment', { p: {
        client_request_id: reqId.current, direction, pay_date: f.pay_date, party_id: f.party_id, account_id: f.account_id,
        mode: acc?.subtype === 'cash' ? 'cash' : f.mode, reference_no: f.reference_no, cheque_no: f.cheque_no, cheque_date: f.cheque_date || null,
        amount: num(f.amount), notes: f.notes, bank_line_id: initial.bank_line_id || null, allow_duplicate_ref: allowDup,
        allocations: Object.entries(alloc).filter(([, v]) => num(v) > 0).map(([invoice_id, amount]) => ({ invoice_id, amount: num(amount) })),
        auto_allocate: autoMark && allocated === 0,
      } });
      if (files.length) {
        try { await uploadFiles(files, { category: direction === 'in' ? 'payment_receipt' : 'payment_proof', entityType: 'payment', entityId: res.id, partyId: f.party_id }); }
        catch (e) { toast('Saved, but upload failed: ' + friendlyError(e), 'error'); }
      }
      toast(`${direction === 'in' ? 'Receipt' : 'Payment'} ${res.voucher_no} saved`);
      onSaved?.(res);
    } catch (e) {
      setBusy(false);
      if (e.code === 'DUPLICATE_REFERENCE') {
        if (await confirm({ title: 'Duplicate reference', message: `${e.message}.\n\nSave this entry anyway?`, confirmText: 'Save anyway' })) save(true);
        return;
      }
      toast(friendlyError(e), 'error');
    }
  };

  const party = partyById[f.party_id];
  return (
    <Modal title={direction === 'in' ? 'Payment In (Receipt)' : 'Payment Out'} onClose={onClose} width={900}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={() => save(false)}>{busy ? 'Saving…' : 'Save'}</button></>}>
      <div className="form-grid">
        <Field label={direction === 'in' ? 'Received from' : 'Paid to'} required span={2}>
          <PartySelect value={f.party_id} onChange={(v) => { set('party_id', v); setAlloc({}); }} />
        </Field>
        <Field label="Date" required><input type="date" value={f.pay_date} onChange={(e) => set('pay_date', e.target.value)} /></Field>
        <Field label="Amount (₹)" required><input type="number" step="0.01" min="0" value={f.amount} disabled={lockAmount} onChange={(e) => set('amount', e.target.value)} /></Field>
        <Field label={direction === 'in' ? 'Deposit to' : 'Paid from'} required><AccountSelect value={f.account_id} onChange={(v) => set('account_id', v)} disabled={lockAccount} /></Field>
        {acc?.subtype !== 'cash' && <Field label="Mode"><select value={f.mode} onChange={(e) => set('mode', e.target.value)}>{PAY_MODES.filter(([k]) => k !== 'cash').map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>}
        {acc?.subtype !== 'cash' && <Field label="UTR / Reference no."><input value={f.reference_no} onChange={(e) => set('reference_no', e.target.value)} /></Field>}
        {f.mode === 'cheque' && <><Field label="Cheque no."><input value={f.cheque_no} onChange={(e) => set('cheque_no', e.target.value)} /></Field>
          <Field label="Cheque date"><input type="date" value={f.cheque_date} onChange={(e) => set('cheque_date', e.target.value)} /></Field></>}
        <Field label="Notes" span={2}><input value={f.notes} onChange={(e) => set('notes', e.target.value)} /></Field>
      </div>
      {party && (
        <div className="card inner">
          <div className="card-head"><h3>Adjust against pending bills</h3>{docs.length > 0 && <button className="btn small" onClick={autoAllocate}>Auto adjust (oldest first)</button>}</div>
          {docs.length === 0 ? <div className="muted">No pending bills — full amount will be saved as advance / on-account.</div> : (
            <table className="table">
              <thead><tr><th>Paid in full</th><th>Document</th><th>Date</th><th>Due</th><th className="r">Total</th><th className="r">Balance</th><th className="r">Adjust now</th></tr></thead>
              <tbody>{docs.map((d) => {
                const bal = r2(num(d.grand_total) - num(d.paid_amount));
                return (
                  <tr key={d.id}><td><input type="checkbox" checked={r2(num(alloc[d.id])) >= bal && bal > 0} onChange={(e) => toggleFull(d, e.target.checked)} /></td><td>{DOC_TYPES[d.doc_type].label} {d.doc_no}</td><td>{fmtDate(d.doc_date)}</td><td>{fmtDate(d.due_date)}</td>
                    <td className="r">{inr(d.grand_total)}</td><td className="r">{inr(bal)}</td>
                    <td className="r"><input className="w100 r" type="number" step="0.01" min="0" max={bal} value={alloc[d.id] ?? ''}
                      onChange={(e) => setAlloc({ ...alloc, [d.id]: e.target.value })} />
                      <button className="btn tiny" onClick={() => setAlloc({ ...alloc, [d.id]: Math.min(bal, r2(num(alloc[d.id]) + Math.max(advance, 0))) })}>Fill</button></td></tr>
                );
              })}</tbody>
            </table>
          )}
          {docs.length > 0 && <label className="check"><input type="checkbox" checked={autoMark} onChange={(e) => setAutoMark(e.target.checked)} /> If no bill is ticked, adjust this payment against the oldest pending bills automatically (bill status becomes Paid / Partly paid)</label>}
          <div className="alloc-summary">Adjusted: <b>₹ {inr(allocated)}</b> &nbsp; | &nbsp; Advance / on-account: <b className={advance < 0 ? 'neg' : ''}>₹ {inr(advance)}</b></div>
        </div>
      )}
      <FilePicker files={files} onChange={setFiles} label={direction === 'in' ? 'Upload receipt' : 'Upload payment proof'} />
    </Modal>
  );
}

export function PaymentList() {
  const { dir } = useParams();
  const [sp, setSp] = useSearchParams();
  const nav = useNavigate();
  const { canWrite, partyById, accountById } = useMasters();
  const [range, setRange] = useDateRange('fy');
  const toastL = useToast();
  const [zipBusy, setZipBusy] = useState('');
  const pdfAll = async () => {
    const ids = (data || []).filter((r) => r.status !== 'cancelled').map((r) => r.id);
    if (!ids.length) { toastL('No vouchers to download', 'error'); return; }
    setZipBusy('0 / ' + ids.length);
    try {
      const n = await downloadPaymentsZip({ ids, title: `${dir === 'in' ? 'Payment In' : 'Payment Out'} ${range.from} to ${range.to}`, partyById, accountById,
        onProgress: (d, t) => setZipBusy(d + ' / ' + t) });
      toastL(n + ' PDF downloaded in one ZIP file');
    } catch (e) { toastL(friendlyError(e), 'error'); }
    setZipBusy('');
  };
  const [form, setForm] = useState(sp.get('new') ? { party_id: sp.get('party') } : null);
  useEffect(() => { if (sp.get('new')) setForm({ party_id: sp.get('party') }); }, [sp, dir]);
  const { data, loading, error, reload } = useQuery(() => qAll(() => supabase.from('payments')
    .select('*, parties(name), accounts(name)').eq('direction', dir).gte('pay_date', range.from).lte('pay_date', range.to)
    .order('pay_date', { ascending: false }).order('voucher_no', { ascending: false })), [dir, range.from, range.to]);
  const title = dir === 'in' ? 'Payment In (Receipts)' : 'Payment Out';
  return (
    <div>
      <PageHeader title={title}>
        <DateRange value={range} onChange={setRange} />
        <button className="btn" disabled={!!zipBusy} onClick={pdfAll} title="Every voucher in this list as PDF, in one ZIP file">{zipBusy ? 'Making PDFs ' + zipBusy : 'Download all PDF'}</button>
        {canWrite && <Link className="btn" to={`/bank-import?tab=bulk&flow=${dir}`}>⬆ From bank statement</Link>}
        {canWrite && <button className="btn primary" onClick={() => setForm({})}>+ New {dir === 'in' ? 'Receipt' : 'Payment'}</button>}
      </PageHeader>
      <ErrorBox error={error} onRetry={reload} />
      {loading ? <Loading /> : (
        <div className="card">
          <DataTable title={title} subtitle={`${fmtDate(range.from)} to ${fmtDate(range.to)}`} rows={data || []} onRowClick={(r) => nav(`/payments/${dir}/${r.id}`)}
            rowClass={(r) => (r.status === 'cancelled' ? 'cancelled' : '')}
            columns={[
              { key: 'pay_date', label: 'Date', type: 'date' }, { key: 'voucher_no', label: 'Voucher' },
              { key: 'party', label: 'Party', value: (r) => r.parties?.name }, { key: 'acc', label: 'Account', value: (r) => r.accounts?.name },
              { key: 'mode', label: 'Mode', value: (r) => String(r.mode).toUpperCase() }, { key: 'reference_no', label: 'UTR / Ref' },
              { key: 'amount', label: 'Amount', type: 'money', sum: true, value: (r) => (r.status === 'cancelled' ? 0 : r.amount) },
              { key: 'adv', label: 'Unadjusted', type: 'money', sum: true, value: (r) => (r.status === 'cancelled' ? 0 : num(r.amount) - num(r.allocated_amount)) },
              { key: 'rec', label: 'Bank', value: (r) => (r.bank_line_id ? 'Reconciled' : '') },
              { key: 'status', label: 'Status', render: (r) => <Badge status={r.status} /> },
            ]} />
        </div>
      )}
      {form && <PaymentForm direction={dir} initial={form} onClose={() => { setForm(null); setSp({}); }}
        onSaved={(res) => { setForm(null); setSp({}); nav(`/payments/${dir}/${res.id}`); }} />}
    </div>
  );
}

export function PaymentView() {
  const { dir, id } = useParams();
  const nav = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const { partyById, accountById, canWrite, isAdmin } = useMasters();
  const [allocOpen, setAllocOpen] = useState(false);
  const { data, loading, error, reload } = useQuery(async () => {
    const pay = await q(supabase.from('payments').select('*').eq('id', id).single());
    const allocs = await q(supabase.from('allocations').select('*, invoice:invoices(id, doc_no, doc_type, doc_date, grand_total)').eq('source_type', 'payment').eq('source_id', id));
    return { pay, allocs };
  }, [id]);
  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  const { pay, allocs } = data;
  const party = partyById[pay.party_id];
  const account = accountById[pay.account_id];
  const unalloc = r2(num(pay.amount) - num(pay.allocated_amount));
  const cancel = async () => {
    const reason = await confirm({ title: `Cancel ${pay.voucher_no}?`, danger: true, prompt: 'Reason', confirmText: 'Cancel voucher',
      message: 'A reversal entry will be posted. Invoices settled by this voucher become unpaid again and any bank reconciliation link is removed.' });
    if (!reason) return;
    try { await rpc('cancel_payment', { p_id: id, p_reason: reason }); toast('Voucher cancelled'); reload(); } catch (e) { toast(friendlyError(e), 'error'); }
  };
  const removeAlloc = async (a) => {
    if (!(await confirm({ message: `Remove adjustment against ${a.invoice?.doc_no}?`, confirmText: 'Remove' }))) return;
    try { await rpc('remove_allocation', { p_allocation: a.id }); reload(); } catch (e) { toast(friendlyError(e), 'error'); }
  };
  return (
    <div>
      <PageHeader title={`${dir === 'in' ? 'Receipt' : 'Payment'} ${pay.voucher_no}`} sub={<><Badge status={pay.status} /> {party?.name} • {fmtDate(pay.pay_date)}</>}>
        <button className="btn" onClick={() => paymentPdf({ pay, party, account, allocations: allocs })}>⬇ Voucher PDF</button>
        <button className="btn" onClick={() => paymentPdf({ pay, party, account, allocations: allocs, mode: 'print' })}>🖨 Print</button>
        {canWrite && pay.status === 'active' && unalloc > 0 && <button className="btn primary" onClick={() => setAllocOpen(true)}>Adjust advance</button>}
        {canWrite && pay.status === 'active' && <button className="btn danger" onClick={cancel}>Cancel</button>}
        {isAdmin && pay.status === 'cancelled' && <button className="btn danger" onClick={async () => {
          if (!(await confirm({ title: `Delete ${pay.voucher_no} permanently?`, danger: true, confirmText: 'Delete permanently', message: 'This cancelled voucher and its entries will be removed for ever.' }))) return;
          try { await rpc('delete_cancelled_payment', { p_id: id }); toast('Deleted'); nav(`/payments/${dir}`); } catch (e) { toast(friendlyError(e), 'error'); }
        }}>🗑 Delete permanently</button>}
        <button className="btn" onClick={() => nav(`/payments/${dir}`)}>Back</button>
      </PageHeader>
      {pay.status === 'cancelled' && <div className="error-box">Cancelled {fmtDateTime(pay.cancelled_at)} — {pay.cancel_reason}</div>}
      <div className="grid-3">
        <div className="card kv">
          <div><span>Party</span><Link to={`/parties/${pay.party_id}`}>{party?.name}</Link></div>
          <div><span>Amount</span><b>₹ {inr(pay.amount)}</b></div>
          <div><span>Adjusted</span>₹ {inr(pay.allocated_amount)}</div>
          <div><span>Advance / on-account</span>₹ {inr(unalloc)}</div>
        </div>
        <div className="card kv">
          <div><span>Account</span>{account?.name}</div>
          <div><span>Mode</span>{String(pay.mode).toUpperCase()}</div>
          <div><span>UTR / Ref</span>{pay.reference_no || '-'}</div>
          {pay.cheque_no && <div><span>Cheque</span>{pay.cheque_no} {fmtDate(pay.cheque_date)}</div>}
          <div><span>Bank reconciliation</span>{pay.bank_line_id ? '✔ Matched with statement' : 'Not yet matched'}</div>
        </div>
        <div className="card kv"><div><span>Notes</span>{pay.notes || '-'}</div><div><span>Created</span>{fmtDateTime(pay.created_at)}</div></div>
      </div>
      <div className="card">
        <div className="card-head"><h3>Adjusted against</h3></div>
        <table className="table"><thead><tr><th>Document</th><th>Date</th><th className="r">Doc total</th><th className="r">Adjusted</th><th /></tr></thead>
          <tbody>{allocs.map((a) => (
            <tr key={a.id}><td><Link to={`/docs/${a.invoice.doc_type}/${a.invoice.id}`}>{DOC_TYPES[a.invoice.doc_type].label} {a.invoice.doc_no}</Link></td>
              <td>{fmtDate(a.invoice.doc_date)}</td><td className="r">{inr(a.invoice.grand_total)}</td><td className="r">{inr(a.amount)}</td>
              <td>{canWrite && pay.status === 'active' && <button className="btn tiny" onClick={() => removeAlloc(a)}>Remove</button>}</td></tr>))}
            {allocs.length === 0 && <tr><td colSpan={5} className="muted">Not adjusted against any bill (advance / on-account).</td></tr>}
          </tbody></table>
      </div>
      <Attachments entityType="payment" entityId={id} partyId={pay.party_id} category={dir === 'in' ? 'payment_receipt' : 'payment_proof'} />
      {allocOpen && <AllocateModal pay={pay} unalloc={unalloc} onClose={() => setAllocOpen(false)} onDone={() => { setAllocOpen(false); reload(); }} />}
    </div>
  );
}

function AllocateModal({ pay, unalloc, onClose, onDone }) {
  const toast = useToast();
  const [vals, setVals] = useState({});
  const [busy, setBusy] = useState(false);
  const { data: docs } = useQuery(() => q(supabase.from('invoices').select('id, doc_no, doc_type, doc_date, grand_total, paid_amount').eq('party_id', pay.party_id)
    .in('doc_type', pendingTypes(pay.direction)).in('status', ['open', 'partial']).order('doc_date')), [pay.id]);
  const total = Object.values(vals).reduce((a, v) => a + num(v), 0);
  const save = async () => {
    if (total > unalloc + 0.001) { toast('Total exceeds unadjusted amount', 'error'); return; }
    setBusy(true);
    try {
      for (const [inv, amt] of Object.entries(vals)) if (num(amt) > 0) await rpc('allocate_payment', { p_payment: pay.id, p_invoice: inv, p_amount: num(amt) });
      toast('Adjusted'); onDone();
    } catch (e) { toast(friendlyError(e), 'error'); setBusy(false); }
  };
  return (
    <Modal title={`Adjust advance ₹ ${inr(unalloc)}`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Close</button><button className="btn primary" disabled={busy} onClick={save}>Save adjustment</button></>}>
      <table className="table"><thead><tr><th>Document</th><th>Date</th><th className="r">Balance</th><th className="r">Adjust</th></tr></thead>
        <tbody>{(docs || []).map((d) => (
          <tr key={d.id}><td>{d.doc_no}</td><td>{fmtDate(d.doc_date)}</td><td className="r">{inr(d.grand_total - d.paid_amount)}</td>
            <td className="r"><input className="w100 r" type="number" step="0.01" value={vals[d.id] || ''} onChange={(e) => setVals({ ...vals, [d.id]: e.target.value })} /></td></tr>))}
          {docs && docs.length === 0 && <tr><td colSpan={4} className="muted">No pending bills for this party.</td></tr>}
        </tbody></table>
      <div className="alloc-summary">Selected ₹ {inr(total)} of ₹ {inr(unalloc)}</div>
    </Modal>
  );
}
