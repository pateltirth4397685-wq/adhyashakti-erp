// GSTR-1 and GSTR-3B preparation from posted (non-cancelled) documents.
// Pure functions: buildGstr1(data, company) / buildGstr3b(data, company, openingItc)
const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export const B2CL_LIMIT = 100000; // inter-state B2C invoice value above which B2CL applies
const r2 = (v) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;
const n = (v) => Number(v) || 0;

export const STATE_NAMES = {
  '01': 'Jammu & Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana', '07': 'Delhi',
  '08': 'Rajasthan', '09': 'Uttar Pradesh', 10: 'Bihar', 11: 'Sikkim', 12: 'Arunachal Pradesh', 13: 'Nagaland', 14: 'Manipur', 15: 'Mizoram',
  16: 'Tripura', 17: 'Meghalaya', 18: 'Assam', 19: 'West Bengal', 20: 'Jharkhand', 21: 'Odisha', 22: 'Chhattisgarh', 23: 'Madhya Pradesh',
  24: 'Gujarat', 26: 'Dadra & Nagar Haveli & Daman & Diu', 27: 'Maharashtra', 29: 'Karnataka', 30: 'Goa', 31: 'Lakshadweep', 32: 'Kerala',
  33: 'Tamil Nadu', 34: 'Puducherry', 35: 'Andaman & Nicobar Islands', 36: 'Telangana', 37: 'Andhra Pradesh', 38: 'Ladakh', 97: 'Other Territory',
};
export const pos = (code) => `${code}-${STATE_NAMES[code] || STATE_NAMES[Number(code)] || ''}`;
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const gstDate = (d) => (d ? `${String(d).slice(8, 10)}-${MON[Number(String(d).slice(5, 7)) - 1]}-${String(d).slice(0, 4)}` : '');
const UQC = { NOS: 'NOS-NUMBERS', NO: 'NOS-NUMBERS', PCS: 'PCS-PIECES', PC: 'PCS-PIECES', SET: 'SET-SETS', SETS: 'SET-SETS', KG: 'KGS-KILOGRAMS', KGS: 'KGS-KILOGRAMS',
  LTR: 'LTR-LITRES', LITRE: 'LTR-LITRES', MTR: 'MTR-METERS', BOX: 'BOX-BOX', PAIR: 'PRS-PAIRS', EACH: 'NOS-NUMBERS', UNIT: 'UNT-UNITS' };
export const uqc = (u) => UQC[String(u || '').toUpperCase()] || 'OTH-OTHERS';

const isReg = (gstin, ourGstin) => Boolean(gstin) && GSTIN_RE.test(String(gstin).toUpperCase()) && String(gstin).toUpperCase() !== String(ourGstin || '').toUpperCase();

function byRate(lines) {
  const m = {};
  for (const l of lines || []) {
    const k = n(l.gst_rate);
    m[k] = m[k] || { rate: k, taxable: 0, igst: 0, cgst: 0, sgst: 0 };
    m[k].taxable += n(l.taxable_value); m[k].igst += n(l.igst); m[k].cgst += n(l.cgst); m[k].sgst += n(l.sgst);
  }
  return Object.values(m).map((x) => ({ ...x, taxable: r2(x.taxable), igst: r2(x.igst), cgst: r2(x.cgst), sgst: r2(x.sgst) }));
}

// ------------------------------------------------------------------ GSTR-1
export function buildGstr1({ invoices = [], cancelled = [] }, company) {
  const our = company?.gstin || '';
  const home = company?.state_code || '24';
  const sales = invoices.filter((i) => i.doc_type === 'sale' && i.status !== 'cancelled');
  const notes = invoices.filter((i) => i.doc_type === 'sale_return' && i.status !== 'cancelled');
  const b2b = [], b2cl = [], cdnr = [], cdnur = [], checks = [];
  const b2cs = {}, nil = { interReg: 0, intraReg: 0, interUnreg: 0, intraUnreg: 0 };
  const hsn = { b2b: {}, b2c: {} };

  const addHsn = (bucket, inv, sign) => {
    for (const l of inv.invoice_lines || []) {
      const code = String(l.hsn || '').trim();
      const key = `${code}|${n(l.gst_rate)}`;
      const h = (hsn[bucket][key] = hsn[bucket][key] || { hsn: code, description: l.description, uqc: uqc(l.unit), qty: 0, value: 0, rate: n(l.gst_rate), taxable: 0, igst: 0, cgst: 0, sgst: 0 });
      h.qty += sign * n(l.qty); h.value += sign * n(l.total); h.taxable += sign * n(l.taxable_value);
      h.igst += sign * n(l.igst); h.cgst += sign * n(l.cgst); h.sgst += sign * n(l.sgst);
      if (!code) checks.push(`${inv.doc_no}: item “${l.description}” has no HSN code`);
      else if (!/^\d{4}(\d{2}){0,2}$/.test(code)) checks.push(`${inv.doc_no}: HSN “${code}” should be 4, 6 or 8 digits`);
    }
  };

  for (const inv of sales) {
    const g = (inv.parties?.gstin || '').toUpperCase();
    const reg = isReg(g, our);
    const p = inv.place_of_supply || inv.parties?.state_code || home;
    const inter = p !== home;
    if (n(inv.other_charges)) checks.push(`${inv.doc_no}: other charges ₹${inv.other_charges} have no GST — add them as a taxable line if GST applies`);
    if (g && !reg && g !== our.toUpperCase()) checks.push(`${inv.doc_no}: party GSTIN “${g}” is not valid — treated as unregistered`);
    for (const r of byRate(inv.invoice_lines)) {
      if (r.rate === 0) { nil[(inter ? 'inter' : 'intra') + (reg ? 'Reg' : 'Unreg')] += r.taxable; continue; }
      if (reg) {
        b2b.push({ gstin: g, name: inv.parties?.name || '', inv_no: inv.doc_no, date: inv.doc_date, value: r2(inv.grand_total), pos: pos(p), rc: 'N', type: 'Regular B2B', ...r });
      } else if (inter && n(inv.grand_total) > B2CL_LIMIT) {
        b2cl.push({ inv_no: inv.doc_no, date: inv.doc_date, value: r2(inv.grand_total), pos: pos(p), ...r });
      } else {
        const k = `${p}|${r.rate}`;
        const x = (b2cs[k] = b2cs[k] || { type: 'OE', pos: pos(p), supply: inter ? 'Inter State' : 'Intra State', rate: r.rate, taxable: 0, igst: 0, cgst: 0, sgst: 0 });
        x.taxable += r.taxable; x.igst += r.igst; x.cgst += r.cgst; x.sgst += r.sgst;
      }
    }
    addHsn(reg ? 'b2b' : 'b2c', inv, 1);
  }

  for (const cn of notes) {
    const g = (cn.parties?.gstin || '').toUpperCase();
    const reg = isReg(g, our);
    const p = cn.place_of_supply || cn.parties?.state_code || home;
    const inter = p !== home;
    for (const r of byRate(cn.invoice_lines)) {
      if (r.rate === 0) { nil[(inter ? 'inter' : 'intra') + (reg ? 'Reg' : 'Unreg')] -= r.taxable; continue; }
      if (reg) {
        cdnr.push({ gstin: g, name: cn.parties?.name || '', note_no: cn.doc_no, date: cn.doc_date, type: 'C', pos: pos(p), rc: 'N', supply: 'Regular B2B', value: r2(cn.grand_total), ...r });
      } else if (inter && n(cn.grand_total) > B2CL_LIMIT) {
        cdnur.push({ ur_type: 'B2CL', note_no: cn.doc_no, date: cn.doc_date, type: 'C', pos: pos(p), value: r2(cn.grand_total), ...r });
      } else {
        const k = `${p}|${r.rate}`;
        const x = (b2cs[k] = b2cs[k] || { type: 'OE', pos: pos(p), supply: inter ? 'Inter State' : 'Intra State', rate: r.rate, taxable: 0, igst: 0, cgst: 0, sgst: 0 });
        x.taxable -= r.taxable; x.igst -= r.igst; x.cgst -= r.cgst; x.sgst -= r.sgst;
      }
    }
    addHsn(reg ? 'b2b' : 'b2c', cn, -1);
  }

  // documents issued (table 13): group by number series
  const series = (no) => String(no).replace(/\d+$/, '');
  const docs = [];
  for (const [nature, type] of [['Invoices for outward supply', 'sale'], ['Credit Note', 'sale_return']]) {
    const all = [...invoices, ...cancelled].filter((i) => i.doc_type === type);
    const groups = {};
    for (const d of all) (groups[series(d.doc_no)] = groups[series(d.doc_no)] || []).push(d);
    for (const list of Object.values(groups)) {
      list.sort((a, b) => String(a.doc_no).localeCompare(String(b.doc_no), undefined, { numeric: true }));
      const cancel = list.filter((d) => d.status === 'cancelled').length;
      docs.push({ nature, from: list[0].doc_no, to: list[list.length - 1].doc_no, total: list.length, cancelled: cancel, net: list.length - cancel });
    }
  }

  const fin = (o) => Object.values(o).map((x) => ({ ...x, qty: r2(x.qty ?? 0), value: r2(x.value ?? 0), taxable: r2(x.taxable), igst: r2(x.igst), cgst: r2(x.cgst), sgst: r2(x.sgst) }))
    .sort((a, b) => String(a.hsn ?? a.pos).localeCompare(String(b.hsn ?? b.pos)) || a.rate - b.rate);
  const res = {
    b2b, b2cl, b2cs: fin(b2cs).filter((x) => x.taxable !== 0), cdnr, cdnur,
    hsnB2b: fin(hsn.b2b), hsnB2c: fin(hsn.b2c), docs,
    nil: [
      { desc: 'Inter-State supplies to registered persons', nil: r2(nil.interReg) },
      { desc: 'Intra-State supplies to registered persons', nil: r2(nil.intraReg) },
      { desc: 'Inter-State supplies to unregistered persons', nil: r2(nil.interUnreg) },
      { desc: 'Intra-State supplies to unregistered persons', nil: r2(nil.intraUnreg) },
    ],
    checks: [...new Set(checks)],
  };
  const tot = (rows) => rows.reduce((a, r) => ({ taxable: r2(a.taxable + n(r.taxable)), igst: r2(a.igst + n(r.igst)), cgst: r2(a.cgst + n(r.cgst)), sgst: r2(a.sgst + n(r.sgst)) }), { taxable: 0, igst: 0, cgst: 0, sgst: 0 });
  const cnt = (rows, k) => new Set(rows.map((r) => r[k])).size;
  res.summary = [
    { table: '4A - B2B Invoices', docs: cnt(b2b, 'inv_no'), ...tot(b2b) },
    { table: '5 - B2C Large Invoices', docs: cnt(b2cl, 'inv_no'), ...tot(b2cl) },
    { table: '7 - B2C Others (net of CN)', docs: '', ...tot(res.b2cs) },
    { table: '9B - Credit Notes (Registered)', docs: cnt(cdnr, 'note_no'), ...tot(cdnr) },
    { table: '9B - Credit Notes (Unregistered)', docs: cnt(cdnur, 'note_no'), ...tot(cdnur) },
    { table: '8 - Nil rated supplies', docs: '', taxable: r2(res.nil.reduce((a, x) => a + x.nil, 0)), igst: 0, cgst: 0, sgst: 0 },
  ];
  const liab = tot([...b2b, ...b2cl, ...res.b2cs]);
  const cr = tot([...cdnr, ...cdnur]);
  res.netLiability = { taxable: r2(liab.taxable - cr.taxable), igst: r2(liab.igst - cr.igst), cgst: r2(liab.cgst - cr.cgst), sgst: r2(liab.sgst - cr.sgst) };
  return res;
}

// ------------------------------------------------------------------ GSTR-3B
export function buildGstr3b({ invoices = [], expenses = [] }, company, opening = { igst: 0, cgst: 0, sgst: 0 }) {
  const our = company?.gstin || '';
  const home = company?.state_code || '24';
  const live = invoices.filter((i) => i.status !== 'cancelled');
  const z = () => ({ taxable: 0, igst: 0, cgst: 0, sgst: 0 });
  const add = (a, r, s = 1) => { a.taxable += s * n(r.taxable); a.igst += s * n(r.igst); a.cgst += s * n(r.cgst); a.sgst += s * n(r.sgst); };
  const out31a = z(), out31c = z(), itc4a = z(), inelig = z();
  const sec32 = {};
  const inward5 = { inter: 0, intra: 0 };

  for (const inv of live) {
    const sign = inv.doc_type.endsWith('return') ? -1 : 1;
    const p = inv.place_of_supply || inv.parties?.state_code || home;
    const inter = p !== home;
    const reg = isReg(inv.parties?.gstin, our);
    for (const r of byRate(inv.invoice_lines)) {
      if (inv.doc_type === 'sale' || inv.doc_type === 'sale_return') {
        if (r.rate === 0) add(out31c, r, sign);
        else {
          add(out31a, r, sign);
          if (inter && !reg) { const k = pos(p); sec32[k] = sec32[k] || { pos: k, taxable: 0, igst: 0 }; sec32[k].taxable += sign * r.taxable; sec32[k].igst += sign * r.igst; }
        }
      } else {
        const supplierState = (inv.parties?.gstin || '').slice(0, 2) || inv.parties?.state_code || home;
        if (r.rate === 0) inward5[supplierState !== home ? 'inter' : 'intra'] += sign * r.taxable;
        else if (inv.itc_eligible) add(itc4a, r, sign);
        else add(inelig, r, sign);
      }
    }
  }
  for (const e of expenses) {
    if (e.status === 'cancelled') continue;
    if (e.itc_eligible) add(itc4a, { taxable: e.amount, igst: e.igst, cgst: e.cgst, sgst: e.sgst });
  }
  const R = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? r2(v) : v]));

  // 6.1 set-off (Sec 49 / Rule 88A order): IGST credit -> IGST, then CGST, then SGST;
  // CGST credit -> CGST, then IGST;  SGST credit -> SGST, then IGST.  CGST<->SGST cross use not allowed.
  const liab = { igst: Math.max(r2(out31a.igst), 0), cgst: Math.max(r2(out31a.cgst), 0), sgst: Math.max(r2(out31a.sgst), 0) };
  const cr = { igst: r2(n(itc4a.igst) + n(opening.igst)), cgst: r2(n(itc4a.cgst) + n(opening.cgst)), sgst: r2(n(itc4a.sgst) + n(opening.sgst)) };
  const left = { ...liab };
  const avail = { igst: Math.max(cr.igst, 0), cgst: Math.max(cr.cgst, 0), sgst: Math.max(cr.sgst, 0) };
  const used = { igst: { igst: 0, cgst: 0, sgst: 0 }, cgst: { igst: 0, cgst: 0, sgst: 0 }, sgst: { igst: 0, cgst: 0, sgst: 0 } }; // used[credit][liability]
  const use = (c, l) => { const x = Math.min(avail[c], left[l]); if (x > 0) { avail[c] = r2(avail[c] - x); left[l] = r2(left[l] - x); used[c][l] = r2(used[c][l] + x); } };
  use('igst', 'igst'); use('igst', 'cgst'); use('igst', 'sgst');
  use('cgst', 'cgst'); use('cgst', 'igst');
  use('sgst', 'sgst'); use('sgst', 'igst');
  const payment = ['igst', 'cgst', 'sgst'].map((h) => ({
    head: h.toUpperCase(), payable: liab[h], byIgst: used.igst[h], byCgst: used.cgst[h], bySgst: used.sgst[h], cash: left[h],
  }));

  return {
    t31: [
      { desc: '(a) Outward taxable supplies (other than zero rated, nil rated and exempted)', ...R(out31a) },
      { desc: '(b) Outward taxable supplies (zero rated)', ...z() },
      { desc: '(c) Other outward supplies (nil rated, exempted)', ...R(out31c), igst: 0, cgst: 0, sgst: 0 },
      { desc: '(d) Inward supplies (liable to reverse charge)', ...z() },
      { desc: '(e) Non-GST outward supplies', ...z() },
    ],
    t32: Object.values(sec32).map(R).filter((x) => x.taxable !== 0),
    t4: [
      { desc: '(A) ITC Available — (5) All other ITC (purchases, less debit notes, plus expenses)', ...R(itc4a) },
      { desc: '(B) ITC Reversed', igst: 0, cgst: 0, sgst: 0 },
      { desc: '(C) Net ITC Available (A) − (B)', ...R(itc4a) },
      { desc: '(D) Ineligible ITC (purchases marked “ITC not eligible”) — for information', ...R(inelig) },
    ],
    t5: [{ desc: 'From a supplier under composition scheme, Exempt and Nil rated supply', inter: r2(inward5.inter), intra: r2(inward5.intra) }],
    payment,
    carryForward: { igst: avail.igst, cgst: avail.cgst, sgst: avail.sgst },
    cashTotal: r2(left.igst + left.cgst + left.sgst),
    liability: liab, credit: cr,
  };
}
