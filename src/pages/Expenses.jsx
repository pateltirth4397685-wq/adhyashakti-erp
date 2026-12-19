import { useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { friendlyError, newId, q, qAll, rpc, useQuery } from '../lib/api';
import { fmtDate, GST_RATES, inr, num, PAY_MODES, r2, todayISO } from '../lib/format';
import { uploadFiles } from '../lib/storage';
import { Badge, DateRange, ErrorBox, Field, FilePicker, Loading, Modal, PageHeader, useConfirm, useDateRange, useToast } from '../components/ui';
import { AccountSelect, PartySelect, useMasters } from '../components/Masters';
import DataTable from '../components/DataTable';
import Attachments from '../components/Attachments';

export function ExpenseForm({ expense, initial = {}, onClose, onSaved, lockAmount, lockAccount }) {
  const { categories, cashBank } = useMasters();
  const toast = useToast();
  const reqId = useRef(newId());
  const [busy, setBusy] = useState(false);
  const [files, setFiles] = useState([]);
  const catByName = (n) => categories.find((c) => c.name === n)?.id;
  const [f, setF] = useState(() => (expense ? {
    exp_date: expense.exp_date, category_id: expense.category_id, paid_to: expense.paid_to, party_id: expense.party_id, description: expense.description || '',
    bill_no: expense.bill_no || '', amount: expense.amount, gst_rate: num(expense.gst_rate), is_igst: expense.is_igst, itc_eligible: expense.itc_eligible,
    payment_status: expense.payment_status, account_id: expense.account_id, mode: expense.mode || 'cash', reference_no: expense.reference_no || '', remarks: expense.remarks || '',
  } : {
    exp_date: initial.exp_date || todayISO(), category_id: initial.category ? catByName(initial.category) : null, paid_to: initial.paid_to || '', party_id: null,
    description: initial.description || '', bill_no: '', amount: initial.amount ?? '', gst_rate: 0, is_igst: false, itc_eligible: false,
    payment_status: 'paid', account_id: initial.account_id || cashBank.find((a) => a.subtype === 'cash')?.id, mode: initial.mode || 'cash',
    reference_no: initial.reference_no || '', remarks: '',
  }));
  const set = (k, v) => setF((s) => ({ ...s, [k]: v }));
  const amountMode = useRef(lockAmount ? 'total' : 'base');
  const tax = r2((num(f.amount) * num(f.gst_rate)) / 100);
  const total = r2(num(f.amount) + tax);
  const acc = cashBank.find((a) => a.id === f.account_id);

  // When the bank line fixes the TOTAL, back-calculate base amount from GST rate
  const setGst = (rate) => {
    if (lockAmount && initial.amount) set('amount', r2(num(initial.amount) / (1 + rate / 100)));
    setF((s) => ({ ...s, gst_rate: rate, itc_eligible: rate > 0 ? s.itc_eligible : false }));
  };

  const save = async () => {
    if (!f.category_id) { toast('Select expense category', 'error'); return; }
    if (!f.paid_to.trim()) { toast('Enter Paid To', 'error'); return; }
    if (!(num(f.amount) > 0)) { toast('Enter amount', 'error'); return; }
    if (lockAmount && Math.abs(total - num(initial.amount)) > 0.009) { toast(`Total ₹ ${inr(total)} must equal bank amount ₹ ${inr(initial.amount)}`, 'error'); return; }
    setBusy(true);
    try {
      const res = await rpc('save_expense', { p: {
        ...(expense ? { id: expense.id } : { client_request_id: reqId.current }), ...f, amount: num(f.amount), gst_rate: num(f.gst_rate),
        mode: acc?.subtype === 'cash' ? 'cash' : f.mode, account_id: f.payment_status === 'paid' ? f.account_id : null, bank_line_id: initial.bank_line_id || null,
      } });
      if (files.length) {
        try { await uploadFiles(files, { category: 'expense_bill', entityType: 'expense', entityId: res.id, partyId: f.party_id }); }
        catch (e) { toast('Saved, but upload failed: ' + friendlyError(e), 'error'); }
      }
      toast(`Expense ${res.voucher_no} saved`);
      onSaved?.(res);
    } catch (e) { toast(friendlyError(e), 'error'); setBusy(false); }
  };
  return (
    <Modal title={expense ? `Edit expense ${expense.voucher_no}` : 'New Expense (without purchase bill)'} onClose={onClose} width={860}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save Expense'}</button></>}>
      <div className="form-grid">
        <Field label="Expense date" required><input type="date" value={f.exp_date} onChange={(e) => set('exp_date', e.target.value)} /></Field>
        <Field label="Category" required>
          <select value={f.category_id || ''} onChange={(e) => set('category_id', e.target.value)}>
            <option value="">Select…</option>
            {categories.filter((c) => c.active || c.id === f.category_id).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
        <Field label="Paid to" required><input value={f.paid_to} onChange={(e) => set('paid_to', e.target.value)} placeholder="Vendor / person" /></Field>
        <Field label="Description" span={2}><input value={f.description} onChange={(e) => set('description', e.target.value)} /></Field>
        <Field label="Bill / receipt no."><input value={f.bill_no} onChange={(e) => set('bill_no', e.target.value)} /></Field>
        <Field label={lockAmount ? 'Base amount (before GST)' : 'Amount (before GST)'} required>
          <input type="number" step="0.01" min="0" value={f.amount} onChange={(e) => { amountMode.current = 'base'; set('amount', e.target.value); }} />
        </Field>
        <Field label="GST rate"><select value={f.gst_rate} onChange={(e) => setGst(Number(e.target.value))}>{GST_RATES.map((g) => <option key={g} value={g}>{g}%</option>)}</select></Field>
        {num(f.gst_rate) > 0 && <Field label="GST type">
          <select value={f.is_igst ? 'igst' : 'cgst'} onChange={(e) => set('is_igst', e.target.value === 'igst')}><option value="cgst">CGST + SGST</option><option value="igst">IGST</option></select></Field>}
        {num(f.gst_rate) > 0 && <Field label="Input tax credit"><label className="check"><input type="checkbox" checked={f.itc_eligible} onChange={(e) => set('itc_eligible', e.target.checked)} /> Claim ITC (supplier GST bill)</label></Field>}
        <Field label="Total"><div className="readonly">₹ {inr(total)} {tax > 0 && <small>(GST ₹ {inr(tax)})</small>}</div></Field>
        <Field label="Payment">
          <select value={f.payment_status} disabled={lockAccount} onChange={(e) => set('payment_status', e.target.value)}>
            <option value="paid">Paid now</option><option value="payable">Unpaid (expense payable)</option>
          </select>
        </Field>
        {f.payment_status === 'paid' && <Field label="Cash / bank account" required><AccountSelect value={f.account_id} onChange={(v) => set('account_id', v)} disabled={lockAccount} /></Field>}
        {f.payment_status === 'paid' && acc?.subtype !== 'cash' && <Field label="Payment mode"><select value={f.mode} onChange={(e) => set('mode', e.target.value)}>{PAY_MODES.filter(([k]) => k !== 'cash').map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>}
        {f.payment_status === 'paid' && acc?.subtype !== 'cash' && <Field label="UTR / Reference"><input value={f.reference_no} onChange={(e) => set('reference_no', e.target.value)} /></Field>}
        <Field label="Link to supplier (optional)"><PartySelect value={f.party_id} onChange={(v) => set('party_id', v)} type="supplier" /></Field>
        <Field label="Remarks" span={2}><input value={f.remarks} onChange={(e) => set('remarks', e.target.value)} /></Field>
      </div>
      <FilePicker files={files} onChange={setFiles} label="Upload bill" />
      <p className="muted">Posting: Dr {categories.find((c) => c.id === f.category_id)?.name || 'Expense'}{f.itc_eligible ? ' + Input GST' : ''} / Cr {f.payment_status === 'paid' ? acc?.name || 'Cash/Bank' : 'Expenses Payable'}. No purchase invoice is created.</p>
    </Modal>
  );
}

function SettleModal({ exp, onClose, onDone }) {
  const { cashBank } = useMasters();
  const toast = useToast();
  const [f, setF] = useState({ account: cashBank[0]?.id, date: todayISO(), mode: 'neft', ref: '' });
  const go = async () => {
    try { await rpc('settle_expense', { p_id: exp.id, p_account: f.account, p_date: f.date, p_mode: f.mode, p_ref: f.ref }); toast('Expense paid'); onDone(); }
    catch (e) { toast(friendlyError(e), 'error'); }
  };
  return (
    <Modal title={`Pay ${exp.voucher_no} — ₹ ${inr(exp.total)}`} onClose={onClose} width={520}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={go}>Record payment</button></>}>
      <div className="form-grid">
        <Field label="Date"><input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        <Field label="Paid from"><AccountSelect value={f.account} onChange={(v) => setF({ ...f, account: v })} /></Field>
        <Field label="Mode"><select value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}>{PAY_MODES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field label="Reference"><input value={f.ref} onChange={(e) => setF({ ...f, ref: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

function ExpenseDetail({ exp, onClose, onChanged, onEdit }) {
  const { canWrite, isAdmin, categories, accountById } = useMasters();
  const toast = useToast();
  const confirm = useConfirm();
  const [settle, setSettle] = useState(false);
  const cancel = async () => {
    const reason = await confirm({ title: `Cancel ${exp.voucher_no}?`, prompt: 'Reason', danger: true, confirmText: 'Cancel expense', message: 'A reversal entry will be posted and P&L / cash / bank updated.' });
    if (!reason) return;
    try { await rpc('cancel_expense', { p_id: exp.id, p_reason: reason }); toast('Expense cancelled'); onChanged(); } catch (e) { toast(friendlyError(e), 'error'); }
  };
  return (
    <Modal title={`Expense ${exp.voucher_no}`} onClose={onClose} width={820}>
      <div className="kv two-col">
        <div><span>Date</span>{fmtDate(exp.exp_date)}</div><div><span>Category</span>{categories.find((c) => c.id === exp.category_id)?.name}</div>
        <div><span>Paid to</span>{exp.paid_to}</div><div><span>Description</span>{exp.description || '-'}</div>
        <div><span>Amount</span>₹ {inr(exp.amount)}</div><div><span>GST</span>₹ {inr(num(exp.cgst) + num(exp.sgst) + num(exp.igst))} {exp.itc_eligible ? '(ITC claimed)' : ''}</div>
        <div><span>Total</span><b>₹ {inr(exp.total)}</b></div><div><span>Status</span><Badge status={exp.status === 'cancelled' ? 'cancelled' : exp.payment_status} /></div>
        <div><span>Account</span>{accountById[exp.account_id || exp.settled_account_id]?.name || 'Expenses Payable'}</div><div><span>Reference</span>{exp.reference_no || '-'}</div>
        <div><span>Bank reconciled</span>{exp.bank_line_id ? 'Yes' : 'No'}</div><div><span>Remarks</span>{exp.remarks || exp.cancel_reason || '-'}</div>
      </div>
      <Attachments entityType="expense" entityId={exp.id} category="expense_bill" />
      {canWrite && exp.status === 'active' && (
        <div className="modal-actions">
          {exp.payment_status === 'payable' && <button className="btn primary" onClick={() => setSettle(true)}>Record payment</button>}
          {!exp.settle_journal_id && <button className="btn" onClick={onEdit}>Edit</button>}
          <button className="btn danger" onClick={cancel}>Cancel expense</button>
        </div>
      )}
      {isAdmin && exp.status === 'cancelled' && (
        <div className="modal-actions"><button className="btn danger" onClick={async () => {
          if (!(await confirm({ title: `Delete ${exp.voucher_no} permanently?`, danger: true, confirmText: 'Delete permanently', message: 'This cancelled expense and its entries will be removed for ever.' }))) return;
          try { await rpc('delete_cancelled_expense', { p_id: exp.id }); toast('Deleted'); onChanged(); } catch (e) { toast(friendlyError(e), 'error'); }
        }}>🗑 Delete permanently</button></div>
      )}
      {settle && <SettleModal exp={exp} onClose={() => setSettle(false)} onDone={() => { setSettle(false); onChanged(); }} />}
    </Modal>
  );
}

export default function Expenses() {
  const [sp, setSp] = useSearchParams();
  const { canWrite, categories } = useMasters();
  const [range, setRange] = useDateRange('fy');
  const [cat, setCat] = useState('');
  const [form, setForm] = useState(null);
  const [view, setView] = useState(sp.get('open'));
  const { data, loading, error, reload } = useQuery(() => qAll(() => supabase.from('expenses').select('*, expense_categories(name), accounts!expenses_account_id_fkey(name)')
    .gte('exp_date', range.from).lte('exp_date', range.to).order('exp_date', { ascending: false }).order('voucher_no', { ascending: false })), [range.from, range.to]);
  const { data: single } = useQuery(() => (view && !(data || []).some((e) => e.id === view) ? q(supabase.from('expenses').select('*').eq('id', view).maybeSingle()) : Promise.resolve(null)), [view, data]);
  const rows = useMemo(() => (data || []).filter((e) => !cat || e.category_id === cat), [data, cat]);
  const viewExp = (data || []).find((e) => e.id === view) || single;
  return (
    <div>
      <PageHeader title="Expenses" sub="Direct expenses without purchase bills">
        <DateRange value={range} onChange={setRange} />
        <select value={cat} onChange={(e) => setCat(e.target.value)}><option value="">All categories</option>{categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        {canWrite && <button className="btn primary" onClick={() => setForm({})}>+ New Expense</button>}
      </PageHeader>
      <ErrorBox error={error} onRetry={reload} />
      {loading ? <Loading /> : (
        <div className="card">
          <DataTable title="Expense Register" subtitle={`${fmtDate(range.from)} to ${fmtDate(range.to)}`} rows={rows} onRowClick={(r) => setView(r.id)}
            rowClass={(r) => (r.status === 'cancelled' ? 'cancelled' : '')}
            columns={[
              { key: 'exp_date', label: 'Date', type: 'date' }, { key: 'voucher_no', label: 'Voucher' },
              { key: 'cat', label: 'Category', value: (r) => r.expense_categories?.name }, { key: 'paid_to', label: 'Paid to' },
              { key: 'description', label: 'Description' }, { key: 'acc', label: 'Account', value: (r) => r.accounts?.name || (r.payment_status === 'payable' ? 'Payable' : '') },
              { key: 'amount', label: 'Amount', type: 'money', sum: true, value: (r) => (r.status === 'cancelled' ? 0 : r.amount) },
              { key: 'gst', label: 'GST', type: 'money', sum: true, value: (r) => (r.status === 'cancelled' ? 0 : num(r.cgst) + num(r.sgst) + num(r.igst)) },
              { key: 'total', label: 'Total', type: 'money', sum: true, value: (r) => (r.status === 'cancelled' ? 0 : r.total) },
              { key: 'status', label: 'Status', render: (r) => <Badge status={r.status === 'cancelled' ? 'cancelled' : r.payment_status} /> },
            ]} />
        </div>
      )}
      {form && <ExpenseForm expense={form.id ? form : null} onClose={() => setForm(null)} onSaved={() => { setForm(null); reload(); }} />}
      {viewExp && !form && <ExpenseDetail exp={viewExp} onClose={() => { setView(null); setSp({}); }} onChanged={() => { setView(null); reload(); }}
        onEdit={() => { setForm(viewExp); setView(null); }} />}
    </div>
  );
}
