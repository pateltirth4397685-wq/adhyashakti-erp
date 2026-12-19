import { useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { friendlyError, newId, q, qAll, rpc, useQuery } from '../lib/api';
import { drcr, fmtDate, inr, PAY_MODES, todayISO } from '../lib/format';
import { Badge, DateRange, ErrorBox, Field, Loading, Modal, PageHeader, useConfirm, useDateRange, useToast } from '../components/ui';
import { AccountSelect, useMasters } from '../components/Masters';
import DataTable from '../components/DataTable';
import Ledger from '../components/Ledger';

export function BankAccountForm({ account, onClose }) {
  const { reload } = useMasters();
  const toast = useToast();
  const [f, setF] = useState(account || { name: '', bank_name: '', account_no: '', ifsc: '', branch: '', opening_balance: 0, opening_dc: 'Dr', subtype: 'bank', active: true });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const save = async (e) => {
    e.preventDefault(); setBusy(true);
    const row = { name: f.name.trim(), bank_name: f.bank_name || null, account_no: f.account_no || null, ifsc: (f.ifsc || '').toUpperCase() || null,
      branch: f.branch || null, opening_balance: Math.abs(Number(f.opening_balance) || 0), opening_dc: f.opening_dc, active: f.active };
    try {
      if (account) await q(supabase.from('accounts').update(row).eq('id', account.id));
      else await q(supabase.from('accounts').insert({ ...row, type: 'asset', subtype: 'bank' }));
      await reload(); toast('Account saved'); onClose();
    } catch (err) { toast(friendlyError(err), 'error'); setBusy(false); }
  };
  return (
    <Modal title={account ? `Edit ${account.name}` : 'New Bank Account'} onClose={onClose}>
      <form onSubmit={save}>
        <div className="form-grid">
          <Field label="Account name (as shown in books)" required span={2}><input value={f.name} onChange={set('name')} required placeholder="e.g. HDFC Bank CA 5678" disabled={account?.is_system} /></Field>
          {f.subtype === 'bank' && <>
            <Field label="Bank name"><input value={f.bank_name || ''} onChange={set('bank_name')} /></Field>
            <Field label="Account number"><input value={f.account_no || ''} onChange={set('account_no')} /></Field>
            <Field label="IFSC"><input value={f.ifsc || ''} onChange={set('ifsc')} maxLength={11} /></Field>
            <Field label="Branch"><input value={f.branch || ''} onChange={set('branch')} /></Field>
          </>}
          <Field label="Opening balance (books start date)">
            <div className="input-group"><input type="number" step="0.01" min="0" value={f.opening_balance} onChange={set('opening_balance')} />
              <select value={f.opening_dc} onChange={set('opening_dc')}><option value="Dr">Dr (positive)</option><option value="Cr">Cr (overdraft)</option></select></div>
          </Field>
          <Field label="Status"><label className="check"><input type="checkbox" checked={f.active} onChange={set('active')} /> Active</label></Field>
        </div>
        <div className="modal-actions"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy}>Save</button></div>
      </form>
    </Modal>
  );
}

export function BankAccounts() {
  const nav = useNavigate();
  const { canWrite, accounts } = useMasters();
  const [edit, setEdit] = useState(null);
  const today = todayISO();
  const { data, loading, error, reload } = useQuery(() => rpc('account_balances', { p_from: today, p_to: today }), [accounts.length]);
  const rows = (data || []).filter((a) => ['cash', 'bank'].includes(a.subtype)).map((a) => ({ ...a, acc: accounts.find((x) => x.id === a.account_id) }));
  const total = rows.reduce((s, r) => s + Number(r.closing), 0);
  return (
    <div>
      <PageHeader title="Bank & Cash Accounts" sub={`Total balance ${drcr(total)}`}>
        <Link className="btn" to="/transfers">Contra / Transfers</Link>
        <Link className="btn" to="/bank-import">Import statement</Link>
        {canWrite && <button className="btn primary" onClick={() => setEdit({})}>+ New Bank Account</button>}
      </PageHeader>
      <ErrorBox error={error} onRetry={reload} />
      {loading ? <Loading /> : (
        <div className="card">
          <DataTable title="Bank & Cash Balances" rows={rows} onRowClick={(r) => nav(`/banking/${r.account_id}`)}
            columns={[
              { key: 'name', label: 'Account' }, { key: 'subtype', label: 'Type' },
              { key: 'bank', label: 'Bank / A/c no', value: (r) => [r.acc?.bank_name, r.acc?.account_no].filter(Boolean).join(' • ') },
              { key: 'ifsc', label: 'IFSC', value: (r) => r.acc?.ifsc },
              { key: 'closing', label: 'Current balance', type: 'money', sum: true },
              { key: 'e', label: '', export: false, render: (r) => canWrite && <button className="btn tiny" onClick={(e) => { e.stopPropagation(); setEdit(r.acc); }}>Edit</button> },
            ]} />
        </div>
      )}
      {edit && <BankAccountForm account={edit.id ? edit : null} onClose={() => { setEdit(null); reload(); }} />}
    </div>
  );
}

export function BankAccountDetail() {
  const { id } = useParams();
  const { accountById } = useMasters();
  const acc = accountById[id];
  const { data: rec } = useQuery(() => rpc('bank_reconciliation', { p_account: id, p_to: todayISO() }), [id]);
  if (!acc) return <Loading />;
  return (
    <div>
      <PageHeader title={acc.name} sub={[acc.bank_name, acc.account_no, acc.ifsc].filter(Boolean).join(' • ')}>
        {acc.subtype === 'bank' && <Link className="btn" to={`/bank-import?account=${id}`}>Import / match statement</Link>}
        <Link className="btn" to="/transfers">Transfer</Link>
      </PageHeader>
      {acc.subtype === 'bank' && rec && (
        <div className="stats">
          <div className="stat blue"><div className="stat-label">Balance as per books</div><div className="stat-value">{drcr(rec.book_balance)}</div></div>
          <div className="stat"><div className="stat-label">Balance as per last statement line</div><div className="stat-value">{rec.statement_balance === null ? '—' : inr(rec.statement_balance)}</div></div>
          <div className="stat amber"><div className="stat-label">Book entries not in statement</div><div className="stat-sub">Receipts ₹ {inr(rec.book_receipts_not_in_statement)}</div><div className="stat-sub">Payments ₹ {inr(rec.book_payments_not_in_statement)}</div></div>
          <div className="stat red"><div className="stat-label">Statement lines not in books</div><div className="stat-sub">Credits ₹ {inr(rec.statement_credits_not_in_books)}</div><div className="stat-sub">Debits ₹ {inr(rec.statement_debits_not_in_books)}</div></div>
        </div>
      )}
      <div className="card"><Ledger accountId={id} title={`${acc.subtype === 'cash' ? 'Cash Book' : 'Bank Book'} - ${acc.name}`} /></div>
    </div>
  );
}

export function TransferForm({ initial = {}, onClose, onSaved, lockAmount }) {
  const toast = useToast();
  const reqId = useRef(newId());
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({ tr_date: initial.tr_date || todayISO(), from_account_id: initial.from_account_id || null, to_account_id: initial.to_account_id || null,
    amount: initial.amount ?? '', mode: initial.mode || 'neft', reference_no: initial.reference_no || '', notes: initial.notes || '' });
  const set = (k, v) => setF((s) => ({ ...s, [k]: v }));
  const save = async () => {
    setBusy(true);
    try {
      const res = await rpc('save_transfer', { p: { client_request_id: reqId.current, ...f, amount: Number(f.amount), bank_line_id: initial.bank_line_id || null } });
      toast(`Contra ${res.voucher_no} saved`); onSaved?.(res);
    } catch (e) { toast(friendlyError(e), 'error'); setBusy(false); }
  };
  return (
    <Modal title="Contra: Bank transfer / Cash deposit / Withdrawal" onClose={onClose} width={640}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={save}>Save</button></>}>
      <div className="form-grid">
        <Field label="Date" required><input type="date" value={f.tr_date} onChange={(e) => set('tr_date', e.target.value)} /></Field>
        <Field label="Amount" required><input type="number" step="0.01" min="0" value={f.amount} disabled={lockAmount} onChange={(e) => set('amount', e.target.value)} /></Field>
        <Field label="From (money goes out)" required><AccountSelect value={f.from_account_id} onChange={(v) => set('from_account_id', v)} /></Field>
        <Field label="To (money comes in)" required><AccountSelect value={f.to_account_id} onChange={(v) => set('to_account_id', v)} /></Field>
        <Field label="Mode"><select value={f.mode} onChange={(e) => set('mode', e.target.value)}>{PAY_MODES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field label="Reference"><input value={f.reference_no} onChange={(e) => set('reference_no', e.target.value)} /></Field>
        <Field label="Notes" span={2}><input value={f.notes} onChange={(e) => set('notes', e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

export function Transfers() {
  const { canWrite, accountById } = useMasters();
  const toast = useToast();
  const confirm = useConfirm();
  const [range, setRange] = useDateRange('fy');
  const [form, setForm] = useState(false);
  const { data, loading, error, reload } = useQuery(() => qAll(() => supabase.from('transfers').select('*').gte('tr_date', range.from).lte('tr_date', range.to)
    .order('tr_date', { ascending: false })), [range.from, range.to]);
  const cancel = async (t) => {
    const reason = await confirm({ title: `Cancel ${t.voucher_no}?`, prompt: 'Reason', danger: true, confirmText: 'Cancel transfer', message: 'A reversal entry will be posted.' });
    if (!reason) return;
    try { await rpc('cancel_transfer', { p_id: t.id, p_reason: reason }); toast('Cancelled'); reload(); } catch (e) { toast(friendlyError(e), 'error'); }
  };
  return (
    <div>
      <PageHeader title="Contra Vouchers" sub="Bank transfers, cash deposits and withdrawals">
        <DateRange value={range} onChange={setRange} />
        {canWrite && <button className="btn primary" onClick={() => setForm(true)}>+ New Transfer</button>}
      </PageHeader>
      <ErrorBox error={error} onRetry={reload} />
      {loading ? <Loading /> : (
        <div className="card">
          <DataTable title="Contra Register" rows={data || []} rowClass={(r) => (r.status === 'cancelled' ? 'cancelled' : '')}
            columns={[
              { key: 'tr_date', label: 'Date', type: 'date' }, { key: 'voucher_no', label: 'Voucher' }, { key: 'kind', label: 'Type' },
              { key: 'from', label: 'From', value: (r) => accountById[r.from_account_id]?.name }, { key: 'to', label: 'To', value: (r) => accountById[r.to_account_id]?.name },
              { key: 'reference_no', label: 'Reference' }, { key: 'notes', label: 'Notes' },
              { key: 'amount', label: 'Amount', type: 'money', sum: true, value: (r) => (r.status === 'cancelled' ? 0 : r.amount) },
              { key: 'status', label: 'Status', render: (r) => <Badge status={r.status} /> },
              { key: 'x', label: '', export: false, render: (r) => canWrite && r.status === 'active' && <button className="btn tiny danger" onClick={() => cancel(r)}>Cancel</button> },
            ]} />
        </div>
      )}
      {form && <TransferForm onClose={() => setForm(false)} onSaved={() => { setForm(false); reload(); }} />}
      <p className="muted">Dates shown {fmtDate(range.from)} – {fmtDate(range.to)}.</p>
    </div>
  );
}
