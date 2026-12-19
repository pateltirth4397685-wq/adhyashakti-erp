import { useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { friendlyError, q, qAll, rpc, useQuery } from '../lib/api';
import { fmtDate, GST_RATES, inr, num, qty, todayISO, UNITS } from '../lib/format';
import { Badge, ErrorBox, Field, Loading, Modal, PageHeader, useConfirm, useToast } from '../components/ui';
import { useMasters } from '../components/Masters';
import DataTable from '../components/DataTable';
import Attachments from '../components/Attachments';

const EMPTY = { name: '', sku: '', category: '', item_type: 'goods', hsn: '', unit: 'NOS', gst_rate: 18, purchase_rate: 0, sale_rate: 0, opening_stock: 0, min_stock: 0, description: '', active: true };

export function ItemForm({ item, onClose }) {
  const { reload, items } = useMasters();
  const toast = useToast();
  const [f, setF] = useState(item ? { ...EMPTY, ...item } : EMPTY);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const cats = [...new Set(items.map((i) => i.category).filter(Boolean))];
  const save = async (e) => {
    e.preventDefault(); setBusy(true);
    const row = { name: f.name.trim(), sku: f.sku || null, category: f.category || null, item_type: f.item_type, hsn: f.hsn || null, unit: f.unit,
      gst_rate: Number(f.gst_rate), purchase_rate: num(f.purchase_rate), sale_rate: num(f.sale_rate),
      opening_stock: f.item_type === 'goods' ? num(f.opening_stock) : 0, min_stock: num(f.min_stock), description: f.description || null, active: f.active };
    try {
      if (item) await q(supabase.from('items').update(row).eq('id', item.id)); else await q(supabase.from('items').insert(row));
      await reload(); toast('Item saved'); onClose(true);
    } catch (err) { toast(friendlyError(err), 'error'); setBusy(false); }
  };
  return (
    <Modal title={item ? `Edit ${item.name}` : 'New Item'} onClose={() => onClose(false)} width={820}>
      <form onSubmit={save}>
        <div className="form-grid">
          <Field label="Item name" required span={2}><input value={f.name} onChange={set('name')} required autoFocus /></Field>
          <Field label="Type"><select value={f.item_type} onChange={set('item_type')}><option value="goods">Goods (stock)</option><option value="service">Service (no stock)</option></select></Field>
          <Field label="Code / SKU"><input value={f.sku || ''} onChange={set('sku')} /></Field>
          <Field label="Category"><input list="item-cats" value={f.category || ''} onChange={set('category')} placeholder="Compressor / Spare / Oil…" /><datalist id="item-cats">{cats.map((c) => <option key={c} value={c} />)}</datalist></Field>
          <Field label="HSN / SAC"><input value={f.hsn || ''} onChange={set('hsn')} /></Field>
          <Field label="Unit"><select value={f.unit} onChange={set('unit')}>{[...new Set([f.unit, ...UNITS])].map((u) => <option key={u}>{u}</option>)}</select></Field>
          <Field label="GST rate"><select value={f.gst_rate} onChange={set('gst_rate')}>{GST_RATES.map((g) => <option key={g} value={g}>{g}%</option>)}</select></Field>
          <Field label="Purchase rate (₹)" hint="Also used to value stock"><input type="number" step="0.01" min="0" value={f.purchase_rate} onChange={set('purchase_rate')} /></Field>
          <Field label="Sales rate (₹)"><input type="number" step="0.01" min="0" value={f.sale_rate} onChange={set('sale_rate')} /></Field>
          {f.item_type === 'goods' && <>
            <Field label="Opening stock qty" hint="As on books start date"><input type="number" step="0.001" min="0" value={f.opening_stock} onChange={set('opening_stock')} /></Field>
            <Field label="Low-stock alert at"><input type="number" step="0.001" min="0" value={f.min_stock} onChange={set('min_stock')} /></Field>
          </>}
          <Field label="Description" span={2}><input value={f.description || ''} onChange={set('description')} /></Field>
          <Field label="Status"><label className="check"><input type="checkbox" checked={f.active} onChange={set('active')} /> Active</label></Field>
        </div>
        <div className="modal-actions"><button type="button" className="btn" onClick={() => onClose(false)}>Cancel</button><button className="btn primary" disabled={busy}>Save Item</button></div>
      </form>
    </Modal>
  );
}

export function AdjustModal({ item, onClose }) {
  const toast = useToast();
  const [f, setF] = useState({ date: todayISO(), dir: 'out', qty: '', remarks: '' });
  const go = async () => {
    try {
      const res = await rpc('stock_adjust', { p: { item_id: item.id, move_date: f.date, qty: (f.dir === 'out' ? -1 : 1) * num(f.qty), remarks: f.remarks } });
      toast(`Adjustment ${res.voucher_no} saved`); onClose(true);
    } catch (e) { toast(friendlyError(e), 'error'); }
  };
  return (
    <Modal title={`Stock adjustment — ${item.name}`} onClose={() => onClose(false)} width={520}
      footer={<><button className="btn" onClick={() => onClose(false)}>Cancel</button><button className="btn primary" onClick={go}>Save</button></>}>
      <div className="form-grid">
        <Field label="Date"><input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        <Field label="Direction"><select value={f.dir} onChange={(e) => setF({ ...f, dir: e.target.value })}><option value="out">Reduce (damage / loss / used)</option><option value="in">Increase (found / correction)</option></select></Field>
        <Field label="Quantity" required><input type="number" step="0.001" min="0" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} /></Field>
        <Field label="Reason" required span={2}><input value={f.remarks} onChange={(e) => setF({ ...f, remarks: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

export function Items() {
  const nav = useNavigate();
  const [sp] = useSearchParams();
  const { canWrite, items } = useMasters();
  const [edit, setEdit] = useState(null);
  const [lowOnly, setLowOnly] = useState(Boolean(sp.get('low')));
  const { data, loading, error, reload } = useQuery(() => rpc('stock_summary', { p_to: todayISO() }), [items]);
  const rows = (data || []).filter((r) => !lowOnly || r.low_stock);
  return (
    <div>
      <PageHeader title="Items & Inventory" sub={`Stock value ₹ ${inr((data || []).reduce((a, r) => a + num(r.value), 0))} (at purchase rate)`}>
        <label className="check"><input type="checkbox" checked={lowOnly} onChange={(e) => setLowOnly(e.target.checked)} /> Low stock only</label>
        {canWrite && <button className="btn primary" onClick={() => setEdit({})}>+ New Item</button>}
      </PageHeader>
      <ErrorBox error={error} onRetry={reload} />
      {loading ? <Loading /> : (
        <div className="card">
          <DataTable title="Items & Stock" rows={rows.map((r) => ({ ...r, id: r.item_id }))} onRowClick={(r) => nav(`/items/${r.item_id}`)}
            rowClass={(r) => (r.low_stock ? 'warn' : '')}
            columns={[
              { key: 'name', label: 'Item' }, { key: 'sku', label: 'Code' }, { key: 'category', label: 'Category' }, { key: 'hsn', label: 'HSN' },
              { key: 'item_type', label: 'Type' }, { key: 'closing', label: 'Stock', type: 'qty' }, { key: 'unit', label: 'Unit' },
              { key: 'purchase_rate', label: 'Purchase rate', type: 'money' }, { key: 'sale_rate', label: 'Sale rate', type: 'money' },
              { key: 'value', label: 'Stock value', type: 'money', sum: true },
              { key: 'low_stock', label: 'Alert', value: (r) => (r.low_stock ? 'LOW' : ''), render: (r) => r.low_stock && <Badge status="cancelled">Low stock</Badge> },
            ]} />
        </div>
      )}
      {edit && <ItemForm item={edit.id ? edit : null} onClose={(saved) => { setEdit(null); if (saved) reload(); }} />}
    </div>
  );
}

export function ItemDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const { itemById, canWrite, reload: reloadMasters } = useMasters();
  const item = itemById[id];
  const [edit, setEdit] = useState(false);
  const [adj, setAdj] = useState(false);
  const { data, reload } = useQuery(() => qAll(() => supabase.from('stock_movements').select('*').eq('item_id', id).order('move_date').order('created_at')), [id]);
  if (!item) return <Loading />;
  let run = num(item.opening_stock);
  const rows = [{ id: 'o', move_date: null, voucher_no: 'Opening', source_type: 'opening', qty: item.opening_stock, bal: run },
    ...(data || []).map((m) => { run += num(m.qty); return { ...m, bal: run }; })];
  const del = async () => {
    if (!(await confirm({ message: `Delete ${item.name}? Only possible when it has no transactions.`, danger: true, confirmText: 'Delete' }))) return;
    try { await rpc('delete_item', { p_id: id }); await reloadMasters(); toast('Item deleted'); nav('/items'); } catch (e) { toast(friendlyError(e), 'error'); }
  };
  const delAdj = async (m) => {
    if (!(await confirm({ message: `Delete adjustment ${m.voucher_no}?`, danger: true, confirmText: 'Delete' }))) return;
    try { await rpc('delete_stock_adjustment', { p_id: m.id }); reload(); } catch (e) { toast(friendlyError(e), 'error'); }
  };
  return (
    <div>
      <PageHeader title={item.name} sub={`${item.item_type} • HSN ${item.hsn || '-'} • GST ${num(item.gst_rate)}% • Stock ${qty(run)} ${item.unit}`}>
        {canWrite && item.item_type === 'goods' && <button className="btn" onClick={() => setAdj(true)}>Stock adjustment</button>}
        {canWrite && <button className="btn" onClick={() => setEdit(true)}>Edit</button>}
        {canWrite && <button className="btn danger" onClick={del}>Delete</button>}
      </PageHeader>
      <div className="card">
        <DataTable title={`Stock history - ${item.name}`} rows={rows} pageSize={500}
          columns={[{ key: 'move_date', label: 'Date', type: 'date' }, { key: 'voucher_no', label: 'Voucher' }, { key: 'source_type', label: 'Type' },
            { key: 'remarks', label: 'Party / remarks' }, { key: 'in', label: 'In', type: 'qty', value: (m) => (num(m.qty) > 0 ? m.qty : '') },
            { key: 'out', label: 'Out', type: 'qty', value: (m) => (num(m.qty) < 0 ? -m.qty : '') }, { key: 'rate', label: 'Rate', type: 'money' },
            { key: 'bal', label: 'Balance', type: 'qty' },
            { key: 'x', label: '', export: false, render: (m) => canWrite && m.source_type === 'adjustment' && <button className="btn tiny danger" onClick={() => delAdj(m)}>Delete</button> }]} />
      </div>
      <Attachments entityType="item" entityId={id} title="Item documents (catalogue, specs)" />
      {edit && <ItemForm item={item} onClose={() => setEdit(false)} />}
      {adj && <AdjustModal item={item} onClose={(s) => { setAdj(false); if (s) reload(); }} />}
      <p className="muted">Created {fmtDate(item.created_at)}</p>
    </div>
  );
}
