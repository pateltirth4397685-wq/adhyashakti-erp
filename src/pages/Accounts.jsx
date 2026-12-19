import { useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { friendlyError, newId, q, qAll, rpc, useQuery } from '../lib/api';
import { drcr, fmtDate, inr, num, r2, todayISO } from '../lib/format';
import { Badge, DateRange, ErrorBox, Field, Loading, Modal, PageHeader, useConfirm, useDateRange, useToast } from '../components/ui';
import { AccountSelect, useMasters } from '../components/Masters';
import DataTable from '../components/DataTable';
import Ledger from '../components/Ledger';

const SUBTYPES = {
  asset: [['current_asset', 'Current asset / advance / deposit'], ['fixed_asset', 'Fixed asset'], ['bank', 'Bank account'], ['other', 'Other asset']],
  liability: [['loan', 'Loan / borrowing'], ['current_liability', 'Current liability / provision'], ['duties_taxes', 'Duties & taxes (TDS etc.)'], ['other', 'Other liability']],
  equity: [['capital', 'Capital'], ['drawings', 'Drawings']],
  income: [['other_income', 'Other income (indirect)']],
  expense: [['indirect_expense', 'Indirect expense'], ['direct_expense', 'Direct expense (trading)']],
};

function AccountForm({ account, onClose }) {
  const { reload } = useMasters();
  const toast = useToast();
  const [f, setF] = useState(account || { name: '', type: 'expense', subtype: 'indirect_expense', opening_balance: 0, opening_dc: 'Dr', active: true });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const save = async (e) => {
    e.preventDefault();
    const row = { name: f.name.trim(), opening_balance: Math.abs(num(f.opening_balance)), opening_dc: f.opening_dc, active: f.active };
    try {
      if (account) await q(supabase.from('accounts').update(account.is_system ? { opening_balance: row.opening_balance, opening_dc: row.opening_dc } : row).eq('id', account.id));
      else await q(supabase.from('accounts').insert({ ...row, type: f.type, subtype: f.subtype }));
      await reload(); toast('Account saved'); onClose(true);
    } catch (err) { toast(friendlyError(err), 'error'); }
  };
  return (
    <Modal title={account ? `Edit ${account.name}` : 'New Ledger Account'} onClose={() => onClose(false)} width={620}>
      <form onSubmit={save}>
        <div className="form-grid">
          <Field label="Account name" required span={2}><input value={f.name} onChange={set('name')} required disabled={account?.is_system} /></Field>
          <Field label="Group">
            <select value={f.type} disabled={Boolean(account)} onChange={(e) => setF({ ...f, type: e.target.value, subtype: SUBTYPES[e.target.value][0][0] })}>
              <option value="asset">Asset</option><option value="liability">Liability</option><option value="equity">Capital / Equity</option><option value="income">Income</option><option value="expense">Expense</option>
            </select>
          </Field>
          <Field label="Sub-group">
            <select value={f.subtype} disabled={Boolean(account)} onChange={set('subtype')}>
              {(SUBTYPES[f.type] || []).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              {account && !(SUBTYPES[f.type] || []).some(([k]) => k === f.subtype) && <option value={f.subtype}>{f.subtype}</option>}
            </select>
          </Field>
          {['asset', 'liability', 'equity'].includes(f.type) && (
            <Field label="Opening balance" span={2}>
              <div className="input-group"><input type="number" step="0.01" min="0" value={f.opening_balance} onChange={set('opening_balance')} />
                <select value={f.opening_dc} onChange={set('opening_dc')}><option>Dr</option><option>Cr</option></select></div>
            </Field>
          )}
          <Field label="Status"><label className="check"><input type="checkbox" checked={f.active} onChange={set('active')} disabled={account?.is_system} /> Active</label></Field>
        </div>
        <div className="modal-actions"><button type="button" className="btn" onClick={() => onClose(false)}>Cancel</button><button className="btn primary">Save</button></div>
      </form>
    </Modal>
  );
}

export function ChartOfAccounts() {
  const { canWrite, accounts } = useMasters();
  const toast = useToast();
  const confirm = useConfirm();
  const [edit, setEdit] = useState(null);
  const [ledger, setLedger] = useState(null);
  const [showParties, setShowParties] = useState(false);
  const today = todayISO();
  const { data, loading, error, reload } = useQuery(() => rpc('account_balances', { p_from: today, p_to: today }), [accounts]);
  const rows = (data || []).filter((r) => showParties || !r.party_id).map((r) => ({ ...r, id: r.account_id, acc: accounts.find((a) => a.id === r.account_id) }));
  const del = async (a) => {
    if (!(await confirm({ message: `Delete account ${a.name}?`, danger: true, confirmText: 'Delete' }))) return;
    try { await rpc('delete_account', { p_id: a.id }); toast('Deleted'); reload(); } catch (e) { toast(friendlyError(e), 'error'); }
  };
  return (
    <div>
      <PageHeader title="Chart of Accounts" sub="All ledgers with current balances">
        <label className="check"><input type="checkbox" checked={showParties} onChange={(e) => setShowParties(e.target.checked)} /> Include party ledgers</label>
        {canWrite && <button className="btn primary" onClick={() => setEdit({})}>+ New Account</button>}
      </PageHeader>
      <ErrorBox error={error} onRetry={reload} />
      {loading ? <Loading /> : (
        <div className="card">
          <DataTable title="Chart of Accounts" rows={rows} pageSize={500} onRowClick={(r) => setLedger(r)}
            columns={[{ key: 'code', label: 'Code' }, { key: 'name', label: 'Account' }, { key: 'type', label: 'Group' }, { key: 'subtype', label: 'Sub-group' },
              { key: 'closing', label: 'Balance', align: 'right', value: (r) => drcr(r.closing) },
              { key: 'sys', label: '', value: (r) => (r.acc?.is_system ? 'system' : ''), render: (r) => r.acc?.is_system && <Badge status="sent">System</Badge> },
              { key: 'x', label: '', export: false, render: (r) => canWrite && !r.party_id && (
                <span className="row-actions" onClick={(e) => e.stopPropagation()}>
                  <button className="btn tiny" onClick={() => setEdit(r.acc)}>Edit</button>
                  {!r.acc?.is_system && <button className="btn tiny danger" onClick={() => del(r.acc)}>Delete</button>}
                </span>) }]} />
        </div>
      )}
      {edit && <AccountForm account={edit.id ? edit : null} onClose={(s) => { setEdit(null); if (s) reload(); }} />}
      {ledger && <Modal title={`Ledger — ${ledger.name}`} onClose={() => setLedger(null)} width={1100}><Ledger accountId={ledger.account_id} title={`Ledger - ${ledger.name}`} /></Modal>}
    </div>
  );
}

function JournalForm({ onClose, onSaved }) {
  const toast = useToast();
  const reqId = useRef(newId());
  const [f, setF] = useState({ jv_date: todayISO(), narration: '' });
  const [lines, setLines] = useState([{ k: 1, account_id: null, debit: '', credit: '' }, { k: 2, account_id: null, debit: '', credit: '' }]);
  const dr = r2(lines.reduce((a, l) => a + num(l.debit), 0));
  const cr = r2(lines.reduce((a, l) => a + num(l.credit), 0));
  const upd = (k, p) => setLines(lines.map((l) => (l.k === k ? { ...l, ...p } : l)));
  const save = async () => {
    if (dr !== cr || dr === 0) { toast('Debit and credit totals must be equal and non-zero', 'error'); return; }
    try {
      const res = await rpc('save_journal_voucher', { p: { client_request_id: reqId.current, ...f, lines: lines.filter((l) => l.account_id).map((l) => ({ account_id: l.account_id, debit: num(l.debit), credit: num(l.credit) })) } });
      toast(`Journal ${res.voucher_no} saved`); onSaved();
    } catch (e) { toast(friendlyError(e), 'error'); }
  };
  return (
    <Modal title="Journal Voucher" onClose={onClose} width={900}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save}>Save Journal</button></>}>
      <p className="muted">Use journals for capital introduced, drawings, loans, depreciation, TDS and other adjustments. For sales, purchases, payments and expenses use their own screens.</p>
      <div className="form-grid">
        <Field label="Date"><input type="date" value={f.jv_date} onChange={(e) => setF({ ...f, jv_date: e.target.value })} /></Field>
        <Field label="Narration" span={2}><input value={f.narration} onChange={(e) => setF({ ...f, narration: e.target.value })} /></Field>
      </div>
      <table className="table lines"><thead><tr><th>Account</th><th className="r">Debit</th><th className="r">Credit</th><th /></tr></thead>
        <tbody>{lines.map((l) => (
          <tr key={l.k}><td style={{ minWidth: 320 }}><AccountSelect all value={l.account_id} onChange={(v) => upd(l.k, { account_id: v })} /></td>
            <td><input className="w120 r" type="number" step="0.01" min="0" value={l.debit} onChange={(e) => upd(l.k, { debit: e.target.value, credit: e.target.value ? '' : l.credit })} /></td>
            <td><input className="w120 r" type="number" step="0.01" min="0" value={l.credit} onChange={(e) => upd(l.k, { credit: e.target.value, debit: e.target.value ? '' : l.debit })} /></td>
            <td><button className="icon-btn" onClick={() => lines.length > 2 && setLines(lines.filter((x) => x.k !== l.k))}>🗑</button></td></tr>))}
        </tbody>
        <tfoot><tr><td><button className="btn small" onClick={() => setLines([...lines, { k: Date.now(), account_id: null, debit: '', credit: '' }])}>+ Line</button></td>
          <td className="r">{inr(dr)}</td><td className="r">{inr(cr)}</td><td className={dr === cr ? 'pos' : 'neg'}>{dr === cr ? '✔' : 'Diff ' + inr(dr - cr)}</td></tr></tfoot>
      </table>
    </Modal>
  );
}

export function Journals() {
  const { canWrite } = useMasters();
  const toast = useToast();
  const confirm = useConfirm();
  const [range, setRange] = useDateRange('fy');
  const [form, setForm] = useState(false);
  const { data, loading, error, reload } = useQuery(() => qAll(() => supabase.from('manual_journals')
    .select('*, journal_entries!manual_journals_journal_id_fkey(journal_lines(debit, credit, accounts(name)))')
    .gte('jv_date', range.from).lte('jv_date', range.to).order('jv_date', { ascending: false })), [range.from, range.to]);
  const cancel = async (j) => {
    const reason = await confirm({ title: `Cancel ${j.voucher_no}?`, prompt: 'Reason', danger: true, confirmText: 'Cancel journal', message: 'A reversal entry will be posted.' });
    if (!reason) return;
    try { await rpc('cancel_journal_voucher', { p_id: j.id, p_reason: reason }); toast('Cancelled'); reload(); } catch (e) { toast(friendlyError(e), 'error'); }
  };
  return (
    <div>
      <PageHeader title="Journal Vouchers">
        <DateRange value={range} onChange={setRange} />
        {canWrite && <button className="btn primary" onClick={() => setForm(true)}>+ New Journal</button>}
      </PageHeader>
      <ErrorBox error={error} onRetry={reload} />
      {loading ? <Loading /> : (
        <div className="card">
          <DataTable title="Journal Register" rows={data || []} rowClass={(r) => (r.status === 'cancelled' ? 'cancelled' : '')}
            columns={[{ key: 'jv_date', label: 'Date', type: 'date' }, { key: 'voucher_no', label: 'Voucher' }, { key: 'narration', label: 'Narration' },
              { key: 'lines', label: 'Entries', value: (r) => (r.journal_entries?.journal_lines || []).map((l) => `${l.accounts?.name} ${num(l.debit) ? 'Dr ' + inr(l.debit) : 'Cr ' + inr(l.credit)}`).join('; ') },
              { key: 'total', label: 'Amount', type: 'money' }, { key: 'status', label: 'Status', render: (r) => <Badge status={r.status} /> },
              { key: 'x', label: '', export: false, render: (r) => canWrite && r.status === 'active' && <button className="btn tiny danger" onClick={() => cancel(r)}>Cancel</button> }]} />
        </div>
      )}
      {form && <JournalForm onClose={() => setForm(false)} onSaved={() => { setForm(false); reload(); }} />}
      <p className="muted">{fmtDate(range.from)} – {fmtDate(range.to)}</p>
    </div>
  );
}
