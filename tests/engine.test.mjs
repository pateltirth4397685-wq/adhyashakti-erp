import { PGlite } from '@electric-sql/pglite';
import fs from 'fs';
const dir = new URL('../supabase/', import.meta.url).pathname;
const db = new PGlite();
const ok = (c, m) => { if (!c) { console.error('FAIL:', m); process.exitCode = 1; } else console.log('ok -', m); };
const q = async (s, p) => (await db.query(s, p)).rows;
const one = async (s, p) => (await q(s, p))[0];
const rpc = async (fn, p) => (await one(`select ${fn}($1::jsonb) as r`, [JSON.stringify(p)])).r;
const expectErr = async (f, m, pat) => { try { await f(); ok(false, m + ' (no error)'); } catch (e) { ok(!pat || pat.test(e.message), m + ' -> ' + e.message.slice(0, 90)); } };
const n = (x) => Number(x);

await db.exec(`
create schema auth;
create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb, last_sign_in_at timestamptz, email_confirmed_at timestamptz);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create role anon; create role authenticated;
`);
for (const f of ['01_schema.sql', '02_engine.sql', '03_reports.sql', '04_security.sql', '06_seed.sql', '07_upgrade.sql', '09_delete_cancelled.sql', '10_numbering.sql']) {
  await db.exec(fs.readFileSync(dir + f, 'utf8'));
  console.log('loaded', f);
}
// re-run for idempotency of setup scripts
for (const f of ['01_schema.sql', '02_engine.sql', '03_reports.sql', '04_security.sql', '06_seed.sql', '07_upgrade.sql', '09_delete_cancelled.sql', '10_numbering.sql']) await db.exec(fs.readFileSync(dir + f, 'utf8'));
ok(true, 'setup scripts are re-runnable');

const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222';
await q(`insert into auth.users values ($1,'owner@aat.in','{}'), ($2,'staff@aat.in','{}')`, [U1, U2]);
const profs = await q(`select email, role, active from profiles order by email`);
ok(profs.find(p => p.email === 'owner@aat.in').role === 'admin' && profs.find(p => p.email === 'staff@aat.in').active === false, 'first user admin, second pending');

// viewer cannot write
await db.exec(`set request.jwt.claim.sub = '${U2}'`);
await expectErr(() => rpc('save_expense', { exp_date: '2026-05-01', amount: 10 }), 'inactive user blocked', /Permission/);
await db.exec(`set request.jwt.claim.sub = '${U1}'`);

// masters
const cash = (await one(`select id from accounts where code='1000'`)).id;
await q(`update accounts set opening_balance=5000, opening_dc='Dr' where id=$1`, [cash]);
const bank = (await one(`insert into accounts (name,type,subtype,bank_name,account_no,opening_balance,opening_dc) values ('HDFC Bank CA','asset','bank','HDFC','50200012345678',100000,'Dr') returning id`)).id;
const abc = (await one(`insert into parties (party_type,name,gstin,opening_balance,opening_dc,credit_days) values ('customer','ABC Industries','24AAACA1234A1Z5',10000,'Dr',30) returning id, state_code`));
const mh = (await one(`insert into parties (party_type,name,gstin) values ('customer','Pune Engg Works','27AAACP1234A1Z5') returning id, state_code`));
const xyz = (await one(`insert into parties (party_type,name,gstin,opening_balance,opening_dc) values ('supplier','XYZ Compressors','24AAACX1234A1Z5',20000,'Cr') returning id`));
ok(mh.state_code === '27', 'state code derived from GSTIN');
const comp = (await one(`insert into items (name,hsn,gst_rate,purchase_rate,sale_rate,opening_stock,min_stock) values ('Screw Compressor 10HP','84148011',18,50000,65000,2,1) returning id`)).id;
const filt = (await one(`insert into items (name,hsn,gst_rate,purchase_rate,sale_rate,opening_stock,min_stock) values ('Air Filter','84213990',18,500,800,10,5) returning id`)).id;
const svc = (await one(`insert into items (name,item_type,hsn,gst_rate,sale_rate) values ('Service Charges','service','998719',18,1500) returning id`)).id;

const tb = async () => one(`select sum(debit) d, sum(credit) c from journal_lines`);
let t = await tb(); ok(n(t.d) === n(t.c), `opening entries balance (${t.d})`);
const obe = await one(`select closing from account_balances('2026-04-01','2027-03-31') where code='3100'`);
ok(n(obe.closing) === -(5000 + 100000 + 10000 - 20000 + 2 * 50000 + 10 * 500), 'opening balance equity = ' + obe.closing);

// purchase (idempotent)
const req = crypto.randomUUID();
const pb = { client_request_id: req, doc_type: 'purchase', doc_date: '2026-05-05', party_id: xyz.id, ref_no: 'B-101',
  lines: [{ item_id: comp, qty: 3, rate: 50000, gst_rate: 18 }] };
const p1 = await rpc('save_invoice', pb); const p2 = await rpc('save_invoice', pb);
ok(p1.id === p2.id && p2.duplicate, 'purchase retry does not double post');
ok((await one(`select count(*) c from journal_entries where source_type='purchase'`)).c == 1, 'single purchase journal');
await expectErr(() => rpc('save_invoice', { ...pb, client_request_id: crypto.randomUUID() }), 'same supplier bill blocked', /duplicate|unique/i);
const pinv = await one(`select * from invoices where id=$1`, [p1.id]);
ok(n(pinv.grand_total) === 177000 && n(pinv.cgst_total) === 13500, 'purchase GST totals ' + pinv.grand_total);

// sale intra-state with discount
const s1 = await rpc('save_invoice', { client_request_id: crypto.randomUUID(), doc_type: 'sale', doc_date: '2026-05-10', party_id: abc.id,
  lines: [{ item_id: comp, qty: 1, rate: 65000, gst_rate: 18 }, { item_id: filt, qty: 4, rate: 800, discount_pct: 10, gst_rate: 18 }, { item_id: svc, qty: 1, rate: 1499.5, gst_rate: 18 }] });
const sinv = await one(`select * from invoices where id=$1`, [s1.id]);
// taxable: 65000 + 2880 + 1499.5 = 69379.5 ; tax 18% = 12488.31 ; total 81867.81 -> round 81868, ro .19
ok(n(sinv.taxable_total) === 69379.5 && n(sinv.grand_total) === 81868 && n(sinv.round_off) === 0.19, `sale totals ${sinv.taxable_total} ${sinv.grand_total} ro ${sinv.round_off}`);
ok(n(sinv.cgst_total) + n(sinv.sgst_total) === 12488.31 && n(sinv.igst_total) === 0, 'intra-state CGST+SGST split');
ok(sinv.doc_no === 'AAT/INV/2026/001' && sinv.due_date.toISOString().slice(0, 10) === '2026-06-09', 'invoice number & due date ' + sinv.doc_no);

// inter-state sale
const s2 = await rpc('save_invoice', { client_request_id: crypto.randomUUID(), doc_type: 'sale', doc_date: '2026-06-02', party_id: mh.id,
  lines: [{ item_id: filt, qty: 2, rate: 800, gst_rate: 18 }] });
const s2i = await one(`select * from invoices where id=$1`, [s2.id]);
ok(s2i.is_igst && n(s2i.igst_total) === 288 && n(s2i.grand_total) === 1888, 'inter-state IGST');

// stock
let st = await q(`select name, closing from stock_summary('2027-03-31')`);
ok(n(st.find(x => x.name.startsWith('Screw')).closing) === 4 && n(st.find(x => x.name === 'Air Filter').closing) === 4, 'stock updated by purchase & sales');

// payment in partial + full
const pi1 = await rpc('save_payment', { client_request_id: crypto.randomUUID(), direction: 'in', pay_date: '2026-05-20', party_id: abc.id, account_id: bank, mode: 'neft', reference_no: 'UTR001', amount: 30000, allocations: [{ invoice_id: s1.id, amount: 30000 }] });
let si = await one(`select status, paid_amount from invoices where id=$1`, [s1.id]);
ok(si.status === 'partial' && n(si.paid_amount) === 30000, 'partial receipt');
await expectErr(() => rpc('save_payment', { direction: 'in', pay_date: '2026-05-21', party_id: abc.id, account_id: bank, reference_no: 'utr001', amount: 5 }), 'duplicate UTR blocked', /DUPLICATE_REFERENCE/);
await expectErr(() => rpc('save_payment', { direction: 'in', pay_date: '2026-05-21', party_id: abc.id, account_id: bank, amount: 100000, allocations: [{ invoice_id: s1.id, amount: 60000 }] }), 'over-allocation blocked', /exceeds/);
const pi2 = await rpc('save_payment', { client_request_id: crypto.randomUUID(), direction: 'in', pay_date: '2026-05-25', party_id: abc.id, account_id: cash, mode: 'cash', amount: 60000, allocations: [{ invoice_id: s1.id, amount: 51868 }] });
si = await one(`select status, paid_amount from invoices where id=$1`, [s1.id]);
ok(si.status === 'paid', 'fully paid; 8132 left as advance');
const pay2 = await one(`select amount, allocated_amount from payments where id=$1`, [pi2.id]);
ok(n(pay2.amount) - n(pay2.allocated_amount) === 8132, 'advance tracked as unallocated');

// payment out
const po = await rpc('save_payment', { client_request_id: crypto.randomUUID(), direction: 'out', pay_date: '2026-05-28', party_id: xyz.id, account_id: bank, mode: 'rtgs', reference_no: 'RTGS99', amount: 100000, allocations: [{ invoice_id: p1.id, amount: 100000 }] });
ok((await one(`select status from invoices where id=$1`, [p1.id])).status === 'partial', 'purchase partially paid');

// expenses
await rpc('save_expense', { client_request_id: crypto.randomUUID(), exp_date: '2026-05-31', category_id: (await one(`select id from expense_categories where name='Electricity'`)).id, paid_to: 'Torrent Power', amount: 2000, payment_status: 'paid', account_id: cash, mode: 'cash' });
const e2 = await rpc('save_expense', { client_request_id: crypto.randomUUID(), exp_date: '2026-06-01', category_id: (await one(`select id from expense_categories where name='Repair'`)).id, paid_to: 'Raj Workshop', amount: 1000, gst_rate: 18, itc_eligible: true, payment_status: 'paid', account_id: bank, mode: 'upi' });
ok(n(e2.total) === 1180, 'expense with GST total 1180');
const e3 = await rpc('save_expense', { client_request_id: crypto.randomUUID(), exp_date: '2026-06-05', category_id: (await one(`select id from expense_categories where name='Rent'`)).id, paid_to: 'Landlord', amount: 15000, payment_status: 'payable' });
await one(`select settle_expense($1,$2,'2026-06-10','neft','RENTJUN')`, [e3.id, bank]);
ok((await one(`select closing from account_balances('2026-04-01','2027-03-31') where code='2100'`)).closing == 0, 'expense payable settled');
ok((await one(`select count(*) c from invoices where doc_type='purchase'`)).c == 1, 'direct expenses created no purchase invoice');

// contra
await rpc('save_transfer', { client_request_id: crypto.randomUUID(), tr_date: '2026-06-06', from_account_id: cash, to_account_id: bank, amount: 50000 });
ok((await one(`select kind from transfers`)).kind === 'deposit', 'cash deposit detected');

// sales return against invoice s2
const cn = await rpc('save_invoice', { client_request_id: crypto.randomUUID(), doc_type: 'sale_return', doc_date: '2026-06-08', party_id: mh.id, against_invoice_id: s2.id,
  lines: [{ item_id: filt, qty: 1, rate: 800, gst_rate: 18 }] });
const s2after = await one(`select status, paid_amount from invoices where id=$1`, [s2.id]);
ok(s2after.status === 'partial' && n(s2after.paid_amount) === 944, 'credit note adjusted against invoice');

// edit invoice s2 qty (allowed since only note-adjusted)
await rpc('save_invoice', { id: s2.id, doc_type: 'sale', doc_date: '2026-06-02', party_id: mh.id, lines: [{ item_id: filt, qty: 3, rate: 800, gst_rate: 18 }] });
const s2e = await one(`select grand_total, doc_no from invoices where id=$1`, [s2.id]);
ok(n(s2e.grand_total) === 2832 && s2e.doc_no === 'AAT/INV/2026/002', 'invoice edited & reposted, number kept');
ok((await one(`select count(*) c from journal_entries where source_id=$1`, [s2.id])).c == 1, 'old journal replaced on edit');

// cancel payment pi1 -> invoice back to partial
await one(`select cancel_payment($1,'wrong entry')`, [pi1.id]);
si = await one(`select status, paid_amount from invoices where id=$1`, [s1.id]);
ok(si.status === 'partial' && n(si.paid_amount) === 51868, 'cancelled receipt reverses invoice status');

// cancel invoice -> stock restored
const s3 = await rpc('save_invoice', { client_request_id: crypto.randomUUID(), doc_type: 'sale', doc_date: '2026-06-15', party_id: abc.id, lines: [{ item_id: comp, qty: 1, rate: 65000, gst_rate: 18 }] });
await one(`select cancel_invoice($1,'customer cancelled order')`, [s3.id]);
st = await q(`select name, closing from stock_summary('2027-03-31')`);
ok(n(st.find(x => x.name.startsWith('Screw')).closing) === 4, 'cancel restores stock');
await expectErr(() => one(`select cancel_invoice($1,'again')`, [s3.id]), 'double cancel blocked');

// quotation -> invoice
const qt = await rpc('save_invoice', { client_request_id: crypto.randomUUID(), doc_type: 'quotation', doc_date: '2026-07-01', party_id: abc.id, lines: [{ item_id: filt, qty: 2, rate: 800, gst_rate: 18 }] });
ok((await one(`select count(*) c from journal_entries where source_id=$1`, [qt.id])).c == 0, 'quotation has no accounting effect');
await rpc('save_invoice', { client_request_id: crypto.randomUUID(), doc_type: 'sale', doc_date: '2026-07-03', party_id: abc.id, quotation_id: qt.id, lines: [{ item_id: filt, qty: 2, rate: 800, gst_rate: 18 }] });
ok((await one(`select status from invoices where id=$1`, [qt.id])).status === 'converted', 'quotation converted');

// stock adjust + journal voucher
await rpc('stock_adjust', { item_id: filt, move_date: '2026-07-04', qty: -1, remarks: 'damaged' });
await rpc('save_journal_voucher', { client_request_id: crypto.randomUUID(), jv_date: '2026-07-05', narration: 'Capital introduced', lines: [{ account_id: bank, debit: 200000 }, { account_id: (await one(`select id from accounts where code='3000'`)).id, credit: 200000 }] });
await expectErr(() => rpc('save_journal_voucher', { jv_date: '2026-07-05', lines: [{ account_id: bank, debit: 10 }, { account_id: cash, credit: 9 }] }), 'unbalanced JV refused', /must equal/);
await expectErr(async () => { await db.exec(`begin; insert into journal_entries (id, entry_date, source_type) values ('aaaaaaaa-0000-0000-0000-000000000001','2026-07-06','journal'); insert into journal_lines (entry_id, account_id, debit) values ('aaaaaaaa-0000-0000-0000-000000000001','${cash}',5); commit;`); }, 'raw unbalanced journal refused at commit', /does not balance/);
try { await db.exec('rollback'); } catch { }

// bank statement import + dedupe + matching
const lines = [
  { txn_date: '2026-05-28', description: 'RTGS/RTGS99/XYZ COMPRESSORS', debit: 100000, balance: 0, utr: 'RTGS99' },
  { txn_date: '2026-06-10', description: 'NEFT RENTJUN', debit: 15000, balance: -15000 },
  { txn_date: '2026-06-30', description: 'CHRGS GST', debit: 59, balance: -15059 },
  { txn_date: '2026-06-30', description: 'CHRGS GST', debit: 59, balance: -15059 }];
const imp1 = await rpc('import_bank_lines', { account_id: bank, file_name: 'jun.csv', lines });
const imp2 = await rpc('import_bank_lines', { account_id: bank, file_name: 'jun-again.csv', lines });
ok(imp1.imported === 4 && imp2.imported === 0 && imp2.duplicates === 4, `statement duplicates prevented (${imp1.imported}/${imp2.duplicates})`);
const bl = await one(`select id from bank_statement_lines where utr='RTGS99'`);
await one(`select link_bank_line($1,'payment',$2)`, [bl.id, po.id]);
ok((await one(`select status from bank_statement_lines where id=$1`, [bl.id])).status === 'matched', 'statement line matched to payment');
await expectErr(() => one(`select link_bank_line(id,'payment',$1) from bank_statement_lines where description='NEFT RENTJUN'`, [po.id]), 'amount mismatch refused', /does not match/);
const bc = await one(`select id from bank_statement_lines where description='CHRGS GST' limit 1`);
await rpc('save_expense', { client_request_id: crypto.randomUUID(), exp_date: '2026-06-30', category_id: (await one(`select id from expense_categories where name='Bank Charges'`)).id, paid_to: 'HDFC Bank', amount: 59, payment_status: 'paid', account_id: bank, mode: 'bank', bank_line_id: bc.id });
ok((await one(`select status, matched_type from bank_statement_lines where id=$1`, [bc.id])).matched_type === 'expense', 'expense created from statement line');
const rec = (await one(`select bank_reconciliation($1,'2027-03-31') r`, [bank])).r;
console.log('   reconciliation', rec);

// reports
t = await tb(); ok(n(t.d) === n(t.c), `trial balance balances Dr ${t.d} = Cr ${t.c}`);
const unbalanced = await q(`select entry_id from journal_lines group by entry_id having sum(debit) <> sum(credit)`);
ok(unbalanced.length === 0, 'every journal entry balances');
const pl = (await one(`select profit_loss('2026-04-01','2027-03-31') r`)).r;
console.log('   P&L', JSON.stringify({ ns: pl.net_sales, np: pl.net_purchases, os: pl.opening_stock, cs: pl.closing_stock, gp: pl.gross_profit, ind: pl.indirect_total, net: pl.net_profit }));
const bs = (await one(`select balance_sheet('2027-03-31') r`)).r;
ok(n(bs.difference) === 0, `balance sheet balances (A ${bs.total_assets} = L ${bs.total_liabilities} + E ${bs.total_equity})`);
ok(Math.abs(n(bs.current_year_profit) - n(pl.net_profit)) < 0.01, 'BS profit == P&L net profit');
const bsMid = (await one(`select balance_sheet('2026-06-15') r`)).r;
ok(n(bsMid.difference) === 0, 'balance sheet balances on mid-year date');
const led = await q(`select * from account_ledger($1,'2026-04-01','2027-03-31')`, [abc.id && (await one(`select account_id from parties where id=$1`, [abc.id])).account_id]);
const pbal = await one(`select balance from party_balances('2027-03-31') where name='ABC Industries'`);
ok(n(led[led.length - 1].balance) === n(pbal.balance), `customer ledger closing = party balance (${pbal.balance})`);
const dash = (await one(`select dashboard_summary('2026-04-01','2027-03-31') r`)).r;
console.log('   dashboard', JSON.stringify(dash));
ok(n(dash.revenue) === n(pl.net_sales) && n(dash.profit) === n(pl.net_profit), 'dashboard uses same numbers as P&L');
const ms = await q(`select * from monthly_summary('2026-04-01')`);
ok(Math.abs(ms.reduce((a, r) => a + n(r.profit), 0) - n(pl.net_profit)) < 0.01, 'monthly profits sum to yearly profit');
const gst = await q(`select * from gst_summary('2026-04-01','2027-03-31')`);
console.log('   gst', gst.map(g => `${g.section} @${g.gst_rate}: ${g.taxable}/${g.total_tax}`).join(' | '));
const dbk = await q(`select count(*) c from day_book('2026-04-01','2027-03-31')`); ok(dbk[0].c > 0, 'day book rows ' + dbk[0].c);
const hsn = await q(`select * from hsn_summary('2026-04-01','2027-03-31','sales')`); ok(hsn.length >= 2, 'HSN summary');

// delete protections
await expectErr(() => one(`select delete_party($1)`, [abc.id]), 'party with transactions cannot be deleted', /cannot be deleted/);
const tmp = await one(`insert into parties (party_type,name,opening_balance) values ('customer','Temp Party',500) returning id`);
await one(`select delete_party($1)`, [tmp.id]);
ok((await tb()).d === (await tb()).c, 'unused party deleted cleanly');
const audits = await one(`select count(*) c from audit_log`); ok(audits.c > 20, 'audit log rows ' + audits.c);

// ---------- 07 upgrade: admin panel ----------
const users = await q(`select * from admin_list_users()`);
ok(users.length === 2, 'admin can list users');
await expectErr(() => one(`select admin_set_user($1,'viewer',true)`, [U1]), 'last admin cannot be demoted', /At least one active Admin/);
await one(`select admin_set_user($1,'accountant',true,'Staff One')`, [U2]);
ok((await one(`select role, active, full_name from profiles where id=$1`, [U2])).role === 'accountant', 'admin grants accountant access');
await db.exec(`set request.jwt.claim.sub = '${U2}'`);
await expectErr(() => one(`select admin_list_users()`), 'accountant cannot open admin user list', /Only an Admin/);
await db.exec(`set request.jwt.claim.sub = '${U1}'`);
const ov = (await one(`select admin_overview() r`)).r;
ok(ov.unbalanced_entries === 0 && Number(ov.trial_balance_difference) === 0, 'admin overview health check');

// ---------- 07 upgrade: bulk bank posting ----------
const s9 = await rpc('save_invoice', { client_request_id: crypto.randomUUID(), doc_type: 'sale', doc_date: '2026-08-01', party_id: abc.id, lines: [{ item_id: svc, qty: 1, rate: 10000, gst_rate: 18 }] });
const pb2 = await rpc('save_invoice', { client_request_id: crypto.randomUUID(), doc_type: 'purchase', doc_date: '2026-08-02', party_id: xyz.id, ref_no: 'B-202', lines: [{ item_id: filt, qty: 10, rate: 500, gst_rate: 18 }] });
const imp3 = await rpc('import_bank_lines', { account_id: bank, file_name: 'aug.xlsx', lines: [
  { txn_date: '2026-08-05', description: 'NEFT-ABC INDUSTRIES-N2026080512345', credit: 50000, balance: 1 },
  { txn_date: '2026-08-06', description: 'RTGS XYZ COMPRESSORS', debit: 5900, balance: 2, utr: 'HDFCR52026080611' },
  { txn_date: '2026-08-07', description: 'SMS CHRGS', debit: 17.7, balance: 3 },
  { txn_date: '2026-08-08', description: 'ATM WDL', debit: 2000, balance: 4 },
  { txn_date: '2026-08-09', description: 'UNKNOWN', credit: 100, balance: 5 } ] });
ok(imp3.imported === 5, 'august statement imported');
const L = async (d) => (await one(`select id from bank_statement_lines where description=$1`, [d])).id;
const bankCat = (await one(`select id from expense_categories where name='Bank Charges'`)).id;
const items = [
  { line_id: await L('NEFT-ABC INDUSTRIES-N2026080512345'), action: 'payment_in', party_id: abc.id, auto_allocate: true },
  { line_id: await L('RTGS XYZ COMPRESSORS'), action: 'payment_out', party_id: xyz.id, invoice_id: pb2.id },
  { line_id: await L('SMS CHRGS'), action: 'expense', category_id: bankCat, paid_to: 'HDFC Bank' },
  { line_id: await L('ATM WDL'), action: 'transfer', other_account_id: cash },
  { line_id: await L('UNKNOWN'), action: 'payment_in' } ];
const bulk = await rpc('post_bank_lines', { items });
ok(bulk.posted === 4 && bulk.failed === 1, `bulk posting: ${bulk.posted} posted, ${bulk.failed} failed (missing party) -> ${bulk.results[4].message}`);
const pin = await one(`select p.*, (select count(*) from allocations a where a.source_id=p.id) n from payments p where bank_line_id=$1`, [items[0].line_id]);
ok(pin && pin.mode === 'neft' && Number(pin.allocated_amount) === 43688, `payment in auto-adjusted all pending bills (43688), rest 6312 kept as advance (${pin.n} bills, mode ${pin.mode})`);
ok((await one(`select status from invoices where id=$1`, [pb2.id])).status === 'paid', 'payment out settled the selected purchase bill');
ok((await q(`select status from bank_statement_lines where statement_id=$1 and status='matched'`, [imp3.statement_id])).length === 4, 'posted lines marked matched');
const again = await rpc('post_bank_lines', { items });
ok(again.posted === 0 && again.results.slice(0, 4).every((r) => r.skipped), 'repeating the bulk post never double-posts');
ok((await one(`select count(*) c from payments where bank_line_id=$1`, [items[0].line_id])).c == 1, 'single payment per line');
t = await tb(); ok(n(t.d) === n(t.c), `trial balance still balances after bulk posting (${t.d})`);
const bs2 = (await one(`select balance_sheet('2027-03-31') r`)).r;
ok(n(bs2.difference) === 0, 'balance sheet still tallies');

// ---------- 09: delete cancelled ----------
await expectErr(() => one(`select delete_cancelled_invoice($1)`, [s1.id]), 'active invoice cannot be deleted', /Only CANCELLED/);
const before = await one(`select count(*) c from journal_entries`);
await one(`select delete_cancelled_invoice($1)`, [s3.id]);
ok(!(await one(`select 1 x from invoices where id=$1`, [s3.id])), 'cancelled invoice deleted');
ok((await one(`select count(*) c from journal_entries where source_id=$1`, [s3.id])).c == 0 && (await one(`select count(*) c from stock_movements where source_id=$1`, [s3.id])).c == 0, 'its postings and reversal removed');
t = await tb(); ok(n(t.d) === n(t.c), 'trial balance still balances after delete');
const last = await rpc('save_invoice', { client_request_id: crypto.randomUUID(), doc_type: 'sale', doc_date: '2026-09-01', party_id: abc.id, lines: [{ description: 'Test', qty: 1, rate: 100, gst_rate: 18 }] });
await one(`select cancel_invoice($1,'test entry')`, [last.id]);
await one(`select delete_cancelled_invoice($1)`, [last.id]);
const again2 = await rpc('save_invoice', { client_request_id: crypto.randomUUID(), doc_type: 'sale', doc_date: '2026-09-02', party_id: abc.id, lines: [{ description: 'Real', qty: 1, rate: 100, gst_rate: 18 }] });
ok(again2.doc_no === last.doc_no, `deleted latest number is reused (${last.doc_no} -> ${again2.doc_no})`);
await one(`select delete_cancelled_payment($1)`, [pi1.id]);
ok(!(await one(`select 1 x from payments where id=$1`, [pi1.id])), 'cancelled payment deleted');
const nDel = (await one(`select delete_all_cancelled('sale') n`)).n;
t = await tb(); ok(n(t.d) === n(t.c) && (await one(`select balance_sheet('2027-03-31') r`)).r.difference == 0, `delete-all (${nDel}) keeps books balanced`);

// ---------- 10: numbering ----------
const pv = (await one(`select preview_voucher_no('sale','2026-12-19') v`)).v;
ok(/^AAT\/INV\/2026\/\d{3}$/.test(pv), 'preview uses AAT/INV/2026/nnn format: ' + pv);
const setRes = (await one(`select set_voucher_series('sale','AAT/INV','{prefix}/{fyyear}/{n3}','2026-12-19',22) v`)).v;
ok(setRes === 'AAT/INV/2026/022', 'next number set to 022');
const i22 = await rpc('save_invoice', { client_request_id: crypto.randomUUID(), doc_type: 'sale', doc_date: '2026-12-19', party_id: abc.id, lines: [{ description: 'X', qty: 1, rate: 10, gst_rate: 18 }] });
ok(i22.doc_no === 'AAT/INV/2026/022', 'invoice gets AAT/INV/2026/022');
const i23 = await rpc('save_invoice', { client_request_id: crypto.randomUUID(), doc_type: 'sale', doc_date: '2027-02-10', party_id: abc.id, lines: [{ description: 'Y', qty: 1, rate: 10, gst_rate: 18 }] });
ok(i23.doc_no === 'AAT/INV/2026/023', 'Feb-2027 still FY 2026 series: ' + i23.doc_no);
await one(`select cancel_invoice($1,'x')`, [i23.id]); await one(`select delete_cancelled_invoice($1)`, [i23.id]);
const i23b = await rpc('save_invoice', { client_request_id: crypto.randomUUID(), doc_type: 'sale', doc_date: '2027-02-11', party_id: abc.id, lines: [{ description: 'Z', qty: 1, rate: 10, gst_rate: 18 }] });
ok(i23b.doc_no === 'AAT/INV/2026/023', 'deleted latest number is given back');
await one(`select set_voucher_series('sale','AAT/INV','{prefix}/{fyyear}/{n3}','2026-12-19',22)`).then(() => ok(false, 'used number allowed')).catch((e) => ok(/already used/.test(e.message), 'cannot set a number already used'));
await db.query(`update voucher_sequences set last_no = 21 where kind='sale' and fy='26-27'`);
const skip = await rpc('save_invoice', { client_request_id: crypto.randomUUID(), doc_type: 'sale', doc_date: '2026-12-20', party_id: abc.id, lines: [{ description: 'W', qty: 1, rate: 10, gst_rate: 18 }] });
ok(skip.doc_no === 'AAT/INV/2026/024', 'used numbers are skipped automatically: ' + skip.doc_no);
const nFy = await rpc('save_invoice', { client_request_id: crypto.randomUUID(), doc_type: 'sale', doc_date: '2027-04-05', party_id: abc.id, lines: [{ description: 'N', qty: 1, rate: 10, gst_rate: 18 }] });
ok(nFy.doc_no === 'AAT/INV/2027/001', 'new FY restarts at 001: ' + nFy.doc_no);
t = await tb(); ok(n(t.d) === n(t.c), 'books balance after numbering tests');

// ---------- 11: keep original numbers when importing old invoices ----------
await db.exec(fs.readFileSync(dir + '11_import_numbers.sql', 'utf8'));
const lastBefore = (await one(`select last_no from voucher_sequences where kind='sale' and fy='26-27'`)).last_no;
const imp = await rpc('save_invoice_with_number', { client_request_id: crypto.randomUUID(), doc_type: 'sale', doc_no: 'AAT/INV/2026/011', doc_date: '2026-05-28', party_id: abc.id, lines: [{ description: 'Old bill', qty: 1, rate: 11000, gst_rate: 18 }] });
ok(imp.doc_no === 'AAT/INV/2026/011', 'old invoice keeps its own number ' + imp.doc_no);
ok((await one(`select last_no from voucher_sequences where kind='sale' and fy='26-27'`)).last_no === lastBefore, 'auto counter not wasted by import');
ok((await one(`select count(*) c from journal_entries where voucher_no='AAT/INV/2026/011'`)).c == 1, 'ledger entry carries the original number');
await expectErr(() => rpc('save_invoice_with_number', { doc_type: 'sale', doc_no: 'AAT/INV/2026/011', doc_date: '2026-05-28', party_id: abc.id, lines: [{ description: 'x', qty: 1, rate: 1, gst_rate: 18 }] }), 'same number twice blocked', /already exists/);
await db.query(`update voucher_sequences set last_no = 10 where kind='sale' and fy='26-27'`);
const nxt = await rpc('save_invoice', { client_request_id: crypto.randomUUID(), doc_type: 'sale', doc_date: '2026-12-21', party_id: abc.id, lines: [{ description: 'New', qty: 1, rate: 10, gst_rate: 18 }] });
ok(nxt.doc_no === 'AAT/INV/2026/012', 'auto numbering skips the imported 011: ' + nxt.doc_no);
t = await tb(); ok(n(t.d) === n(t.c), 'books balance after imports');
console.log(process.exitCode ? 'SOME TESTS FAILED' : 'ALL TESTS PASSED');
