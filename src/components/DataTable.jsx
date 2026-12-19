import { useMemo, useState } from 'react';
import { inr, num, qty } from '../lib/format';
import { exportExcel, exportPdf } from '../lib/exporters';
import { Empty } from './ui';

/**
 * columns: [{ key, label, type: 'money'|'qty'|'date'|'text', render(row), value(row) for export/sort, sum: true, align }]
 */
export default function DataTable({ columns, rows, onRowClick, title = 'Report', subtitle, searchable = true, exportable = true,
  pageSize = 100, landscape, emptyText, rowClass, initialSort, footer }) {
  const [term, setTerm] = useState('');
  const [sort, setSort] = useState(initialSort || null);
  const [limit, setLimit] = useState(pageSize);
  const val = (c, r) => (c.value ? c.value(r) : r[c.key]);

  const filtered = useMemo(() => {
    let out = rows || [];
    if (term) {
      const t = term.toLowerCase();
      out = out.filter((r) => columns.some((c) => String(val(c, r) ?? '').toLowerCase().includes(t)));
    }
    if (sort) {
      const c = columns.find((x) => x.key === sort.key);
      if (c) {
        out = [...out].sort((a, b) => {
          const x = val(c, a), y = val(c, b);
          const cmp = c.type === 'money' || c.type === 'qty' ? num(x) - num(y) : String(x ?? '').localeCompare(String(y ?? ''));
          return sort.dir === 'asc' ? cmp : -cmp;
        });
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, term, sort, columns]);

  const totals = useMemo(() => {
    const t = {};
    let any = false;
    columns.forEach((c) => { if (c.sum) { any = true; t[c.key] = filtered.reduce((a, r) => a + num(val(c, r)), 0); } });
    if (any) t[columns[0].key] = t[columns[0].key] ?? 'Total';
    return any ? t : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filtered, columns]);

  const exportCols = columns.filter((c) => c.export !== false);
  const fmt = (c, r) => {
    if (c.render) return c.render(r);
    const v = val(c, r);
    if (c.type === 'money') return v === null || v === undefined || v === '' ? '' : inr(v);
    if (c.type === 'qty') return qty(v);
    if (c.type === 'date') return v ? String(v).slice(8, 10) + '-' + String(v).slice(5, 7) + '-' + String(v).slice(0, 4) : '';
    return v;
  };
  const exportValueCols = exportCols.map((c) => ({ ...c, value: c.type === 'date' ? (r) => { const v = val(c, r); return v ? `${String(v).slice(8, 10)}-${String(v).slice(5, 7)}-${String(v).slice(0, 4)}` : ''; } : (r) => val(c, r) }));

  return (
    <div className="dt">
      {(searchable || exportable) && (
        <div className="dt-tools">
          {searchable && <input className="dt-search" placeholder="Search…" value={term} onChange={(e) => setTerm(e.target.value)} />}
          <span className="dt-count">{filtered.length} record{filtered.length === 1 ? '' : 's'}</span>
          {exportable && (
            <>
              <button className="btn small" onClick={() => exportExcel(title, [{ name: title, title: `${title}${subtitle ? ' — ' + subtitle : ''}`, columns: exportValueCols, rows: filtered, totals }])}>⬇ Excel</button>
              <button className="btn small" onClick={() => exportPdf({ title, subtitle, columns: exportValueCols, rows: filtered, totals, landscape: landscape ?? exportCols.length > 7 })}>⬇ PDF</button>
            </>
          )}
        </div>
      )}
      <div className="dt-wrap">
        <table className="table">
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c.key} className={c.type === 'money' || c.type === 'qty' || c.align === 'right' ? 'r' : ''}
                  onClick={() => c.sortable !== false && setSort((s) => ({ key: c.key, dir: s?.key === c.key && s.dir === 'asc' ? 'desc' : 'asc' }))}>
                  {c.label}{sort?.key === c.key ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filtered.slice(0, limit).map((r, i) => (
              <tr key={r.id || r.entry_id || i} onClick={onRowClick ? () => onRowClick(r) : undefined}
                className={`${onRowClick ? 'clickable' : ''} ${rowClass ? rowClass(r) : ''}`}>
                {columns.map((c) => (
                  <td key={c.key} className={c.type === 'money' || c.type === 'qty' || c.align === 'right' ? 'r' : ''}>{fmt(c, r)}</td>
                ))}
              </tr>
            ))}
          </tbody>
          {(totals || footer) && (
            <tfoot>
              {totals && (
                <tr>{columns.map((c, i) => <td key={c.key} className={c.type === 'money' || c.type === 'qty' ? 'r' : ''}>
                  {c.sum ? (c.type === 'qty' ? qty(totals[c.key]) : inr(totals[c.key])) : i === 0 ? 'Total' : ''}</td>)}</tr>
              )}
              {footer}
            </tfoot>
          )}
        </table>
        {filtered.length === 0 && <Empty text={emptyText} />}
      </div>
      {filtered.length > limit && <button className="btn small more" onClick={() => setLimit(limit + pageSize * 5)}>Show more ({filtered.length - limit} remaining)</button>}
    </div>
  );
}
