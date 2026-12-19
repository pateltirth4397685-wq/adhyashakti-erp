import { useState } from 'react';
import { NavLink, useNavigate, useParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { qAll, rpc, useQuery } from '../lib/api';
import { daysBetween, DOC_TYPES, drcr, fmtDate, inr, num, SOURCE_LABEL, sourceLink, todayISO } from '../lib/format';
import { exportExcel, exportPdf } from '../lib/exporters';
import { DateRange, ErrorBox, Field, Loading, PageHeader, Tabs, useDateRange } from '../components/ui';
import { AccountSelect, PartySelect, useMasters } from '../components/Masters';
import DataTable from '../components/DataTable';
import Ledger from '../components/Ledger';
import { Gstr1, Gstr3b } from './GstReturns';

const REPORTS = [
  ['Books', [['day-book', 'Day Book'], ['cash-book', 'Cash Book'], ['bank-book', 'Bank Book'], ['general-ledger', 'General Ledger']]],
  ['Registers', [['sales-register', 'Sales Register'], ['purchase-register', 'Purchase Register'], ['expense-register', 'Expense Register'],
    ['payment-in-register', 'Payment In Register'], ['payment-out-register', 'Payment Out Register']]],
  ['Parties', [['customer-ledger', 'Customer Ledger'], ['supplier-ledger', 'Supplier Ledger'], ['receivables', 'Outstanding Receivables'], ['payables', 'Outstanding Payables']]],
  ['Final accounts', [['trial-balance', 'Trial Balance'], ['profit-loss', 'Profit & Loss'], ['balance-sheet', 'Balance Sheet']]],
  ['Stock & GST', [['stock', 'Stock Report'], ['gst', 'GST Summary']]],
  ['GST Returns', [['gstr1', 'GSTR-1'], ['gstr3b', 'GSTR-3B']]],
];
const TITLE = Object.fromEntries(REPORTS.flatMap(([, r]) => r));

export default function Reports() {
  const { report = 'day-book' } = useParams();
  const [range, setRange] = useDateRange('fy');
  return (
    <div className="reports">
      <aside className="report-nav card">
        {REPORTS.map(([g, rs]) => (
          <div key={g}><div className="nav-title">{g}</div>{rs.map(([k, l]) => <NavLink key={k} to={`/reports/${k}`} className={({ isActive }) => (isActive || (k === 'day-book' && !report) ? 'active' : '')}>{l}</NavLink>)}</div>
        ))}
      </aside>
      <section className="report-body">
        <PageHeader title={TITLE[report] || 'Report'} sub={['gstr1', 'gstr3b'].includes(report) ? 'Prepared from saved, non-cancelled invoices, notes and expenses' : report === 'balance-sheet' || report === 'stock' ? `As on ${fmtDate(range.to)}` : `${fmtDate(range.from)} to ${fmtDate(range.to)}`}>
          {!['gstr1', 'gstr3b'].includes(report) && <DateRange value={range} onChange={setRange} />}
        </PageHeader>
        <ReportSwitch report={report} range={range} />
      </section>
    </div>
  );
}

function ReportSwitch({ report, range }) {
  switch (report) {
    case 'day-book': return <DayBook range={range} />;
    case 'cash-book': return <BookOf kinds={['cash']} range={range} label="Cash Book" />;
    case 'bank-book': return <BookOf kinds={['bank']} range={range} label="Bank Book" />;
    case 'general-ledger': return <BookOf all range={range} label="General Ledger" />;
    case 'sales-register': return <TradeRegister types={['sale', 'sale_return']} range={range} title="Sales Register" />;
    case 'purchase-register': return <TradeRegister types={['purchase', 'purchase_return']} range={range} title="Purchase Register" />;
    case 'expense-register': return <ExpenseRegister range={range} />;
    case 'payment-in-register': return <PaymentRegister dir="in" range={range} />;
    case 'payment-out-register': return <PaymentRegister dir="out" range={range} />;
    case 'customer-ledger': return <PartyLedger type="customer" range={range} />;
    case 'supplier-ledger': return <PartyLedger type="supplier" range={range} />;
    case 'receivables': return <Outstanding kind="sale" range={range} />;
    case 'payables': return <Outstanding kind="purchase" range={range} />;
    case 'trial-balance': return <TrialBalance range={range} />;
    case 'profit-loss': return <ProfitLoss range={range} />;
    case 'balance-sheet': return <BalanceSheet range={range} />;
    case 'stock': return <StockReport range={range} />;
    case 'gst': return <GstSummary range={range} />;
    case 'gstr1': return <Gstr1 />;
    case 'gstr3b': return <Gstr3b />;
    default: return <div className="empty">Choose a report.</div>;
  }
}

const sub = (range) => `${fmtDate(range.from)} to ${fmtDate(range.to)}`;

function DayBook({ range }) {
  const nav = useNavigate();
  const { data, loading, error, reload } = useQuery(() => rpc('day_book', { p_from: range.from, p_to: range.to }), [range.from, range.to]);
  if (loading) return <Loading />;
  return (
    <div className="card"><ErrorBox error={error} onRetry={reload} />
      <DataTable title="Day Book" subtitle={sub(range)} rows={(data || []).map((r, i) => ({ ...r, id: i }))} pageSize={300}
        onRowClick={(r) => { const l = sourceLink(r.source_type, r.source_id); if (l) nav(l); }}
        rowClass={(r) => (r.is_reversal ? 'cancelled' : '')}
        columns={[{ key: 'entry_date', label: 'Date', type: 'date' }, { key: 'voucher_no', label: 'Voucher' },
          { key: 'source_type', label: 'Type', value: (r) => (SOURCE_LABEL[r.source_type] || r.source_type) + (r.is_reversal ? ' (reversal)' : '') },
          { key: 'narration', label: 'Narration' }, { key: 'account_name', label: 'Account' },
          { key: 'debit', label: 'Debit', type: 'money', sum: true }, { key: 'credit', label: 'Credit', type: 'money', sum: true }]} />
    </div>
  );
}

function BookOf({ kinds, all, range, label }) {
  const { accounts } = useMasters();
  const first = accounts.find((a) => (all ? a.code === '4000' : kinds.includes(a.subtype)));
  const [acc, setAcc] = useState(first?.id || null);
  const a = accounts.find((x) => x.id === acc);
  return (
    <div className="card">
      <div className="toolbar"><Field label="Account"><AccountSelect value={acc} onChange={setAcc} kinds={kinds} all={all} /></Field></div>
      {acc ? <Ledger key={acc + range.from + range.to} accountId={acc} title={`${label} - ${a?.name}`} initialRange={range} /> : <div className="empty">Select an account.</div>}
    </div>
  );
}

function PartyLedger({ type, range }) {
  const [party, setParty] = useState(null);
  const { partyById } = useMasters();
  const p = partyById[party];
  return (
    <div className="card">
      <div className="toolbar"><Field label={type === 'customer' ? 'Customer' : 'Supplier'}><PartySelect value={party} onChange={setParty} type={type} includeInactive /></Field></div>
      {p ? <Ledger key={party + range.from + range.to} accountId={p.account_id} title={`${type === 'customer' ? 'Customer' : 'Supplier'} Ledger - ${p.name}`} initialRange={range} />
        : <PartyBalanceList type={type} range={range} onPick={setParty} />}
    </div>
  );
}

function PartyBalanceList({ type, range, onPick }) {
  const { data, loading } = useQuery(() => rpc('party_balances', { p_to: range.to }), [range.to]);
  if (loading) return <Loading />;
  const rows = (data || []).filter((r) => r.party_type === type || r.party_type === 'both').map((r) => ({ ...r, id: r.party_id }));
  return (
    <DataTable title={`${type === 'customer' ? 'Customer' : 'Supplier'} balances`} subtitle={`As on ${fmtDate(range.to)}`} rows={rows} onRowClick={(r) => onPick(r.party_id)}
      columns={[{ key: 'name', label: 'Party (click for ledger)' }, { key: 'gstin', label: 'GSTIN' }, { key: 'phone', label: 'Phone' },
        { key: 'dr', label: 'Debit balance', type: 'money', sum: true, value: (r) => (r.balance > 0 ? r.balance : 0) },
        { key: 'cr', label: 'Credit balance', type: 'money', sum: true, value: (r) => (r.balance < 0 ? -r.balance : 0) }]} />
  );
}

function TradeRegister({ types, range, title }) {
  const nav = useNavigate();
  const { data, loading, error, reload } = useQuery(() => qAll(() => supabase.from('invoices')
    .select('id, doc_type, doc_no, doc_date, ref_no, is_igst, taxable_total, cgst_total, sgst_total, igst_total, other_charges, round_off, grand_total, paid_amount, status, parties(name, gstin)')
    .in('doc_type', types).neq('status', 'cancelled').gte('doc_date', range.from).lte('doc_date', range.to).order('doc_date').order('doc_no')), [types.join(), range.from, range.to]);
  if (loading) return <Loading />;
  const sign = (r) => (r.doc_type.endsWith('return') ? -1 : 1);
  return (
    <div className="card"><ErrorBox error={error} onRetry={reload} />
      <p className="muted">Credit / debit notes are shown as negative values. Cancelled documents are excluded.</p>
      <DataTable title={title} subtitle={sub(range)} rows={data || []} landscape onRowClick={(r) => nav(`/docs/${r.doc_type}/${r.id}`)}
        columns={[{ key: 'doc_date', label: 'Date', type: 'date' }, { key: 'doc_no', label: 'Number' }, { key: 'type', label: 'Type', value: (r) => DOC_TYPES[r.doc_type].label },
          { key: 'party', label: 'Party', value: (r) => r.parties?.name }, { key: 'gstin', label: 'GSTIN', value: (r) => r.parties?.gstin }, { key: 'ref_no', label: 'Ref' },
          { key: 'taxable', label: 'Taxable', type: 'money', sum: true, value: (r) => sign(r) * (num(r.taxable_total) + num(r.other_charges)) },
          { key: 'cgst', label: 'CGST', type: 'money', sum: true, value: (r) => sign(r) * r.cgst_total },
          { key: 'sgst', label: 'SGST', type: 'money', sum: true, value: (r) => sign(r) * r.sgst_total },
          { key: 'igst', label: 'IGST', type: 'money', sum: true, value: (r) => sign(r) * r.igst_total },
          { key: 'total', label: 'Total', type: 'money', sum: true, value: (r) => sign(r) * r.grand_total },
          { key: 'bal', label: 'Balance', type: 'money', sum: true, value: (r) => sign(r) * (num(r.grand_total) - num(r.paid_amount)) }]} />
    </div>
  );
}

function ExpenseRegister({ range }) {
  const { data, loading } = useQuery(() => qAll(() => supabase.from('expenses').select('*, expense_categories(name)').eq('status', 'active')
    .gte('exp_date', range.from).lte('exp_date', range.to).order('exp_date')), [range.from, range.to]);
  const [view, setView] = useState('detail');
  if (loading) return <Loading />;
  const rows = data || [];
  const byCat = Object.values(rows.reduce((a, e) => {
    const k = e.expense_categories?.name || '-';
    a[k] = a[k] || { id: k, category: k, count: 0, amount: 0, gst: 0, total: 0 };
    a[k].count += 1; a[k].amount += num(e.amount); a[k].gst += num(e.cgst) + num(e.sgst) + num(e.igst); a[k].total += num(e.total);
    return a;
  }, {}));
  return (
    <div className="card">
      <Tabs tabs={[['detail', 'Detailed'], ['cat', 'Category summary']]} value={view} onChange={setView} />
      {view === 'detail' ? (
        <DataTable title="Expense Register" subtitle={sub(range)} rows={rows}
          columns={[{ key: 'exp_date', label: 'Date', type: 'date' }, { key: 'voucher_no', label: 'Voucher' }, { key: 'cat', label: 'Category', value: (r) => r.expense_categories?.name },
            { key: 'paid_to', label: 'Paid to' }, { key: 'description', label: 'Description' }, { key: 'payment_status', label: 'Status' },
            { key: 'amount', label: 'Amount', type: 'money', sum: true }, { key: 'gst', label: 'GST', type: 'money', sum: true, value: (r) => num(r.cgst) + num(r.sgst) + num(r.igst) },
            { key: 'total', label: 'Total', type: 'money', sum: true }]} />
      ) : (
        <DataTable title="Expenses by Category" subtitle={sub(range)} rows={byCat}
          columns={[{ key: 'category', label: 'Category' }, { key: 'count', label: 'Entries', align: 'right' }, { key: 'amount', label: 'Amount', type: 'money', sum: true },
            { key: 'gst', label: 'GST', type: 'money', sum: true }, { key: 'total', label: 'Total', type: 'money', sum: true }]} />
      )}
    </div>
  );
}

function PaymentRegister({ dir, range }) {
  const nav = useNavigate();
  const { data, loading } = useQuery(() => qAll(() => supabase.from('payments').select('*, parties(name), accounts(name)').eq('direction', dir).eq('status', 'active')
    .gte('pay_date', range.from).lte('pay_date', range.to).order('pay_date')), [dir, range.from, range.to]);
  if (loading) return <Loading />;
  const title = dir === 'in' ? 'Payment In Register' : 'Payment Out Register';
  return (
    <div className="card">
      <DataTable title={title} subtitle={sub(range)} rows={data || []} onRowClick={(r) => nav(`/payments/${dir}/${r.id}`)}
        columns={[{ key: 'pay_date', label: 'Date', type: 'date' }, { key: 'voucher_no', label: 'Voucher' }, { key: 'party', label: 'Party', value: (r) => r.parties?.name },
          { key: 'acc', label: 'Account', value: (r) => r.accounts?.name }, { key: 'mode', label: 'Mode', value: (r) => String(r.mode).toUpperCase() },
          { key: 'reference_no', label: 'UTR / Ref' }, { key: 'amount', label: 'Amount', type: 'money', sum: true },
          { key: 'allocated_amount', label: 'Adjusted', type: 'money', sum: true }, { key: 'adv', label: 'Advance', type: 'money', sum: true, value: (r) => num(r.amount) - num(r.allocated_amount) }]} />
    </div>
  );
}

function Outstanding({ kind, range }) {
  const nav = useNavigate();
  const [view, setView] = useState('bills');
  const asOn = range.to;
  const { data, loading } = useQuery(() => qAll(() => supabase.from('invoices').select('id, doc_type, doc_no, doc_date, due_date, grand_total, paid_amount, status, party_id, parties(name, phone)')
    .eq('doc_type', kind).in('status', ['open', 'partial']).lte('doc_date', asOn).order('doc_date')), [kind, asOn]);
  const { data: bal } = useQuery(() => rpc('party_balances', { p_to: asOn }), [asOn]);
  if (loading) return <Loading />;
  const rows = (data || []).map((r) => {
    const age = daysBetween(r.due_date || r.doc_date, todayISO());
    return { ...r, bal: num(r.grand_total) - num(r.paid_amount), age, bucket: age <= 0 ? 'Not due' : age <= 30 ? '1-30' : age <= 60 ? '31-60' : age <= 90 ? '61-90' : '90+' };
  });
  const sign = kind === 'sale' ? 1 : -1;
  const parties = (bal || []).filter((p) => sign * p.balance > 0.004).map((p) => {
    const mine = rows.filter((r) => r.party_id === p.party_id);
    const b = (k) => mine.filter((r) => r.bucket === k).reduce((a, r) => a + r.bal, 0);
    return { id: p.party_id, name: p.name, phone: p.phone, ledger: sign * p.balance, bills: mine.reduce((a, r) => a + r.bal, 0),
      nd: b('Not due'), b30: b('1-30'), b60: b('31-60'), b90: b('61-90'), b90p: b('90+') };
  });
  const title = kind === 'sale' ? 'Outstanding Receivables' : 'Outstanding Payables';
  return (
    <div className="card">
      <Tabs tabs={[['bills', 'Bill-wise'], ['party', 'Party-wise with ageing']]} value={view} onChange={setView} />
      {view === 'bills' ? (
        <DataTable title={`${title} (bill-wise)`} subtitle={`As on ${fmtDate(asOn)}`} rows={rows} onRowClick={(r) => nav(`/docs/${kind}/${r.id}`)}
          columns={[{ key: 'doc_date', label: 'Date', type: 'date' }, { key: 'doc_no', label: 'Bill' }, { key: 'party', label: 'Party', value: (r) => r.parties?.name },
            { key: 'phone', label: 'Phone', value: (r) => r.parties?.phone }, { key: 'due_date', label: 'Due', type: 'date' },
            { key: 'grand_total', label: 'Bill amount', type: 'money', sum: true }, { key: 'paid_amount', label: 'Settled', type: 'money', sum: true },
            { key: 'bal', label: 'Pending', type: 'money', sum: true }, { key: 'age', label: 'Days overdue', align: 'right', value: (r) => (r.age > 0 ? r.age : 0) }, { key: 'bucket', label: 'Ageing' }]} />
      ) : (
        <>
          <p className="muted">“Ledger balance” includes opening balances, advances and on-account payments; “Pending bills” is the sum of unpaid bills.</p>
          <DataTable title={`${title} (party-wise)`} subtitle={`As on ${fmtDate(asOn)}`} rows={parties} landscape onRowClick={(r) => nav(`/parties/${r.id}`)}
            columns={[{ key: 'name', label: 'Party' }, { key: 'phone', label: 'Phone' }, { key: 'ledger', label: 'Ledger balance', type: 'money', sum: true },
              { key: 'bills', label: 'Pending bills', type: 'money', sum: true }, { key: 'nd', label: 'Not due', type: 'money', sum: true },
              { key: 'b30', label: '1-30 days', type: 'money', sum: true }, { key: 'b60', label: '31-60', type: 'money', sum: true },
              { key: 'b90', label: '61-90', type: 'money', sum: true }, { key: 'b90p', label: '90+', type: 'money', sum: true }]} />
        </>
      )}
    </div>
  );
}

function TrialBalance({ range }) {
  const { data, loading, error } = useQuery(() => rpc('account_balances', { p_from: range.from, p_to: range.to }), [range.from, range.to]);
  const [hideZero, setHideZero] = useState(true);
  if (loading) return <Loading />;
  const rows = (data || []).filter((r) => !hideZero || num(r.closing) !== 0 || num(r.debit) !== 0 || num(r.credit) !== 0).map((r) => ({ ...r, id: r.account_id }));
  const totDr = rows.reduce((a, r) => a + Math.max(num(r.closing), 0), 0);
  const totCr = rows.reduce((a, r) => a + Math.max(-num(r.closing), 0), 0);
  return (
    <div className="card"><ErrorBox error={error} />
      <label className="check"><input type="checkbox" checked={hideZero} onChange={(e) => setHideZero(e.target.checked)} /> Hide zero balances</label>
      <div className={`tb-check ${Math.abs(totDr - totCr) < 0.005 ? 'ok' : 'bad'}`}>
        {Math.abs(totDr - totCr) < 0.005 ? `✔ Trial balance agrees: Dr ₹ ${inr(totDr)} = Cr ₹ ${inr(totCr)}` : `✖ Difference ₹ ${inr(totDr - totCr)}`}
      </div>
      <DataTable title="Trial Balance" subtitle={sub(range)} rows={rows} pageSize={1000}
        columns={[{ key: 'code', label: 'Code' }, { key: 'name', label: 'Account' }, { key: 'type', label: 'Group' },
          { key: 'opening', label: 'Opening', align: 'right', value: (r) => drcr(r.opening) },
          { key: 'debit', label: 'Period Dr', type: 'money', sum: true }, { key: 'credit', label: 'Period Cr', type: 'money', sum: true },
          { key: 'cdr', label: 'Closing Dr', type: 'money', sum: true, value: (r) => (num(r.closing) > 0 ? r.closing : 0) },
          { key: 'ccr', label: 'Closing Cr', type: 'money', sum: true, value: (r) => (num(r.closing) < 0 ? -r.closing : 0) }]} />
      <p className="muted">Stock in Hand shows the opening stock posted to books; closing stock is valued in Profit & Loss / Balance Sheet.</p>
    </div>
  );
}

function StatementTable({ title, subtitle, rows }) {
  const cols = [{ key: 'label', label: 'Particulars' }, { key: 'amount', label: 'Amount (₹)', type: 'money' }];
  return (
    <div className="card">
      <div className="dt-tools">
        <button className="btn small" onClick={() => exportExcel(title, [{ name: title, title: `${title} — ${subtitle}`, columns: cols, rows }])}>⬇ Excel</button>
        <button className="btn small" onClick={() => exportPdf({ title, subtitle, columns: cols, rows })}>⬇ PDF</button>
      </div>
      <table className="table statement"><tbody>
        {rows.map((r, i) => (
          <tr key={i} className={r.cls || ''}><td style={{ paddingLeft: r.indent ? 28 : 8 }}>{r.label}</td><td className="r">{r.amount === '' || r.amount === undefined ? '' : inr(r.amount)}</td></tr>
        ))}
      </tbody></table>
    </div>
  );
}

function ProfitLoss({ range }) {
  const { data: p, loading, error } = useQuery(() => rpc('profit_loss', { p_from: range.from, p_to: range.to }), [range.from, range.to]);
  if (loading) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  const rows = [
    { label: 'TRADING ACCOUNT', cls: 'head' },
    { label: 'Sales', amount: p.sales, indent: 1 }, { label: 'Less: Sales returns', amount: -p.sales_returns, indent: 1 },
    { label: 'Net Sales', amount: p.net_sales, cls: 'sub' },
    { label: 'Opening stock', amount: p.opening_stock, indent: 1 }, { label: 'Add: Purchases', amount: p.purchases, indent: 1 },
    { label: 'Less: Purchase returns', amount: -p.purchase_returns, indent: 1 },
    ...p.direct_expenses.map((e) => ({ label: 'Add: ' + e.name, amount: e.amount, indent: 1 })),
    { label: 'Less: Closing stock', amount: -p.closing_stock, indent: 1 },
    { label: 'Cost of goods sold', amount: p.cogs, cls: 'sub' },
    { label: 'GROSS PROFIT', amount: p.gross_profit, cls: 'total' },
    { label: 'Add: Other income', cls: 'head' },
    ...p.other_income.map((e) => ({ label: e.name, amount: e.amount, indent: 1 })),
    { label: 'Total other income', amount: p.other_income_total, cls: 'sub' },
    { label: 'Less: Indirect expenses', cls: 'head' },
    ...p.indirect_expenses.map((e) => ({ label: e.name, amount: e.amount, indent: 1 })),
    { label: 'Total indirect expenses', amount: p.indirect_total, cls: 'sub' },
    { label: p.net_profit >= 0 ? 'NET PROFIT' : 'NET LOSS', amount: p.net_profit, cls: 'grand' },
  ];
  return <StatementTable title="Profit and Loss Statement" subtitle={sub(range)} rows={rows} />;
}

function BalanceSheet({ range }) {
  const { data: b, loading, error } = useQuery(() => rpc('balance_sheet', { p_to: range.to }), [range.to]);
  if (loading) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  const grouped = (items) => {
    const out = [];
    const groups = [...new Set(items.map((i) => i.group))];
    for (const g of groups) {
      const gi = items.filter((i) => i.group === g);
      out.push({ label: g, amount: gi.reduce((a, i) => a + num(i.amount), 0), cls: 'sub' });
      gi.forEach((i) => out.push({ label: i.name, amount: i.amount, indent: 1 }));
    }
    return out;
  };
  const rows = [
    { label: 'CAPITAL & LIABILITIES', cls: 'head' },
    ...grouped(b.equity), { label: 'Total capital', amount: b.total_equity, cls: 'sub' },
    ...grouped(b.liabilities), { label: 'Total liabilities', amount: b.total_liabilities, cls: 'sub' },
    { label: 'TOTAL CAPITAL & LIABILITIES', amount: num(b.total_equity) + num(b.total_liabilities), cls: 'grand' },
    { label: 'ASSETS', cls: 'head' },
    ...grouped(b.assets),
    { label: 'TOTAL ASSETS', amount: b.total_assets, cls: 'grand' },
  ];
  return (
    <div>
      <div className={`tb-check ${Math.abs(b.difference) < 0.005 ? 'ok' : 'bad'}`}>
        {Math.abs(b.difference) < 0.005 ? '✔ Balance sheet tallies' : `✖ Difference ₹ ${inr(b.difference)}`} • Current FY profit ₹ {inr(b.current_year_profit)}
      </div>
      <StatementTable title="Balance Sheet" subtitle={`As on ${fmtDate(range.to)}`} rows={rows} />
    </div>
  );
}

function StockReport({ range }) {
  const nav = useNavigate();
  const { data, loading } = useQuery(() => rpc('stock_summary', { p_to: range.to }), [range.to]);
  if (loading) return <Loading />;
  return (
    <div className="card">
      <DataTable title="Stock Report" subtitle={`As on ${fmtDate(range.to)}`} rows={(data || []).filter((r) => r.item_type === 'goods').map((r) => ({ ...r, id: r.item_id }))}
        onRowClick={(r) => nav(`/items/${r.item_id}`)} rowClass={(r) => (r.low_stock ? 'warn' : '')}
        columns={[{ key: 'name', label: 'Item' }, { key: 'category', label: 'Category' }, { key: 'hsn', label: 'HSN' }, { key: 'opening', label: 'Opening', type: 'qty' },
          { key: 'inward', label: 'Inward', type: 'qty' }, { key: 'outward', label: 'Outward', type: 'qty' }, { key: 'closing', label: 'Closing', type: 'qty' },
          { key: 'unit', label: 'Unit' }, { key: 'purchase_rate', label: 'Rate', type: 'money' }, { key: 'value', label: 'Value', type: 'money', sum: true },
          { key: 'low', label: 'Alert', value: (r) => (r.low_stock ? 'LOW' : '') }]} />
    </div>
  );
}

function GstSummary({ range }) {
  const { data, loading } = useQuery(() => rpc('gst_summary', { p_from: range.from, p_to: range.to }), [range.from, range.to]);
  const { data: hsnS } = useQuery(() => rpc('hsn_summary', { p_from: range.from, p_to: range.to, p_side: 'sales' }), [range.from, range.to]);
  const { data: hsnP } = useQuery(() => rpc('hsn_summary', { p_from: range.from, p_to: range.to, p_side: 'purchases' }), [range.from, range.to]);
  const [tab, setTab] = useState('summary');
  if (loading) return <Loading />;
  const rows = (data || []).map((r, i) => ({ ...r, id: i }));
  const sum = (pred, k) => rows.filter(pred).reduce((a, r) => a + num(r[k]), 0);
  const isOut = (r) => r.section.startsWith('1'), isCn = (r) => r.section.startsWith('2'), isIn = (r) => r.section.startsWith('3') || r.section.startsWith('5'), isDn = (r) => r.section.startsWith('4');
  const net = (k) => sum(isOut, k) - sum(isCn, k) - (sum(isIn, k) - sum(isDn, k));
  const hsnCols = [{ key: 'hsn', label: 'HSN' }, { key: 'description', label: 'Description' }, { key: 'unit', label: 'UQC' }, { key: 'qty', label: 'Qty', type: 'qty', sum: true },
    { key: 'taxable', label: 'Taxable', type: 'money', sum: true }, { key: 'cgst', label: 'CGST', type: 'money', sum: true }, { key: 'sgst', label: 'SGST', type: 'money', sum: true },
    { key: 'igst', label: 'IGST', type: 'money', sum: true }, { key: 'total', label: 'Total', type: 'money', sum: true }];
  return (
    <div className="card">
      <Tabs tabs={[['summary', 'Rate-wise summary'], ['hsn-s', 'HSN - Sales (GSTR-1)'], ['hsn-p', 'HSN - Purchases']]} value={tab} onChange={setTab} />
      {tab === 'summary' && <>
        <DataTable title="GST Summary" subtitle={sub(range)} rows={rows}
          columns={[{ key: 'section', label: 'Section' }, { key: 'gst_rate', label: 'Rate %', align: 'right' }, { key: 'doc_count', label: 'Docs', align: 'right' },
            { key: 'taxable', label: 'Taxable', type: 'money' }, { key: 'cgst', label: 'CGST', type: 'money' }, { key: 'sgst', label: 'SGST', type: 'money' },
            { key: 'igst', label: 'IGST', type: 'money' }, { key: 'total_tax', label: 'Total tax', type: 'money' }]} />
        <table className="table statement"><tbody>
          <tr className="head"><td>Net GST position for the period</td><td className="r">CGST</td><td className="r">SGST</td><td className="r">IGST</td><td className="r">Total</td></tr>
          <tr><td>Output tax (sales − credit notes)</td>{['cgst', 'sgst', 'igst', 'total_tax'].map((k) => <td key={k} className="r">{inr(sum(isOut, k) - sum(isCn, k))}</td>)}</tr>
          <tr><td>Input tax credit (purchases − debit notes + expenses)</td>{['cgst', 'sgst', 'igst', 'total_tax'].map((k) => <td key={k} className="r">{inr(sum(isIn, k) - sum(isDn, k))}</td>)}</tr>
          <tr className="grand"><td>{net('total_tax') >= 0 ? 'Net GST payable (before set-off rules)' : 'Excess input credit'}</td>{['cgst', 'sgst', 'igst', 'total_tax'].map((k) => <td key={k} className="r">{inr(net(k))}</td>)}</tr>
        </tbody></table>
        <p className="muted">For filing, verify with your GST practitioner: cross-utilisation of IGST/CGST/SGST credit follows GST set-off rules.</p>
      </>}
      {tab === 'hsn-s' && <DataTable title="HSN Summary - Sales" subtitle={sub(range)} rows={(hsnS || []).map((r, i) => ({ ...r, id: i }))} columns={hsnCols} />}
      {tab === 'hsn-p' && <DataTable title="HSN Summary - Purchases" subtitle={sub(range)} rows={(hsnP || []).map((r, i) => ({ ...r, id: i }))} columns={hsnCols} />}
    </div>
  );
}
