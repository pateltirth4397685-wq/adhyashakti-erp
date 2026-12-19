import pg from 'pg';
import fs from 'fs';
import readline from 'readline/promises';
const REF = 'aqzjdwjebqpfgomjezqn';
const file = process.argv[2] || 'supabase/10_numbering.sql';
let dbPass = (process.env.DBPASS || '').trim();
if (!dbPass) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  dbPass = (await rl.question('Supabase DATABASE password: ')).trim();
  rl.close();
}
if (!dbPass) { console.log('PASSWORD KHAALI HAI. Pehle chalao:  $env:DBPASS = Read-Host "DB password"'); process.exit(1); }
const sql = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
const regions = ['ap-south-1','ap-southeast-1','ap-southeast-2','ap-northeast-1','eu-central-1','eu-west-1','eu-west-2','us-east-1','us-east-2','us-west-1','us-west-2','ca-central-1','sa-east-1'];
const targets = [{ host: 'db.' + REF + '.supabase.co', user: 'postgres' }];
for (const p of ['aws-0','aws-1']) for (const r of regions) targets.push({ host: p + '-' + r + '.pooler.supabase.com', user: 'postgres.' + REF });
let c = null;
for (const t of targets) {
  const x = new pg.Client({ host: t.host, port: 5432, user: t.user, password: dbPass, database: 'postgres', ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 8000 });
  try { await x.connect(); c = x; break; } catch (e) { await x.end().catch(() => {}); if (/password authentication/i.test(e.message)) { console.log('WRONG DATABASE PASSWORD'); process.exit(1); } }
}
if (!c) { console.log('Could not connect to Supabase.'); process.exit(1); }
try {
  await c.query(sql);
  await c.query("notify pgrst, 'reload schema'");
  console.log('DONE! ' + file + ' applied.');
} catch (e) { console.log('ERROR: ' + e.message); }
await c.end();
