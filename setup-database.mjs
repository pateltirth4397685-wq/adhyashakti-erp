// One-step database setup from VS Code:  node setup-database.mjs
import pg from 'pg';
import fs from 'fs';
import readline from 'readline/promises';

const REF = 'aqzjdwjebqpfgomjezqn';
const EMAIL = 'adhyashaktiair17@gmail.com';
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const dbPass = (await rl.question('1) Supabase DATABASE password: ')).trim();
const loginPass = (await rl.question('2) New LOGIN password for ' + EMAIL + ': ')).trim();
rl.close();

const regions = ['ap-south-1', 'ap-southeast-1', 'ap-southeast-2', 'ap-northeast-1', 'ap-northeast-2', 'eu-central-1', 'eu-west-1',
  'eu-west-2', 'eu-west-3', 'eu-north-1', 'us-east-1', 'us-east-2', 'us-west-1', 'us-west-2', 'ca-central-1', 'sa-east-1'];
const targets = [{ host: 'db.' + REF + '.supabase.co', user: 'postgres' }];
for (const p of ['aws-0', 'aws-1']) for (const r of regions) targets.push({ host: p + '-' + r + '.pooler.supabase.com', user: 'postgres.' + REF });

let client = null;
console.log('Connecting to Supabase...');
for (const t of targets) {
  const c = new pg.Client({ host: t.host, port: 5432, user: t.user, password: dbPass, database: 'postgres',
    ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 8000 });
  try { await c.connect(); client = c; console.log('Connected via ' + t.host); break; }
  catch (e) {
    await c.end().catch(() => {});
    if (/password authentication failed/i.test(e.message)) {
      console.log('WRONG DATABASE PASSWORD. Reset it: Supabase > Project Settings > Database > Reset database password.');
      process.exit(1);
    }
  }
}
if (!client) { console.log('Could not connect to Supabase. Check your internet connection and try again.'); process.exit(1); }

try {
  const sqlPath = new URL('./supabase/ALL_IN_ONE.sql', import.meta.url);
  console.log('Creating tables, accounting engine and reports (30-60 seconds)...');
  await client.query(fs.readFileSync(sqlPath, 'utf8'));
  if (loginPass.length >= 6) {
    const r = await client.query(
      "update auth.users set encrypted_password = extensions.crypt($1, extensions.gen_salt('bf')), email_confirmed_at = coalesce(email_confirmed_at, now()) where lower(email) = $2 returning id",
      [loginPass, EMAIL]);
    if (r.rowCount) {
      await client.query("insert into public.profiles (id, email, full_name, role, active) values ($1, $2, 'Admin', 'admin', true) on conflict (id) do update set role = 'admin', active = true", [r.rows[0].id, EMAIL]);
    }
  }
  const t = await client.query("select count(*)::int n from information_schema.tables where table_schema = 'public'");
  const p = await client.query('select email, role, active from public.profiles');
  console.log('\nDONE! Tables: ' + t.rows[0].n);
  for (const u of p.rows) console.log('  ' + u.email + ' | ' + u.role + ' | ' + (u.active ? 'active' : 'inactive'));
  console.log('\nNow run:  npm run dev   and login at http://localhost:5173');
} catch (e) {
  console.log('ERROR: ' + e.message);
} finally {
  await client.end().catch(() => {});
}
