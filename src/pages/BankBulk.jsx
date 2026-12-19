// Bulk entry: turn uploaded bank statement lines into Payment In / Payment Out /
// Expense / Contra entries in one go. Suggestions only pre-fill a row; nothing is
// posted until the user ticks the rows and confirms.
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { friendlyError, qAll, rpc, useQuery } from '../lib/api';
import { suggestFor } from '../lib/bankParser';
import { fmtDate, inr, num } from '../lib/format';
import { Badge, ErrorBox, Field, Loading, Tabs, useConfirm, useToast } from '../components/ui';
import { AccountSelect, PartySelect, useMasters } from '../components/Masters';
import { PartyForm } from './Parties';

const ACTIONS_IN = [['payment_in', 'Payment In (receipt)'], ['transfer', 'Contra / transfer'], ['match', 'Match existing entry'], ['ignore', 'Ignore']];
const ACTIONS_OUT = [['payment_out', 'Payment Out'], ['expense', 'Expense'], ['transfer', 'Contra / transfer'], ['match', 'Match existing entry'], ['ignore', 'Ignore']];
const isValid = (r) => Boolean(r && ((['payment_in', 'payment_out'].includes(r.action) && r.party_id) || (r.action === 'expense' && r.category_id)
  || (r.action === 'transfer' && r.other_account_id) || (r.action === 'match' && r.match) || r.action === 'ignore'));
const LABEL = { payment_in: 'Payment In', payment_out: 'Payment Out', expense: 'Expense', transfer: 'Contra', match: 'Match', ignore: 'Ignore' };

export default function BankBulk({ account, setAccount, initialFlow = 'all' }) {
  const { parties, accounts, categories, canWrite } = useMasters();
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
        if (top) {
          if (top.kind === 'match' && top.score >= 60) r = { ...r, action: 'match', match: top, sel: true, suggested: true };
          else if ((top.kind === 'payment_in' || top.kind === 'payment_out') && top.score >= 45) r = { ...r, action: top.kind, party_id: top.party_id, invoice_id: top.invoice_id || 'auto', sel: true, suggested: true };
          else if (top.kind === 'expense' && top.score >= 45) r = { ...r, action: 'expense', category_id: categories.find((c) => c.name === top.category)?.id || null, paid_to: top.category === 'Bank Charges' ? 'Bank' : '', sel: true, suggested: true };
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

  const post = async () => {
    if (!ready.length) { toast('Tick at least one complete row', 'error'); return; }
    const notReady = selected.length - ready.length;
    const text = Object.entries(summary).map(([a, v]) => `• ${LABEL[a]}: ${v.n} line(s), ₹ ${inr(v.amt)}`).join('\n');
    if (!(await confirm({ title: 'Post bank entries?', confirmText: `Post ${ready.length} entries`,
      message: `${text}${notReady ? `\n\n${notReady} ticked row(s) are incomplete and will be skipped.` : ''}\n\nEach entry updates the party ledger, invoice balance and bank balance. Posted entries can be cancelled later (reversal).` }))) return;
    setBusy(true);
    try {
      const items = ready.map((l) => {
        const r = rows[l.id];
        return { line_id: l.id, action: r.action, party_id: r.party_id,
          invoice_id: r.invoice_id && !['auto', 'none'].includes(r.invoice_id) ? r.invoice_id : null, auto_allocate: r.invoice_id === 'auto',
          category_id: r.category_id, paid_to: r.paid_to || null, other_account_id: r.other_account_id,
          match_type: r.match?.type, match_id: r.match?.id };
      });
      const res = await rpc('post_bank_lines', { p: { items } });
      setResults(res);
      toast(`${res.posted} entr${res.posted === 1 ? 'y' : 'ies'} posted${res.failed ? `, ${res.failed} need attention` : ''}`, res.failed ? 'error' : 'success');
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
      <Tabs tabs={[['in', 'Step 1: Payment In (money received)'], ['out', 'Step 2: Payment Out (money paid)'], ['all', 'All lines'], ['done', 'View posted entries']]} value={flow} onChange={setFlow} />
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
            {canWrite && <button className="btn primary" disabled={busy || !ready.length} onClick={post}>{busy ? 'Posting…' : `✔ Post ${ready.length} selected`}</button>}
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
