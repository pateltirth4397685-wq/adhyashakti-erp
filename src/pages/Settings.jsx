import { useState } from 'react';
import { Link } from 'react-router-dom';
import * as XLSX from 'xlsx';
import { supabase } from '../lib/supabase';
import { friendlyError, q, qAll, rpc, useQuery } from '../lib/api';
import { fmtDateTime, STATES } from '../lib/format';
import { Badge, ErrorBox, Field, Loading, PageHeader, Tabs, useConfirm, useToast } from '../components/ui';
import { useMasters } from '../components/Masters';
import DataTable from '../components/DataTable';

function CompanyTab() {
  const { company, reload, isAdmin } = useMasters();
  const toast = useToast();
  const confirm = useConfirm();
  const BANK_TEMPLATE = 'Bank Name : Bank of Baroda\nA/c Name  : Adhyashakti Air Technology\nA/c No    : \nIFSC      : BARB0\nBranch    : ';
  const [f, setF] = useState({ ...company, bank_details: company.bank_details || BANK_TEMPLATE });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = async (e) => {
    e.preventDefault();
    if (f.books_start_date !== company.books_start_date &&
      !(await confirm({ message: 'Changing the books start date moves all opening balance entries to the new date. Continue?', confirmText: 'Change' }))) return;
    try {
      const { id, updated_at, ...row } = f;
      await q(supabase.from('company').update(row).eq('id', 1));
      await reload(); toast('Company settings saved');
    } catch (err) { toast(friendlyError(err), 'error'); }
  };
  return (
    <form className="card" onSubmit={save}>
      <div className="form-grid">
        <Field label="Company name" span={2}><input value={f.name} onChange={set('name')} disabled={!isAdmin} /></Field>
        <Field label="GSTIN"><input value={f.gstin || ''} onChange={set('gstin')} disabled={!isAdmin} /></Field>
        <Field label="Address" span={3}><textarea rows={2} value={f.address || ''} onChange={set('address')} disabled={!isAdmin} /></Field>
        <Field label="City"><input value={f.city || ''} onChange={set('city')} disabled={!isAdmin} /></Field>
        <Field label="State"><select value={f.state_code} disabled={!isAdmin} onChange={(e) => setF({ ...f, state_code: e.target.value, state: STATES.find((s) => s[0] === e.target.value)?.[1] })}>
          {STATES.map(([c, n]) => <option key={c} value={c}>{c} - {n}</option>)}</select></Field>
        <Field label="Pincode"><input value={f.pincode || ''} onChange={set('pincode')} disabled={!isAdmin} /></Field>
        <Field label="Phone"><input value={f.phone || ''} onChange={set('phone')} disabled={!isAdmin} /></Field>
        <Field label="Email"><input value={f.email || ''} onChange={set('email')} disabled={!isAdmin} /></Field>
        <Field label="PAN"><input value={f.pan || ''} onChange={set('pan')} disabled={!isAdmin} /></Field>
        <Field label="Currency"><input value="INR (₹)" disabled /></Field>
        <Field label="Timezone"><input value={f.timezone} disabled /></Field>
        <Field label="Financial year"><input value="April – March" disabled /></Field>
        <Field label="Books start date" hint="Opening balances are dated on this day"><input type="date" value={f.books_start_date} onChange={set('books_start_date')} disabled={!isAdmin} /></Field>
        <Field label="Bank details printed on invoices" span={3}><textarea rows={3} value={f.bank_details || ''} onChange={set('bank_details')} disabled={!isAdmin}
          placeholder={'Bank: ...\nA/c No: ...\nIFSC: ...'} /></Field>
        <Field label="Default invoice terms" span={3}><textarea rows={4} value={f.invoice_terms || ''} onChange={set('invoice_terms')} disabled={!isAdmin} /></Field>
      </div>
      {isAdmin && <div className="form-foot"><button className="btn primary">Save settings</button></div>}
    </form>
  );
}

const FORMATS = [
  ['{prefix}/{fyyear}/{n3}', 'AAT/INV/2026/022  (FY start year, 3 digits)'],
  ['{prefix}/{fy}/{n4}', 'AAT/26-27/0022  (FY, 4 digits)'],
  ['{prefix}/{year}/{n3}', 'AAT/INV/2027/022  (calendar year of bill date)'],
  ['{prefix}/{n4}', 'AAT/0022  (no year)'],
];

function SeriesTab() {
  const { isAdmin } = useMasters();
  const toast = useToast();
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const { data, loading, reload } = useQuery(async () => {
    const [series, seqs] = await Promise.all([q(supabase.from('voucher_series').select('*').order('label')), q(supabase.from('voucher_sequences').select('*'))]);
    const previews = await Promise.all(series.map((x) => rpc('preview_voucher_no', { p_kind: x.kind, p_date: today }).catch(() => '')));
    return series.map((x, i) => ({ ...x, next: previews[i], used: seqs.filter((z) => z.kind === x.kind).map((z) => `${z.fy}: ${z.last_no}`).join(', ') }));
  }, []);
  const [edits, setEdits] = useState({});
  const ed = (x) => edits[x.kind] || { prefix: x.prefix, format: x.num_format || '{prefix}/{fy}/{n4}', next: '' };
  const setEd = (x, patch) => setEdits({ ...edits, [x.kind]: { ...ed(x), ...patch } });
  const save = async (x) => {
    const e = ed(x);
    try {
      const nextPreview = await rpc('set_voucher_series', { p_kind: x.kind, p_prefix: e.prefix, p_format: e.format, p_date: today, p_next: e.next === '' ? null : Number(e.next) });
      toast(`Saved. Next number: ${nextPreview}`); setEdits({ ...edits, [x.kind]: undefined }); reload();
    } catch (err) { toast(friendlyError(err), 'error'); }
  };
  if (loading) return <Loading />;
  return (
    <div className="card">
      <p className="muted">Numbers restart every financial year (April). “Next no.” sets the number the next document of the current FY will get — e.g. 22 gives AAT/INV/2026/022 (use it to continue from your old software). Numbers already used are skipped automatically.</p>
      <div className="dt-wrap"><table className="table">
        <thead><tr><th>Document</th><th>Prefix</th><th>Format</th><th>Next no. (this FY)</th><th>Next number will be</th><th>Used</th><th /></tr></thead>
        <tbody>{(data || []).map((x) => {
          const e = ed(x); const changed = edits[x.kind] !== undefined;
          return (
            <tr key={x.kind}><td>{x.label}</td>
              <td>{isAdmin ? <input className="w120" value={e.prefix} onChange={(ev) => setEd(x, { prefix: ev.target.value.toUpperCase() })} /> : x.prefix}</td>
              <td>{isAdmin ? (
                <select value={FORMATS.some((f) => f[0] === e.format) ? e.format : ''} onChange={(ev) => setEd(x, { format: ev.target.value || e.format })}>
                  {!FORMATS.some((f) => f[0] === e.format) && <option value="">{e.format}</option>}
                  {FORMATS.map(([f, l]) => <option key={f} value={f}>{l.replace('AAT/INV', e.prefix).replace(/^AAT\//, e.prefix + '/')}</option>)}
                </select>) : x.num_format}</td>
              <td>{isAdmin ? <input className="w80" type="number" min="1" placeholder="auto" value={e.next} onChange={(ev) => setEd(x, { next: ev.target.value })} /> : ''}</td>
              <td><b>{x.next}</b></td>
              <td className="muted">{x.used || '-'}</td>
              <td>{isAdmin && changed && <button className="btn tiny primary" onClick={() => save(x)}>Save</button>}</td></tr>
          );
        })}</tbody>
      </table></div>
    </div>
  );
}

function CategoriesTab() {
  const { categories, reload, canWrite } = useMasters();
  const toast = useToast();
  const [name, setName] = useState('');
  const add = async () => {
    try { await rpc('add_expense_category', { p_name: name }); setName(''); await reload(); toast('Category added'); } catch (e) { toast(friendlyError(e), 'error'); }
  };
  const toggle = async (c) => {
    try { await q(supabase.from('expense_categories').update({ active: !c.active }).eq('id', c.id)); await reload(); } catch (e) { toast(friendlyError(e), 'error'); }
  };
  return (
    <div className="card">
      {canWrite && <div className="toolbar"><input placeholder="New expense category" value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn primary" disabled={!name.trim()} onClick={add}>Add category</button></div>}
      <table className="table"><thead><tr><th>Category</th><th>Status</th><th /></tr></thead>
        <tbody>{categories.map((c) => (
          <tr key={c.id}><td>{c.name}</td><td>{c.active ? 'Active' : 'Inactive'}</td>
            <td>{canWrite && <button className="btn tiny" onClick={() => toggle(c)}>{c.active ? 'Deactivate' : 'Activate'}</button>}</td></tr>))}
        </tbody></table>
    </div>
  );
}

export function AuditTab() {
  const { data, loading, error } = useQuery(() => q(supabase.from('audit_log').select('*').order('at', { ascending: false }).limit(1000)), []);
  const { data: users } = useQuery(() => q(supabase.from('profiles').select('id, email')), []);
  if (loading) return <Loading />;
  return (
    <div className="card"><ErrorBox error={error} />
      <DataTable title="Audit Log" rows={data || []} pageSize={100}
        columns={[{ key: 'at', label: 'When', value: (r) => fmtDateTime(r.at) }, { key: 'user', label: 'User', value: (r) => (users || []).find((u) => u.id === r.user_id)?.email || 'system' },
          { key: 'action', label: 'Action' }, { key: 'table_name', label: 'Table' },
          { key: 'ref', label: 'Record', value: (r) => (r.new_data || r.old_data || {}).doc_no || (r.new_data || r.old_data || {}).voucher_no || (r.new_data || r.old_data || {}).name || r.record_id },
          { key: 'chg', label: 'Changes', value: (r) => {
            if (r.action !== 'UPDATE') return r.action === 'DELETE' ? 'deleted' : 'created';
            return Object.keys(r.new_data || {}).filter((k) => k !== 'updated_at' && JSON.stringify(r.new_data[k]) !== JSON.stringify(r.old_data?.[k]))
              .map((k) => `${k}: ${JSON.stringify(r.old_data?.[k])} → ${JSON.stringify(r.new_data[k])}`).join('; ').slice(0, 300);
          } }]} />
    </div>
  );
}

const BACKUP_TABLES = ['company', 'accounts', 'parties', 'items', 'invoices', 'invoice_lines', 'payments', 'allocations', 'expense_categories', 'expenses',
  'transfers', 'manual_journals', 'journal_entries', 'journal_lines', 'stock_movements', 'bank_statements', 'bank_statement_lines', 'service_reports', 'documents', 'voucher_series', 'voucher_sequences'];

export function BackupTab() {
  const toast = useToast();
  const [busy, setBusy] = useState('');
  const run = async () => {
    const wb = XLSX.utils.book_new();
    try {
      for (const t of BACKUP_TABLES) {
        setBusy(`Exporting ${t}…`);
        const rows = await qAll(() => supabase.from(t).select('*'));
        const clean = rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v !== null && typeof v === 'object' ? JSON.stringify(v) : k === 'signature_data' ? (v ? '[signature]' : '') : v])));
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(clean.length ? clean : [{ empty: '' }]), t.slice(0, 31));
      }
      XLSX.writeFile(wb, `AAT_ERP_backup_${new Date().toISOString().slice(0, 10)}.xlsx`);
      toast('Backup downloaded');
    } catch (e) { toast(friendlyError(e), 'error'); }
    setBusy('');
  };
  return (
    <div className="card">
      <h3>Backups</h3>
      <p>Your data lives in a PostgreSQL database on Supabase. Supabase takes <b>automatic daily backups</b> on paid plans (Pro plan: 7 days retention; enable Point-in-Time Recovery for minute-level restore) — see Supabase dashboard → Database → Backups.</p>
      <p>You can also download a complete copy of every table as an Excel workbook at any time (uploaded files stay in Storage):</p>
      <button className="btn primary" disabled={Boolean(busy)} onClick={run}>{busy || '⬇ Download full data backup (Excel)'}</button>
    </div>
  );
}

export default function Settings() {
  const { isAdmin } = useMasters();
  const [tab, setTab] = useState('company');
  const tabs = [['company', 'Company'], ['series', 'Voucher Numbering'], ['categories', 'Expense Categories']];
  return (
    <div>
      <PageHeader title="Settings" />
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      {tab === 'company' && <CompanyTab />}
      {tab === 'series' && <SeriesTab />}
      {tab === 'categories' && <CategoriesTab />}
      {isAdmin && <p className="muted">Users, access rights, audit log and backups are in <Link to="/admin">Admin Panel</Link>.</p>}
    </div>
  );
}
