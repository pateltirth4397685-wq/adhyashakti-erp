import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { friendlyError, newId, q, rpc } from '../lib/api';
import { addDays, calcLine, DOC_TYPES, GST_RATES, inr, num, qty, r2, STATES, todayISO, UNITS } from '../lib/format';
import { uploadFiles } from '../lib/storage';
import { Field, FilePicker, Loading, PageHeader, SearchSelect, useToast } from '../components/ui';
import { ItemSelect, PartySelect, useMasters } from '../components/Masters';
import { PartyForm } from './Parties';

const blankLine = () => ({ key: newId(), item_id: null, description: '', hsn: '', qty: 1, unit: 'NOS', rate: 0, discount_pct: 0, gst_rate: 18 });

export default function DocForm() {
  const { type, id } = useParams();
  const [sp] = useSearchParams();
  const meta = DOC_TYPES[type];
  const nav = useNavigate();
  const toast = useToast();
  const { company, partyById, itemById, canWrite, items } = useMasters();
  const reqId = useRef(newId());
  const [loading, setLoading] = useState(Boolean(id || sp.get('from') || sp.get('challan') || sp.get('against') || sp.get('service')));
  const [busy, setBusy] = useState(false);
  const [files, setFiles] = useState([]);
  const [newParty, setNewParty] = useState(false);
  const [stock, setStock] = useState({});
  const [partyDocs, setPartyDocs] = useState([]);
  const [docNo, setDocNo] = useState('');
  const [autoNo, setAutoNo] = useState('');
  const [noTouched, setNoTouched] = useState(false);
  const [h, setH] = useState({
    doc_date: todayISO(), due_date: '', party_id: sp.get('party') || null, place_of_supply: company.state_code, ref_no: '', ref_date: '',
    against_invoice_id: null, quotation_id: null, challan_id: null, itc_eligible: true, other_charges: 0, auto_round: true, round_off: 0,
    transport_mode: '', vehicle_no: '', transporter: '', lr_no: '', eway_bill_no: '', delivery_address: '', notes: '', terms: '', status: null,
  });
  const [lines, setLines] = useState([blankLine()]);
  const set = (k, v) => setH((s) => ({ ...s, [k]: v }));
  const plainNew = !id && !sp.get('from') && !sp.get('challan') && !sp.get('against') && !sp.get('service');
  const draftKey = 'aat_draft_' + type;
  const [draftOn, setDraftOn] = useState(false);
  const [draftMsg, setDraftMsg] = useState(false);
  useEffect(() => { // restore an unsaved draft
    if (!plainNew) { setDraftOn(false); return; }
    try {
      const d = JSON.parse(localStorage.getItem(draftKey) || 'null');
      if (d && d.h && Array.isArray(d.lines)) {
        setH((s) => ({ ...s, ...d.h }));
        setLines(d.lines.length ? d.lines.map((l) => ({ ...l, key: newId() })) : [blankLine()]);
        if (d.docNo) { setDocNo(d.docNo); setNoTouched(true); }
        setDraftMsg(true);
      }
    } catch { /* ignore */ }
    setDraftOn(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, id]);
  useEffect(() => { // save the draft on every change
    if (!plainNew || !draftOn) return;
    const used = h.party_id || lines.some((l) => l.description || l.item_id || num(l.rate));
    try { if (used) localStorage.setItem(draftKey, JSON.stringify({ h, lines, docNo: noTouched ? docNo : '' })); } catch { /* ignore */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [h, lines, docNo, draftOn]);
  const discardDraft = () => {
    try { localStorage.removeItem(draftKey); } catch { /* ignore */ }
    window.location.reload();
  };

  // load existing / source document
  useEffect(() => {
    const srcId = id || sp.get('from') || sp.get('challan') || sp.get('against');
    (async () => {
      try {
        if (srcId) {
          const inv = await q(supabase.from('invoices').select('*').eq('id', srcId).single());
          const ls = await q(supabase.from('invoice_lines').select('*').eq('invoice_id', srcId).order('line_no'));
          const base = {
            party_id: inv.party_id, place_of_supply: inv.place_of_supply, other_charges: inv.other_charges, notes: inv.notes || '', terms: inv.terms || '',
            transport_mode: inv.transport_mode || '', vehicle_no: inv.vehicle_no || '', transporter: inv.transporter || '', lr_no: inv.lr_no || '',
            eway_bill_no: inv.eway_bill_no || '', delivery_address: inv.delivery_address || '', itc_eligible: inv.itc_eligible,
          };
          if (id) {
            setH((s) => ({ ...s, ...base, doc_date: inv.doc_date, due_date: inv.due_date || '', ref_no: inv.ref_no || '', ref_date: inv.ref_date || '',
              against_invoice_id: inv.against_invoice_id, status: inv.status, auto_round: true }));
          } else if (sp.get('from')) setH((s) => ({ ...s, ...base, quotation_id: srcId, ref_no: inv.doc_no }));
          else if (sp.get('challan')) setH((s) => ({ ...s, ...base, challan_id: srcId, ref_no: inv.doc_no }));
          else if (sp.get('against')) setH((s) => ({ ...s, ...base, against_invoice_id: srcId, ref_no: inv.ref_no || inv.doc_no, ref_date: inv.doc_date, other_charges: 0 }));
          setLines(ls.map((l) => ({ key: newId(), item_id: l.item_id, description: l.description, hsn: l.hsn || '', qty: num(l.qty), unit: l.unit,
            rate: num(l.rate), discount_pct: num(l.discount_pct), gst_rate: num(l.gst_rate) })));
        } else if (sp.get('service')) {
          const sr = await q(supabase.from('service_reports').select('*').eq('id', sp.get('service')).single());
          const svcItem = items.find((i) => i.item_type === 'service');
          const ls = (sr.spare_parts || []).map((p) => {
            const it = p.item_id ? itemById[p.item_id] : null;
            return { key: newId(), item_id: p.item_id || null, description: p.name, hsn: it?.hsn || '', qty: num(p.qty), unit: it?.unit || 'NOS', rate: num(p.rate), discount_pct: 0, gst_rate: it ? num(it.gst_rate) : 18 };
          });
          if (num(sr.service_charges) > 0) ls.push({ key: newId(), item_id: svcItem?.id || null, description: `Service charges - ${sr.report_no}`, hsn: svcItem?.hsn || '998719', qty: 1, unit: 'JOB', rate: num(sr.service_charges), discount_pct: 0, gst_rate: 18 });
          setH((s) => ({ ...s, party_id: sr.party_id, ref_no: sr.report_no, notes: `Against service report ${sr.report_no}` }));
          if (ls.length) setLines(ls);
        }
      } catch (e) { toast(friendlyError(e), 'error'); }
      setLoading(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // current stock for warnings
  useEffect(() => {
    rpc('stock_summary', { p_to: '2999-12-31' }).then((rows) => setStock(Object.fromEntries(rows.map((r) => [r.item_id, num(r.closing)])))).catch(() => {});
  }, []);

  const party = partyById[h.party_id];
  // party change: place of supply, due date, invoices for returns
  useEffect(() => {
    if (!party) return;
    if (!id) setH((s) => ({ ...s, place_of_supply: party.state_code || company.state_code }));
    if (meta?.against) {
      q(supabase.from('invoices').select('id, doc_no, doc_date, grand_total, paid_amount').eq('party_id', party.id).eq('doc_type', meta.against)
        .neq('status', 'cancelled').order('doc_date', { ascending: false })).then(setPartyDocs).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [h.party_id]);

  // sale invoice number: suggested next number, can be typed/changed by the user
  useEffect(() => {
    if (id || type !== 'sale') return;
    rpc('preview_voucher_no', { p_kind: 'sale', p_date: h.doc_date }).then((v) => {
      setAutoNo(v || '');
      if (!noTouched) setDocNo(v || '');
    }).catch(() => setAutoNo(''));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [h.doc_date, type, id]);

  const isIgst = h.place_of_supply !== company.state_code;
  const calc = useMemo(() => {
    const ls = lines.map((l) => ({ ...l, ...calcLine(l, isIgst) }));
    const t = ls.reduce((a, l) => ({ sub: a.sub + l.amount, disc: a.disc + l.discount, taxable: a.taxable + l.taxable, cgst: a.cgst + l.cgst, sgst: a.sgst + l.sgst, igst: a.igst + l.igst }),
      { sub: 0, disc: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0 });
    const pre = r2(t.taxable + t.cgst + t.sgst + t.igst + num(h.other_charges));
    const ro = h.auto_round ? r2(Math.round(pre) - pre) : r2(num(h.round_off));
    return { ls, ...t, pre, ro, grand: r2(pre + ro) };
  }, [lines, isIgst, h.other_charges, h.auto_round, h.round_off]);

  if (!meta) return <div className="error-box">Unknown document type</div>;
  if (!canWrite) return <div className="error-box">You have view-only access.</div>;
  if (loading) return <Loading />;

  const updLine = (key, patch) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const pickItem = (key, itemId) => {
    const it = itemById[itemId];
    if (!it) { updLine(key, { item_id: null }); return; }
    updLine(key, { item_id: it.id, description: it.name, hsn: it.hsn || '', unit: it.unit, rate: num(it[meta.priceField]), gst_rate: num(it.gst_rate) });
  };
  const reduces = ['sale', 'delivery_challan', 'purchase_return'].includes(type);

  const save = async () => {
    if (!h.party_id) { toast('Please select a party', 'error'); return; }
    const valid = lines.filter((l) => (l.item_id || l.description.trim()) && num(l.qty) > 0);
    if (!valid.length) { toast('Add at least one line with item/description and quantity', 'error'); return; }
    if (type === 'purchase' && !h.ref_no.trim()) { toast('Enter the supplier bill number', 'error'); return; }
    const myNo = (!id && type === 'sale') ? docNo.trim().toUpperCase() : '';
    if (!id && type === 'sale' && !myNo) { toast('Enter the invoice number', 'error'); return; }
    setBusy(true);
    const payload = {
      ...(id ? { id } : { client_request_id: reqId.current }), doc_type: type, doc_date: h.doc_date,
      due_date: h.due_date || null, party_id: h.party_id, place_of_supply: h.place_of_supply, ref_no: h.ref_no, ref_date: h.ref_date || null,
      against_invoice_id: h.against_invoice_id, quotation_id: h.quotation_id, challan_id: h.challan_id, itc_eligible: h.itc_eligible,
      other_charges: num(h.other_charges), auto_round: h.auto_round, round_off: num(h.round_off),
      transport_mode: h.transport_mode, vehicle_no: h.vehicle_no, transporter: h.transporter, lr_no: h.lr_no, eway_bill_no: h.eway_bill_no,
      delivery_address: h.delivery_address, notes: h.notes, terms: h.terms,
      lines: valid.map((l) => ({ item_id: l.item_id, description: l.description, hsn: l.hsn, qty: num(l.qty), unit: l.unit, rate: num(l.rate), discount_pct: num(l.discount_pct), gst_rate: num(l.gst_rate) })),
    };
    try {
      const res = (myNo && myNo !== autoNo)
        ? await rpc('save_invoice_with_number', { p: { ...payload, doc_no: myNo } })
        : await rpc('save_invoice', { p: payload });
      if (files.length) {
        try { await uploadFiles(files, { category: meta.docCategory, entityType: 'invoice', entityId: res.id, partyId: h.party_id }); }
        catch (e) { toast('Saved, but file upload failed: ' + friendlyError(e), 'error'); }
      }
      if (sp.get('service')) await rpc('link_service_invoice', { p_report: sp.get('service'), p_invoice: res.id });
      try { if (plainNew) localStorage.removeItem(draftKey); } catch { /* ignore */ }
      toast(`${meta.label} ${res.doc_no} ${id ? 'updated' : res.duplicate ? 'was already saved' : 'saved'}`);
      nav(`/docs/${type}/${res.id}`, { replace: true });
    } catch (e) { toast(friendlyError(e), 'error'); setBusy(false); }
  };

  return (
    <div>
      {draftMsg && plainNew && (
        <div className="ok-box" style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
          <span>Your unsaved {meta.label} was restored. Finish it and press Save.</span>
          <button type="button" className="btn small" onClick={discardDraft}>Discard draft</button>
        </div>
      )}
      <PageHeader title={`${id ? 'Edit' : 'New'} ${meta.label}`} sub={id ? 'Saving will re-post ledger, GST and stock entries' : (type === 'sale' ? 'Type the invoice number (or keep the suggested one)' : 'Number is assigned automatically on save')}>
        <button className="btn" onClick={() => nav(-1)}>Cancel</button>
        <button className="btn primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : `Save ${meta.label}`}</button>
      </PageHeader>
      <div className="card">
        <div className="form-grid">
          <Field label={meta.partyType === 'supplier' ? 'Supplier' : 'Customer'} required span={2}>
            <div className="input-group">
              <PartySelect value={h.party_id} onChange={(v) => {
                const p = partyById[v];
                setH((s) => ({ ...s, party_id: v, due_date: p && ['sale', 'purchase'].includes(type) && p.credit_days ? addDays(s.doc_date, p.credit_days) : s.due_date }));
              }} type={meta.partyType} disabled={Boolean(id)} />
              {!id && <button type="button" className="btn" onClick={() => setNewParty(true)}>+ New</button>}
            </div>
            {party && <div className="field-hint">{[party.gstin && 'GSTIN ' + party.gstin, party.city, party.phone].filter(Boolean).join(' • ')}</div>}
          </Field>
          {!id && type === 'sale' && <Field label="Invoice No." required hint={autoNo && docNo.trim().toUpperCase() !== autoNo ? 'Your own number' : 'Suggested next number - you can change it'}>
            <input value={docNo} maxLength={40} style={{ textTransform: 'uppercase' }} placeholder="AAT/INV/2026/001" onChange={(e) => { setNoTouched(true); setDocNo(e.target.value.toUpperCase()); }} /></Field>}
          <Field label="Date" required><input type="date" value={h.doc_date} onChange={(e) => set('doc_date', e.target.value)} /></Field>
          {['sale', 'purchase'].includes(type) && <Field label="Due date"><input type="date" value={h.due_date || ''} onChange={(e) => set('due_date', e.target.value)} /></Field>}
          {type === 'quotation' && <Field label="Valid till"><input type="date" value={h.due_date || ''} onChange={(e) => set('due_date', e.target.value)} /></Field>}
          <Field label={type === 'purchase' ? 'Supplier bill no.' : type.endsWith('return') ? 'Original bill / ref no.' : 'Customer PO / Ref no.'} required={type === 'purchase'}>
            <input value={h.ref_no} onChange={(e) => set('ref_no', e.target.value)} />
          </Field>
          <Field label={type === 'purchase' ? 'Supplier bill date' : 'Ref date'}><input type="date" value={h.ref_date || ''} onChange={(e) => set('ref_date', e.target.value)} /></Field>
          <Field label="Place of supply" hint={isIgst ? 'Inter-state: IGST' : 'Intra-state: CGST + SGST'}>
            <select value={h.place_of_supply} onChange={(e) => set('place_of_supply', e.target.value)}>
              {STATES.map(([c, n]) => <option key={c} value={c}>{c} - {n}</option>)}
            </select>
          </Field>
          {meta.against && (
            <Field label={`Against ${DOC_TYPES[meta.against].label}`} span={2} hint="Selected bill balance is reduced automatically">
              <SearchSelect value={h.against_invoice_id} onChange={(v) => set('against_invoice_id', v)}
                options={partyDocs.map((d) => ({ value: d.id, label: `${d.doc_no} (${d.doc_date})`, sub: `Total ${inr(d.grand_total)} • Balance ${inr(d.grand_total - d.paid_amount)}` }))} placeholder="Optional…" />
            </Field>
          )}
          {type.startsWith('purchase') && (
            <Field label="GST input credit"><label className="check"><input type="checkbox" checked={h.itc_eligible} onChange={(e) => set('itc_eligible', e.target.checked)} /> ITC eligible</label></Field>
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-head"><h3>Items</h3><button className="btn small" onClick={() => setLines([...lines, blankLine()])}>+ Add line</button></div>
        <div className="dt-wrap">
          <table className="table lines">
            <thead><tr><th>#</th><th style={{ minWidth: 200 }}>Item</th><th style={{ minWidth: 180 }}>Description</th><th>HSN</th><th className="r">Qty</th><th>Unit</th>
              <th className="r">Rate</th><th className="r">Disc %</th><th>GST %</th><th className="r">Taxable</th><th className="r">GST</th><th className="r">Total</th><th /></tr></thead>
            <tbody>
              {calc.ls.map((l, i) => {
                const avail = l.item_id && itemById[l.item_id]?.item_type === 'goods' ? stock[l.item_id] : undefined;
                const short = reduces && avail !== undefined && num(l.qty) > avail;
                return (
                  <tr key={l.key}>
                    <td>{i + 1}</td>
                    <td><ItemSelect value={l.item_id} onChange={(v) => pickItem(l.key, v)} />
                      {avail !== undefined && <div className={`field-hint ${short ? 'neg' : ''}`}>Stock: {qty(avail)}{short ? ' — insufficient' : ''}</div>}</td>
                    <td><input value={l.description} onChange={(e) => updLine(l.key, { description: e.target.value })} /></td>
                    <td><input className="w80" value={l.hsn} onChange={(e) => updLine(l.key, { hsn: e.target.value })} /></td>
                    <td><input className="w70 r" type="number" step="0.001" min="0" value={l.qty} onChange={(e) => updLine(l.key, { qty: e.target.value })} /></td>
                    <td><select value={l.unit} onChange={(e) => updLine(l.key, { unit: e.target.value })}>{[...new Set([l.unit, ...UNITS])].map((u) => <option key={u}>{u}</option>)}</select></td>
                    <td><input className="w100 r" type="number" step="0.01" min="0" value={l.rate} onChange={(e) => updLine(l.key, { rate: e.target.value })} /></td>
                    <td><input className="w60 r" type="number" step="0.01" min="0" max="100" value={l.discount_pct} onChange={(e) => updLine(l.key, { discount_pct: e.target.value })} /></td>
                    <td><select value={l.gst_rate} onChange={(e) => updLine(l.key, { gst_rate: Number(e.target.value) })}>{GST_RATES.map((g) => <option key={g} value={g}>{g}%</option>)}</select></td>
                    <td className="r">{inr(l.taxable)}</td>
                    <td className="r">{inr(l.tax)}</td>
                    <td className="r"><b>{inr(l.total)}</b></td>
                    <td><button className="icon-btn" title="Remove" onClick={() => setLines(lines.length > 1 ? lines.filter((x) => x.key !== l.key) : [blankLine()])}>🗑</button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="totals-wrap">
          <div className="form-grid compact">
            {['sale', 'delivery_challan'].includes(type) && <>
              <Field label="Transport mode"><input value={h.transport_mode} onChange={(e) => set('transport_mode', e.target.value)} placeholder="Road / Courier / By hand" /></Field>
              <Field label="Transporter"><input value={h.transporter} onChange={(e) => set('transporter', e.target.value)} /></Field>
              <Field label="Vehicle no."><input value={h.vehicle_no} onChange={(e) => set('vehicle_no', e.target.value)} /></Field>
              <Field label="LR / Docket no."><input value={h.lr_no} onChange={(e) => set('lr_no', e.target.value)} /></Field>
              <Field label="E-way bill no."><input value={h.eway_bill_no} onChange={(e) => set('eway_bill_no', e.target.value)} /></Field>
              <Field label="Delivery address" span={3}><textarea rows={2} value={h.delivery_address} onChange={(e) => set('delivery_address', e.target.value)} /></Field>
            </>}
            <Field label="Notes" span={3}><textarea rows={2} value={h.notes} onChange={(e) => set('notes', e.target.value)} /></Field>
            {['sale', 'quotation'].includes(type) && <Field label="Terms (blank = company default)" span={3}><textarea rows={2} value={h.terms} onChange={(e) => set('terms', e.target.value)} /></Field>}
            <div className="span-3"><FilePicker files={files} onChange={setFiles} label={type === 'purchase' ? 'Upload supplier bill (PDF/image)' : 'Attach files'} /></div>
          </div>
          <table className="totals">
            <tbody>
              <tr><td>Sub total</td><td>{inr(calc.sub)}</td></tr>
              {calc.disc > 0 && <tr><td>Discount</td><td>- {inr(calc.disc)}</td></tr>}
              <tr><td>Taxable value</td><td>{inr(calc.taxable)}</td></tr>
              {isIgst ? <tr><td>IGST</td><td>{inr(calc.igst)}</td></tr> : <><tr><td>CGST</td><td>{inr(calc.cgst)}</td></tr><tr><td>SGST</td><td>{inr(calc.sgst)}</td></tr></>}
              <tr><td>Other charges (freight etc.)</td><td><input className="w100 r" type="number" step="0.01" value={h.other_charges} onChange={(e) => set('other_charges', e.target.value)} /></td></tr>
              <tr><td><label className="check"><input type="checkbox" checked={h.auto_round} onChange={(e) => set('auto_round', e.target.checked)} /> Auto round off</label></td>
                <td>{h.auto_round ? inr(calc.ro) : <input className="w100 r" type="number" step="0.01" value={h.round_off} onChange={(e) => set('round_off', e.target.value)} />}</td></tr>
              <tr className="grand"><td>Grand Total</td><td>₹ {inr(calc.grand)}</td></tr>
            </tbody>
          </table>
        </div>
      </div>
      <div className="form-foot">
        <button className="btn" onClick={() => nav(-1)}>Cancel</button>
        <button className="btn primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : `Save ${meta.label}`}</button>
      </div>
      {newParty && <PartyForm defaultType={meta.partyType} onClose={() => setNewParty(false)} onSaved={(p) => set('party_id', p.id)} />}
    </div>
  );
}
