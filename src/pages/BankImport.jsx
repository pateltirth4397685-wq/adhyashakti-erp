import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { friendlyError, q, qAll, rpc, useQuery } from '../lib/api';
import { detectHeader, guessMapping, readStatementFile, suggestFor, toTransactions } from '../lib/bankParser';
import { fmtDate, fmtDateTime, inr } from '../lib/format';
import { uploadFiles } from '../lib/storage';
import { Badge, ErrorBox, Field, Loading, PageHeader, Tabs, useConfirm, useToast } from '../components/ui';
import { AccountSelect, useMasters } from '../components/Masters';
import DataTable from '../components/DataTable';
import { PaymentForm } from './Payments';
import { ExpenseForm } from './Expenses';
import { TransferForm } from './Banking';
import BankBulk from './BankBulk';

const FIELDS = [['date', 'Transaction date', true], ['value_date', 'Value date'], ['description', 'Description / narration', true], ['debit', 'Debit / withdrawal'],
  ['credit', 'Credit / deposit'], ['amount', 'Single amount column'], ['drcr', 'Dr/Cr indicator'], ['balance', 'Balance'], ['reference', 'Cheque / reference no.']];

function UploadTab({ account, setAccount, onImported }) {
  const toast = useToast();
  const { canWrite } = useMasters();
  const [file, setFile] = useState(null);
  const [rows, setRows] = useState(null);
  const [hdr, setHdr] = useState(-1);
  const [map, setMap] = useState({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);

  const load = async (f) => {
    setFile(f); setErr(null); setRows(null);
    try {
      const r = await readStatementFile(f);
      const h = detectHeader(r);
      setRows(r); setHdr(h);
      setMap(h >= 0 ? guessMapping(r[h]) : {});
      if (h < 0) setErr('Could not find the header row automatically. Choose it below.');
    } catch (e) { setErr(e.message); }
  };
  const parsed = useMemo(() => (rows && hdr >= 0 && map.date !== undefined ? toTransactions(rows, hdr, map) : { txns: [], errors: [] }), [rows, hdr, map]);
  const totals = parsed.txns.reduce((a, t) => ({ dr: a.dr + t.debit, cr: a.cr + t.credit }), { dr: 0, cr: 0 });

  const doImport = async () => {
    if (!account) { toast('Select the bank account for this statement', 'error'); return; }
    if (!parsed.txns.length) { toast('No transactions to import', 'error'); return; }
    setBusy(true);
    try {
      let docId = null;
      try { const [d] = await uploadFiles([file], { category: 'bank_statement', entityType: 'bank_statement' }); docId = d.id; }
      catch (e) { toast('Statement file could not be stored: ' + friendlyError(e), 'error'); }
      const res = await rpc('import_bank_lines', { p: { account_id: account, file_name: file.name, document_id: docId, lines: parsed.txns } });
      if (docId) await q(supabase.from('documents').update({ entity_id: res.statement_id }).eq('id', docId));
      toast(`${res.imported} new transaction(s) imported, ${res.duplicates} duplicate(s) skipped`);
      setRows(null); setFile(null);
      onImported();
    } catch (e) { toast(friendlyError(e), 'error'); }
    setBusy(false);
  };

  const header = rows && hdr >= 0 ? rows[hdr] : [];
  return (
    <div className="card">
      <div className="form-grid">
        <Field label="Bank account" required><AccountSelect value={account} onChange={setAccount} kinds={['bank']} /></Field>
        <Field label="Statement file (PDF / Excel / CSV)" span={2}>
          <input type="file" accept=".pdf,.xls,.xlsx,.csv,.txt" disabled={!canWrite} onChange={(e) => e.target.files[0] && load(e.target.files[0])} />
        </Field>
      </div>
      <ErrorBox error={err} />
      {rows && (
        <>
          <h3>Column mapping</h3>
          <div className="form-grid compact">
            <Field label="Header row">
              <select value={hdr} onChange={(e) => { const h = Number(e.target.value); setHdr(h); setMap(guessMapping(rows[h] || [])); }}>
                <option value={-1}>Select…</option>
                {rows.slice(0, 60).map((r, i) => <option key={i} value={i}>Row {i + 1}: {r.join(' | ').slice(0, 80)}</option>)}
              </select>
            </Field>
            {hdr >= 0 && FIELDS.map(([k, l, req]) => (
              <Field key={k} label={l} required={req}>
                <select value={map[k] ?? ''} onChange={(e) => setMap({ ...map, [k]: e.target.value === '' ? undefined : Number(e.target.value) })}>
                  <option value="">— not in file —</option>
                  {header.map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}
                </select>
              </Field>
            ))}
          </div>
          <div className="alloc-summary">{parsed.txns.length} transactions • Debits ₹ {inr(totals.dr)} • Credits ₹ {inr(totals.cr)}
            {parsed.errors.length > 0 && <span className="neg"> • {parsed.errors.length} row(s) skipped</span>}</div>
          <DataTable title="Statement preview" exportable={false} rows={parsed.txns.map((t, i) => ({ ...t, id: i }))} pageSize={50}
            columns={[{ key: 'txn_date', label: 'Date', type: 'date' }, { key: 'description', label: 'Description' }, { key: 'utr', label: 'UTR' },
              { key: 'reference', label: 'Ref' }, { key: 'debit', label: 'Debit', type: 'money' }, { key: 'credit', label: 'Credit', type: 'money' }, { key: 'balance', label: 'Balance', type: 'money' }]} />
          <div className="form-foot"><button className="btn primary" disabled={busy || !parsed.txns.length} onClick={doImport}>{busy ? 'Importing…' : `Import ${parsed.txns.length} transactions`}</button></div>
          <p className="muted">Duplicate lines (already imported earlier) are skipped automatically. Nothing is posted to the books until you confirm lines in “Bulk entry” or “One-by-one matching”.</p>
        </>
      )}
    </div>
  );
}

function ReviewTab({ account, setAccount }) {
  const { parties, accounts, categories, canWrite } = useMasters();
  const toast = useToast();
  const [status, setStatus] = useState('unmatched');
  const [action, setAction] = useState(null);
  const { data, loading, error, reload } = useQuery(async () => {
    if (!account) return null;
    const [lines, payments, expenses, transfers, invoices] = await Promise.all([
      qAll(() => supabase.from('bank_statement_lines').select('*').eq('account_id', account).order('txn_date', { ascending: false })),
      qAll(() => supabase.from('payments').select('id, voucher_no, direction, pay_date, amount, account_id, reference_no, bank_line_id, parties(name)').eq('status', 'active').eq('account_id', account).is('bank_line_id', null)),
      qAll(() => supabase.from('expenses').select('id, voucher_no, exp_date, total, paid_to, account_id, settled_account_id, bank_line_id').eq('status', 'active').is('bank_line_id', null)),
      qAll(() => supabase.from('transfers').select('*').eq('status', 'active').is('bank_line_id', null)),
      qAll(() => supabase.from('invoices').select('id, doc_no, doc_type, party_id, grand_total, paid_amount, parties(name)').in('doc_type', ['sale', 'purchase']).in('status', ['open', 'partial'])),
    ]);
    return { lines, payments: payments.map((p) => ({ ...p, party_name: p.parties?.name })), expenses, transfers, invoices: invoices.map((i) => ({ ...i, party_name: i.parties?.name })) };
  }, [account]);

  const ctx = data && { ...data, parties: parties.filter((p) => p.active), accounts };
  const lines = (data?.lines || []).filter((l) => status === 'all' || l.status === status);

  const accept = async (line, s) => {
    try { await rpc('link_bank_line', { p_line: line.id, p_type: s.type, p_id: s.id }); toast('Matched'); reload(); } catch (e) { toast(friendlyError(e), 'error'); }
  };
  const setLine = async (line, st) => {
    try { await rpc(st === 'unlink' ? 'unlink_bank_line' : 'set_bank_line_status', st === 'unlink' ? { p_line: line.id } : { p_line: line.id, p_status: st }); reload(); }
    catch (e) { toast(friendlyError(e), 'error'); }
  };
  const open = (line, kind, s = {}) => {
    const amt = line.credit > 0 ? Number(line.credit) : Number(line.debit);
    const base = { bank_line_id: line.id };
    if (kind === 'payment_in' || kind === 'payment_out') {
      setAction({ kind, line, initial: { ...base, party_id: s.party_id || null, amount: amt, pay_date: line.txn_date, account_id: account, reference_no: line.utr || line.reference || '',
        mode: /UPI/i.test(line.description) ? 'upi' : /RTGS/i.test(line.description) ? 'rtgs' : /IMPS/i.test(line.description) ? 'imps' : /CHQ|CHEQUE|CLG/i.test(line.description) ? 'cheque' : 'neft',
        allocations: s.invoice_id ? { [s.invoice_id]: s.amount } : {}, notes: line.description } });
    } else if (kind === 'expense') {
      setAction({ kind, line, initial: { ...base, category: s.category || null, amount: amt, exp_date: line.txn_date, account_id: account, paid_to: s.category === 'Bank Charges' ? 'Bank' : '',
        description: line.description, mode: 'bank', reference_no: line.utr || line.reference || '' } });
    } else if (kind === 'transfer') {
      const other = s.other_account_id || null;
      setAction({ kind, line, initial: { ...base, amount: amt, tr_date: line.txn_date, reference_no: line.utr || line.reference || '', notes: line.description,
        from_account_id: line.credit > 0 ? other : account, to_account_id: line.credit > 0 ? account : other } });
    }
  };
  const done = () => { setAction(null); reload(); };

  return (
    <div>
      <div className="toolbar">
        <Field label="Bank account"><AccountSelect value={account} onChange={setAccount} kinds={['bank']} /></Field>
        <Field label="Show">
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="unmatched">Unmatched (to review)</option><option value="matched">Matched</option><option value="ignored">Ignored</option><option value="all">All</option>
          </select>
        </Field>
      </div>
      {!account && <div className="empty">Select a bank account.</div>}
      <ErrorBox error={error} onRetry={reload} />
      {loading && account && <Loading />}
      {data && lines.length === 0 && <div className="empty">No {status === 'all' ? '' : status} statement lines.</div>}
      {data && lines.map((l) => {
        const sugg = l.status === 'unmatched' ? suggestFor(l, ctx) : [];
        const credit = l.credit > 0;
        return (
          <div key={l.id} className={`bankline ${credit ? 'cr' : 'dr'}`}>
            <div className="bl-main">
              <div className="bl-date">{fmtDate(l.txn_date)}</div>
              <div className="bl-desc">{l.description}<div className="muted">{[l.utr && 'UTR ' + l.utr, l.reference && 'Ref ' + l.reference, l.balance !== null && 'Bal ' + inr(l.balance)].filter(Boolean).join(' • ')}</div></div>
              <div className={`bl-amt ${credit ? 'pos' : 'neg'}`}>{credit ? '+ ' : '− '}₹ {inr(credit ? l.credit : l.debit)}<div className="muted">{credit ? 'Credit (money in)' : 'Debit (money out)'}</div></div>
              <div><Badge status={l.status} />{l.matched_type && <div className="muted">{l.matched_type}</div>}</div>
            </div>
            {canWrite && l.status === 'unmatched' && (
              <div className="bl-actions">
                {sugg.length > 0 && <div className="sugg">
                  <span className="muted">Suggestions (confirm to apply):</span>
                  {sugg.map((s, i) => (
                    <button key={i} className={`btn small ${s.kind === 'match' ? 'primary' : ''}`} onClick={() => (s.kind === 'match' ? accept(l, s) : open(l, s.kind, s))}>
                      {s.kind === 'match' ? '✔ Accept: ' : '＋ '}{s.label}
                    </button>
                  ))}
                </div>}
                <div className="manual">
                  <button className="btn tiny" onClick={() => open(l, credit ? 'payment_in' : 'payment_out')}>Create {credit ? 'Payment In' : 'Payment Out'}</button>
                  {!credit && <button className="btn tiny" onClick={() => open(l, 'expense')}>Create Expense</button>}
                  <button className="btn tiny" onClick={() => open(l, 'transfer')}>Mark as Bank Transfer</button>
                  <button className="btn tiny" onClick={() => setLine(l, 'ignored')}>Ignore</button>
                  <span className="muted">or leave unmatched for later</span>
                </div>
              </div>
            )}
            {canWrite && l.status === 'matched' && <div className="bl-actions"><button className="btn tiny" onClick={() => setLine(l, 'unlink')}>Unlink</button></div>}
            {canWrite && l.status === 'ignored' && <div className="bl-actions"><button className="btn tiny" onClick={() => setLine(l, 'unmatched')}>Restore to review</button></div>}
          </div>
        );
      })}
      {action?.kind === 'payment_in' && <PaymentForm direction="in" initial={action.initial} lockAmount lockAccount onClose={() => setAction(null)} onSaved={done} />}
      {action?.kind === 'payment_out' && <PaymentForm direction="out" initial={action.initial} lockAmount lockAccount onClose={() => setAction(null)} onSaved={done} />}
      {action?.kind === 'expense' && <ExpenseForm initial={action.initial} lockAmount lockAccount onClose={() => setAction(null)} onSaved={done} key={categories.length} />}
      {action?.kind === 'transfer' && <TransferForm initial={action.initial} lockAmount onClose={() => setAction(null)} onSaved={done} />}
    </div>
  );
}

function HistoryTab() {
  const toast = useToast();
  const confirm = useConfirm();
  const { accountById, canWrite } = useMasters();
  const { data, loading, reload } = useQuery(() => q(supabase.from('bank_statements').select('*').order('created_at', { ascending: false })), []);
  const del = async (s) => {
    if (!(await confirm({ message: `Remove import "${s.file_name}"? All its unmatched lines will be deleted (matched lines must be unlinked first).`, danger: true, confirmText: 'Remove' }))) return;
    try { await rpc('delete_bank_statement', { p_id: s.id }); toast('Import removed'); reload(); } catch (e) { toast(friendlyError(e), 'error'); }
  };
  if (loading) return <Loading />;
  return (
    <div className="card">
      <DataTable title="Statement imports" rows={data || []} columns={[
        { key: 'created_at', label: 'Imported', value: (r) => fmtDateTime(r.created_at) }, { key: 'acc', label: 'Account', value: (r) => accountById[r.account_id]?.name },
        { key: 'file_name', label: 'File' }, { key: 'period', label: 'Period', value: (r) => `${fmtDate(r.period_from)} – ${fmtDate(r.period_to)}` },
        { key: 'imported', label: 'New lines', align: 'right' }, { key: 'duplicates', label: 'Duplicates skipped', align: 'right' },
        { key: 'x', label: '', export: false, render: (r) => canWrite && <button className="btn tiny danger" onClick={() => del(r)}>Remove</button> }]} />
    </div>
  );
}

export default function BankImport() {
  const [sp] = useSearchParams();
  const { cashBank } = useMasters();
  const [tab, setTab] = useState(sp.get('tab') || 'bulk');
  const [account, setAccount] = useState(sp.get('account') || cashBank.find((a) => a.subtype === 'bank')?.id || null);
  const [key, setKey] = useState(0);
  const flow = sp.get('flow') || 'all';
  return (
    <div>
      <PageHeader title="Bank Statement Upload → Payment In / Payment Out"
        sub="1. Upload the statement (PDF / Excel / CSV)  2. Check each line's party / type  3. Post selected. Nothing is posted until you confirm." />
      <Tabs tabs={[['upload', '1. Upload statement'], ['bulk', '2. Bulk entry (Payment In / Out)'], ['review', 'One-by-one matching'], ['history', 'Import history']]} value={tab} onChange={setTab} />
      {tab === 'upload' && <UploadTab account={account} setAccount={setAccount} onImported={() => { setKey(key + 1); setTab('bulk'); }} />}
      {tab === 'bulk' && <BankBulk key={'b' + key} account={account} setAccount={setAccount} initialFlow={flow} />}
      {tab === 'review' && <ReviewTab key={key} account={account} setAccount={setAccount} />}
      {tab === 'history' && <HistoryTab />}
    </div>
  );
}
