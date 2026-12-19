// Upload a tax invoice (PDF / photo) -> read it -> create the party if new -> create the bill for that party.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { friendlyError, newId, q, rpc } from '../lib/api';
import { extractInvoiceText, parseInvoice } from '../lib/billParser';
import { calcLine, GST_RATES, GSTIN_RE, inr, num, r2, STATES, todayISO, UNITS } from '../lib/format';
import { uploadFiles } from '../lib/storage';
import { Badge, ErrorBox, Field, PageHeader, Tabs, useToast } from '../components/ui';
import { ItemSelect, PartySelect, useMasters } from '../components/Masters';

const blankLine = (p = {}) => ({ key: newId(), item_id: null, description: '', hsn: '', qty: 1, unit: 'NOS', rate: 0, discount_pct: 0, gst_rate: 18, ...p });

export default function BillUpload() {
  const [sp] = useSearchParams();
  const nav = useNavigate();
  const toast = useToast();
  const { company, parties, items, partyById, itemById, reload, canWrite } = useMasters();
  const [type, setType] = useState(sp.get('type') === 'sale' ? 'sale' : 'purchase');
  const [queue, setQueue] = useState([]);
  const [idx, setIdx] = useState(0);
  const [status, setStatus] = useState('');
  const [error, setError] = useState(null);
  const [parsed, setParsed] = useState(null);
  const [raw, setRaw] = useState(null);
  const [showRaw, setShowRaw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState([]);
  const [p, setP] = useState(null);          // party form
  const [b, setB] = useState(null);          // bill form
  const [lines, setLines] = useState([]);
  const [dateFmt, setDateFmt] = useState(() => { try { return localStorage.getItem('aat_bill_date_format') || 'auto'; } catch { return 'auto'; } });
  const [nextAuto, setNextAuto] = useState('');
  const reqIds = useRef({});
  const file = queue[idx];
  const previewUrl = useMemo(() => (file ? URL.createObjectURL(file) : null), [file]);
  useEffect(() => () => previewUrl && URL.revokeObjectURL(previewUrl), [previewUrl]);

  const partyType = type === 'purchase' ? 'supplier' : 'customer';

  // read & parse the current file
  useEffect(() => {
    if (!file) return;
    let cancel = false;
    (async () => {
      setParsed(null); setError(null); setP(null); setB(null); setLines([]);
      try {
        const { lines: text, method } = await extractInvoiceText(file, (s) => !cancel && setStatus(s));
        if (cancel) return;
        setRaw({ text, method });
        const r = parseInvoice(text, { ourGstin: company.gstin, ourName: company.name, type, dateFormat: dateFmt });
        setParsed(r);
        // match existing party by GSTIN, else by name
        const g = r.party.gstin;
        const match = (g && parties.find((x) => (x.gstin || '').toUpperCase() === g))
          || (r.party.name && parties.find((x) => x.name.toLowerCase() === r.party.name.toLowerCase()));
        // IGST on the bill = customer is in another state; never default such a bill to our own state
        const igstBill = num(r.totals.igst) > 0 && !num(r.totals.cgst);
        const fallbackState = igstBill ? '' : company.state_code;
        setP(match ? { mode: 'existing', party_id: match.id } : {
          mode: 'new', name: r.party.name, gstin: g, address: r.party.address, pincode: r.party.pincode,
          state_code: r.party.state_code || fallbackState, phone: '', credit_days: 0,
        });
        const pos = match?.state_code || r.party.state_code || fallbackState;
        const date = r.bill.date || todayISO();
        setB(type === 'sale'
          ? { doc_date: date, keep_no: Boolean(r.bill.no), doc_no: r.bill.no || '', ref_no: r.bill.orderNo || '', ref_date: r.bill.orderDate || '',
              eway_bill_no: r.bill.eway || '', lr_no: r.bill.lrNo || '', place_of_supply: pos, itc_eligible: true, doc_total: r.totals.total,
              date_fmt: r.bill.dateFormat, date_detected: r.bill.dateFormatDetected, notes: '' }
          : { doc_date: date, ref_no: r.bill.no, ref_date: r.bill.date || '', place_of_supply: pos, itc_eligible: true, doc_total: r.totals.total,
              date_fmt: r.bill.dateFormat, date_detected: r.bill.dateFormatDetected, notes: `Entered from uploaded bill: ${file.name}` });
        const findItem = (desc, hsn) => items.find((i) => i.active && desc && i.name.toLowerCase() === desc.toLowerCase())
          || items.find((i) => i.active && hsn && i.hsn === hsn && desc && desc.toLowerCase().includes(i.name.toLowerCase().split(' ')[0]));
        setLines(r.items.length
          ? r.items.map((it) => { const m = findItem(it.description, it.hsn); return blankLine({ item_id: m?.id || null, description: it.description, hsn: it.hsn || m?.hsn || '', qty: it.qty, rate: it.rate, discount_pct: it.discount_pct || 0, gst_rate: it.gst_rate, unit: it.unit || m?.unit || 'NOS' }); })
          : [blankLine({ description: `${type === 'purchase' ? 'Purchase as per bill' : 'Sale as per invoice'} ${r.bill.no || ''}`.trim(), qty: 1, rate: r.totals.taxable || r.totals.total, gst_rate: r.rate })]);
        setStatus('');
      } catch (e) { if (!cancel) { setError(friendlyError(e)); setStatus(''); } }
    })();
    return () => { cancel = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, type, dateFmt]);

  // next automatic number (shown when not keeping the original number)
  useEffect(() => {
    if (type !== 'sale' || !b?.doc_date) return;
    rpc('preview_voucher_no', { p_kind: 'sale', p_date: b.doc_date }).then(setNextAuto).catch(() => setNextAuto(''));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, b?.doc_date]);

  const isIgst = b ? b.place_of_supply !== company.state_code : false;
  const calc = useMemo(() => {
    const ls = lines.map((l) => ({ ...l, ...calcLine(l, isIgst) }));
    const taxable = r2(ls.reduce((a, l) => a + l.taxable, 0));
    const tax = r2(ls.reduce((a, l) => a + l.tax, 0));
    const pre = r2(taxable + tax);
    const grand = r2(Math.round(pre));
    return { ls, taxable, tax, grand };
  }, [lines, isIgst]);

  const updLine = (key, patch) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const pickItem = (key, id) => {
    const it = itemById[id];
    updLine(key, it ? { item_id: it.id, hsn: lines.find((l) => l.key === key)?.hsn || it.hsn || '', unit: it.unit, gst_rate: num(it.gst_rate) } : { item_id: null });
  };
  const diff = b?.doc_total ? r2(calc.grand - num(b.doc_total)) : 0;
  const next = () => { if (idx + 1 < queue.length) setIdx(idx + 1); else { setQueue([]); setIdx(0); } };

  const save = async () => {
    if (!p || !b) return;
    if (p.mode === 'existing' && !p.party_id) { toast('Select the party', 'error'); return; }
    if (p.mode === 'new') {
      if (!p.name?.trim()) { toast('Party name is required', 'error'); return; }
      if (p.gstin && !GSTIN_RE.test(p.gstin.toUpperCase())) { toast('GSTIN format is not valid', 'error'); return; }
    }
    if (!b.place_of_supply) { toast('This bill has IGST - choose the party\'s State / Place of supply first', 'error'); return; }
    if (type === 'purchase' && !b.ref_no?.trim()) { toast('Supplier bill number is required', 'error'); return; }
    const valid = lines.filter((l) => (l.item_id || l.description.trim()) && num(l.qty) > 0);
    if (!valid.length) { toast('Add at least one line', 'error'); return; }
    setBusy(true);
    try {
      // 1) party: create when new, otherwise reuse
      let partyId = p.party_id;
      let createdParty = false;
      if (p.mode === 'new') {
        const g = (p.gstin || '').toUpperCase().trim();
        const existing = parties.find((x) => (g && (x.gstin || '').toUpperCase() === g) || x.name.toLowerCase() === p.name.trim().toLowerCase());
        if (existing) partyId = existing.id;
        else {
          const sc = g ? g.slice(0, 2) : (p.state_code || b.place_of_supply);
          const row = await q(supabase.from('parties').insert({
            party_type: partyType, name: p.name.trim(), gstin: g || null, pan: g ? g.slice(2, 12) : null, address: p.address || null,
            pincode: p.pincode || null, phone: p.phone || null, state_code: sc, state: (STATES.find((s) => s[0] === sc) || [])[1] || null,
            credit_days: Number(p.credit_days) || 0,
          }).select().single());
          partyId = row.id; createdParty = true;
        }
      }
      const party = partyById[partyId];
      if (party && party.party_type !== 'both' && party.party_type !== partyType) {
        await q(supabase.from('parties').update({ party_type: 'both' }).eq('id', partyId));
      }
      // 2) duplicate supplier bill check
      if (type === 'purchase') {
        const dup = await q(supabase.from('invoices').select('id, doc_no').eq('doc_type', 'purchase').eq('party_id', partyId).ilike('ref_no', b.ref_no.trim()).neq('status', 'cancelled'));
        if (dup.length) throw new Error(`Bill ${b.ref_no} of this supplier is already entered (${dup[0].doc_no}).`);
      }
      // 3) bill entry for this party
      reqIds.current[idx] = reqIds.current[idx] || newId();
      const keep = type === 'sale' && b.keep_no && b.doc_no?.trim();
      const res = await rpc(keep ? 'save_invoice_with_number' : 'save_invoice', { p: {
        client_request_id: reqIds.current[idx], doc_type: type, doc_date: b.doc_date, party_id: partyId, place_of_supply: b.place_of_supply,
        ...(keep ? { doc_no: b.doc_no.trim().toUpperCase() } : {}),
        ref_no: b.ref_no, ref_date: b.ref_date || null, itc_eligible: b.itc_eligible, auto_round: true, notes: b.notes || null,
        eway_bill_no: b.eway_bill_no || null, lr_no: b.lr_no || null,
        lines: valid.map((l) => ({ item_id: l.item_id, description: l.description, hsn: l.hsn, qty: num(l.qty), unit: l.unit, rate: num(l.rate), discount_pct: num(l.discount_pct), gst_rate: num(l.gst_rate) })),
      } });
      // 4) keep the original bill file with the entry
      try { await uploadFiles([file], { category: type === 'purchase' ? 'purchase_bill' : 'sales_invoice', entityType: 'invoice', entityId: res.id, partyId }); }
      catch (e) { toast('Saved, but file could not be attached: ' + friendlyError(e), 'error'); }
      await reload();
      setDone((d) => [...d, { file: file.name, id: res.id, doc_no: res.doc_no, party: p.mode === 'new' ? p.name : party?.name, createdParty, total: res.grand_total }]);
      toast(`${createdParty ? 'Party created + ' : ''}${type === 'purchase' ? 'Purchase bill' : 'Sales invoice'} ${res.doc_no} saved`);
      next();
    } catch (e) { toast(friendlyError(e), 'error'); }
    setBusy(false);
  };

  if (!canWrite) return <div className="error-box">You have view-only access.</div>;
  const n = parsed?.notes || [];
  return (
    <div>
      <PageHeader title="Upload Bill → Auto Entry" sub="Upload a tax invoice (PDF or photo). The party is created automatically if new, then the bill is entered for that party." />
      <Tabs tabs={[['purchase', 'Purchase bill (from supplier)'], ['sale', 'Sales invoice (to customer)']]} value={type} onChange={(t) => { setType(t); setQueue([]); setIdx(0); }} />

      {!file && (
        <div className="card upload-drop">
          <label className="btn primary">
            ⬆ Choose bill files (PDF / JPG / PNG — you can select many)
            <input type="file" multiple hidden accept=".pdf,image/*" onChange={(e) => { if (e.target.files.length) { setQueue([...e.target.files].sort((a, b2) => a.name.localeCompare(b2.name, undefined, { numeric: true }))); setIdx(0); setDone([]); } e.target.value = ''; }} />
          </label>
          <p className="muted">Works best with PDF bills downloaded from the supplier's software. Photos and scanned PDFs are read with OCR — check the figures carefully.</p>
        </div>
      )}

      {done.length > 0 && (
        <div className="ok-box">
          {done.map((d) => <div key={d.id}>✔ {d.file} → <Link to={`/docs/${type}/${d.id}`}>{d.doc_no}</Link> • {d.party}{d.createdParty ? ' (new party created)' : ''} • ₹ {inr(d.total)}</div>)}
        </div>
      )}

      {file && (
        <div className="bill-review">
          <div className="card bill-preview">
            <div className="card-head"><h3>Bill {idx + 1} of {queue.length}: {file.name}</h3>
              <button className="btn small" onClick={next}>Skip</button></div>
            {/pdf/i.test(file.type) || /\.pdf$/i.test(file.name)
              ? <iframe title="bill" src={previewUrl} />
              : <img src={previewUrl} alt="bill" />}
          </div>

          <div>
            {status && <div className="card"><span className="spinner" /> {status}</div>}
            <ErrorBox error={error} />
            {parsed && p && b && (
              <>
                {n.length > 0 && <div className="alert" style={{ marginBottom: 12 }}>{n.map((x) => <div key={x}>⚠ {x}</div>)}</div>}

                <div className="card">
                  <div className="card-head"><h3>Step 1 — Party</h3>
                    {p.mode === 'existing'
                      ? <Badge status="paid">Existing party</Badge>
                      : <Badge status="partial">New party will be created</Badge>}
                  </div>
                  {p.mode === 'existing' ? (
                    <div className="form-grid">
                      <Field label={type === 'purchase' ? 'Supplier' : 'Customer'} span={2}><PartySelect value={p.party_id} onChange={(v) => setP({ ...p, party_id: v })} /></Field>
                      <Field label=" "><button className="btn" onClick={() => setP({ mode: 'new', name: parsed.party.name, gstin: parsed.party.gstin, address: parsed.party.address, pincode: parsed.party.pincode, state_code: parsed.party.state_code || company.state_code, phone: '', credit_days: 0 })}>Create as new party instead</button></Field>
                      <div className="span-3 muted">Matched by {parsed.party.gstin && (partyById[p.party_id]?.gstin || '').toUpperCase() === parsed.party.gstin ? 'GSTIN ' + parsed.party.gstin : 'name'}. The bill will be added to this party's ledger.</div>
                    </div>
                  ) : (
                    <div className="form-grid">
                      <Field label="Party name" required span={2}><input value={p.name || ''} onChange={(e) => setP({ ...p, name: e.target.value })} /></Field>
                      <Field label="GSTIN"><input value={p.gstin || ''} maxLength={15} style={{ textTransform: 'uppercase' }} onChange={(e) => setP({ ...p, gstin: e.target.value.toUpperCase(), state_code: e.target.value.length >= 2 && /^\d{2}/.test(e.target.value) ? e.target.value.slice(0, 2) : p.state_code })} /></Field>
                      <Field label="Address" span={2}><input value={p.address || ''} onChange={(e) => setP({ ...p, address: e.target.value })} /></Field>
                      <Field label="Pincode"><input value={p.pincode || ''} onChange={(e) => setP({ ...p, pincode: e.target.value })} /></Field>
                      <Field label="State"><select value={p.state_code} onChange={(e) => { setP({ ...p, state_code: e.target.value }); setB({ ...b, place_of_supply: e.target.value }); }}><option value="">-- choose state --</option>{STATES.map(([c, nme]) => <option key={c} value={c}>{c} - {nme}</option>)}</select></Field>
                      <Field label="Phone"><input value={p.phone || ''} onChange={(e) => setP({ ...p, phone: e.target.value })} /></Field>
                      <Field label=" "><button className="btn" onClick={() => setP({ mode: 'existing', party_id: null })}>Choose existing party instead</button></Field>
                    </div>
                  )}
                </div>

                <div className="card">
                  <div className="card-head"><h3>Step 2 — Bill entry</h3></div>
                  <div className="form-grid">
                    {type === 'sale' ? (<>
                      <Field label="Invoice number in software" span={2} hint={b.keep_no ? 'Old invoice keeps its own number — auto numbering skips it' : `New number will be ${nextAuto || 'given automatically'}`}>
                        <div className="input-group">
                          <select value={b.keep_no ? 'keep' : 'auto'} onChange={(e) => setB({ ...b, keep_no: e.target.value === 'keep' })} style={{ maxWidth: 210 }}>
                            <option value="keep">Keep original number</option><option value="auto">New automatic number</option>
                          </select>
                          {b.keep_no && <input value={b.doc_no} onChange={(e) => setB({ ...b, doc_no: e.target.value.toUpperCase() })} placeholder="AAT/INV/2026/011" />}
                        </div>
                      </Field>
                      <Field label="Invoice date"><input type="date" value={b.doc_date} onChange={(e) => setB({ ...b, doc_date: e.target.value })} /></Field>
                      <Field label="Order No"><input value={b.ref_no || ''} onChange={(e) => setB({ ...b, ref_no: e.target.value })} /></Field>
                      <Field label="Order Date"><input type="date" value={b.ref_date || ''} onChange={(e) => setB({ ...b, ref_date: e.target.value })} /></Field>
                      <Field label="E-way bill no."><input value={b.eway_bill_no || ''} onChange={(e) => setB({ ...b, eway_bill_no: e.target.value })} /></Field>
                    </>) : (<>
                      <Field label="Supplier bill no." required><input value={b.ref_no || ''} onChange={(e) => setB({ ...b, ref_no: e.target.value })} /></Field>
                      <Field label="Bill date"><input type="date" value={b.ref_date || ''} onChange={(e) => setB({ ...b, ref_date: e.target.value, doc_date: e.target.value || b.doc_date })} /></Field>
                      <Field label="Entry date (books)"><input type="date" value={b.doc_date} onChange={(e) => setB({ ...b, doc_date: e.target.value })} /></Field>
                    </>)}
                    <Field label="Date format in this bill" hint={b.date_detected ? `Detected: ${b.date_detected === 'mdy' ? 'MM/DD/YYYY' : 'DD/MM/YYYY'}` : 'Not clear from the bill — check the date'}>
                      <select value={dateFmt} onChange={(e) => { setDateFmt(e.target.value); try { localStorage.setItem('aat_bill_date_format', e.target.value); } catch { /* ignore */ } }}>
                        <option value="auto">Auto detect</option><option value="dmy">DD/MM/YYYY (Indian)</option><option value="mdy">MM/DD/YYYY (old software)</option>
                      </select>
                    </Field>
                    <Field label="Place of supply" hint={isIgst ? 'IGST' : 'CGST + SGST'}><select value={b.place_of_supply} onChange={(e) => setB({ ...b, place_of_supply: e.target.value })}><option value="">-- choose state --</option>{STATES.map(([c, nme]) => <option key={c} value={c}>{c} - {nme}</option>)}</select></Field>
                    {type === 'purchase' && <Field label="Input tax credit"><label className="check"><input type="checkbox" checked={b.itc_eligible} onChange={(e) => setB({ ...b, itc_eligible: e.target.checked })} /> ITC eligible</label></Field>}
                  </div>
                  <div className="dt-wrap">
                    <table className="table lines">
                      <thead><tr><th>Link item (for stock)</th><th>Description</th><th>HSN</th><th className="r">Qty</th><th>Unit</th><th className="r">Rate</th><th>GST</th><th className="r">Taxable</th><th className="r">Total</th><th /></tr></thead>
                      <tbody>{calc.ls.map((l) => (
                        <tr key={l.key}>
                          <td style={{ minWidth: 170 }}><ItemSelect value={l.item_id} onChange={(v) => pickItem(l.key, v)} /></td>
                          <td><input value={l.description} onChange={(e) => updLine(l.key, { description: e.target.value })} /></td>
                          <td><input className="w80" value={l.hsn} onChange={(e) => updLine(l.key, { hsn: e.target.value })} /></td>
                          <td><input className="w70 r" type="number" step="0.001" value={l.qty} onChange={(e) => updLine(l.key, { qty: e.target.value })} /></td>
                          <td><select value={l.unit} onChange={(e) => updLine(l.key, { unit: e.target.value })}>{[...new Set([l.unit, ...UNITS])].map((u) => <option key={u}>{u}</option>)}</select></td>
                          <td><input className="w100 r" type="number" step="0.01" value={l.rate} onChange={(e) => updLine(l.key, { rate: e.target.value })} /></td>
                          <td><select value={l.gst_rate} onChange={(e) => updLine(l.key, { gst_rate: Number(e.target.value) })}>{GST_RATES.map((g) => <option key={g} value={g}>{g}%</option>)}</select></td>
                          <td className="r">{inr(l.taxable)}</td><td className="r">{inr(l.total)}</td>
                          <td><button className="icon-btn" onClick={() => setLines(lines.length > 1 ? lines.filter((x) => x.key !== l.key) : lines)}>🗑</button></td>
                        </tr>))}
                      </tbody>
                    </table>
                  </div>
                  <button className="btn small" onClick={() => setLines([...lines, blankLine()])}>+ Add line</button>
                  <div className="bill-check">
                    <div>Taxable ₹ {inr(calc.taxable)} • GST ₹ {inr(calc.tax)} • <b>Entry total ₹ {inr(calc.grand)}</b></div>
                    <div>Total on uploaded bill: <input className="w120 r" type="number" step="0.01" value={b.doc_total || ''} onChange={(e) => setB({ ...b, doc_total: e.target.value })} />
                      {b.doc_total ? (Math.abs(diff) <= 1 ? <span className="pos"> ✔ matches</span> : <span className="neg"> ✖ difference ₹ {inr(diff)} — check lines / GST rate</span>) : null}</div>
                  </div>
                </div>

                <div className="form-foot">
                  <button className="btn" onClick={() => setShowRaw(!showRaw)}>{showRaw ? 'Hide' : 'Show'} text read from bill</button>
                  <button className="btn" onClick={next}>Skip this bill</button>
                  <button className="btn primary" disabled={busy} onClick={save}>
                    {busy ? 'Saving…' : `✔ ${p.mode === 'new' ? 'Create party & ' : ''}Save ${type === 'purchase' ? 'purchase bill' : 'sales invoice'}`}
                  </button>
                </div>
                {showRaw && raw && <pre className="raw-text">{`[read by ${raw.method === 'ocr' ? 'OCR' : 'PDF text'}]\n` + raw.text.join('\n')}</pre>}
              </>
            )}
          </div>
        </div>
      )}
      {!file && done.length > 0 && <div className="form-foot"><button className="btn" onClick={() => nav(`/docs/${type}`)}>Open {type === 'purchase' ? 'Purchase Bills' : 'Sales Invoices'}</button></div>}
    </div>
  );
}
