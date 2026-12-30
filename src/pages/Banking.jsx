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
      <BankMonthly acc={acc} />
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

// ---------- month-wise bank summary: opening / in / out / closing (books) vs bank statement ----------
const MON_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monLabel = (k) => `${MON_NAMES[Number(k.slice(5, 7)) - 1]} ${k.slice(0, 4)}`;
const r2m = (v) => Math.round(Number(v || 0) * 100) / 100;
// statement lines of one date can come in any order: opening = the "before" balance that is not another line's balance
function chainEnds(lines) {
  const before = lines.map((l) => r2m(Number(l.balance) - Number(l.credit) + Number(l.debit)));
  const after = lines.map((l) => r2m(l.balance));
  const open = before.find((b) => !after.includes(b)) ?? before[0];
  const close = after.find((a) => !before.includes(a)) ?? after[after.length - 1];
  return { open, close };
}
export function bankMonths(ledgerRows, stmtLines, fyFrom) {
  const m = {};
  const key = (d) => String(d).slice(0, 7);
  let running = 0;
  const opening = ledgerRows.find((r) => r.source_type === 'opening');
  if (opening) running = r2m(opening.balance);
  for (const r of ledgerRows) {
    if (r.source_type === 'opening' && !r.entry_id) continue;
    if (r.source_type === 'opening') { running = r2m(running + Number(r.debit || 0) - Number(r.credit || 0)); continue; } // opening balance entry
    const k = key(r.entry_date);
    m[k] = m[k] || { month: k, dr: 0, cr: 0, sIn: 0, sOut: 0, sOpen: null, sClose: null };
    m[k].dr += Number(r.debit || 0); m[k].cr += Number(r.credit || 0);
  }
  const byDate = {};
  for (const l of stmtLines) {
    const k = key(l.txn_date);
    m[k] = m[k] || { month: k, dr: 0, cr: 0, sIn: 0, sOut: 0, sOpen: null, sClose: null };
    m[k].sIn += Number(l.credit || 0); m[k].sOut += Number(l.debit || 0);
    (byDate[l.txn_date] = byDate[l.txn_date] || []).push(l);
  }
  const dates = Object.keys(byDate).sort();
  for (const k of Object.keys(m)) {
    const ds = dates.filter((d) => d.startsWith(k));
    const withBal = (d) => byDate[d].filter((l) => l.balance !== null && l.balance !== undefined);
    const first = ds.find((d) => withBal(d).length); const last = [...ds].reverse().find((d) => withBal(d).length);
    if (first) m[k].sOpen = chainEnds(withBal(first)).open;
    if (last) m[k].sClose = chainEnds(withBal(last)).close;
  }
  // every month from the start of the year up to the last entry / this month, even months with no entry
  const startK = String(fyFrom).slice(0, 7);
  const lastK = [new Date().toISOString().slice(0, 7), ...Object.keys(m)].sort().pop();
  const endK = lastK < `${Number(startK.slice(0, 4)) + 1}-03` ? lastK : `${Number(startK.slice(0, 4)) + 1}-03`;
  for (let y = Number(startK.slice(0, 4)), mo = Number(startK.slice(5, 7)); `${y}-${String(mo).padStart(2, '0')}` <= endK; mo === 12 ? (y += 1, mo = 1) : (mo += 1)) {
    const k = `${y}-${String(mo).padStart(2, '0')}`;
    m[k] = m[k] || { month: k, dr: 0, cr: 0, sIn: 0, sOut: 0, sOpen: null, sClose: null };
  }
  const months = Object.values(m).filter((x) => x.month >= startK && x.month <= endK).sort((a, b) => (a.month < b.month ? -1 : 1));
  for (const x of months) {
    x.open = r2m(running);
    running = r2m(running + x.dr - x.cr);
    x.close = running;
    x.diff = x.sClose === null ? null : r2m(x.close - x.sClose);
  }
  return months;
}

function BankMonthly({ acc }) {
  const { company, canWrite, reload: reloadMasters } = useMasters();
  const toast = useToast();
  const confirm = useConfirm();
  const [range] = useDateRange('fy');
  const { data, loading, error, reload } = useQuery(async () => {
    const [led, stm] = await Promise.all([
      rpc('account_ledger', { p_account: acc.id, p_from: range.from, p_to: range.to }),
      qAll(() => supabase.from('bank_statement_lines').select('txn_date, debit, credit, balance').eq('account_id', acc.id).order('txn_date')),
    ]);
    return { months: bankMonths(led || [], stm || [], range.from), stm: stm || [] };
  }, [acc.id, range.from, range.to, acc.opening_balance, acc.opening_dc]);
  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  const months = data?.months || [];
  // opening balance as per the bank statement, on the books start date
  const start = company?.books_start_date;
  const firstDate = data?.stm.length ? data.stm[0].txn_date : null;
  const stmOpen = firstDate ? chainEnds(data.stm.filter((l) => l.txn_date === firstDate && l.balance !== null)).open : null;
  const bookOpen = acc.opening_dc === 'Cr' ? -Number(acc.opening_balance || 0) : Number(acc.opening_balance || 0);
  const canAuto = canWrite && stmOpen !== null && start && firstDate >= start && firstDate.slice(0, 7) === String(start).slice(0, 7) && r2m(stmOpen) !== r2m(bookOpen);
  const setOpening = async () => {
    if (!(await confirm({ title: 'Set opening balance from bank statement?', confirmText: 'Set opening balance',
      message: `Opening balance of ${acc.name} on ${fmtDate(start)} will be set to Rs ${inr(Math.abs(stmOpen))} ${stmOpen < 0 ? 'Cr (overdraft)' : 'Dr'}, as per the first statement line of ${fmtDate(firstDate)}.` }))) return;
    try {
      await q(supabase.from('accounts').update({ opening_balance: Math.abs(stmOpen), opening_dc: stmOpen < 0 ? 'Cr' : 'Dr' }).eq('id', acc.id));
      await reloadMasters(); toast('Opening balance set from bank statement'); reload();
    } catch (e) { toast(friendlyError(e), 'error'); }
  };
  return (
    <div className="card">
      <div className="card-head">
        <h3>Month-wise balance (opening and closing every month)</h3>
        {canAuto && <button className="btn small primary" onClick={setOpening}>Set opening balance from statement: Rs {inr(Math.abs(stmOpen))}</button>}
      </div>
      <p className="muted">Each month starts with the previous month's closing balance automatically. Statement columns come from the uploaded bank statement; Difference should be 0.00 when every line is entered.</p>
      {months.length === 0 ? <div className="empty">No entries yet.</div> : (
        <div className="dt-wrap"><table className="table">
          <thead><tr><th>Month</th><th className="r">Opening</th><th className="r">Money in</th><th className="r">Money out</th><th className="r">Closing</th>
            <th className="r">Statement opening</th><th className="r">Statement closing</th><th className="r">Difference</th></tr></thead>
          <tbody>
            {months.map((x) => (
              <tr key={x.month}>
                <td><b>{monLabel(x.month)}</b></td>
                <td className="r">{drcr(x.open)}</td><td className="r pos">{inr(x.dr)}</td><td className="r neg">{inr(x.cr)}</td><td className="r"><b>{drcr(x.close)}</b></td>
                <td className="r">{x.sOpen === null ? '-' : inr(x.sOpen)}</td><td className="r">{x.sClose === null ? '-' : inr(x.sClose)}</td>
                <td className={'r ' + (x.diff ? 'neg' : 'pos')}>{x.diff === null ? '-' : inr(x.diff)}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
    </div>
  );
}
