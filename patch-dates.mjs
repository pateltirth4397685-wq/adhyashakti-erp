import fs from 'fs';
const P = [
['src/lib/billParser.js', [[
`  return mdy > dmy ? 'mdy' : dmy > mdy ? 'dmy' : null;
}`,
`  if (mdy > dmy) return 'mdy';
  if (dmy > mdy) return 'dmy';
  // Old Adhyashakti app invoices always print dates as M/D/YYYY (e.g. 4/12/2026 = 12 April)
  if (/Des\\.?\\s*Date\\s+Through/i.test(text) && /Packaging\\s*&\\s*Forwarding/i.test(text)) return 'mdy';
  return null;
}`]]],
['src/pages/BillUpload.jsx', [[
`        setP(match ? { mode: 'existing', party_id: match.id } : {
          mode: 'new', name: r.party.name, gstin: g, address: r.party.address, pincode: r.party.pincode,
          state_code: r.party.state_code || company.state_code, phone: '', credit_days: 0,
        });
        const pos = match?.state_code || r.party.state_code || company.state_code;`,
`        // IGST on the bill = customer is in another state; never default such a bill to our own state
        const igstBill = num(r.totals.igst) > 0 && !num(r.totals.cgst);
        const fallbackState = igstBill ? '' : company.state_code;
        setP(match ? { mode: 'existing', party_id: match.id } : {
          mode: 'new', name: r.party.name, gstin: g, address: r.party.address, pincode: r.party.pincode,
          state_code: r.party.state_code || fallbackState, phone: '', credit_days: 0,
        });
        const pos = match?.state_code || r.party.state_code || fallbackState;`],
[`    if (type === 'purchase' && !b.ref_no?.trim()) {`,
`    if (!b.place_of_supply) { toast('This bill has IGST - choose the party\\'s State / Place of supply first', 'error'); return; }
    if (type === 'purchase' && !b.ref_no?.trim()) {`],
[`<select value={p.state_code} onChange={(e) => { setP({ ...p, state_code: e.target.value }); setB({ ...b, place_of_supply: e.target.value }); }}>{STATES`,
`<select value={p.state_code} onChange={(e) => { setP({ ...p, state_code: e.target.value }); setB({ ...b, place_of_supply: e.target.value }); }}><option value="">-- choose state --</option>{STATES`],
[`<select value={b.place_of_supply} onChange={(e) => setB({ ...b, place_of_supply: e.target.value })}>{STATES`,
`<select value={b.place_of_supply} onChange={(e) => setB({ ...b, place_of_supply: e.target.value })}><option value="">-- choose state --</option>{STATES`],
[`const sc = g ? g.slice(0, 2) : p.state_code;`, `const sc = g ? g.slice(0, 2) : (p.state_code || b.place_of_supply);`]]],
['src/pages/DocList.jsx', [[
`  const [view, setView] = useState('list');`,
`  const [view, setView] = useState('list');
  const [sortBy, setSortBy] = useState(() => { try { return localStorage.getItem('aat_doc_sort') || 'no_asc'; } catch { return 'no_asc'; } });
  const changeSort = (v) => { setSortBy(v); try { localStorage.setItem('aat_doc_sort', v); } catch { /* ignore */ } };`],
[`  const rows = (data || []).filter((r) => {
    if (status === 'all') return true;
    if (status === 'pending') return ['open', 'partial'].includes(r.status);
    if (status === 'overdue') return ['open', 'partial'].includes(r.status) && r.due_date && r.due_date < today;
    return r.status === status;
  });`,
`  const noCmp = (a, b) => String(a.doc_no || '').localeCompare(String(b.doc_no || ''), 'en', { numeric: true, sensitivity: 'base' });
  const dateCmp = (a, b) => (a.doc_date < b.doc_date ? -1 : a.doc_date > b.doc_date ? 1 : noCmp(a, b));
  const sorters = { no_asc: noCmp, no_desc: (a, b) => noCmp(b, a), date_asc: dateCmp, date_desc: (a, b) => dateCmp(b, a) };
  const rows = (data || []).filter((r) => {
    if (status === 'all') return true;
    if (status === 'pending') return ['open', 'partial'].includes(r.status);
    if (status === 'overdue') return ['open', 'partial'].includes(r.status) && r.due_date && r.due_date < today;
    return r.status === status;
  }).sort(sorters[sortBy] || noCmp);`],
[`        {isAdmin && cancelledCount > 0 &&`,
`        <select value={sortBy} onChange={(e) => changeSort(e.target.value)} title="Sort bills">
          <option value="no_asc">Number: 001 to 999</option>
          <option value="no_desc">Number: 999 to 001</option>
          <option value="date_asc">Date: old to new</option>
          <option value="date_desc">Date: new to old</option>
        </select>
        {isAdmin && cancelledCount > 0 &&`],
[`return Object.values(m).sort((a, b) => (a.month < b.month ? 1 : -1));`,
`return Object.values(m).sort((a, b) => (a.month < b.month ? -1 : 1));`]]],
];
let bad = 0;
for (const [file, reps] of P) {
  let s = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  for (const [o, n] of reps) {
    if (s.includes(n)) { console.log('already done:', file); continue; }
    if (!s.includes(o)) { console.log('NOT FOUND in', file, '->', o.split('\n')[0].trim().slice(0, 60)); bad++; continue; }
    s = s.replace(o, n);
  }
  fs.writeFileSync(file, s);
  console.log('updated', file);
}
console.log(bad ? 'FINISHED WITH ' + bad + ' PROBLEM(S)' : 'ALL CHANGES APPLIED');
