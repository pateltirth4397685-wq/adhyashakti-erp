import { useState } from 'react';
import { Link } from 'react-router-dom';
import { createIsolatedClient, supabase } from '../lib/supabase';
import { friendlyError, rpc, useQuery } from '../lib/api';
import { fmtDateTime } from '../lib/format';
import { Badge, ErrorBox, Field, Loading, Modal, PageHeader, Stat, Tabs, useConfirm, useToast } from '../components/ui';
import { useMasters } from '../components/Masters';
import { AuditTab, BackupTab } from './Settings';

const ROLE_INFO = {
  admin: 'Full access: all entries, company settings, users & access, audit log, backup',
  accountant: 'Can create, edit and cancel all entries (sales, purchases, payments, expenses, bank). No user management.',
  viewer: 'Read-only: can view and download reports, ledgers and documents. Cannot change anything.',
};

const ACCESS = [
  ['Dashboard, reports, ledgers, documents (view / download)', true, true, true],
  ['Sales, purchases, returns, quotations, challans', true, true, false],
  ['Payment In / Payment Out / expenses / contra', true, true, false],
  ['Bank statement upload & bulk entry', true, true, false],
  ['Parties, items, chart of accounts', true, true, false],
  ['Cancel / reverse vouchers', true, true, false],
  ['Company settings, voucher prefixes', true, false, false],
  ['Create users, give / remove admin access', true, false, false],
  ['Audit log & full backup', true, false, false],
];

function CreateUserModal({ onClose, onDone }) {
  const toast = useToast();
  const [f, setF] = useState({ full_name: '', email: '', password: '', role: 'accountant' });
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const genPwd = () => {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789@#';
    const arr = new Uint32Array(12); crypto.getRandomValues(arr);
    setF({ ...f, password: Array.from(arr, (n) => chars[n % chars.length]).join('') });
  };
  const create = async (e) => {
    e.preventDefault();
    const email = f.email.trim().toLowerCase();
    if (f.password.length < 8) { toast('Password must be at least 8 characters', 'error'); return; }
    setBusy(true);
    try {
      const list = await rpc('admin_list_users');
      if (list.some((u) => (u.email || '').toLowerCase() === email)) throw new Error('A user with this email already exists. Change their role in the list instead.');
      const temp = createIsolatedClient();
      const { data, error } = await temp.auth.signUp({ email, password: f.password, options: { data: { full_name: f.full_name }, emailRedirectTo: window.location.origin } });
      if (error) throw error;
      if (!data.user || (data.user.identities && data.user.identities.length === 0)) throw new Error('This email is already registered in Supabase Auth.');
      await rpc('admin_set_user', { p_id: data.user.id, p_role: f.role, p_active: true, p_full_name: f.full_name });
      setResult({ email, password: f.password, role: f.role, needsConfirm: !data.session });
      onDone();
    } catch (err) { toast(friendlyError(err), 'error'); }
    setBusy(false);
  };
  if (result) {
    return (
      <Modal title="User created" onClose={onClose} width={520} footer={<button className="btn primary" onClick={onClose}>Done</button>}>
        <div className="ok-box">Login created with <b>{result.role}</b> access.</div>
        <div className="kv">
          <div><span>Login URL</span>{window.location.origin}</div>
          <div><span>Email</span>{result.email}</div>
          <div><span>Password</span><code>{result.password}</code></div>
        </div>
        {result.needsConfirm && <p className="muted">Email confirmation is switched on in Supabase, so the user must click the link in the confirmation email before the first login.
          To skip this for staff, turn off “Confirm email” in Supabase → Authentication → Providers → Email.</p>}
        <p className="muted">Share the password privately. The user can change it with “Forgot password” on the login screen.</p>
      </Modal>
    );
  }
  return (
    <Modal title="Create new user" onClose={onClose} width={620}>
      <form onSubmit={create}>
        <div className="form-grid">
          <Field label="Full name" required span={2}><input value={f.full_name} onChange={set('full_name')} required autoFocus /></Field>
          <Field label="Access level" required>
            <select value={f.role} onChange={set('role')}><option value="admin">Admin</option><option value="accountant">Accountant</option><option value="viewer">Viewer (read-only)</option></select>
          </Field>
          <Field label="Email (login id)" required span={2}><input type="email" value={f.email} onChange={set('email')} required autoComplete="off" /></Field>
          <Field label="Password" required hint="Min 8 characters">
            <div className="input-group"><input value={f.password} onChange={set('password')} required autoComplete="new-password" /><button type="button" className="btn" onClick={genPwd}>Generate</button></div>
          </Field>
        </div>
        <p className="muted">{ROLE_INFO[f.role]}</p>
        <div className="modal-actions"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy}>{busy ? 'Creating…' : 'Create user'}</button></div>
      </form>
    </Modal>
  );
}

function UsersTab() {
  const { profile } = useMasters();
  const toast = useToast();
  const confirm = useConfirm();
  const [create, setCreate] = useState(false);
  const [edit, setEdit] = useState({});
  const { data, loading, error, reload } = useQuery(() => rpc('admin_list_users'), []);
  const save = async (u, patch) => {
    const next = { role: u.role, active: u.active, full_name: u.full_name, ...patch };
    if (patch.role === 'admin' && !(await confirm({ message: `Give ADMIN access to ${u.email}? Admins can manage users, settings and see the audit log.`, confirmText: 'Give admin access' }))) return;
    if (u.role === 'admin' && patch.role && patch.role !== 'admin' && !(await confirm({ message: `Remove admin access from ${u.email}?`, confirmText: 'Remove admin access', danger: true }))) return;
    try { await rpc('admin_set_user', { p_id: u.id, p_role: next.role, p_active: next.active, p_full_name: next.full_name }); toast('Access updated'); reload(); }
    catch (e) { toast(friendlyError(e), 'error'); }
  };
  const reset = async (u) => {
    try { const { error: er } = await supabase.auth.resetPasswordForEmail(u.email, { redirectTo: window.location.origin }); if (er) throw er; toast(`Password reset email sent to ${u.email}`); }
    catch (e) { toast(friendlyError(e), 'error'); }
  };
  const remove = async (u) => {
    if (!(await confirm({ message: `Remove all access for ${u.email}? They will no longer be able to open the software. (Their past entries stay in the audit log.)`, danger: true, confirmText: 'Remove user' }))) return;
    try { await rpc('admin_remove_user', { p_id: u.id }); toast('User removed'); reload(); } catch (e) { toast(friendlyError(e), 'error'); }
  };
  if (loading && !data) return <Loading />;
  const pending = (data || []).filter((u) => !u.active);
  return (
    <div>
      <ErrorBox error={error} onRetry={reload} />
      <div className="card">
        <div className="card-head"><h3>Users ({(data || []).length})</h3><button className="btn primary" onClick={() => setCreate(true)}>+ Create user</button></div>
        {pending.length > 0 && <div className="alert" style={{ marginBottom: 10 }}>⚠ {pending.length} user(s) waiting for approval — set access level and tick Active.</div>}
        <div className="dt-wrap">
          <table className="table">
            <thead><tr><th>Name</th><th>Email (login)</th><th>Access level</th><th>Active</th><th>Last login</th><th>Email confirmed</th><th /></tr></thead>
            <tbody>{(data || []).map((u) => {
              const me = u.id === profile.id;
              return (
                <tr key={u.id}>
                  <td>{edit[u.id] !== undefined
                    ? <span className="input-group"><input value={edit[u.id]} onChange={(e) => setEdit({ ...edit, [u.id]: e.target.value })} />
                        <button className="btn tiny primary" onClick={() => { save(u, { full_name: edit[u.id] }); setEdit({ ...edit, [u.id]: undefined }); }}>Save</button></span>
                    : <>{u.full_name} {me && <Badge status="sent">you</Badge>} <button className="btn tiny" onClick={() => setEdit({ ...edit, [u.id]: u.full_name || '' })}>✎</button></>}</td>
                  <td>{u.email}</td>
                  <td><select value={u.role} onChange={(e) => save(u, { role: e.target.value })}>
                    <option value="admin">Admin</option><option value="accountant">Accountant</option><option value="viewer">Viewer</option></select></td>
                  <td><label className="check"><input type="checkbox" checked={u.active} disabled={me} onChange={(e) => save(u, { active: e.target.checked })} /> {u.active ? 'Active' : 'Blocked / pending'}</label></td>
                  <td>{u.last_sign_in_at ? fmtDateTime(u.last_sign_in_at) : 'Never'}</td>
                  <td>{u.email_confirmed_at ? '✔' : <span className="neg">Not yet</span>}</td>
                  <td><span className="row-actions">
                    <button className="btn tiny" onClick={() => reset(u)}>Send password reset</button>
                    {!me && <button className="btn tiny danger" onClick={() => remove(u)}>Remove</button>}
                  </span></td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
        <p className="muted">At least one active Admin is always kept — the system refuses to remove the last one.</p>
      </div>
      <div className="card">
        <div className="card-head"><h3>Access rights by level</h3></div>
        <table className="table">
          <thead><tr><th>Permission</th><th>Admin</th><th>Accountant</th><th>Viewer</th></tr></thead>
          <tbody>{ACCESS.map(([p, a, b, c]) => <tr key={p}><td>{p}</td>{[a, b, c].map((v, i) => <td key={i} className={v ? 'pos' : 'neg'}>{v ? '✔' : '✖'}</td>)}</tr>)}</tbody>
        </table>
        <p className="muted">These rights are enforced inside the database (row-level security and posting functions), not only hidden on screen.</p>
      </div>
      {create && <CreateUserModal onClose={() => setCreate(false)} onDone={reload} />}
    </div>
  );
}

function OverviewTab() {
  const { data: o, loading, error, reload } = useQuery(() => rpc('admin_overview'), []);
  if (loading) return <Loading />;
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  const healthy = o.unbalanced_entries === 0 && Number(o.trial_balance_difference) === 0;
  return (
    <div>
      <div className={`tb-check ${healthy ? 'ok' : 'bad'}`}>{healthy ? '✔ Books healthy: every journal entry balances and the trial balance agrees.' : `✖ ${o.unbalanced_entries} unbalanced entries, difference ₹ ${o.trial_balance_difference}`}</div>
      <div className="stats">
        <Stat label="Users" value={o.users} sub={`${o.active_users} active • ${o.admins} admin • ${o.pending_users} pending`} tone="blue" />
        <Stat label="Parties" value={o.parties} /><Stat label="Items" value={o.items} />
        <Stat label="Sales invoices" value={o.invoices} /><Stat label="Purchase bills" value={o.purchases} />
        <Stat label="Payments" value={o.payments} /><Stat label="Expenses" value={o.expenses} />
        <Stat label="Documents stored" value={o.documents} /><Stat label="Journal entries" value={o.journal_entries} />
        <Stat label="Bank lines to review" value={o.bank_lines_pending} tone={o.bank_lines_pending ? 'amber' : ''} />
        <Stat label="Last activity" value={<span style={{ fontSize: 15 }}>{fmtDateTime(o.last_activity) || '-'}</span>} />
      </div>
      <div className="card"><div className="page-actions">
        <Link className="btn" to="/settings">Company settings</Link><Link className="btn" to="/reports/trial-balance">Trial balance</Link>
        <Link className="btn" to="/bank-import?tab=bulk">Bank bulk entry</Link>
      </div></div>
    </div>
  );
}

export default function Admin() {
  const { isAdmin } = useMasters();
  const [tab, setTab] = useState('users');
  if (!isAdmin) return <div className="error-box">Only an Admin can open the Admin Panel.</div>;
  return (
    <div>
      <PageHeader title="Admin Panel" sub="Users, access levels, audit trail and backups" />
      <Tabs tabs={[['users', 'Users & Access'], ['overview', 'Overview'], ['audit', 'Audit Log'], ['backup', 'Backup']]} value={tab} onChange={setTab} />
      {tab === 'users' && <UsersTab />}
      {tab === 'overview' && <OverviewTab />}
      {tab === 'audit' && <AuditTab />}
      {tab === 'backup' && <BackupTab />}
    </div>
  );
}
