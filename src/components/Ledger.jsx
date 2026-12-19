import { useNavigate } from 'react-router-dom';
import { rpc, useQuery } from '../lib/api';
import { drcr, fmtDate, SOURCE_LABEL, sourceLink } from '../lib/format';
import DataTable from './DataTable';
import { DateRange, ErrorBox, Loading, useDateRange } from './ui';

export default function Ledger({ accountId, title = 'Ledger', initialRange }) {
  const nav = useNavigate();
  const [range, setRange] = useDateRange('fy');
  const r = initialRange || range;
  const { data, loading, error, reload } = useQuery(
    () => (accountId ? rpc('account_ledger', { p_account: accountId, p_from: r.from, p_to: r.to }) : Promise.resolve([])),
    [accountId, r.from, r.to],
  );
  const rows = data || [];
  const last = rows[rows.length - 1];
  const totDr = rows.reduce((a, x) => a + Number(x.debit || 0), 0);
  const totCr = rows.reduce((a, x) => a + Number(x.credit || 0), 0);
  return (
    <div>
      {!initialRange && <div className="toolbar"><DateRange value={range} onChange={setRange} /></div>}
      <ErrorBox error={error} onRetry={reload} />
      {loading && <Loading />}
      {!loading && (
        <DataTable title={title} subtitle={`${fmtDate(r.from)} to ${fmtDate(r.to)}`} rows={rows} pageSize={500}
          onRowClick={(x) => { const l = sourceLink(x.source_type, x.source_id); if (l) nav(l); }}
          columns={[
            { key: 'entry_date', label: 'Date', type: 'date' },
            { key: 'voucher_no', label: 'Voucher' },
            { key: 'source_type', label: 'Type', value: (x) => SOURCE_LABEL[x.source_type] || x.source_type },
            { key: 'particulars', label: 'Particulars', value: (x) => x.particulars || x.narration },
            { key: 'narration', label: 'Narration' },
            { key: 'debit', label: 'Debit', type: 'money' },
            { key: 'credit', label: 'Credit', type: 'money' },
            { key: 'balance', label: 'Balance', value: (x) => drcr(x.balance), align: 'right', sortable: false },
          ]}
          footer={<tr><td colSpan={5}>Totals / Closing balance</td><td className="r">{totDr.toFixed(2)}</td><td className="r">{totCr.toFixed(2)}</td><td className="r"><b>{drcr(last?.balance || 0)}</b></td></tr>}
        />
      )}
    </div>
  );
}
