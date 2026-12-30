import pg from 'pg';
import fs from 'fs';
import readline from 'readline/promises';

const src = fs.readFileSync('run-sql.mjs', 'utf8');
const REF = (src.match(/const REF = '([a-z0-9]+)'/) || [])[1];
let dbPass = (process.env.DBPASS || '').trim();
if (!dbPass) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  dbPass = (await rl.question('Supabase DATABASE password: ')).trim(); rl.close();
}
const regions = ['ap-south-1', 'ap-southeast-1', 'ap-southeast-2', 'ap-northeast-1', 'eu-central-1', 'eu-west-1', 'eu-west-2', 'us-east-1', 'us-east-2', 'us-west-1', 'us-west-2', 'ca-central-1', 'sa-east-1'];
const targets = [{ host: 'db.' + REF + '.supabase.co', user: 'postgres' }];
for (const p of ['aws-0', 'aws-1']) for (const r of regions) targets.push({ host: p + '-' + r + '.pooler.supabase.com', user: 'postgres.' + REF });
let c = null;
for (const t of targets) {
  const x = new pg.Client({ host: t.host, port: 5432, user: t.user, password: dbPass, database: 'postgres', ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 8000 });
  try { await x.connect(); c = x; break; } catch (e) { await x.end().catch(() => {}); if (/password authentication/i.test(e.message)) { console.log('WRONG DATABASE PASSWORD'); process.exit(1); } }
}
if (!c) { console.log('Could not connect to Supabase.'); process.exit(1); }
const F = '2026-04-01'; const T = '2027-03-31';
const rs = async (sql, p = []) => (await c.query(sql, p)).rows;
const fmt = (v) => Number(v || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const show = (title, rows) => { console.log('\n=== ' + title + ' ==='); if (!rows.length) console.log('(none)'); rows.forEach((r) => console.log(Object.values(r).map((v) => (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) ? fmt(v) : v)).join(' | '))); };

show('Income / expense accounts FY 2026-27 (account | type | subtype | amount)', await rs(`
  select a.name, a.type, coalesce(a.subtype,'') sub,
         sum(case when a.type = 'income' then l.credit - l.debit else l.debit - l.credit end)::numeric(18,2) amt
    from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id
   where a.type in ('income', 'expense') and e.entry_date between $1 and $2
   group by 1, 2, 3 having sum(l.debit - l.credit) <> 0 order by abs(sum(l.debit - l.credit)) desc limit 25`, [F, T]));
show('Bills by type FY 2026-27 (type | count | total)', await rs(`
  select doc_type, count(*), sum(grand_total)::numeric(18,2) from invoices where status <> 'cancelled' and doc_date between $1 and $2 group by 1 order by 1`, [F, T]));
show('Biggest 10 purchase bills (date | no | party | total)', await rs(`
  select i.doc_date::text, i.doc_no, p.name, i.grand_total::numeric(18,2) from invoices i left join parties p on p.id = i.party_id
   where i.doc_type = 'purchase' and i.status <> 'cancelled' order by i.grand_total desc limit 10`));
show('Biggest 10 expenses (date | no | category | paid to | amount)', await rs(`
  select e.exp_date::text, e.voucher_no, coalesce(c.name, ''), coalesce(e.paid_to, ''), e.total::numeric(18,2)
    from expenses e left join expense_categories c on c.id = e.category_id where e.status <> 'cancelled' order by e.total desc limit 10`));
show('Journal entries by kind (source | count | amount)', await rs(`
  select e.source_type, count(distinct e.id), sum(l.debit)::numeric(18,2) from journal_entries e join journal_lines l on l.entry_id = e.id
   where e.entry_date between $1 and $2 group by 1 order by 3 desc`, [F, T]));
try {
  show('Stock value (opening 31-03-2026 | closing 31-03-2027)', await rs(`select stock_value('2026-03-31')::numeric(18,2) o, stock_value('2027-03-31')::numeric(18,2) c`));
} catch (e) { console.log('\nStock value: ' + e.message); }
show('Items with opening stock (item | qty | rate | value)', await rs(`
  select name, opening_stock, purchase_rate, (opening_stock * purchase_rate)::numeric(18,2) from items where coalesce(opening_stock,0) <> 0 order by 4 desc limit 10`));
await c.end();
console.log('\nDONE - copy everything above and send it.');
