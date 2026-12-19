import { useNavigate } from 'react-router-dom';
import { Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { supabase } from '../lib/supabase';
import { q, rpc, useQuery } from '../lib/api';
import { fmtDate, inr, rupee, todayISO } from '../lib/format';
import { Badge, DateRange, ErrorBox, Loading, PageHeader, Stat, useDateRange } from '../components/ui';
import DataTable from '../components/DataTable';

const short = (v) => {
  const n = Number(v);
  if (Math.abs(n) >= 1e7) return (n / 1e7).toFixed(1) + 'Cr';
  if (Math.abs(n) >= 1e5) return (n / 1e5).toFixed(1) + 'L';
  if (Math.abs(n) >= 1e3) return (n / 1e3).toFixed(0) + 'K';
  return n.toFixed(0);
};

export default function Dashboard() {
  const nav = useNavigate();
  const [range, setRange] = useDateRange('fy');
  const { data: s, loading, error, reload } = useQuery(() => rpc('dashboard_summary', { p_from: range.from, p_to: range.to }), [range.from, range.to]);
  const { data: months } = useQuery(() => rpc('monthly_summary', { p_fy_start: range.from.slice(0, 4) + '-04-01' }), [range.from]);
  const { data: overdue } = useQuery(() => q(supabase.from('invoices').select('id, doc_no, doc_date, due_date, grand_total, paid_amount, status, parties(name)')
    .eq('doc_type', 'sale').in('status', ['open', 'partial']).lte('due_date', todayISO()).order('due_date').limit(10)), []);
  const { data: recent } = useQuery(() => q(supabase.from('journal_entries').select('id, entry_date, voucher_no, source_type, narration, journal_lines(debit)')
    .not('source_type', 'in', '(opening,opening_stock)').order('created_at', { ascending: false }).limit(10)), []);

  return (
    <div>
      <PageHeader title="Dashboard" sub="Live figures from posted transactions">
        <DateRange value={range} onChange={setRange} />
        <button className="btn" onClick={reload}>↻ Refresh</button>
      </PageHeader>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !s && <Loading />}
      {s && (
        <div className="stats">
          <Stat label="Total Revenue (net sales)" value={rupee(s.revenue)} tone="blue" onClick={() => nav('/reports/sales-register')} />
          <Stat label="Total Purchases" value={rupee(s.purchases)} onClick={() => nav('/reports/purchase-register')} />
          <Stat label="Total Expenses" value={rupee(s.expenses)} onClick={() => nav('/reports/expense-register')} />
          <Stat label="Net Profit" value={rupee(s.profit)} tone={s.profit >= 0 ? 'green' : 'red'} sub={`Gross profit ₹ ${inr(s.gross_profit)}`} onClick={() => nav('/reports/profit-loss')} />
          <Stat label="Total Receivables" value={rupee(s.receivables)} tone="amber" onClick={() => nav('/reports/receivables')} />
          <Stat label="Total Payables" value={rupee(s.payables)} tone="red" onClick={() => nav('/reports/payables')} />
          <Stat label="Cash Balance" value={rupee(s.cash_balance)} onClick={() => nav('/reports/cash-book')} />
          <Stat label="Bank Balance" value={rupee(s.bank_balance)} onClick={() => nav('/banking')} />
          <Stat label="Total Invoices" value={s.total_invoices} sub={`Value ₹ ${inr(s.invoice_value)}`} onClick={() => nav('/docs/sale')} />
          <Stat label="Pending Invoices" value={s.pending_invoices} sub={`₹ ${inr(s.pending_amount)} due • ${s.overdue_invoices} overdue`} tone="amber" onClick={() => nav('/docs/sale')} />
          <Stat label="Payment In" value={rupee(s.payment_in)} tone="green" onClick={() => nav('/payments/in')} />
          <Stat label="Payment Out" value={rupee(s.payment_out)} onClick={() => nav('/payments/out')} />
        </div>
      )}
      {s && (s.low_stock > 0 || s.unmatched_bank_lines > 0) && (
        <div className="alerts">
          {s.low_stock > 0 && <button className="alert" onClick={() => nav('/items?low=1')}>⚠ {s.low_stock} item(s) at or below minimum stock</button>}
          {s.unmatched_bank_lines > 0 && <button className="alert" onClick={() => nav('/bank-import')}>🏦 {s.unmatched_bank_lines} bank statement line(s) waiting for review</button>}
          <span className="alert info">GST position: {s.gst_payable >= 0 ? `payable ₹ ${inr(s.gst_payable)}` : `input credit ₹ ${inr(-s.gst_payable)}`}</span>
        </div>
      )}
      <div className="card">
        <div className="card-head"><h3>Monthly Sales, Purchases, Expenses & Profit</h3></div>
        <div style={{ height: 320 }}>
          {months && (
            <ResponsiveContainer>
              <ComposedChart data={months} margin={{ top: 10, right: 20, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e5e9f0" />
                <XAxis dataKey="label" fontSize={12} />
                <YAxis tickFormatter={short} fontSize={12} />
                <Tooltip formatter={(v) => '₹ ' + inr(v)} />
                <Legend />
                <Bar dataKey="sales" name="Sales" fill="#0b4f8a" radius={[3, 3, 0, 0]} />
                <Bar dataKey="purchases" name="Purchases" fill="#7aa6d6" radius={[3, 3, 0, 0]} />
                <Bar dataKey="expenses" name="Expenses" fill="#f0a35e" radius={[3, 3, 0, 0]} />
                <Line dataKey="profit" name="Profit" stroke="#1f9d55" strokeWidth={2.5} dot />
              </ComposedChart>
            </ResponsiveContainer>
          )}
        </div>
      </div>
      <div className="grid-2">
        <div className="card">
          <div className="card-head"><h3>Overdue Sales Invoices</h3></div>
          <DataTable searchable={false} exportable={false} rows={overdue || []} onRowClick={(r) => nav(`/docs/sale/${r.id}`)} emptyText="No overdue invoices 🎉"
            columns={[{ key: 'doc_no', label: 'Invoice' }, { key: 'party', label: 'Customer', value: (r) => r.parties?.name },
              { key: 'due_date', label: 'Due', type: 'date' }, { key: 'bal', label: 'Balance', type: 'money', value: (r) => r.grand_total - r.paid_amount },
              { key: 'status', label: '', render: (r) => <Badge status={r.status} /> }]} />
        </div>
        <div className="card">
          <div className="card-head"><h3>Recent Transactions</h3></div>
          <DataTable searchable={false} exportable={false} rows={recent || []}
            columns={[{ key: 'entry_date', label: 'Date', render: (r) => fmtDate(r.entry_date) }, { key: 'voucher_no', label: 'Voucher' },
              { key: 'narration', label: 'Narration' },
              { key: 'amt', label: 'Amount', type: 'money', value: (r) => r.journal_lines.reduce((a, l) => a + Number(l.debit), 0) }]} />
        </div>
      </div>
    </div>
  );
}
