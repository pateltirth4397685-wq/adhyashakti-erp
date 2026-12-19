import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { q, rpc, useQuery } from '../lib/api';
import { drcr, fmtDate, inr, num, rupee, SOURCE_LABEL, sourceLink, todayISO } from '../lib/format';
import { ledgerStatementPdf } from '../lib/pdf';
import { DateRange, ErrorBox, Field, Loading, PageHeader, Stat, Tabs, useDateRange } from '../components/ui';
import { PartySelect, useMasters } from '../components/Masters';
import DataTable from '../components/DataTable';
import { PartyForm } from './Parties';

export default function PartyLedger() {
  const { id } = useParams();
  const nav = useNavigate();
  const { partyById, canWrite } = useMasters();
  const [range, setRange] = useDateRange('fy');
  const [form, setForm] = useState(null);
  const [type, setType] = useState('all');
  const party = partyById[id];

  return (
    <div>
      <PageHeader title="Party Ledger" sub="Create a party, then view its ledger, pending bills and statement">
        <div style={{ minWidth: 300 }}><PartySelect value={id || null} includeInactive onChange={(v) => nav(v ? `/party-ledger/${v}` : '/party-ledger')} /></div>
        {canWrite && <button className="btn primary" onClick={() => setForm({})}>+ Create Party Ledger</button>}
        {canWrite && party && <button className="btn" onClick={() => setForm(party)}>Edit party</button>}
      </PageHeader>
      {!party && (
        <>
          <Tabs tabs={[['all', 'All parties'], ['customer', 'Customers'], ['supplier', 'Suppliers']]} value={type} onChange={setType} />
          <AllParties type={type} onOpen={(pid) => nav(`/party-ledger/${pid}`)} />
        </>
      )}
      {party && <LedgerView party={party} range={range} setRange={setRange} />}
      {form && <PartyForm party={form.id ? form : null} onClose={() => setForm(null)} onSaved={(p) => nav(`/party-ledger/${p.id}`)} />}
    </div>
  );
}

function AllParties({ type, onOpen }) {
  const { data, loading, error, reload } = useQuery(() => rpc('party_balances', { p_to: todayISO() }), []);
  if (loading) return <Loading />;
  const rows = (data || []).filter((p) => type === 'all' || p.party_type === type || p.party_type === 'both').map((r) => ({ ...r, id: r.party_id }));
  return (
    <div className="card"><ErrorBox error={error} onRetry={reload} />
      <DataTable title="Party ledgers" rows={rows} onRowClick={(r) => onOpen(r.party_id)} emptyText="No parties yet — click “Create Party Ledger”."
        columns={[{ key: 'name', label: 'Party (click to open ledger)' }, { key: 'party_type', label: 'Type' }, { key: 'phone', label: 'Phone' }, { key: 'gstin', label: 'GSTIN' },
          { key: 'pending_docs', label: 'Pending bills', align: 'right' },
          { key: 'dr', label: 'Receivable (Dr)', type: 'money', sum: true, value: (r) => (r.balance > 0 ? r.balance : 0) },
          { key: 'cr', label: 'Payable (Cr)', type: 'money', sum: true, value: (r) => (r.balance < 0 ? -r.balance : 0) }]} />
    </div>
  );
}

function LedgerView({ party, range, setRange }) {
  const nav = useNavigate();
  const { canWrite, company } = useMasters();
  const { data, loading, error, reload } = useQuery(async () => {
    const [rows, pending] = await Promise.all([
      rpc('account_ledger', { p_account: party.account_id, p_from: range.from, p_to: range.to }),
      q(supabase.from('invoices').select('id, doc_type, doc_no, doc_date, due_date, grand_total, paid_amount')
        .eq('party_id', party.id).in('status', ['open', 'partial']).in('doc_type', ['sale', 'purchase', 'sale_return', 'purchase_return']).order('doc_date')),
    ]);
    return { rows: rows.map((r, i) => ({ ...r, id: r.entry_id || 'open' + i, type_label: SOURCE_LABEL[r.source_type] || r.source_type })), pending };
  }, [party.id, party.updated_at, range.from, range.to]);

  const rows = data?.rows || [];
  const opening = num(rows[0]?.balance);
  const closing = rows.length ? num(rows[rows.length - 1].balance) : 0;
  const dr = rows.reduce((a, r) => a + num(r.debit), 0);
  const cr = rows.reduce((a, r) => a + num(r.credit), 0);
  const isCust = party.party_type !== 'supplier';
  const pdf = (mode) => ledgerStatementPdf({ party, rows, from: range.from, to: range.to, pending: data?.pending || [], mode });
  const phone = String(party.phone || '').replace(/\D/g, '');
  const waPhone = phone.length === 10 ? '91' + phone : phone;
  const waText = encodeURIComponent(closing > 0
    ? `Dear ${party.name}, your outstanding balance with ${company.name} as on ${fmtDate(range.to)} is Rs. ${inr(closing)}. Kindly arrange payment. Thank you.`
    : `Dear ${party.name}, your account statement with ${company.name} from ${fmtDate(range.from)} to ${fmtDate(range.to)}: closing balance Rs. ${inr(Math.abs(closing))} ${closing < 0 ? 'Cr' : ''}.`);

  return (
    <div>
      <div className="card">
        <div className="card-head">
          <div>
            <h3><Link to={`/parties/${party.id}`}>{party.name}</Link> <span className="muted">({party.party_type}{party.active ? '' : ', inactive'})</span></h3>
            <div className="muted">{[party.gstin && 'GSTIN ' + party.gstin, party.phone, party.email, [party.address, party.city].filter(Boolean).join(', ')].filter(Boolean).join(' • ')}</div>
          </div>
          <div className="page-actions">
            <DateRange value={range} onChange={setRange} />
          </div>
        </div>
        <div className="page-actions">
          <button className="btn" onClick={() => pdf('save')}>⬇ Statement PDF</button>
          <button className="btn" onClick={() => pdf('print')}>🖨 Print</button>
          {waPhone && <a className="btn" href={`https://wa.me/${waPhone}?text=${waText}`} target="_blank" rel="noreferrer">💬 WhatsApp balance</a>}
          {canWrite && isCust && <Link className="btn" to={`/docs/sale/new?party=${party.id}`}>+ Sales Invoice</Link>}
          {canWrite && isCust && <Link className="btn" to={`/payments/in?new=1&party=${party.id}`}>+ Payment In</Link>}
          {canWrite && party.party_type !== 'customer' && <Link className="btn" to={`/docs/purchase/new?party=${party.id}`}>+ Purchase Bill</Link>}
          {canWrite && party.party_type !== 'customer' && <Link className="btn" to={`/payments/out?new=1&party=${party.id}`}>+ Payment Out</Link>}
        </div>
      </div>
      <div className="stats">
        <Stat label="Opening balance" value={drcr(opening)} sub={`as on ${fmtDate(range.from)}`} />
        <Stat label="Total debit (bills / payments made)" value={rupee(dr)} />
        <Stat label="Total credit (receipts / bills received)" value={rupee(cr)} />
        <Stat label="Closing balance" value={drcr(closing)} tone={closing > 0 ? 'amber' : closing < 0 ? 'red' : 'green'}
          sub={closing > 0 ? 'Receivable from party' : closing < 0 ? 'Payable to party' : 'Settled'} />
      </div>
      <ErrorBox error={error} onRetry={reload} />
      {loading ? <Loading /> : (
        <div className="card">
          <DataTable title={`Ledger - ${party.name}`} subtitle={`${fmtDate(range.from)} to ${fmtDate(range.to)}`} rows={rows} pageSize={500}
            onRowClick={(x) => { const l = sourceLink(x.source_type, x.source_id); if (l) nav(l); }}
            columns={[{ key: 'entry_date', label: 'Date', type: 'date' }, { key: 'voucher_no', label: 'Voucher' }, { key: 'type_label', label: 'Type' },
              { key: 'narration', label: 'Particulars' }, { key: 'debit', label: 'Debit', type: 'money' }, { key: 'credit', label: 'Credit', type: 'money' },
              { key: 'balance', label: 'Balance', align: 'right', sortable: false, value: (x) => drcr(x.balance) }]}
            footer={<tr><td colSpan={4}>Totals / Closing balance</td><td className="r">{inr(dr)}</td><td className="r">{inr(cr)}</td><td className="r"><b>{drcr(closing)}</b></td></tr>} />
        </div>
      )}
      {data?.pending?.length > 0 && (
        <div className="card">
          <div className="card-head"><h3>Pending bills ({data.pending.length})</h3></div>
          <DataTable title={`Pending bills - ${party.name}`} rows={data.pending} searchable={false} onRowClick={(r) => nav(`/docs/${r.doc_type}/${r.id}`)}
            columns={[{ key: 'doc_no', label: 'Bill' }, { key: 'doc_date', label: 'Date', type: 'date' }, { key: 'due_date', label: 'Due', type: 'date' },
              { key: 'grand_total', label: 'Bill amount', type: 'money', sum: true }, { key: 'paid_amount', label: 'Settled', type: 'money', sum: true },
              { key: 'bal', label: 'Pending', type: 'money', sum: true, value: (r) => num(r.grand_total) - num(r.paid_amount) }]} />
        </div>
      )}
      <Field label=""><span className="muted">Dr balance = party owes you • Cr balance = you owe the party. Opening balance is set in the party record (Edit party).</span></Field>
    </div>
  );
}
