// Bulk entry: turn uploaded bank statement lines into Payment In / Payment Out /
// Expense / Contra entries in one go. Suggestions only pre-fill a row; nothing is
// posted until the user ticks the rows and confirms.
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { friendlyError, q, qAll, rpc, useQuery } from '../lib/api';
import { partyNameScore, suggestFor } from '../lib/bankParser';
import { fmtDate, inr, num } from '../lib/format';
import { Badge, ErrorBox, Field, Loading, Tabs, useConfirm, useToast } from '../components/ui';
import { AccountSelect, PartySelect, useMasters } from '../components/Masters';
import { PartyForm } from './Parties';

const ACTIONS_IN = [['payment_in', 'Payment In (receipt)'], ['transfer', 'Contra / transfer'], ['match', 'Match existing entry'], ['ignore', 'Ignore']];
const ACTIONS_OUT = [['expense', 'Expense'], ['payment_out', 'Purchase bill payment (supplier)'], ['journal', 'Salary (JV)'], ['transfer', 'Contra / transfer'], ['match', 'Match existing entry'], ['ignore', 'Ignore']];
const isValid = (r) => Boolean(r && ((['payment_in', 'payment_out'].includes(r.action) && r.party_id) || (r.action === 'expense' && r.category_id)
  || (r.action === 'transfer' && r.other_account_id) || (r.action === 'match' && r.match) || r.action === 'ignore' || r.action === 'journal'));
// Party name from a bank narration, e.g. "NEFT-SBIN0001234-ASTRON ZIRCON PVT LTD-UTR123" -> "ASTRON ZIRCON PVT LTD"
const NAR_STOP = new Set(['NEFT', 'RTGS', 'IMPS', 'UPI', 'TRF', 'TRANSFER', 'TO', 'BY', 'FROM', 'CR', 'DR', 'INB', 'MB', 'IB', 'CLG', 'CHQ', 'CHEQUE', 'BRN',
  'ACH', 'NACH', 'ECS', 'INWARD', 'OUTWARD', 'PAYMENT', 'P2A', 'P2M', 'REV', 'SENT', 'RECEIVED', 'UTR', 'REF', 'NO', 'MOB', 'NET', 'BANKING', 'FT', 'IFT', 'OTH', 'SELF',
  'PRCR', 'PCD', 'VPS', 'VIN', 'MPS', 'CHRGS', 'CHGS', 'CHARGES', 'GST', 'SMS', 'FEE', 'FEES', 'ATM', 'WDL', 'CASH', 'INTEREST', 'INT', 'TAX', 'TDS', 'POS', 'ECOM', 'BAL', 'MIN']);
export function nameFromNarration(desc) {
  const parts = String(desc || '').toUpperCase().split(/[\/\-:|,]+|\s{2,}/).map((t) => t.trim()).filter(Boolean);
  let best = '';
  for (const t of parts) {
    if (t.includes('@') || /^[A-Z]{4}0[A-Z0-9]{6}$/.test(t)) continue;
    const w = t.replace(/[^A-Z0-9&. ]/g, ' ').split(/\s+/).filter((x) => x && !NAR_STOP.has(x) && !/\d{3,}/.test(x));
    const name = w.join(' ').trim();
    if ((name.match(/[A-Z]/g) || []).length < 3) continue;
    if (name.length > best.length) best = name;
  }
  return best.slice(0, 60);
}

// Money paid out of the bank:
//  - narration names a company (or a known party)  -> payment against that supplier's purchase bills
//  - otherwise, up to Rs 1,00,000                    -> direct expense (fuel / bills in their own category)
//  - otherwise (above Rs 1,00,000, no company)       -> left for you to choose
export const EXPENSE_LIMIT = 100000;
const COMPANY_RE = /\b(PVT|PRIVATE|LTD|LIMITED|LLP|INC|INDUSTRIES|INDUSTRY|ENTERPRISES?|ENGINEERING|ENGINEERS|TRADERS|TRADING|CORPORATION|CORP|COMPANY|TECHNOLOGY|TECHNOLOGIES|WORKS|MILLS|AGENC(Y|IES)|SOLUTIONS|SYSTEMS|INTERNATIONAL|EXPORTS?|IMPORTS?|PRODUCTS|COMPRESSORS?|MOTORS|STEELS?|PLAST|POLYMERS?|CHEMICALS?|PHARMA|TEXTILES?|SPINNING|ELECTRICALS?|HARDWARE|INFRA|AUTOMATION|MACHINERY|MACHINES|EQUIPMENTS?|MANUFACTURING|FABRICATORS?|PNEUMATICS?|HYDRAULICS?|BEARINGS?|TOOLS)\b/;
const KEEP_EXP = ['Petrol', 'Diesel', 'Electricity', 'Telephone', 'Bank Charges'];
export const BIG_PAYMENT = 25000;
const SALARY_RE = /\bSALARY\b|\bSALARIES\b|\bSAL\b|\bWAGES?\b|\bSTIPEND\b/;
function planDebit(l, options, parties, categories) {
  const top = options[0];
  if (top && top.kind === 'match' && top.score >= 60) return { action: 'match', match: top };
  if (top && top.kind === 'transfer') return { action: 'transfer', other_account_id: top.other_account_id };
  const name = nameFromNarration(l.description);
  const catId = (n) => categories.find((c) => c.name === n)?.id || null;
  if (SALARY_RE.test(String(l.description || '').toUpperCase())) return { action: 'journal', paid_to: name || 'Salary' };
  const bill = options.find((o) => o.kind === 'expense' && KEEP_EXP.includes(o.category));
  if (bill) return { action: 'expense', category_id: catId(bill.category), paid_to: bill.category === 'Bank Charges' ? 'Bank' : (name || bill.category) };
  // only suppliers (purchase-bill parties) get a Payment Out; everybody else is an expense
  const known = parties.filter((p) => p.party_type !== 'customer').map((p) => ({ p, s: partyNameScore(l.description, p.name) })).filter((x) => x.s >= 0.6).sort((a, b) => b.s - a.s)[0];
  if (known) return { action: 'payment_out', party_id: known.p.id };
  // not one of your parties: above Rs 25,000 it is a supplier payment (goes against purchase bills, not into profit & loss);
  // small amounts are direct expenses
  if (num(l.debit) > BIG_PAYMENT) return { action: 'payment_out', party_id: null, newParty: name || 'UNIDENTIFIED BANK PAYMENT' };
  return { action: 'expense', category_id: catId('Other Expenses'), paid_to: name || 'Bank payment' };
}

const LABEL = { payment_in: 'Payment In', payment_out: 'Purchase bill payment', journal: 'Salary JV', expense: 'Expense', transfer: 'Contra', match: 'Match', ignore: 'Ignore' };

export default function BankBulk({ account, setAccount, initialFlow = 'all' }) {
  const { parties, accounts, categories, canWrite, company, reload: reloadMasters } = useMasters();
  const toast = useToast();
  const confirm = useConfirm();
  const [flow, setFlow] = useState(initialFlow === 'all' ? 'in' : initialFlow);
  const posted = useQuery(async () => {
    if (!account || flow !== 'done') return null;
    const [pays, exps, trs] = await Promise.all([
      qAll(() => supabase.from('payments').select('id, voucher_no, direction, pay_date, amount, status, reference_no, parties(name)').eq('account_id', account).not('bank_line_id', 'is', null).order('pay_date', { ascending: false })),
      qAll(() => supabase.from('expenses').select('id, voucher_no, exp_date, total, status, paid_to, account_id, settled_account_id').not('bank_line_id', 'is', null).order('exp_date', { ascending: false })),
      qAll(() => supabase.from('transfers').select('id, voucher_no, tr_date, amount, status, from_account_id, to_account_id').not('bank_line_id', 'is', null).order('tr_date', { ascending: false })),
    ]);
    const out = [
      ...pays.map((p) => ({ id: 'p' + p.id, date: p.pay_date, no: p.voucher_no, type: p.direction === 'in' ? 'Payment In' : 'Payment Out', who: p.parties?.name || '', inAmt: p.direction === 'in' ? p.amount : 0, outAmt: p.direction === 'out' ? p.amount : 0, status: p.status, link: '/payments/' + p.direction + '/' + p.id })),
      ...exps.filter((e) => e.account_id === account || e.settled_account_id === account).map((e) => ({ id: 'e' + e.id, date: e.exp_date, no: e.voucher_no, type: 'Expense', who: e.paid_to || '', inAmt: 0, outAmt: e.total, status: e.status, link: '/expenses' })),
      ...trs.filter((t) => t.from_account_id === account || t.to_account_id === account).map((t) => ({ id: 't' + t.id, date: t.tr_date, no: t.voucher_no, type: 'Contra', who: '', inAmt: t.to_account_id === account ? t.amount : 0, outAmt: t.from_account_id === account ? t.amount : 0, status: t.status, link: '/transfers' })),
    ];
    return out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  }, [account, flow]);
  const [rows, setRows] = useState({});
  const [results, setResults] = useState(null);
  const [busy, setBusy] = useState(false);
  const [newParty, setNewParty] = useState(null);
  const [limit, setLimit] = useState(150);

  const { data, loading, error, reload } = useQuery(async () => {
    if (!account) return null;
    const [lines, payments, expenses, transfers, invoices] = await Promise.all([
      qAll(() => supabase.from('bank_statement_lines').select('*').eq('account_id', account).eq('status', 'unmatched').order('txn_date')),
      qAll(() => supabase.from('payments').select('id, voucher_no, direction, pay_date, amount, account_id, reference_no, bank_line_id, parties(name)').eq('status', 'active').eq('account_id', account).is('bank_line_id', null)),
      qAll(() => supabase.from('expenses').select('id, voucher_no, exp_date, total, paid_to, account_id, settled_account_id, bank_line_id').eq('status', 'active').is('bank_line_id', null)),
      qAll(() => supabase.from('transfers').select('*').eq('status', 'active').is('bank_line_id', null)),
      qAll(() => supabase.from('invoices').select('id, doc_no, doc_type, doc_date, party_id, grand_total, paid_amount, parties(name)').in('doc_type', ['sale', 'purchase']).in('status', ['open', 'partial']).order('doc_date')),
    ]);
    return { lines, payments: payments.map((p) => ({ ...p, party_name: p.parties?.name })), expenses, transfers, invoices: invoices.map((i) => ({ ...i, party_name: i.parties?.name })) };
  }, [account]);

  // pre-fill each new line from its best suggestion (only when confident)
  useEffect(() => {
    if (!data) return;
    const ctx = { ...data, parties: parties.filter((p) => p.active), accounts };
    setRows((prev) => {
      const next = {};
      for (const l of data.lines) {
        if (prev[l.id]) { next[l.id] = prev[l.id]; continue; }
        const credit = num(l.credit) > 0;
        const s = suggestFor(l, ctx);
        const top = s[0];
        let r = { sel: false, action: credit ? 'payment_in' : 'payment_out', party_id: null, invoice_id: 'auto', category_id: null, paid_to: '', other_account_id: null, match: null, suggested: false, options: s };
        if (!credit) {
          const pl = planDebit(l, s, ctx.parties, categories);
          r = { ...r, ...pl, invoice_id: 'auto', sel: true, suggested: true };
        } else if (top) {
          if (top.kind === 'match' && top.score >= 60) r = { ...r, action: 'match', match: top, sel: true, suggested: true };
          else if ((top.kind === 'payment_in' || top.kind === 'payment_out') && top.score >= 45) r = { ...r, action: top.kind, party_id: top.party_id, invoice_id: top.invoice_id || 'auto', sel: true, suggested: true };
          else if (top.kind === 'expense' && top.score >= 45) r = { ...r, action: 'expense', category_id: categories.find((c) => c.name === top.category)?.id || null, paid_to: top.category === 'Bank Charges' ? 'Bank' : (nameFromNarration(l.description) || top.category), sel: true, suggested: true };
          else if (top.kind === 'transfer') r = { ...r, action: 'transfer', other_account_id: top.other_account_id, sel: true, suggested: true };
        }
        next[l.id] = { ...r, sel: r.sel && isValid(r) };
      }
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  const lines = useMemo(() => (flow === 'done' ? [] : data?.lines || []).filter((l) => flow === 'all' || (flow === 'in' ? num(l.credit) > 0 : num(l.debit) > 0)), [data, flow]);
  const upd = (id, patch) => setRows((s) => ({ ...s, [id]: { ...s[id], ...patch } }));
  const valid = isValid;
  const selected = lines.filter((l) => rows[l.id]?.sel);
  const ready = selected.filter((l) => valid(rows[l.id]));

  const summary = useMemo(() => {
    const out = {};
    for (const l of ready) {
      const a = rows[l.id].action;
      out[a] = out[a] || { n: 0, amt: 0 };
      out[a].n += 1; out[a].amt += num(l.credit) || num(l.debit);
    }
    return out;
  }, [ready, rows]);

  // One click: find / create the party from each narration, tick every complete row and post
  const autoEntry = async () => {
    setBusy(true);
    const next = { ...rows };
    const made = {};
    let created = 0; let noName = 0;
    try {
      for (const l of lines) {
        const r = next[l.id];
        if (!r || !['payment_in', 'payment_out'].includes(r.action)) { if (r && isValid(r)) next[l.id] = { ...r, sel: true }; continue; }
        if (r.party_id) { next[l.id] = { ...r, sel: true }; continue; }
        if (r.action === 'payment_out' && !r.newParty) { // money paid to someone who is not a party -> expense
          const oc = categories.find((c) => c.name === 'Other Expenses');
          if (oc) next[l.id] = { ...r, action: 'expense', category_id: oc.id, paid_to: nameFromNarration(l.description) || 'Bank payment', sel: true };
          continue;
        }
        const name = r.newParty || nameFromNarration(l.description);
        // no readable name in the narration: post it anyway to one "unidentified" party (re-assign later if needed)
        if (!name) noName += 1;
        const finalName = name || (r.action === 'payment_in' ? 'UNIDENTIFIED BANK RECEIPT' : 'UNIDENTIFIED BANK PAYMENT');
        const key = finalName.toLowerCase();
        let pid = made[key] || parties.find((p) => p.name.trim().toLowerCase() === key)?.id
          || parties.find((p) => partyNameScore(l.description, p.name) >= 0.75)?.id;
        if (!pid) {
          const row = await q(supabase.from('parties').insert({ party_type: r.action === 'payment_in' ? 'customer' : 'supplier', name: finalName,
            state_code: company.state_code, state: company.state || null, credit_days: 0 }).select().single());
          pid = row.id; created += 1;
        }
        made[key] = pid;
        next[l.id] = { ...r, party_id: pid, invoice_id: 'auto', sel: true };
      }
    } catch (e) { toast(friendlyError(e), 'error'); setBusy(false); return; }
    setRows(next);
    if (created) await reloadMasters();
    setBusy(false);
    if (created) toast(created + ' new part' + (created === 1 ? 'y' : 'ies') + ' created from bank narration');
    if (noName) toast(noName + ' line(s) had no name in the bank narration - posted to UNIDENTIFIED BANK RECEIPT / PAYMENT', 'error');
    await post(next);
  };

  const post = async (rs = rows) => {
    const sel = lines.filter((l) => rs[l.id]?.sel);
    const ok = sel.filter((l) => valid(rs[l.id]));
    if (!ok.length) { toast('Tick at least one complete row', 'error'); return; }
    const sum = {};
    for (const l of ok) { const a = rs[l.id].action; sum[a] = sum[a] || { n: 0, amt: 0 }; sum[a].n += 1; sum[a].amt += num(l.credit) || num(l.debit); }
    const notReady = sel.length - ok.length;
    const text = Object.entries(sum).map(([a, v]) => '- ' + LABEL[a] + ': ' + v.n + ' line(s), Rs ' + inr(v.amt)).join('\n');
    if (!(await confirm({ title: 'Post bank entries?', confirmText: 'Post ' + ok.length + ' entries',
      message: text + (notReady ? '\n\n' + notReady + ' ticked row(s) are incomplete and will be skipped.' : '') + '\n\nEach entry updates the party ledger, invoice balance and bank balance. Posted entries can be cancelled later (reversal).' }))) return;
    setBusy(true);
    try {
      const items = ok.map((l) => {
        const r = rs[l.id];
        return { line_id: l.id, action: r.action, party_id: r.party_id,
          invoice_id: r.invoice_id && !['auto', 'none'].includes(r.invoice_id) ? r.invoice_id : null, auto_allocate: r.invoice_id === 'auto',
          category_id: r.category_id, paid_to: r.paid_to || null, other_account_id: r.other_account_id,
          match_type: r.match?.type, match_id: r.match?.id };
      });
      const res = await rpc('post_bank_lines', { p: { items } });
      setResults(res);
      toast(res.posted + ' entr' + (res.posted === 1 ? 'y' : 'ies') + ' posted' + (res.failed ? ', ' + res.failed + ' need attention' : ''), res.failed ? 'error' : 'success');
      reload();
    } catch (e) { toast(friendlyError(e), 'error'); }
    setBusy(false);
  };


  const failedMsg = Object.fromEntries((results?.results || []).filter((r) => !r.ok).map((r) => [r.line_id, r.message]));
  const selectAll = (on) => setRows((s) => { const n = { ...s }; lines.forEach((l) => { n[l.id] = { ...n[l.id], sel: on && valid(n[l.id]) }; }); return n; });

  return (
    <div>
      <div className="toolbar">
        <Field label="Bank account"><AccountSelect value={account} onChange={setAccount} kinds={['bank']} /></Field>
        {canWrite && <button className="btn" onClick={() => setNewParty('toolbar')}>+ New party</button>}
        <button className="btn" onClick={reload}>↻ Refresh</button>
      </div>
      <Tabs tabs={[['in', 'Step 1: Payment In (money received)'], ['out', 'Step 2: Money paid (Purchase bill / Salary JV / Expense)'], ['all', 'All lines'], ['done', 'View posted entries']]} value={flow} onChange={setFlow} />
      {!account && <div className="empty">Select a bank account.</div>}
      <ErrorBox error={error} onRetry={reload} />
      {loading && account && <Loading />}
      {results && (
        <div className={results.failed ? 'error-box' : 'ok-box'}>
          Posted {results.posted} entr{results.posted === 1 ? 'y' : 'ies'}: {(results.results || []).filter((r) => r.ok && !r.skipped).map((r) => r.voucher_no).join(', ') || '—'}
          {results.failed > 0 && <> • {results.failed} line(s) not posted — see the red message on those rows.</>}
          <button className="btn tiny" style={{ marginLeft: 10 }} onClick={() => setResults(null)}>Close</button>
        </div>
      )}
      {flow === 'done' && account && (
        <div className="card">
          <div className="card-head"><h3>Entries created from bank statement</h3><button className="btn small" onClick={posted.reload}>Refresh</button></div>
          <ErrorBox error={posted.error} onRetry={posted.reload} />
          {posted.loading ? <Loading /> : (posted.data || []).length === 0 ? <div className="empty">No entries created from the bank statement yet.</div> : (
            <div className="dt-wrap"><table className="table">
              <thead><tr><th>Date</th><th>Voucher</th><th>Type</th><th>Party / paid to</th><th className="r">In</th><th className="r">Out</th><th>Status</th><th /></tr></thead>
              <tbody>{posted.data.map((r) => (
                <tr key={r.id} className={r.status === 'cancelled' ? 'cancelled' : ''}>
                  <td>{fmtDate(r.date)}</td><td>{r.no}</td><td>{r.type}</td><td>{r.who}</td>
                  <td className="r pos">{r.inAmt ? inr(r.inAmt) : ''}</td><td className="r neg">{r.outAmt ? inr(r.outAmt) : ''}</td>
                  <td><Badge status={r.status} /></td><td><Link className="btn tiny" to={r.link}>View</Link></td>
                </tr>))}</tbody>
            </table></div>
          )}
        </div>
      )}
      {flow !== 'done' && data && lines.length === 0 && <div className="empty">🎉 No pending statement lines{flow !== 'all' ? ' in this view' : ''}. Upload a statement in “1. Upload statement”.</div>}
      {data && lines.length > 0 && (
        <div className="card">
          <div className="card-head">
            <div className="page-actions">
              <button className="btn small" onClick={() => selectAll(true)}>Tick all complete rows</button>
              <button className="btn small" onClick={() => selectAll(false)}>Untick all</button>
              <span className="muted">{lines.length} pending line(s) • rows marked <Badge status="sent">suggested</Badge> were pre-filled — please check them</span>
            </div>
            {canWrite && <button className="btn primary" disabled={busy} onClick={autoEntry} title="Creates missing parties from the bank narration, ticks every row and posts">{busy ? 'Working...' : (flow === 'out' ? 'Auto entry: all money paid' : flow === 'in' ? 'Auto entry: all Payment In' : 'Auto entry: all lines')}</button>}
            {canWrite && <button className="btn primary" disabled={busy || !ready.length} onClick={() => post()}>{busy ? 'Posting…' : `✔ Post ${ready.length} selected`}</button>}
          </div>
          <div className="dt-wrap">
            <table className="table lines bulk">
              <thead><tr><th /><th>Date</th><th>Bank narration</th><th className="r">In (Cr)</th><th className="r">Out (Dr)</th><th>Entry type</th><th style={{ minWidth: 380 }}>Party / details</th></tr></thead>
              <tbody>
                {lines.slice(0, limit).map((l) => {
                  const r = rows[l.id];
                  if (!r) return null;
                  const credit = num(l.credit) > 0;
                  const partyInv = (data.invoices || []).filter((i) => i.party_id === r.party_id && i.doc_type === (credit ? 'sale' : 'purchase'));
                  const matches = (r.options || []).filter((o) => o.kind === 'match');
                  return (
                    <tr key={l.id} className={failedMsg[l.id] ? 'warn' : ''}>
                      <td><input type="checkbox" checked={r.sel} disabled={!canWrite} onChange={(e) => upd(l.id, { sel: e.target.checked })} /></td>
                      <td style={{ whiteSpace: 'nowrap' }}>{fmtDate(l.txn_date)}</td>
                      <td style={{ maxWidth: 300 }}>{l.description}<div className="muted">{[l.utr && 'UTR ' + l.utr, l.reference].filter(Boolean).join(' • ')}</div>
                        {r.suggested && <Badge status="sent">suggested</Badge>}
                        {failedMsg[l.id] && <div className="neg">✖ {failedMsg[l.id]}</div>}</td>
                      <td className="r pos">{credit ? inr(l.credit) : ''}</td>
                      <td className="r neg">{!credit ? inr(l.debit) : ''}</td>
                      <td>
                        <select style={{ minWidth: 180 }} value={r.action} onChange={(e) => upd(l.id, { action: e.target.value, sel: false, suggested: false, match: e.target.value === 'match' ? matches[0] || null : r.match })}>
                          {(credit ? ACTIONS_IN : ACTIONS_OUT).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
                        </select>
                      </td>
                      <td>
                        {['payment_in', 'payment_out'].includes(r.action) && (
                          <div className="bulk-cell">
                            <PartySelect value={r.party_id} onChange={(v) => upd(l.id, { party_id: v, invoice_id: 'auto', sel: Boolean(v) })} />
                            {r.party_id && (
                              <select value={r.invoice_id || 'auto'} onChange={(e) => upd(l.id, { invoice_id: e.target.value })}>
                                <option value="auto">Adjust oldest pending bills automatically</option>
                                <option value="none">Keep as advance / on account</option>
                                {partyInv.map((i) => <option key={i.id} value={i.id}>Against {i.doc_no} — balance ₹ {inr(num(i.grand_total) - num(i.paid_amount))}</option>)}
                              </select>
                            )}
                          </div>
                        )}
                        {r.action === 'expense' && (
                          <div className="bulk-cell">
                            {!credit && !r.category_id && num(l.debit) > EXPENSE_LIMIT && <span className="neg">Above Rs 1,00,000 - choose a category or Purchase bill payment</span>}
                            <select value={r.category_id || ''} onChange={(e) => upd(l.id, { category_id: e.target.value || null, sel: Boolean(e.target.value) })}>
                              <option value="">Expense category…</option>
                              {categories.filter((c) => c.active).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                            </select>
                            <input placeholder="Paid to (optional)" value={r.paid_to} onChange={(e) => upd(l.id, { paid_to: e.target.value })} />
                          </div>
                        )}
                        {r.action === 'transfer' && (
                          <div className="bulk-cell">
                            <span className="muted">{credit ? 'Money came from:' : 'Money went to:'}</span>
                            <AccountSelect value={r.other_account_id} onChange={(v) => upd(l.id, { other_account_id: v && v !== account ? v : null, sel: Boolean(v && v !== account) })} />
                          </div>
                        )}
                        {r.action === 'match' && (matches.length
                          ? <select value={r.match?.id || ''} onChange={(e) => upd(l.id, { match: matches.find((m) => m.id === e.target.value) || null, sel: Boolean(e.target.value) })}>
                              {matches.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</select>
                          : <span className="muted">No existing entry with this amount — choose another type.</span>)}
                        {r.action === 'journal' && (
                          <div className="bulk-cell">
                            <span className="muted">Journal Voucher: Dr Salary / Cr this bank</span>
                            <input placeholder="Employee name" value={r.paid_to || ''} onChange={(e) => upd(l.id, { paid_to: e.target.value })} />
                          </div>
                        )}
                        {r.action === 'ignore' && <span className="muted">Will be hidden from review (not posted).</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {lines.length > limit && <button className="btn small more" onClick={() => setLimit(limit + 300)}>Show more ({lines.length - limit})</button>}
          <div className="alloc-summary">
            Ready to post: {Object.entries(summary).map(([a, v]) => `${LABEL[a]} ${v.n} (₹ ${inr(v.amt)})`).join(' • ') || 'nothing ticked'}
          </div>
        </div>
      )}
      {newParty && <PartyForm onClose={() => setNewParty(null)} onSaved={() => setNewParty(null)} />}
    </div>
  );
}
