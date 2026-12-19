import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { friendlyError, q, rpc, useQuery } from '../lib/api';
import { drcr, fmtDate, GSTIN_RE, inr, rupee, STATES, todayISO } from '../lib/format';
import { Badge, ErrorBox, Field, Loading, Modal, PageHeader, Tabs, useConfirm, useToast } from '../components/ui';
import { useMasters } from '../components/Masters';
import DataTable from '../components/DataTable';
import Ledger from '../components/Ledger';
import Attachments from '../components/Attachments';

const EMPTY = { party_type: 'customer', name: '', contact_person: '', phone: '', email: '', gstin: '', pan: '', address: '', city: 'Ahmedabad',
  state_code: '24', pincode: '', credit_days: 0, opening_balance: 0, opening_dc: 'Dr', notes: '', active: true };

export function PartyForm({ party, defaultType, onClose, onSaved }) {
  const { reload } = useMasters();
  const toast = useToast();
  const [f, setF] = useState(() => (party ? { ...EMPTY, ...party } : { ...EMPTY, party_type: defaultType || 'customer', opening_dc: defaultType === 'supplier' ? 'Cr' : 'Dr' }));
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const save = async (e) => {
    e.preventDefault();
    const gstin = f.gstin.trim().toUpperCase();
    if (gstin && !GSTIN_RE.test(gstin)) { toast('GSTIN format is not valid (15 characters, e.g. 24AQYPP5656K1ZW)', 'error'); return; }
    if (f.email && !/^\S+@\S+\.\S+$/.test(f.email)) { toast('Email is not valid', 'error'); return; }
    if (f.phone && !/^[+\d\s\-()]{6,20}$/.test(f.phone)) { toast('Phone number is not valid', 'error'); return; }
    setBusy(true);
    const row = { party_type: f.party_type, name: f.name.trim(), contact_person: f.contact_person || null, phone: f.phone || null, email: f.email || null,
      gstin: gstin || null, pan: f.pan || (gstin ? gstin.slice(2, 12) : null), address: f.address || null, city: f.city || null,
      state_code: gstin ? gstin.slice(0, 2) : f.state_code, state: (STATES.find((s) => s[0] === (gstin ? gstin.slice(0, 2) : f.state_code)) || [])[1] || null,
      pincode: f.pincode || null, credit_days: Number(f.credit_days) || 0, opening_balance: Math.abs(Number(f.opening_balance) || 0),
      opening_dc: f.opening_dc, notes: f.notes || null, active: f.active };
    try {
      const saved = party
        ? await q(supabase.from('parties').update(row).eq('id', party.id).select().single())
        : await q(supabase.from('parties').insert(row).select().single());
      await reload();
      toast(party ? 'Party updated' : 'Party created');
      onSaved?.(saved);
      onClose();
    } catch (err) { toast(friendlyError(err), 'error'); }
    setBusy(false);
  };
  return (
    <Modal title={party ? `Edit ${party.name}` : 'New Party'} onClose={onClose} width={820}>
      <form onSubmit={save}>
        <div className="form-grid">
          <Field label="Party type" required>
            <select value={f.party_type} onChange={set('party_type')}>
              <option value="customer">Customer</option><option value="supplier">Supplier</option><option value="both">Customer & Supplier</option>
            </select>
          </Field>
          <Field label="Name" required span={2}><input value={f.name} onChange={set('name')} required autoFocus /></Field>
          <Field label="GSTIN" hint="State is taken from GSTIN"><input value={f.gstin} onChange={set('gstin')} maxLength={15} style={{ textTransform: 'uppercase' }} /></Field>
          <Field label="PAN"><input value={f.pan || ''} onChange={set('pan')} maxLength={10} /></Field>
          <Field label="Contact person"><input value={f.contact_person || ''} onChange={set('contact_person')} /></Field>
          <Field label="Phone"><input value={f.phone || ''} onChange={set('phone')} /></Field>
          <Field label="Email"><input value={f.email || ''} onChange={set('email')} /></Field>
          <Field label="Credit days"><input type="number" min="0" value={f.credit_days} onChange={set('credit_days')} /></Field>
          <Field label="Address" span={3}><textarea rows={2} value={f.address || ''} onChange={set('address')} /></Field>
          <Field label="City"><input value={f.city || ''} onChange={set('city')} /></Field>
          <Field label="State">
            <select value={f.gstin?.length === 15 ? f.gstin.slice(0, 2) : f.state_code} onChange={set('state_code')} disabled={f.gstin?.length === 15}>
              {STATES.map(([c, n]) => <option key={c} value={c}>{c} - {n}</option>)}
            </select>
          </Field>
          <Field label="Pincode"><input value={f.pincode || ''} onChange={set('pincode')} maxLength={6} /></Field>
          <Field label="Opening balance (₹)" hint={`As on books start date. Dr = party owes you, Cr = you owe party`}>
            <div className="input-group">
              <input type="number" step="0.01" min="0" value={f.opening_balance} onChange={set('opening_balance')} />
              <select value={f.opening_dc} onChange={set('opening_dc')}><option>Dr</option><option>Cr</option></select>
            </div>
          </Field>
          <Field label="Notes" span={2}><input value={f.notes || ''} onChange={set('notes')} /></Field>
          <Field label="Status"><label className="check"><input type="checkbox" checked={f.active} onChange={set('active')} /> Active</label></Field>
        </div>
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save Party'}</button>
        </div>
      </form>
    </Modal>
  );
}

export default function Parties() {
  const nav = useNavigate();
  const { canWrite } = useMasters();
  const [type, setType] = useState('all');
  const [edit, setEdit] = useState(null);
  const { data, loading, error, reload } = useQuery(() => rpc('party_balances', { p_to: todayISO() }), []);
  const rows = (data || []).filter((p) => type === 'all' || p.party_type === type || p.party_type === 'both');
  const recv = rows.filter((r) => r.balance > 0).reduce((a, r) => a + Number(r.balance), 0);
  const pay = rows.filter((r) => r.balance < 0).reduce((a, r) => a - Number(r.balance), 0);
  return (
    <div>
      <PageHeader title="Parties" sub={`Receivable ${rupee(recv)} • Payable ${rupee(pay)}`}>
        {canWrite && <button className="btn primary" onClick={() => setEdit({})}>+ New Party</button>}
      </PageHeader>
      <Tabs tabs={[['all', 'All'], ['customer', 'Customers'], ['supplier', 'Suppliers']]} value={type} onChange={setType} />
      <ErrorBox error={error} onRetry={reload} />
      {loading ? <Loading /> : (
        <DataTable title="Party Balances" rows={rows} onRowClick={(r) => nav(`/parties/${r.party_id}`)}
          columns={[
            { key: 'name', label: 'Name' },
            { key: 'party_type', label: 'Type' },
            { key: 'phone', label: 'Phone' },
            { key: 'gstin', label: 'GSTIN' },
            { key: 'pending_docs', label: 'Pending bills', align: 'right' },
            { key: 'oldest_due', label: 'Oldest due', type: 'date' },
            { key: 'balance', label: 'Balance', align: 'right', value: (r) => Number(r.balance), render: (r) => <span className={r.balance > 0 ? 'pos' : r.balance < 0 ? 'neg' : ''}>{drcr(r.balance)}</span> },
          ]} />
      )}
      {edit && <PartyForm party={edit.id ? edit : null} onClose={() => setEdit(null)} onSaved={reload} />}
    </div>
  );
}

export function PartyDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const { partyById, canWrite, reload: reloadMasters } = useMasters();
  const toast = useToast();
  const confirm = useConfirm();
  const party = partyById[id];
  const [tab, setTab] = useState('ledger');
  const [edit, setEdit] = useState(false);
  const { data: bal } = useQuery(() => rpc('party_balances', { p_to: todayISO() }).then((r) => r.find((x) => x.party_id === id)), [id, party?.updated_at]);
  const { data: docs } = useQuery(() => q(supabase.from('invoices').select('*').eq('party_id', id).order('doc_date', { ascending: false })), [id]);
  const { data: pays } = useQuery(() => q(supabase.from('payments').select('*').eq('party_id', id).order('pay_date', { ascending: false })), [id]);
  if (!party) return <Loading />;
  const del = async () => {
    if (!(await confirm({ message: `Delete party ${party.name}? Only possible when it has no transactions.`, danger: true, confirmText: 'Delete' }))) return;
    try { await rpc('delete_party', { p_id: id }); await reloadMasters(); toast('Party deleted'); nav('/parties'); } catch (e) { toast(friendlyError(e), 'error'); }
  };
  const isCust = party.party_type !== 'supplier';
  return (
    <div>
      <PageHeader title={party.name} sub={`${party.party_type.toUpperCase()} ${party.gstin ? '• GSTIN ' + party.gstin : ''} ${party.active ? '' : '• INACTIVE'}`}>
        {canWrite && isCust && <Link className="btn primary" to={`/docs/sale/new?party=${id}`}>+ Sales Invoice</Link>}
        {canWrite && isCust && <Link className="btn" to={`/payments/in?new=1&party=${id}`}>+ Payment In</Link>}
        {canWrite && party.party_type !== 'customer' && <Link className="btn" to={`/docs/purchase/new?party=${id}`}>+ Purchase Bill</Link>}
        {canWrite && party.party_type !== 'customer' && <Link className="btn" to={`/payments/out?new=1&party=${id}`}>+ Payment Out</Link>}
        <Link className="btn" to={`/party-ledger/${id}`}>📘 Ledger statement</Link>
        {canWrite && <button className="btn" onClick={() => setEdit(true)}>Edit</button>}
        {canWrite && <button className="btn danger" onClick={del}>Delete</button>}
      </PageHeader>
      <div className="stats">
        <div className="stat blue"><div className="stat-label">Current balance</div><div className="stat-value">{drcr(bal?.balance || 0)}</div>
          <div className="stat-sub">{Number(bal?.balance) > 0 ? 'Receivable from party' : Number(bal?.balance) < 0 ? 'Payable to party' : 'Settled'}</div></div>
        <div className="stat"><div className="stat-label">Contact</div><div className="stat-sub">{[party.contact_person, party.phone, party.email].filter(Boolean).join(' • ') || '-'}</div>
          <div className="stat-sub">{[party.address, party.city, party.pincode].filter(Boolean).join(', ')}</div></div>
        <div className="stat"><div className="stat-label">Opening balance</div><div className="stat-value">{inr(party.opening_balance)} {party.opening_dc}</div><div className="stat-sub">Credit days: {party.credit_days}</div></div>
      </div>
      <Tabs tabs={[['ledger', 'Ledger'], ['docs', 'Invoices & Notes'], ['payments', 'Payments'], ['files', 'Documents']]} value={tab} onChange={setTab} />
      {tab === 'ledger' && <div className="card"><Ledger accountId={party.account_id} title={`Ledger - ${party.name}`} /></div>}
      {tab === 'docs' && (
        <div className="card"><DataTable title={`Documents - ${party.name}`} rows={docs || []} onRowClick={(r) => nav(`/docs/${r.doc_type}/${r.id}`)}
          columns={[{ key: 'doc_date', label: 'Date', type: 'date' }, { key: 'doc_no', label: 'No.' }, { key: 'doc_type', label: 'Type' },
            { key: 'ref_no', label: 'Ref' }, { key: 'grand_total', label: 'Total', type: 'money' },
            { key: 'bal', label: 'Balance', type: 'money', value: (r) => (['sale', 'purchase', 'sale_return', 'purchase_return'].includes(r.doc_type) && r.status !== 'cancelled' ? r.grand_total - r.paid_amount : 0) },
            { key: 'status', label: 'Status', render: (r) => <Badge status={r.status} /> }]} /></div>
      )}
      {tab === 'payments' && (
        <div className="card"><DataTable title={`Payments - ${party.name}`} rows={pays || []} onRowClick={(r) => nav(`/payments/${r.direction}/${r.id}`)}
          columns={[{ key: 'pay_date', label: 'Date', type: 'date' }, { key: 'voucher_no', label: 'Voucher' }, { key: 'direction', label: 'In/Out' },
            { key: 'mode', label: 'Mode' }, { key: 'reference_no', label: 'Reference' }, { key: 'amount', label: 'Amount', type: 'money' },
            { key: 'adv', label: 'Unadjusted', type: 'money', value: (r) => (r.status === 'active' ? r.amount - r.allocated_amount : 0) },
            { key: 'status', label: 'Status', render: (r) => <Badge status={r.status} /> }]} /></div>
      )}
      {tab === 'files' && <Attachments entityType="party" entityId={id} partyId={id} category={isCust ? 'customer_doc' : 'supplier_doc'} title="Party documents" />}
      {edit && <PartyForm party={party} onClose={() => setEdit(false)} />}
      <div className="muted small-pad">Created {fmtDate(party.created_at)}</div>
    </div>
  );
}
