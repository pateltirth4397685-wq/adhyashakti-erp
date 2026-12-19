import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { friendlyError, newId, q, qAll, rpc, useQuery } from '../lib/api';
import { fmtDate, inr, num, r2, todayISO } from '../lib/format';
import { servicePdf } from '../lib/pdf';
import { Badge, DateRange, ErrorBox, Field, Loading, PageHeader, useConfirm, useDateRange, useToast } from '../components/ui';
import { ItemSelect, PartySelect, useMasters } from '../components/Masters';
import DataTable from '../components/DataTable';
import Attachments from '../components/Attachments';
import SignaturePad from '../components/SignaturePad';

export function ServiceList() {
  const nav = useNavigate();
  const { canWrite } = useMasters();
  const [range, setRange] = useDateRange('fy');
  const { data, loading, error, reload } = useQuery(() => qAll(() => supabase.from('service_reports')
    .select('id, report_no, service_date, machine_make, machine_model, serial_no, technician, total, status, parties(name)')
    .gte('service_date', range.from).lte('service_date', range.to).order('service_date', { ascending: false })), [range.from, range.to]);
  return (
    <div>
      <PageHeader title="Service Reports">
        <DateRange value={range} onChange={setRange} />
        {canWrite && <Link className="btn primary" to="/service/new">+ New Service Report</Link>}
      </PageHeader>
      <ErrorBox error={error} onRetry={reload} />
      {loading ? <Loading /> : (
        <div className="card">
          <DataTable title="Service Reports" rows={data || []} onRowClick={(r) => nav(`/service/${r.id}`)}
            columns={[{ key: 'service_date', label: 'Date', type: 'date' }, { key: 'report_no', label: 'Report' }, { key: 'party', label: 'Customer', value: (r) => r.parties?.name },
              { key: 'machine', label: 'Machine', value: (r) => [r.machine_make, r.machine_model, r.serial_no].filter(Boolean).join(' / ') },
              { key: 'technician', label: 'Technician' }, { key: 'total', label: 'Charges', type: 'money', sum: true },
              { key: 'status', label: 'Status', render: (r) => <Badge status={r.status} /> }]} />
        </div>
      )}
    </div>
  );
}

const blankPart = () => ({ key: newId(), item_id: null, name: '', qty: 1, rate: 0 });

export function ServiceForm() {
  const { id } = useParams();
  const nav = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const { canWrite, itemById, partyById } = useMasters();
  const reqId = useRef(newId());
  const [loading, setLoading] = useState(Boolean(id));
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({ service_date: todayISO(), party_id: null, machine_make: '', machine_model: '', serial_no: '', machine_details: '', running_hours: '',
    complaint: '', work_performed: '', technician: '', service_charges: 0, status: 'completed', customer_rep: '', signature_data: null, remarks: '', report_no: '', invoice_id: null });
  const [parts, setParts] = useState([]);
  const set = (k, v) => setF((s) => ({ ...s, [k]: v }));

  useEffect(() => {
    if (!id) return;
    q(supabase.from('service_reports').select('*').eq('id', id).single()).then((sr) => {
      setF({ ...sr, service_charges: num(sr.service_charges) });
      setParts((sr.spare_parts || []).map((p) => ({ key: newId(), ...p })));
      setLoading(false);
    }).catch((e) => { toast(friendlyError(e), 'error'); setLoading(false); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  if (loading) return <Loading />;

  const partsTotal = r2(parts.reduce((a, p) => a + num(p.qty) * num(p.rate), 0));
  const total = r2(partsTotal + num(f.service_charges));
  const updPart = (key, patch) => setParts((ps) => ps.map((p) => (p.key === key ? { ...p, ...patch } : p)));
  const billed = Boolean(f.invoice_id);

  const save = async () => {
    if (!f.party_id) { toast('Select customer', 'error'); return; }
    setBusy(true);
    try {
      const res = await rpc('save_service_report', { p: { ...(id ? { id } : { client_request_id: reqId.current }), ...f, service_charges: num(f.service_charges),
        spare_parts: parts.filter((p) => p.name).map((p) => ({ item_id: p.item_id, name: p.name, qty: num(p.qty), rate: num(p.rate) })) } });
      toast(`Service report ${res.report_no} saved`);
      if (!id) nav(`/service/${res.id}`, { replace: true }); else setBusy(false);
    } catch (e) { toast(friendlyError(e), 'error'); setBusy(false); }
  };
  const del = async () => {
    if (!(await confirm({ message: `Delete service report ${f.report_no}?`, danger: true, confirmText: 'Delete' }))) return;
    try { await rpc('delete_service_report', { p_id: id }); toast('Deleted'); nav('/service'); } catch (e) { toast(friendlyError(e), 'error'); }
  };
  const ro = !canWrite;
  return (
    <div>
      <PageHeader title={id ? `Service Report ${f.report_no}` : 'New Service Report'} sub={id && <Badge status={f.status} />}>
        {id && <button className="btn" onClick={() => servicePdf({ sr: { ...f, spare_parts: parts.map((p) => ({ ...p, amount: r2(num(p.qty) * num(p.rate)) })), parts_total: partsTotal, total }, party: partyById[f.party_id] })}>⬇ PDF</button>}
        {id && canWrite && !billed && <Link className="btn" to={`/docs/sale/new?service=${id}`}>Create Invoice</Link>}
        {billed && <Link className="btn" to={`/docs/sale/${f.invoice_id}`}>View Invoice</Link>}
        {id && canWrite && !billed && <button className="btn danger" onClick={del}>Delete</button>}
        {canWrite && <button className="btn primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>}
      </PageHeader>
      <div className="card">
        <div className="form-grid">
          <Field label="Customer" required span={2}><PartySelect value={f.party_id} onChange={(v) => set('party_id', v)} type="customer" disabled={ro} /></Field>
          <Field label="Service date" required><input type="date" value={f.service_date} onChange={(e) => set('service_date', e.target.value)} /></Field>
          <Field label="Machine make"><input value={f.machine_make || ''} onChange={(e) => set('machine_make', e.target.value)} placeholder="e.g. Atlas Copco / ELGi" /></Field>
          <Field label="Model"><input value={f.machine_model || ''} onChange={(e) => set('machine_model', e.target.value)} /></Field>
          <Field label="Serial no."><input value={f.serial_no || ''} onChange={(e) => set('serial_no', e.target.value)} /></Field>
          <Field label="Running hours"><input value={f.running_hours || ''} onChange={(e) => set('running_hours', e.target.value)} /></Field>
          <Field label="Other machine details" span={2}><input value={f.machine_details || ''} onChange={(e) => set('machine_details', e.target.value)} placeholder="HP / kW, pressure, dryer, receiver…" /></Field>
          <Field label="Complaint" span={3}><textarea rows={2} value={f.complaint || ''} onChange={(e) => set('complaint', e.target.value)} /></Field>
          <Field label="Work performed" span={3}><textarea rows={3} value={f.work_performed || ''} onChange={(e) => set('work_performed', e.target.value)} /></Field>
          <Field label="Technician"><input value={f.technician || ''} onChange={(e) => set('technician', e.target.value)} /></Field>
          <Field label="Status"><select value={f.status} onChange={(e) => set('status', e.target.value)} disabled={billed}>
            <option value="open">Open</option><option value="completed">Completed</option>{billed && <option value="billed">Billed</option>}<option value="cancelled">Cancelled</option></select></Field>
        </div>
      </div>
      <div className="card">
        <div className="card-head"><h3>Spare parts used</h3><button className="btn small" onClick={() => setParts([...parts, blankPart()])}>+ Add part</button></div>
        <table className="table lines">
          <thead><tr><th>Item (optional)</th><th>Part name</th><th className="r">Qty</th><th className="r">Rate</th><th className="r">Amount</th><th /></tr></thead>
          <tbody>
            {parts.map((p) => (
              <tr key={p.key}>
                <td style={{ minWidth: 200 }}><ItemSelect value={p.item_id} onChange={(v) => { const it = itemById[v]; updPart(p.key, it ? { item_id: v, name: it.name, rate: num(it.sale_rate) } : { item_id: null }); }} /></td>
                <td><input value={p.name} onChange={(e) => updPart(p.key, { name: e.target.value })} /></td>
                <td><input className="w70 r" type="number" step="0.001" value={p.qty} onChange={(e) => updPart(p.key, { qty: e.target.value })} /></td>
                <td><input className="w100 r" type="number" step="0.01" value={p.rate} onChange={(e) => updPart(p.key, { rate: e.target.value })} /></td>
                <td className="r">{inr(num(p.qty) * num(p.rate))}</td>
                <td><button className="icon-btn" onClick={() => setParts(parts.filter((x) => x.key !== p.key))}>🗑</button></td>
              </tr>
            ))}
            {parts.length === 0 && <tr><td colSpan={6} className="muted">No spare parts.</td></tr>}
          </tbody>
        </table>
        <div className="totals-wrap">
          <p className="muted">Stock and GST are posted when you create the sales invoice from this report.</p>
          <table className="totals"><tbody>
            <tr><td>Spare parts</td><td>{inr(partsTotal)}</td></tr>
            <tr><td>Service charges</td><td><input className="w100 r" type="number" step="0.01" min="0" value={f.service_charges} onChange={(e) => set('service_charges', e.target.value)} /></td></tr>
            <tr className="grand"><td>Total (excl. GST)</td><td>₹ {inr(total)}</td></tr>
          </tbody></table>
        </div>
      </div>
      <div className="card">
        <div className="form-grid">
          <Field label="Customer representative"><input value={f.customer_rep || ''} onChange={(e) => set('customer_rep', e.target.value)} /></Field>
          <Field label="Remarks" span={2}><input value={f.remarks || ''} onChange={(e) => set('remarks', e.target.value)} /></Field>
          <Field label="Customer signature (sign with mouse / finger)" span={3}><SignaturePad value={f.signature_data} onChange={(v) => set('signature_data', v)} /></Field>
        </div>
      </div>
      {id && <Attachments entityType="service_report" entityId={id} category="service_report" partyId={f.party_id} title="Photos & documents" />}
      <p className="muted">{id && `Report date ${fmtDate(f.service_date)}`}</p>
    </div>
  );
}
