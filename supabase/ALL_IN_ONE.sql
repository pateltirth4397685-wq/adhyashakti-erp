-- ADHYASHAKTI AIR TECHNOLOGY ERP — COMPLETE DATABASE SETUP
-- Run this whole file once in Supabase Dashboard > SQL Editor (safe to re-run).
-- It also creates the Admin login adhyashaktiair17@gmail.com (see 08_create_admin.sql).

-- >>>>> 01_schema.sql
-- =====================================================================
-- ADHYASHAKTI AIR TECHNOLOGY ERP — 01 SCHEMA
-- PostgreSQL / Supabase. Run files 01..06 in order (or run ALL_IN_ONE.sql).
-- All money columns are numeric(14,2). All dates are business dates (IST).
-- =====================================================================

-- ---------------------------------------------------------------------
-- Company configuration (single row)
-- ---------------------------------------------------------------------
create table if not exists company (
  id               int primary key default 1 check (id = 1),
  name             text not null default 'Adhyashakti Air Technology',
  address          text default 'D-14, Saket Appartment, Nr. G.S.T Railway Crossing, Ranip, Ahmedabad - 382480.',
  city             text default 'Ahmedabad',
  state            text default 'Gujarat',
  state_code       text not null default '24',
  pincode          text default '382480',
  email            text default 'adhyashaktiair17@gmail.com',
  phone            text default '+91-7203058845',
  gstin            text default '24AQYPP5656K1ZW',
  pan              text default 'AQYPP5656K',
  currency         text not null default 'INR',
  timezone         text not null default 'Asia/Kolkata',
  fy_start_month   int  not null default 4,
  books_start_date date not null default date '2026-04-01',
  bank_details     text default E'Bank Name : Bank of Baroda\nA/c Name  : Adhyashakti Air Technology\nA/c No    : \nIFSC      : BARB0\nBranch    : ',
  invoice_terms    text default E'1. Goods once sold will not be taken back.\n2. Interest @18% p.a. will be charged if payment is not made within due date.\n3. Subject to Ahmedabad jurisdiction.',
  low_stock_alert  boolean not null default true,
  logo_path        text,
  updated_at       timestamptz not null default now()
);
insert into company (id) values (1) on conflict do nothing;

-- ---------------------------------------------------------------------
-- Users / roles  (auth.users is managed by Supabase Auth)
-- ---------------------------------------------------------------------
create table if not exists profiles (
  id         uuid primary key references auth.users(id) on delete cascade,
  email      text,
  full_name  text,
  role       text not null default 'viewer' check (role in ('admin','accountant','viewer')),
  active     boolean not null default false,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Chart of accounts
-- type:    asset | liability | equity | income | expense
-- subtype: cash | bank | receivable | payable | gst_input | gst_output | stock
--          sales | sales_return | purchase | purchase_return | direct_expense
--          indirect_expense | other_income | capital | opening_equity
--          round_off | expense_payable | loan | fixed_asset | current_asset
--          current_liability | duties_taxes | drawings | other
-- ---------------------------------------------------------------------
create table if not exists accounts (
  id            uuid primary key default gen_random_uuid(),
  code          text unique,
  name          text not null,
  type          text not null check (type in ('asset','liability','equity','income','expense')),
  subtype       text not null default 'other',
  party_id      uuid,                    -- set for customer/supplier ledgers
  is_system     boolean not null default false,
  opening_balance numeric(14,2) not null default 0,
  opening_dc    text not null default 'Dr' check (opening_dc in ('Dr','Cr')),
  bank_name     text,
  account_no    text,
  ifsc          text,
  branch        text,
  active        boolean not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create unique index if not exists accounts_name_uq on accounts (lower(name)) where subtype not in ('receivable','payable');
create index if not exists accounts_subtype_idx on accounts (subtype);

-- ---------------------------------------------------------------------
-- Parties (customers / suppliers)
-- ---------------------------------------------------------------------
create table if not exists parties (
  id              uuid primary key default gen_random_uuid(),
  party_type      text not null check (party_type in ('customer','supplier','both')),
  name            text not null,
  contact_person  text,
  phone           text,
  email           text,
  gstin           text,
  pan             text,
  address         text,
  city            text,
  state           text default 'Gujarat',
  state_code      text default '24',
  pincode         text,
  credit_days     int not null default 0,
  opening_balance numeric(14,2) not null default 0,
  opening_dc      text not null default 'Dr' check (opening_dc in ('Dr','Cr')),
  account_id      uuid references accounts(id),
  notes           text,
  active          boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create unique index if not exists parties_name_uq on parties (lower(name));
create index if not exists parties_type_idx on parties (party_type);
alter table accounts drop constraint if exists accounts_party_fk;
alter table accounts add constraint accounts_party_fk foreign key (party_id) references parties(id) on delete restrict;

-- ---------------------------------------------------------------------
-- Inventory
-- ---------------------------------------------------------------------
create table if not exists items (
  id             uuid primary key default gen_random_uuid(),
  name           text not null,
  sku            text,
  category       text,
  item_type      text not null default 'goods' check (item_type in ('goods','service')),
  hsn            text,
  unit           text not null default 'NOS',
  gst_rate       numeric(5,2) not null default 18 check (gst_rate in (0,0.25,3,5,12,18,28)),
  purchase_rate  numeric(14,2) not null default 0,
  sale_rate      numeric(14,2) not null default 0,
  opening_stock  numeric(14,3) not null default 0,
  min_stock      numeric(14,3) not null default 0,
  description    text,
  active         boolean not null default true,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create unique index if not exists items_name_uq on items (lower(name));
create unique index if not exists items_sku_uq on items (lower(sku)) where sku is not null and sku <> '';

create table if not exists stock_movements (
  id          uuid primary key default gen_random_uuid(),
  item_id     uuid not null references items(id) on delete restrict,
  move_date   date not null,
  qty         numeric(14,3) not null,           -- +in / -out
  rate        numeric(14,2) not null default 0,
  source_type text not null,                    -- sale, sale_return, purchase, purchase_return, adjustment, cancel
  source_id   uuid,
  voucher_no  text,
  remarks     text,
  created_by  uuid default auth.uid(),
  created_at  timestamptz not null default now()
);
create index if not exists stock_mov_item_idx on stock_movements (item_id, move_date);
create index if not exists stock_mov_src_idx on stock_movements (source_type, source_id);

-- ---------------------------------------------------------------------
-- Voucher numbering (per kind, per financial year) — gap-safe with row locks
-- ---------------------------------------------------------------------
create table if not exists voucher_series (
  kind    text primary key,
  prefix  text not null,
  label   text not null
);
create table if not exists voucher_sequences (
  kind    text not null references voucher_series(kind),
  fy      text not null,
  last_no int  not null default 0,
  primary key (kind, fy)
);

-- ---------------------------------------------------------------------
-- Double-entry journal
-- ---------------------------------------------------------------------
create table if not exists journal_entries (
  id           uuid primary key default gen_random_uuid(),
  entry_date   date not null,
  voucher_no   text,
  source_type  text not null,     -- sale, sale_return, purchase, purchase_return, payment_in, payment_out,
                                  -- expense, expense_settle, transfer, journal, opening, opening_stock
  source_id    uuid,
  narration    text,
  is_reversal  boolean not null default false,
  reverses_id  uuid references journal_entries(id) on delete set null,
  created_by   uuid default auth.uid(),
  created_at   timestamptz not null default now()
);
create index if not exists je_date_idx on journal_entries (entry_date);
create index if not exists je_src_idx on journal_entries (source_type, source_id);

create table if not exists journal_lines (
  id          uuid primary key default gen_random_uuid(),
  entry_id    uuid not null references journal_entries(id) on delete cascade,
  account_id  uuid not null references accounts(id) on delete restrict,
  debit       numeric(14,2) not null default 0 check (debit  >= 0),
  credit      numeric(14,2) not null default 0 check (credit >= 0),
  narration   text,
  check (not (debit > 0 and credit > 0)),
  check (debit > 0 or credit > 0)
);
create index if not exists jl_entry_idx on journal_lines (entry_id);
create index if not exists jl_account_idx on journal_lines (account_id);

-- ---------------------------------------------------------------------
-- Trade documents: sales, purchases, returns, quotations, challans
-- ---------------------------------------------------------------------
create table if not exists invoices (
  id                 uuid primary key default gen_random_uuid(),
  doc_type           text not null check (doc_type in ('sale','sale_return','purchase','purchase_return','quotation','delivery_challan')),
  doc_no             text not null,
  doc_date           date not null,
  due_date           date,
  party_id           uuid not null references parties(id) on delete restrict,
  place_of_supply    text,              -- state code
  is_igst            boolean not null default false,
  ref_no             text,              -- supplier bill no / customer PO no
  ref_date           date,
  against_invoice_id uuid references invoices(id),   -- for returns / credit-debit notes
  quotation_id       uuid references invoices(id),   -- invoice created from quotation
  challan_id         uuid references invoices(id),   -- invoice created from challan
  subtotal           numeric(14,2) not null default 0,
  discount_total     numeric(14,2) not null default 0,
  taxable_total      numeric(14,2) not null default 0,
  cgst_total         numeric(14,2) not null default 0,
  sgst_total         numeric(14,2) not null default 0,
  igst_total         numeric(14,2) not null default 0,
  other_charges      numeric(14,2) not null default 0,
  round_off          numeric(14,2) not null default 0,
  grand_total        numeric(14,2) not null default 0,
  paid_amount        numeric(14,2) not null default 0,   -- settled by payments / notes
  status             text not null default 'open'
                     check (status in ('open','partial','paid','cancelled','converted','delivered','sent','accepted','rejected')),
  itc_eligible       boolean not null default true,      -- purchases
  transport_mode     text,
  vehicle_no         text,
  transporter        text,
  lr_no              text,
  eway_bill_no       text,
  delivery_address   text,
  notes              text,
  terms              text,
  journal_id         uuid references journal_entries(id) on delete set null,
  client_request_id  uuid unique,
  cancel_reason      text,
  cancelled_at       timestamptz,
  created_by         uuid default auth.uid(),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (doc_type, doc_no)
);
create index if not exists inv_party_idx on invoices (party_id, doc_type);
create index if not exists inv_date_idx on invoices (doc_type, doc_date);
create index if not exists inv_status_idx on invoices (doc_type, status);
-- same supplier bill cannot be entered twice
create unique index if not exists inv_supplier_bill_uq on invoices (party_id, lower(ref_no))
  where doc_type = 'purchase' and ref_no is not null and ref_no <> '' and status <> 'cancelled';

create table if not exists invoice_lines (
  id            uuid primary key default gen_random_uuid(),
  invoice_id    uuid not null references invoices(id) on delete cascade,
  line_no       int not null,
  item_id       uuid references items(id) on delete restrict,
  description   text not null,
  hsn           text,
  qty           numeric(14,3) not null check (qty > 0),
  unit          text default 'NOS',
  rate          numeric(14,2) not null check (rate >= 0),
  discount_pct  numeric(6,2) not null default 0 check (discount_pct between 0 and 100),
  amount        numeric(14,2) not null default 0,   -- qty*rate
  discount      numeric(14,2) not null default 0,
  taxable_value numeric(14,2) not null default 0,
  gst_rate      numeric(5,2) not null default 0,
  cgst          numeric(14,2) not null default 0,
  sgst          numeric(14,2) not null default 0,
  igst          numeric(14,2) not null default 0,
  total         numeric(14,2) not null default 0
);
create index if not exists invl_inv_idx on invoice_lines (invoice_id);
create index if not exists invl_item_idx on invoice_lines (item_id);

-- ---------------------------------------------------------------------
-- Payments In / Out
-- ---------------------------------------------------------------------
create table if not exists payments (
  id                uuid primary key default gen_random_uuid(),
  direction         text not null check (direction in ('in','out')),
  voucher_no        text not null unique,
  pay_date          date not null,
  party_id          uuid not null references parties(id) on delete restrict,
  account_id        uuid not null references accounts(id),   -- cash / bank
  mode              text not null default 'bank' check (mode in ('cash','upi','neft','rtgs','imps','cheque','card','bank','other')),
  reference_no      text,           -- UTR / txn ref
  cheque_no         text,
  cheque_date       date,
  amount            numeric(14,2) not null check (amount > 0),
  allocated_amount  numeric(14,2) not null default 0,
  notes             text,
  status            text not null default 'active' check (status in ('active','cancelled')),
  journal_id        uuid references journal_entries(id) on delete set null,
  bank_line_id      uuid,
  client_request_id uuid unique,
  cancel_reason     text,
  cancelled_at      timestamptz,
  created_by        uuid default auth.uid(),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index if not exists pay_party_idx on payments (party_id, direction);
create index if not exists pay_date_idx on payments (direction, pay_date);
create index if not exists pay_ref_idx on payments (reference_no);

-- allocation of payments / returns against invoices
create table if not exists allocations (
  id          uuid primary key default gen_random_uuid(),
  source_type text not null check (source_type in ('payment','return')),
  source_id   uuid not null,
  invoice_id  uuid not null references invoices(id) on delete restrict,
  amount      numeric(14,2) not null check (amount > 0),
  alloc_date  date not null default current_date,
  created_at  timestamptz not null default now()
);
create index if not exists alloc_src_idx on allocations (source_type, source_id);
create index if not exists alloc_inv_idx on allocations (invoice_id);

-- ---------------------------------------------------------------------
-- Direct expenses (no purchase bill)
-- ---------------------------------------------------------------------
create table if not exists expense_categories (
  id         uuid primary key default gen_random_uuid(),
  name       text not null unique,
  account_id uuid not null references accounts(id),
  active     boolean not null default true
);

create table if not exists expenses (
  id                uuid primary key default gen_random_uuid(),
  voucher_no        text not null unique,
  exp_date          date not null,
  category_id       uuid not null references expense_categories(id),
  paid_to           text not null,
  party_id          uuid references parties(id),
  description       text,
  bill_no           text,
  amount            numeric(14,2) not null check (amount > 0),   -- taxable / base amount
  gst_rate          numeric(5,2) not null default 0,
  is_igst           boolean not null default false,
  cgst              numeric(14,2) not null default 0,
  sgst              numeric(14,2) not null default 0,
  igst              numeric(14,2) not null default 0,
  itc_eligible      boolean not null default false,
  total             numeric(14,2) not null default 0,
  payment_status    text not null default 'paid' check (payment_status in ('paid','payable')),
  account_id        uuid references accounts(id),     -- cash/bank when paid
  mode              text default 'cash',
  reference_no      text,
  remarks           text,
  settled_on        date,
  settled_account_id uuid references accounts(id),
  settle_journal_id uuid references journal_entries(id) on delete set null,
  status            text not null default 'active' check (status in ('active','cancelled')),
  journal_id        uuid references journal_entries(id) on delete set null,
  bank_line_id      uuid,
  client_request_id uuid unique,
  cancel_reason     text,
  cancelled_at      timestamptz,
  created_by        uuid default auth.uid(),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index if not exists exp_date_idx on expenses (exp_date);
create index if not exists exp_cat_idx on expenses (category_id);

-- ---------------------------------------------------------------------
-- Contra: bank transfers, cash deposits, withdrawals
-- ---------------------------------------------------------------------
create table if not exists transfers (
  id                uuid primary key default gen_random_uuid(),
  voucher_no        text not null unique,
  tr_date           date not null,
  kind              text not null default 'transfer' check (kind in ('transfer','deposit','withdrawal')),
  from_account_id   uuid not null references accounts(id),
  to_account_id     uuid not null references accounts(id),
  amount            numeric(14,2) not null check (amount > 0),
  mode              text,
  reference_no      text,
  notes             text,
  status            text not null default 'active' check (status in ('active','cancelled')),
  journal_id        uuid references journal_entries(id) on delete set null,
  bank_line_id      uuid,
  client_request_id uuid unique,
  cancelled_at      timestamptz,
  created_by        uuid default auth.uid(),
  created_at        timestamptz not null default now(),
  check (from_account_id <> to_account_id)
);

-- ---------------------------------------------------------------------
-- Manual journal vouchers (capital, drawings, loans, adjustments)
-- ---------------------------------------------------------------------
create table if not exists manual_journals (
  id                uuid primary key default gen_random_uuid(),
  voucher_no        text not null unique,
  jv_date           date not null,
  narration         text,
  total             numeric(14,2) not null default 0,
  status            text not null default 'active' check (status in ('active','cancelled')),
  journal_id        uuid references journal_entries(id) on delete set null,
  client_request_id uuid unique,
  created_by        uuid default auth.uid(),
  created_at        timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Bank statement import
-- ---------------------------------------------------------------------
create table if not exists bank_statements (
  id           uuid primary key default gen_random_uuid(),
  account_id   uuid not null references accounts(id),
  file_name    text,
  document_id  uuid,
  period_from  date,
  period_to    date,
  imported     int not null default 0,
  duplicates   int not null default 0,
  created_by   uuid default auth.uid(),
  created_at   timestamptz not null default now()
);

create table if not exists bank_statement_lines (
  id            uuid primary key default gen_random_uuid(),
  statement_id  uuid not null references bank_statements(id) on delete cascade,
  account_id    uuid not null references accounts(id),
  txn_date      date not null,
  value_date    date,
  description   text,
  debit         numeric(14,2) not null default 0,
  credit        numeric(14,2) not null default 0,
  balance       numeric(14,2),
  utr           text,
  reference     text,
  line_hash     text not null,
  status        text not null default 'unmatched' check (status in ('unmatched','matched','ignored')),
  matched_type  text,       -- payment, expense, transfer
  matched_id    uuid,
  matched_at    timestamptz,
  created_at    timestamptz not null default now(),
  unique (account_id, line_hash),
  check (debit >= 0 and credit >= 0 and (debit > 0 or credit > 0))
);
create index if not exists bsl_status_idx on bank_statement_lines (account_id, status, txn_date);

-- ---------------------------------------------------------------------
-- Documents (files live in Supabase Storage bucket "documents")
-- ---------------------------------------------------------------------
create table if not exists documents (
  id           uuid primary key default gen_random_uuid(),
  file_path    text not null unique,
  file_name    text not null,
  mime_type    text,
  size_bytes   bigint,
  category     text not null default 'other' check (category in
               ('purchase_bill','sales_invoice','expense_bill','bank_statement','payment_receipt',
                'payment_proof','supplier_doc','customer_doc','service_report','delivery_challan','quotation','other')),
  entity_type  text,       -- invoice, payment, expense, transfer, bank_statement, party, service_report, item
  entity_id    uuid,
  party_id     uuid references parties(id),
  notes        text,
  uploaded_by  uuid default auth.uid(),
  uploaded_at  timestamptz not null default now()
);
create index if not exists docs_entity_idx on documents (entity_type, entity_id);
create index if not exists docs_party_idx on documents (party_id);

-- ---------------------------------------------------------------------
-- Service reports
-- ---------------------------------------------------------------------
create table if not exists service_reports (
  id               uuid primary key default gen_random_uuid(),
  report_no        text not null unique,
  service_date     date not null,
  party_id         uuid not null references parties(id),
  machine_make     text,
  machine_model    text,
  serial_no        text,
  machine_details  text,
  running_hours    text,
  complaint        text,
  work_performed   text,
  technician       text,
  spare_parts      jsonb not null default '[]'::jsonb,   -- [{item_id, name, qty, rate, amount}]
  parts_total      numeric(14,2) not null default 0,
  service_charges  numeric(14,2) not null default 0,
  total            numeric(14,2) not null default 0,
  status           text not null default 'completed' check (status in ('open','completed','billed','cancelled')),
  customer_rep     text,
  signature_data   text,      -- PNG data URL of customer signature
  remarks          text,
  invoice_id       uuid references invoices(id),
  client_request_id uuid unique,
  created_by       uuid default auth.uid(),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists sr_party_idx on service_reports (party_id, service_date);

-- ---------------------------------------------------------------------
-- Audit history
-- ---------------------------------------------------------------------
create table if not exists audit_log (
  id          bigserial primary key,
  table_name  text not null,
  record_id   text,
  action      text not null,
  old_data    jsonb,
  new_data    jsonb,
  user_id     uuid,
  at          timestamptz not null default now()
);
create index if not exists audit_tbl_idx on audit_log (table_name, record_id);
create index if not exists audit_at_idx on audit_log (at desc);

-- >>>>> 02_engine.sql
-- =====================================================================
-- ADHYASHAKTI AIR TECHNOLOGY ERP — 02 ACCOUNTING ENGINE
-- Every financial write goes through these SECURITY DEFINER functions.
-- Each function runs inside one database transaction: either everything
-- (document + journal + stock + allocations) is saved, or nothing is.
-- A deferred constraint trigger refuses any journal that does not balance.
-- client_request_id makes every "create" call idempotent (safe to retry).
-- =====================================================================

-- ---------------------------------------------------------------------
-- Small helpers
-- ---------------------------------------------------------------------
create or replace function jt(p jsonb, k text) returns text language sql immutable as
$$ select nullif(trim(p->>k), '') $$;
create or replace function jn(p jsonb, k text) returns numeric language sql immutable as
$$ select nullif(trim(p->>k), '')::numeric $$;
create or replace function jd(p jsonb, k text) returns date language sql immutable as
$$ select nullif(trim(p->>k), '')::date $$;
create or replace function ju(p jsonb, k text) returns uuid language sql immutable as
$$ select nullif(trim(p->>k), '')::uuid $$;
create or replace function jb(p jsonb, k text, dflt boolean) returns boolean language sql immutable as
$$ select coalesce(nullif(trim(p->>k), '')::boolean, dflt) $$;

-- Financial year label, April–March. 2026-05-10 -> '26-27'
create or replace function fy_label(d date) returns text language sql immutable as $$
  select case when extract(month from d) >= 4
    then to_char(d, 'YY') || '-' || to_char(d + interval '1 year', 'YY')
    else to_char(d - interval '1 year', 'YY') || '-' || to_char(d, 'YY') end
$$;
create or replace function fy_start(d date) returns date language sql immutable as $$
  select make_date(case when extract(month from d) >= 4 then extract(year from d)::int
                        else extract(year from d)::int - 1 end, 4, 1)
$$;

-- ---------------------------------------------------------------------
-- Roles & permissions
-- ---------------------------------------------------------------------
create or replace function is_member() returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from profiles where id = auth.uid() and active) $$;
create or replace function can_write() returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from profiles where id = auth.uid() and active and role in ('admin','accountant')) $$;
create or replace function is_admin() returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from profiles where id = auth.uid() and active and role = 'admin') $$;

create or replace function require_writer() returns void language plpgsql stable security definer set search_path = public as $$
begin
  if not can_write() then
    raise exception 'Permission denied: your user role cannot modify accounting data';
  end if;
end $$;

create or replace function require_member() returns void language plpgsql stable security definer set search_path = public as $$
begin
  if not is_member() then raise exception 'Permission denied'; end if;
end $$;

-- First user to sign up becomes admin; later users wait for admin approval.
create or replace function handle_new_user() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into profiles (id, email, full_name, role, active)
  values (new.id, new.email, coalesce(new.raw_user_meta_data->>'full_name', split_part(new.email, '@', 1)),
          case when exists (select 1 from profiles) then 'viewer' else 'admin' end,
          not exists (select 1 from profiles))
  on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function handle_new_user();

-- ---------------------------------------------------------------------
-- Voucher numbering:  PREFIX/FY/0001  (row lock => no duplicates)
-- ---------------------------------------------------------------------
create or replace function next_voucher_no(p_kind text, p_date date) returns text
language plpgsql security definer set search_path = public as $$
declare v_fy text := fy_label(p_date); v_no int; v_prefix text;
begin
  select prefix into v_prefix from voucher_series where kind = p_kind;
  if v_prefix is null then raise exception 'Unknown voucher series %', p_kind; end if;
  insert into voucher_sequences (kind, fy, last_no) values (p_kind, v_fy, 1)
  on conflict (kind, fy) do update set last_no = voucher_sequences.last_no + 1
  returning last_no into v_no;
  return v_prefix || '/' || v_fy || '/' || lpad(v_no::text, 4, '0');
end $$;

-- ---------------------------------------------------------------------
-- Journal primitives
-- ---------------------------------------------------------------------
create or replace function acc(p_code text) returns uuid language sql stable as
$$ select id from accounts where code = p_code $$;

create or replace function _new_journal(p_date date, p_voucher text, p_source text, p_source_id uuid, p_narration text)
returns uuid language plpgsql as $$
declare v_id uuid;
begin
  insert into journal_entries (entry_date, voucher_no, source_type, source_id, narration)
  values (p_date, p_voucher, p_source, p_source_id, p_narration) returning id into v_id;
  return v_id;
end $$;

-- Signed posting: positive = debit, negative = credit, zero = skipped
create or replace function _jl(p_entry uuid, p_account uuid, p_amount numeric, p_narr text default null)
returns void language plpgsql as $$
declare v numeric := round(coalesce(p_amount, 0), 2);
begin
  if v = 0 then return; end if;
  if p_account is null then raise exception 'Posting account is missing (check chart of accounts seed)'; end if;
  insert into journal_lines (entry_id, account_id, debit, credit, narration)
  values (p_entry, p_account, greatest(v, 0), greatest(-v, 0), p_narr);
end $$;

create or replace function _delete_journals(p_source text, p_source_id uuid) returns void language sql as $$
  delete from journal_entries where source_type = p_source and source_id = p_source_id;
$$;

create or replace function _reverse_journal(p_entry uuid, p_date date, p_narration text) returns uuid
language plpgsql as $$
declare v_old journal_entries%rowtype; v_new uuid;
begin
  if p_entry is null then return null; end if;
  select * into v_old from journal_entries where id = p_entry;
  if not found then return null; end if;
  insert into journal_entries (entry_date, voucher_no, source_type, source_id, narration, is_reversal, reverses_id)
  values (coalesce(p_date, v_old.entry_date), v_old.voucher_no, v_old.source_type, v_old.source_id,
          p_narration, true, v_old.id) returning id into v_new;
  insert into journal_lines (entry_id, account_id, debit, credit, narration)
  select v_new, account_id, credit, debit, 'Reversal' from journal_lines where entry_id = p_entry;
  return v_new;
end $$;

-- Every journal entry must balance (checked at COMMIT)
create or replace function trg_check_journal_balance() returns trigger language plpgsql as $$
declare v_entry uuid := coalesce(new.entry_id, old.entry_id); v_diff numeric;
begin
  select coalesce(sum(debit - credit), 0) into v_diff from journal_lines where entry_id = v_entry;
  if v_diff <> 0 then
    raise exception 'Journal entry % does not balance (difference %)', v_entry, v_diff;
  end if;
  return null;
end $$;
drop trigger if exists journal_balance_chk on journal_lines;
create constraint trigger journal_balance_chk after insert or update or delete on journal_lines
  deferrable initially deferred for each row execute function trg_check_journal_balance();

-- ---------------------------------------------------------------------
-- Opening balances (accounts & parties) -> journal against Opening Balance Equity
-- ---------------------------------------------------------------------
create or replace function _post_opening(p_account uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_a accounts%rowtype; v_je uuid; v_start date;
begin
  delete from journal_entries where source_type = 'opening' and source_id = p_account;
  select * into v_a from accounts where id = p_account;
  if not found or v_a.subtype = 'opening_equity' or coalesce(v_a.opening_balance, 0) = 0 then return; end if;
  select books_start_date into v_start from company where id = 1;
  v_je := _new_journal(v_start, 'OPENING', 'opening', v_a.id, 'Opening balance: ' || v_a.name);
  perform _jl(v_je, v_a.id, case when v_a.opening_dc = 'Dr' then v_a.opening_balance else -v_a.opening_balance end);
  perform _jl(v_je, acc('3100'), case when v_a.opening_dc = 'Dr' then -v_a.opening_balance else v_a.opening_balance end);
end $$;

create or replace function trg_accounts_opening() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' or new.opening_balance is distinct from old.opening_balance
     or new.opening_dc is distinct from old.opening_dc then
    perform _post_opening(new.id);
  end if;
  return null;
end $$;
drop trigger if exists accounts_opening on accounts;
create trigger accounts_opening after insert or update on accounts
  for each row execute function trg_accounts_opening();

create or replace function trg_accounts_protect() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and old.is_system and (new.code is distinct from old.code or new.type <> old.type or new.subtype <> old.subtype) then
    raise exception 'System account % cannot change code/type', old.name;
  end if;
  if tg_op = 'UPDATE' then new.updated_at := now(); end if;
  if new.opening_balance < 0 then raise exception 'Opening balance cannot be negative; use Dr/Cr instead'; end if;
  return new;
end $$;
drop trigger if exists accounts_protect on accounts;
create trigger accounts_protect before insert or update on accounts
  for each row execute function trg_accounts_protect();

-- Parties: auto-create their ledger account and keep it in sync
create or replace function trg_parties_before() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_acc uuid;
begin
  if new.opening_balance < 0 then raise exception 'Opening balance cannot be negative; use Dr/Cr instead'; end if;
  new.name := trim(new.name);
  new.gstin := nullif(upper(trim(coalesce(new.gstin, ''))), '');
  if new.gstin is not null and length(new.gstin) = 15 then
    new.state_code := substr(new.gstin, 1, 2);
  end if;
  if tg_op = 'INSERT' then
    new.id := coalesce(new.id, gen_random_uuid());
    insert into accounts (name, type, subtype)
    values (new.name,
            case when new.party_type = 'supplier' then 'liability' else 'asset' end,
            case when new.party_type = 'supplier' then 'payable' else 'receivable' end)
    returning id into v_acc;
    new.account_id := v_acc;
  else
    new.updated_at := now();
  end if;
  return new;
end $$;
drop trigger if exists parties_before on parties;
create trigger parties_before before insert or update on parties
  for each row execute function trg_parties_before();

create or replace function trg_parties_after() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update accounts set
    party_id        = new.id,
    name            = new.name,
    type            = case when new.party_type = 'supplier' then 'liability' else 'asset' end,
    subtype         = case when new.party_type = 'supplier' then 'payable' else 'receivable' end,
    opening_balance = new.opening_balance,
    opening_dc      = new.opening_dc,
    active          = new.active
  where id = new.account_id;
  return null;
end $$;
drop trigger if exists parties_after on parties;
create trigger parties_after after insert or update on parties
  for each row execute function trg_parties_after();

-- Opening stock value -> Dr Stock in Hand / Cr Opening Balance Equity
create or replace function _post_opening_stock() returns void
language plpgsql security definer set search_path = public as $$
declare v_val numeric; v_je uuid; v_start date;
begin
  delete from journal_entries where source_type = 'opening_stock';
  select round(coalesce(sum(opening_stock * purchase_rate), 0), 2) into v_val
    from items where item_type = 'goods' and opening_stock > 0;
  if v_val = 0 then return; end if;
  select books_start_date into v_start from company where id = 1;
  v_je := _new_journal(v_start, 'OPENING', 'opening_stock', null, 'Opening stock (qty x purchase rate)');
  perform _jl(v_je, acc('1300'), v_val);
  perform _jl(v_je, acc('3100'), -v_val);
end $$;

create or replace function trg_items_stmt() returns trigger
language plpgsql security definer set search_path = public as $$
begin perform _post_opening_stock(); return null; end $$;
drop trigger if exists items_opening_stock on items;
create trigger items_opening_stock after insert or update or delete on items
  for each statement execute function trg_items_stmt();

create or replace function trg_items_before() returns trigger language plpgsql as $$
begin
  new.name := trim(new.name);
  if new.opening_stock < 0 then raise exception 'Opening stock cannot be negative'; end if;
  if tg_op = 'UPDATE' then new.updated_at := now(); end if;
  return new;
end $$;
drop trigger if exists items_before on items;
create trigger items_before before insert or update on items
  for each row execute function trg_items_before();

create or replace function trg_company_dates() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.books_start_date is distinct from old.books_start_date then
    update journal_entries set entry_date = new.books_start_date
     where source_type in ('opening', 'opening_stock');
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists company_dates on company;
create trigger company_dates before update on company
  for each row execute function trg_company_dates();

-- ---------------------------------------------------------------------
-- Invoice status from allocations
-- ---------------------------------------------------------------------
create or replace function refresh_invoice_status(p_invoice uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v invoices%rowtype; v_paid numeric;
begin
  select * into v from invoices where id = p_invoice;
  if not found or v.doc_type in ('quotation', 'delivery_challan') or v.status = 'cancelled' then return; end if;
  if v.doc_type in ('sale', 'purchase') then
    select coalesce(sum(amount), 0) into v_paid from allocations where invoice_id = p_invoice;
  else
    select coalesce((select sum(amount) from allocations where source_type = 'return' and source_id = p_invoice), 0)
         + coalesce((select sum(amount) from allocations where invoice_id = p_invoice), 0) into v_paid;
  end if;
  update invoices set
    paid_amount = v_paid,
    status = case when v_paid >= grand_total and grand_total > 0 then 'paid'
                  when v_paid > 0 then 'partial' else 'open' end,
    updated_at = now()
  where id = p_invoice;
end $$;

-- ---------------------------------------------------------------------
-- Sales / Purchases / Returns / Quotations / Challans
-- ---------------------------------------------------------------------
create or replace function _remove_invoice_effects(p_invoice uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v invoices%rowtype; r record;
begin
  select * into v from invoices where id = p_invoice;
  perform _delete_journals(v.doc_type, v.id);
  delete from stock_movements where source_type = v.doc_type and source_id = v.id;
  for r in select id, invoice_id from allocations where source_type = 'return' and source_id = v.id loop
    delete from allocations where id = r.id;
    perform refresh_invoice_status(r.invoice_id);
  end loop;
end $$;

create or replace function _post_invoice(p_invoice uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v invoices%rowtype; v_party_acc uuid; v_je uuid; v_net numeric; v_tax numeric; v_party text;
  v_target invoices%rowtype; v_bal numeric; v_amt numeric;
begin
  select * into v from invoices where id = p_invoice;
  if v.doc_type in ('quotation', 'delivery_challan') then return; end if;
  select account_id, name into v_party_acc, v_party from parties where id = v.party_id;
  v_net := v.taxable_total + v.other_charges;
  v_tax := v.cgst_total + v.sgst_total + v.igst_total;

  v_je := _new_journal(v.doc_date, v.doc_no, v.doc_type, v.id,
    case v.doc_type when 'sale' then 'Sales invoice to ' when 'sale_return' then 'Credit note / sales return - '
                    when 'purchase' then 'Purchase bill from ' else 'Debit note / purchase return - ' end
    || v_party || coalesce(' (Ref ' || v.ref_no || ')', ''));

  if v.doc_type = 'sale' then
    perform _jl(v_je, v_party_acc, v.grand_total);
    perform _jl(v_je, acc('4000'), -v_net);
    perform _jl(v_je, acc('2000'), -v.cgst_total);
    perform _jl(v_je, acc('2001'), -v.sgst_total);
    perform _jl(v_je, acc('2002'), -v.igst_total);
    perform _jl(v_je, acc('5900'), -v.round_off);
  elsif v.doc_type = 'sale_return' then
    perform _jl(v_je, v_party_acc, -v.grand_total);
    perform _jl(v_je, acc('4010'), v_net);
    perform _jl(v_je, acc('2000'), v.cgst_total);
    perform _jl(v_je, acc('2001'), v.sgst_total);
    perform _jl(v_je, acc('2002'), v.igst_total);
    perform _jl(v_je, acc('5900'), v.round_off);
  elsif v.doc_type = 'purchase' then
    if v.itc_eligible then
      perform _jl(v_je, acc('5000'), v_net);
      perform _jl(v_je, acc('1400'), v.cgst_total);
      perform _jl(v_je, acc('1401'), v.sgst_total);
      perform _jl(v_je, acc('1402'), v.igst_total);
    else
      perform _jl(v_je, acc('5000'), v_net + v_tax);
    end if;
    perform _jl(v_je, acc('5900'), v.round_off);
    perform _jl(v_je, v_party_acc, -v.grand_total);
  else -- purchase_return
    perform _jl(v_je, v_party_acc, v.grand_total);
    if v.itc_eligible then
      perform _jl(v_je, acc('5010'), -v_net);
      perform _jl(v_je, acc('1400'), -v.cgst_total);
      perform _jl(v_je, acc('1401'), -v.sgst_total);
      perform _jl(v_je, acc('1402'), -v.igst_total);
    else
      perform _jl(v_je, acc('5010'), -(v_net + v_tax));
    end if;
    perform _jl(v_je, acc('5900'), -v.round_off);
  end if;
  update invoices set journal_id = v_je where id = v.id;

  -- stock: purchases & sales returns add, sales & purchase returns reduce
  insert into stock_movements (item_id, move_date, qty, rate, source_type, source_id, voucher_no, remarks)
  select l.item_id, v.doc_date,
         case when v.doc_type in ('sale', 'purchase_return') then -l.qty else l.qty end,
         l.rate, v.doc_type, v.id, v.doc_no, v_party
    from invoice_lines l join items i on i.id = l.item_id
   where l.invoice_id = v.id and i.item_type = 'goods';

  -- credit/debit note adjusts the original invoice automatically
  if v.doc_type in ('sale_return', 'purchase_return') and v.against_invoice_id is not null then
    select * into v_target from invoices where id = v.against_invoice_id;
    select v_target.grand_total - coalesce(sum(amount), 0) into v_bal from allocations where invoice_id = v_target.id;
    v_amt := least(v.grand_total, greatest(v_bal, 0));
    if v_amt > 0 then
      insert into allocations (source_type, source_id, invoice_id, amount, alloc_date)
      values ('return', v.id, v_target.id, v_amt, v.doc_date);
    end if;
    perform refresh_invoice_status(v_target.id);
  end if;
end $$;

create or replace function save_invoice(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid := ju(p, 'id');
  v_req uuid := ju(p, 'client_request_id');
  v_type text := jt(p, 'doc_type');
  v_date date := jd(p, 'doc_date');
  v_party parties%rowtype; v_co company%rowtype; v_inv invoices%rowtype; v_item items%rowtype;
  v_target invoices%rowtype;
  v_pos text; v_igst boolean; v_line jsonb; v_i int := 0;
  v_qty numeric; v_rate numeric; v_disc numeric; v_gst numeric; v_amt numeric; v_dsc numeric;
  v_taxable numeric; v_tax numeric; v_c numeric; v_s numeric; v_ig numeric; v_desc text;
  v_sub numeric := 0; v_dtot numeric := 0; v_ttot numeric := 0; v_ctot numeric := 0; v_stot numeric := 0; v_itot numeric := 0;
  v_other numeric := coalesce(jn(p, 'other_charges'), 0);
  v_pre numeric; v_ro numeric; v_grand numeric; v_doc_no text; v_paid numeric; v_due date;
begin
  perform require_writer();
  if v_type is null or v_type not in ('sale','sale_return','purchase','purchase_return','quotation','delivery_challan') then
    raise exception 'Invalid document type';
  end if;
  if v_id is null and v_req is not null then
    select id, doc_no into v_id, v_doc_no from invoices where client_request_id = v_req;
    if found then return jsonb_build_object('id', v_id, 'doc_no', v_doc_no, 'duplicate', true); end if;
    v_id := null;
  end if;
  if v_date is null then raise exception 'Document date is required'; end if;
  select * into v_party from parties where id = ju(p, 'party_id');
  if not found then raise exception 'Please select a valid party'; end if;
  if not v_party.active then raise exception 'Party % is inactive', v_party.name; end if;
  if jsonb_typeof(p->'lines') is distinct from 'array' or jsonb_array_length(p->'lines') = 0 then
    raise exception 'At least one line item is required';
  end if;
  if v_type = 'purchase' and jt(p, 'ref_no') is null then
    raise exception 'Supplier bill number is required for a purchase bill';
  end if;
  select * into v_co from company where id = 1;
  v_pos := coalesce(jt(p, 'place_of_supply'), v_party.state_code, v_co.state_code);
  v_igst := v_pos <> v_co.state_code;

  -- return must reference a matching original document
  if ju(p, 'against_invoice_id') is not null then
    select * into v_target from invoices where id = ju(p, 'against_invoice_id');
    if not found or v_target.party_id <> v_party.id or v_target.status = 'cancelled'
       or (v_type = 'sale_return' and v_target.doc_type <> 'sale')
       or (v_type = 'purchase_return' and v_target.doc_type <> 'purchase')
       or v_type not in ('sale_return', 'purchase_return') then
      raise exception 'Original invoice reference is not valid for this document';
    end if;
  end if;

  if v_id is not null then
    select * into v_inv from invoices where id = v_id for update;
    if not found then raise exception 'Document not found'; end if;
    if v_inv.doc_type <> v_type then raise exception 'Document type cannot be changed'; end if;
    if v_inv.status in ('cancelled', 'converted') then raise exception 'A % document cannot be edited', v_inv.status; end if;
    perform _remove_invoice_effects(v_id);
    delete from invoice_lines where invoice_id = v_id;
    v_doc_no := v_inv.doc_no;
  else
    v_doc_no := next_voucher_no(v_type, v_date);
    insert into invoices (doc_type, doc_no, doc_date, party_id, client_request_id)
    values (v_type, v_doc_no, v_date, v_party.id, v_req) returning id into v_id;
  end if;

  for v_line in select * from jsonb_array_elements(p->'lines') loop
    v_i := v_i + 1;
    v_qty := coalesce(jn(v_line, 'qty'), 0);
    v_rate := coalesce(jn(v_line, 'rate'), 0);
    v_disc := coalesce(jn(v_line, 'discount_pct'), 0);
    v_gst := coalesce(jn(v_line, 'gst_rate'), 0);
    if v_qty <= 0 then raise exception 'Line %: quantity must be greater than zero', v_i; end if;
    if v_rate < 0 then raise exception 'Line %: rate cannot be negative', v_i; end if;
    if v_disc < 0 or v_disc > 100 then raise exception 'Line %: discount must be 0-100%%', v_i; end if;
    if v_gst not in (0, 0.25, 3, 5, 12, 18, 28) then raise exception 'Line %: invalid GST rate %', v_i, v_gst; end if;
    v_item := null;
    if ju(v_line, 'item_id') is not null then
      select * into v_item from items where id = ju(v_line, 'item_id');
      if not found then raise exception 'Line %: item not found', v_i; end if;
    end if;
    v_desc := coalesce(jt(v_line, 'description'), v_item.name);
    if v_desc is null then raise exception 'Line %: description or item is required', v_i; end if;
    v_amt := round(v_qty * v_rate, 2);
    v_dsc := round(v_amt * v_disc / 100, 2);
    v_taxable := v_amt - v_dsc;
    v_tax := round(v_taxable * v_gst / 100, 2);
    if v_igst then v_ig := v_tax; v_c := 0; v_s := 0;
    else v_ig := 0; v_c := round(v_tax / 2, 2); v_s := v_tax - v_c; end if;
    insert into invoice_lines (invoice_id, line_no, item_id, description, hsn, qty, unit, rate, discount_pct,
                               amount, discount, taxable_value, gst_rate, cgst, sgst, igst, total)
    values (v_id, v_i, v_item.id, v_desc, coalesce(jt(v_line, 'hsn'), v_item.hsn), v_qty,
            coalesce(jt(v_line, 'unit'), v_item.unit, 'NOS'), v_rate, v_disc,
            v_amt, v_dsc, v_taxable, v_gst, v_c, v_s, v_ig, v_taxable + v_tax);
    v_sub := v_sub + v_amt; v_dtot := v_dtot + v_dsc; v_ttot := v_ttot + v_taxable;
    v_ctot := v_ctot + v_c; v_stot := v_stot + v_s; v_itot := v_itot + v_ig;
  end loop;

  v_pre := v_ttot + v_ctot + v_stot + v_itot + v_other;
  if jb(p, 'auto_round', true) then v_ro := round(v_pre) - v_pre;
  else v_ro := coalesce(jn(p, 'round_off'), 0); end if;
  if abs(v_ro) >= 10 then raise exception 'Round off cannot exceed ±10'; end if;
  v_grand := v_pre + v_ro;
  if v_grand < 0 then raise exception 'Document total cannot be negative'; end if;
  v_due := coalesce(jd(p, 'due_date'),
           case when v_type in ('sale', 'purchase') then v_date + v_party.credit_days end);

  update invoices set
    doc_date = v_date, due_date = v_due, party_id = v_party.id,
    place_of_supply = v_pos, is_igst = v_igst,
    ref_no = jt(p, 'ref_no'), ref_date = jd(p, 'ref_date'),
    against_invoice_id = ju(p, 'against_invoice_id'),
    quotation_id = coalesce(ju(p, 'quotation_id'), quotation_id),
    challan_id = coalesce(ju(p, 'challan_id'), challan_id),
    subtotal = v_sub, discount_total = v_dtot, taxable_total = v_ttot,
    cgst_total = v_ctot, sgst_total = v_stot, igst_total = v_itot,
    other_charges = v_other, round_off = v_ro, grand_total = v_grand,
    itc_eligible = jb(p, 'itc_eligible', true),
    transport_mode = jt(p, 'transport_mode'), vehicle_no = jt(p, 'vehicle_no'),
    transporter = jt(p, 'transporter'), lr_no = jt(p, 'lr_no'), eway_bill_no = jt(p, 'eway_bill_no'),
    delivery_address = jt(p, 'delivery_address'),
    notes = jt(p, 'notes'), terms = jt(p, 'terms'),
    status = case when v_type = 'quotation' then coalesce(jt(p, 'status'), case when status in ('sent','accepted','rejected') then status else 'sent' end)
                  when v_type = 'delivery_challan' then coalesce(jt(p, 'status'), case when status = 'delivered' then status else 'open' end)
                  else status end,
    updated_at = now()
  where id = v_id;

  perform _post_invoice(v_id);

  select coalesce(sum(amount), 0) into v_paid from allocations where invoice_id = v_id;
  if v_paid > v_grand then
    raise exception 'New total (%) is less than amount already received/paid (%). Remove payment allocation first.', v_grand, v_paid;
  end if;
  perform refresh_invoice_status(v_id);

  if v_type = 'sale' and ju(p, 'quotation_id') is not null then
    update invoices set status = 'converted', updated_at = now() where id = ju(p, 'quotation_id') and doc_type = 'quotation';
  end if;
  if v_type = 'sale' and ju(p, 'challan_id') is not null then
    update invoices set status = 'converted', updated_at = now() where id = ju(p, 'challan_id') and doc_type = 'delivery_challan';
  end if;

  return jsonb_build_object('id', v_id, 'doc_no', v_doc_no, 'grand_total', v_grand);
end $$;

create or replace function cancel_invoice(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare v invoices%rowtype; r record; v_rev uuid;
begin
  perform require_writer();
  select * into v from invoices where id = p_id for update;
  if not found then raise exception 'Document not found'; end if;
  if v.status = 'cancelled' then raise exception 'Document is already cancelled'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'Cancellation reason is required'; end if;

  if v.doc_type in ('sale', 'purchase', 'sale_return', 'purchase_return') then
    -- release payments allocated to this document (they become on-account advances)
    for r in select * from allocations where invoice_id = v.id loop
      delete from allocations where id = r.id;
      if r.source_type = 'payment' then
        update payments set allocated_amount = allocated_amount - r.amount, updated_at = now() where id = r.source_id;
      else
        perform refresh_invoice_status(r.source_id);
      end if;
    end loop;
    -- a cancelled note no longer adjusts its original invoice
    for r in select * from allocations where source_type = 'return' and source_id = v.id loop
      delete from allocations where id = r.id;
      perform refresh_invoice_status(r.invoice_id);
    end loop;
    v_rev := _reverse_journal(v.journal_id, v.doc_date, 'Cancelled ' || v.doc_no || ': ' || p_reason);
    insert into stock_movements (item_id, move_date, qty, rate, source_type, source_id, voucher_no, remarks)
    select item_id, move_date, -qty, rate, 'cancel', source_id, voucher_no, 'Cancelled: ' || p_reason
      from stock_movements where source_type = v.doc_type and source_id = v.id;
  end if;

  update invoices set status = 'cancelled', paid_amount = 0, cancel_reason = p_reason,
         cancelled_at = now(), updated_at = now() where id = v.id;
  if v.quotation_id is not null then
    update invoices set status = 'accepted' where id = v.quotation_id and status = 'converted';
  end if;
  if v.challan_id is not null then
    update invoices set status = 'delivered' where id = v.challan_id and status = 'converted';
  end if;
end $$;

-- Quotations and challans (no accounting effect) may be deleted outright
create or replace function delete_document(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v invoices%rowtype;
begin
  perform require_writer();
  select * into v from invoices where id = p_id for update;
  if not found then raise exception 'Document not found'; end if;
  if v.doc_type not in ('quotation', 'delivery_challan') then
    raise exception 'Posted accounting documents cannot be deleted. Use Cancel (reversal) instead.';
  end if;
  if exists (select 1 from invoices where quotation_id = p_id or challan_id = p_id) then
    raise exception 'This document was converted to an invoice and cannot be deleted';
  end if;
  update documents set entity_id = null, entity_type = null where entity_type = 'invoice' and entity_id = p_id;
  delete from invoices where id = p_id;
end $$;

create or replace function set_document_status(p_id uuid, p_status text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_writer();
  update invoices set status = p_status, updated_at = now()
   where id = p_id and doc_type in ('quotation', 'delivery_challan') and status not in ('cancelled', 'converted');
  if not found then raise exception 'Status can only be changed on open quotations/challans'; end if;
end $$;

-- ---------------------------------------------------------------------
-- Payments In / Out with allocation to invoices
-- ---------------------------------------------------------------------
create or replace function _allocate(p_payment uuid, p_invoice uuid, p_amount numeric, p_date date) returns void
language plpgsql security definer set search_path = public as $$
declare v_pay payments%rowtype; v_inv invoices%rowtype; v_bal numeric;
begin
  if coalesce(p_amount, 0) <= 0 then return; end if;
  select * into v_pay from payments where id = p_payment for update;
  select * into v_inv from invoices where id = p_invoice for update;
  if not found then raise exception 'Invoice not found for allocation'; end if;
  if v_pay.status <> 'active' then raise exception 'Payment is cancelled'; end if;
  if v_inv.party_id <> v_pay.party_id then raise exception 'Invoice % belongs to a different party', v_inv.doc_no; end if;
  if v_inv.status = 'cancelled' then raise exception 'Invoice % is cancelled', v_inv.doc_no; end if;
  if (v_pay.direction = 'in' and v_inv.doc_type not in ('sale', 'purchase_return'))
     or (v_pay.direction = 'out' and v_inv.doc_type not in ('purchase', 'sale_return')) then
    raise exception 'Document % cannot be settled by this payment type', v_inv.doc_no;
  end if;
  v_bal := v_inv.grand_total - v_inv.paid_amount;
  if p_amount > v_bal then
    raise exception 'Allocation % exceeds pending balance % of %', p_amount, v_bal, v_inv.doc_no;
  end if;
  if v_pay.allocated_amount + p_amount > v_pay.amount then
    raise exception 'Allocations exceed payment amount %', v_pay.amount;
  end if;
  insert into allocations (source_type, source_id, invoice_id, amount, alloc_date)
  values ('payment', p_payment, p_invoice, p_amount, coalesce(p_date, current_date));
  update payments set allocated_amount = allocated_amount + p_amount, updated_at = now() where id = p_payment;
  perform refresh_invoice_status(p_invoice);
end $$;

create or replace function allocate_payment(p_payment uuid, p_invoice uuid, p_amount numeric) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_writer();
  perform _allocate(p_payment, p_invoice, p_amount, current_date);
end $$;

create or replace function remove_allocation(p_allocation uuid) returns void
language plpgsql security definer set search_path = public as $$
declare r allocations%rowtype;
begin
  perform require_writer();
  select * into r from allocations where id = p_allocation;
  if not found then raise exception 'Allocation not found'; end if;
  delete from allocations where id = r.id;
  if r.source_type = 'payment' then
    update payments set allocated_amount = allocated_amount - r.amount, updated_at = now() where id = r.source_id;
  else
    perform refresh_invoice_status(r.source_id);
  end if;
  perform refresh_invoice_status(r.invoice_id);
end $$;

create or replace function _remove_payment_effects(p_payment uuid) returns void
language plpgsql security definer set search_path = public as $$
declare r record; v payments%rowtype;
begin
  select * into v from payments where id = p_payment;
  for r in select * from allocations where source_type = 'payment' and source_id = p_payment loop
    delete from allocations where id = r.id;
    perform refresh_invoice_status(r.invoice_id);
  end loop;
  update payments set allocated_amount = 0 where id = p_payment;
  perform _delete_journals('payment_' || v.direction, p_payment);
end $$;

create or replace function save_payment(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid := ju(p, 'id'); v_req uuid := ju(p, 'client_request_id'); v_dir text := jt(p, 'direction');
  v_amt numeric := jn(p, 'amount'); v_date date := jd(p, 'pay_date');
  v_ref text := jt(p, 'reference_no'); v_party parties%rowtype; v_acc accounts%rowtype; v_old payments%rowtype;
  v_vno text; v_je uuid; v_a jsonb;
begin
  perform require_writer();
  if v_dir not in ('in', 'out') then raise exception 'Invalid payment direction'; end if;
  if v_id is null and v_req is not null then
    select id, voucher_no into v_id, v_vno from payments where client_request_id = v_req;
    if found then return jsonb_build_object('id', v_id, 'voucher_no', v_vno, 'duplicate', true); end if;
    v_id := null;
  end if;
  if v_date is null then raise exception 'Payment date is required'; end if;
  if coalesce(v_amt, 0) <= 0 then raise exception 'Amount must be greater than zero'; end if;
  select * into v_party from parties where id = ju(p, 'party_id');
  if not found then raise exception 'Please select a party'; end if;
  select * into v_acc from accounts where id = ju(p, 'account_id');
  if not found or v_acc.subtype not in ('cash', 'bank') or not v_acc.active then
    raise exception 'Please select an active cash or bank account';
  end if;
  if v_ref is not null and not jb(p, 'allow_duplicate_ref', false) and exists (
       select 1 from payments where direction = v_dir and status = 'active'
          and lower(reference_no) = lower(v_ref) and id is distinct from v_id) then
    raise exception 'DUPLICATE_REFERENCE: a payment with reference % already exists', v_ref;
  end if;

  if v_id is not null then
    select * into v_old from payments where id = v_id for update;
    if not found then raise exception 'Payment not found'; end if;
    if v_old.status <> 'active' then raise exception 'Cancelled payment cannot be edited'; end if;
    if v_old.direction <> v_dir then raise exception 'Direction cannot be changed'; end if;
    perform _remove_payment_effects(v_id);
    v_vno := v_old.voucher_no;
    update payments set pay_date = v_date, party_id = v_party.id, account_id = v_acc.id,
      mode = coalesce(jt(p, 'mode'), 'bank'), reference_no = v_ref, cheque_no = jt(p, 'cheque_no'),
      cheque_date = jd(p, 'cheque_date'), amount = v_amt, notes = jt(p, 'notes'), updated_at = now()
    where id = v_id;
  else
    v_vno := next_voucher_no(case when v_dir = 'in' then 'payment_in' else 'payment_out' end, v_date);
    insert into payments (direction, voucher_no, pay_date, party_id, account_id, mode, reference_no,
                          cheque_no, cheque_date, amount, notes, client_request_id)
    values (v_dir, v_vno, v_date, v_party.id, v_acc.id, coalesce(jt(p, 'mode'), 'bank'), v_ref,
            jt(p, 'cheque_no'), jd(p, 'cheque_date'), v_amt, jt(p, 'notes'), v_req)
    returning id into v_id;
  end if;

  v_je := _new_journal(v_date, v_vno, 'payment_' || v_dir, v_id,
          case when v_dir = 'in' then 'Received from ' else 'Paid to ' end || v_party.name
          || coalesce(' via ' || jt(p, 'mode'), '') || coalesce(' Ref ' || v_ref, ''));
  if v_dir = 'in' then
    perform _jl(v_je, v_acc.id, v_amt);
    perform _jl(v_je, v_party.account_id, -v_amt);
  else
    perform _jl(v_je, v_party.account_id, v_amt);
    perform _jl(v_je, v_acc.id, -v_amt);
  end if;
  update payments set journal_id = v_je where id = v_id;

  for v_a in select * from jsonb_array_elements(coalesce(p->'allocations', '[]'::jsonb)) loop
    perform _allocate(v_id, ju(v_a, 'invoice_id'), jn(v_a, 'amount'), v_date);
  end loop;

  if ju(p, 'bank_line_id') is not null then
    perform link_bank_line(ju(p, 'bank_line_id'), 'payment', v_id);
  end if;
  return jsonb_build_object('id', v_id, 'voucher_no', v_vno);
end $$;

create or replace function cancel_payment(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare v payments%rowtype; r record;
begin
  perform require_writer();
  select * into v from payments where id = p_id for update;
  if not found then raise exception 'Payment not found'; end if;
  if v.status = 'cancelled' then raise exception 'Payment already cancelled'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'Cancellation reason is required'; end if;
  for r in select * from allocations where source_type = 'payment' and source_id = p_id loop
    delete from allocations where id = r.id;
    perform refresh_invoice_status(r.invoice_id);
  end loop;
  perform _reverse_journal(v.journal_id, v.pay_date, 'Cancelled ' || v.voucher_no || ': ' || p_reason);
  update bank_statement_lines set status = 'unmatched', matched_type = null, matched_id = null, matched_at = null
   where id = v.bank_line_id;
  update payments set status = 'cancelled', allocated_amount = 0, bank_line_id = null,
         cancel_reason = p_reason, cancelled_at = now(), updated_at = now() where id = p_id;
end $$;

-- ---------------------------------------------------------------------
-- Direct expenses (no purchase bill)
-- ---------------------------------------------------------------------
create or replace function save_expense(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid := ju(p, 'id'); v_req uuid := ju(p, 'client_request_id'); v_date date := jd(p, 'exp_date');
  v_amt numeric := jn(p, 'amount'); v_rate numeric := coalesce(jn(p, 'gst_rate'), 0);
  v_igst boolean := jb(p, 'is_igst', false); v_itc boolean := jb(p, 'itc_eligible', false);
  v_status text := coalesce(jt(p, 'payment_status'), 'paid');
  v_cat expense_categories%rowtype; v_acc accounts%rowtype; v_old expenses%rowtype;
  v_tax numeric; v_c numeric := 0; v_s numeric := 0; v_i numeric := 0; v_total numeric;
  v_vno text; v_je uuid; v_credit uuid;
begin
  perform require_writer();
  if v_id is null and v_req is not null then
    select id, voucher_no into v_id, v_vno from expenses where client_request_id = v_req;
    if found then return jsonb_build_object('id', v_id, 'voucher_no', v_vno, 'duplicate', true); end if;
    v_id := null;
  end if;
  if v_date is null then raise exception 'Expense date is required'; end if;
  if coalesce(v_amt, 0) <= 0 then raise exception 'Amount must be greater than zero'; end if;
  if jt(p, 'paid_to') is null then raise exception 'Paid To is required'; end if;
  if v_rate not in (0, 0.25, 3, 5, 12, 18, 28) then raise exception 'Invalid GST rate'; end if;
  select * into v_cat from expense_categories where id = ju(p, 'category_id');
  if not found then raise exception 'Please select an expense category'; end if;
  if v_status = 'paid' then
    select * into v_acc from accounts where id = ju(p, 'account_id');
    if not found or v_acc.subtype not in ('cash', 'bank') then raise exception 'Please select the cash/bank account used'; end if;
    v_credit := v_acc.id;
  elsif v_status = 'payable' then
    v_credit := acc('2100');
  else raise exception 'Invalid payment status'; end if;

  v_tax := round(v_amt * v_rate / 100, 2);
  if v_igst then v_i := v_tax; else v_c := round(v_tax / 2, 2); v_s := v_tax - v_c; end if;
  v_total := v_amt + v_tax;

  if v_id is not null then
    select * into v_old from expenses where id = v_id for update;
    if not found then raise exception 'Expense not found'; end if;
    if v_old.status <> 'active' then raise exception 'Cancelled expense cannot be edited'; end if;
    if v_old.settle_journal_id is not null then raise exception 'This payable expense is already settled. Cancel and re-enter it instead.'; end if;
    perform _delete_journals('expense', v_id);
    v_vno := v_old.voucher_no;
  else
    v_vno := next_voucher_no('expense', v_date);
    insert into expenses (voucher_no, exp_date, category_id, paid_to, amount, client_request_id)
    values (v_vno, v_date, v_cat.id, jt(p, 'paid_to'), v_amt, v_req) returning id into v_id;
  end if;

  update expenses set exp_date = v_date, category_id = v_cat.id, paid_to = jt(p, 'paid_to'),
    party_id = ju(p, 'party_id'), description = jt(p, 'description'), bill_no = jt(p, 'bill_no'),
    amount = v_amt, gst_rate = v_rate, is_igst = v_igst, cgst = v_c, sgst = v_s, igst = v_i,
    itc_eligible = v_itc and v_tax > 0, total = v_total, payment_status = v_status,
    account_id = case when v_status = 'paid' then v_acc.id end,
    mode = case when v_status = 'paid' then coalesce(jt(p, 'mode'), 'cash') end,
    reference_no = jt(p, 'reference_no'), remarks = jt(p, 'remarks'), updated_at = now()
  where id = v_id;

  v_je := _new_journal(v_date, v_vno, 'expense', v_id, v_cat.name || ' - ' || jt(p, 'paid_to')
          || coalesce(' : ' || jt(p, 'description'), ''));
  if v_itc and v_tax > 0 then
    perform _jl(v_je, v_cat.account_id, v_amt);
    perform _jl(v_je, acc('1400'), v_c);
    perform _jl(v_je, acc('1401'), v_s);
    perform _jl(v_je, acc('1402'), v_i);
  else
    perform _jl(v_je, v_cat.account_id, v_total);
  end if;
  perform _jl(v_je, v_credit, -v_total);
  update expenses set journal_id = v_je where id = v_id;

  if ju(p, 'bank_line_id') is not null then
    perform link_bank_line(ju(p, 'bank_line_id'), 'expense', v_id);
  end if;
  return jsonb_build_object('id', v_id, 'voucher_no', v_vno, 'total', v_total);
end $$;

create or replace function settle_expense(p_id uuid, p_account uuid, p_date date, p_mode text, p_ref text) returns void
language plpgsql security definer set search_path = public as $$
declare v expenses%rowtype; v_acc accounts%rowtype; v_je uuid;
begin
  perform require_writer();
  select * into v from expenses where id = p_id for update;
  if not found or v.status <> 'active' then raise exception 'Expense not found'; end if;
  if v.payment_status <> 'payable' or v.settle_journal_id is not null then raise exception 'Expense is not pending payment'; end if;
  select * into v_acc from accounts where id = p_account;
  if not found or v_acc.subtype not in ('cash', 'bank') then raise exception 'Select a cash/bank account'; end if;
  v_je := _new_journal(coalesce(p_date, current_date), v.voucher_no, 'expense_settle', v.id, 'Payment of expense to ' || v.paid_to);
  perform _jl(v_je, acc('2100'), v.total);
  perform _jl(v_je, v_acc.id, -v.total);
  update expenses set settle_journal_id = v_je, settled_on = coalesce(p_date, current_date),
         settled_account_id = v_acc.id, mode = p_mode, reference_no = coalesce(nullif(p_ref, ''), reference_no),
         payment_status = 'paid', updated_at = now() where id = p_id;
end $$;

create or replace function cancel_expense(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare v expenses%rowtype;
begin
  perform require_writer();
  select * into v from expenses where id = p_id for update;
  if not found then raise exception 'Expense not found'; end if;
  if v.status = 'cancelled' then raise exception 'Expense already cancelled'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'Cancellation reason is required'; end if;
  perform _reverse_journal(v.journal_id, v.exp_date, 'Cancelled ' || v.voucher_no || ': ' || p_reason);
  perform _reverse_journal(v.settle_journal_id, v.settled_on, 'Cancelled ' || v.voucher_no || ': ' || p_reason);
  update bank_statement_lines set status = 'unmatched', matched_type = null, matched_id = null, matched_at = null
   where id = v.bank_line_id;
  update expenses set status = 'cancelled', bank_line_id = null, cancel_reason = p_reason,
         cancelled_at = now(), updated_at = now() where id = p_id;
end $$;

-- ---------------------------------------------------------------------
-- Contra: bank-to-bank transfer, cash deposit, cash withdrawal
-- ---------------------------------------------------------------------
create or replace function save_transfer(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid := ju(p, 'id'); v_req uuid := ju(p, 'client_request_id'); v_date date := jd(p, 'tr_date');
  v_amt numeric := jn(p, 'amount'); v_from accounts%rowtype; v_to accounts%rowtype; v_old transfers%rowtype;
  v_vno text; v_je uuid; v_kind text;
begin
  perform require_writer();
  if v_id is null and v_req is not null then
    select id, voucher_no into v_id, v_vno from transfers where client_request_id = v_req;
    if found then return jsonb_build_object('id', v_id, 'voucher_no', v_vno, 'duplicate', true); end if;
    v_id := null;
  end if;
  if v_date is null then raise exception 'Date is required'; end if;
  if coalesce(v_amt, 0) <= 0 then raise exception 'Amount must be greater than zero'; end if;
  select * into v_from from accounts where id = ju(p, 'from_account_id');
  select * into v_to from accounts where id = ju(p, 'to_account_id');
  if v_from.id is null or v_to.id is null or v_from.subtype not in ('cash', 'bank') or v_to.subtype not in ('cash', 'bank') then
    raise exception 'Select valid cash/bank accounts';
  end if;
  if v_from.id = v_to.id then raise exception 'From and To accounts must be different'; end if;
  v_kind := case when v_from.subtype = 'cash' and v_to.subtype = 'bank' then 'deposit'
                 when v_from.subtype = 'bank' and v_to.subtype = 'cash' then 'withdrawal' else 'transfer' end;
  if v_id is not null then
    select * into v_old from transfers where id = v_id for update;
    if not found or v_old.status <> 'active' then raise exception 'Transfer not found or cancelled'; end if;
    perform _delete_journals('transfer', v_id);
    v_vno := v_old.voucher_no;
    update transfers set tr_date = v_date, kind = v_kind, from_account_id = v_from.id, to_account_id = v_to.id,
      amount = v_amt, mode = jt(p, 'mode'), reference_no = jt(p, 'reference_no'), notes = jt(p, 'notes') where id = v_id;
  else
    v_vno := next_voucher_no('transfer', v_date);
    insert into transfers (voucher_no, tr_date, kind, from_account_id, to_account_id, amount, mode, reference_no, notes, client_request_id)
    values (v_vno, v_date, v_kind, v_from.id, v_to.id, v_amt, jt(p, 'mode'), jt(p, 'reference_no'), jt(p, 'notes'), v_req)
    returning id into v_id;
  end if;
  v_je := _new_journal(v_date, v_vno, 'transfer', v_id, initcap(v_kind) || ': ' || v_from.name || ' -> ' || v_to.name);
  perform _jl(v_je, v_to.id, v_amt);
  perform _jl(v_je, v_from.id, -v_amt);
  update transfers set journal_id = v_je where id = v_id;
  if ju(p, 'bank_line_id') is not null then
    perform link_bank_line(ju(p, 'bank_line_id'), 'transfer', v_id);
  end if;
  return jsonb_build_object('id', v_id, 'voucher_no', v_vno);
end $$;

create or replace function cancel_transfer(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare v transfers%rowtype;
begin
  perform require_writer();
  select * into v from transfers where id = p_id for update;
  if not found or v.status = 'cancelled' then raise exception 'Transfer not found or already cancelled'; end if;
  perform _reverse_journal(v.journal_id, v.tr_date, 'Cancelled ' || v.voucher_no || ': ' || coalesce(p_reason, ''));
  update bank_statement_lines set status = 'unmatched', matched_type = null, matched_id = null, matched_at = null
   where id = v.bank_line_id;
  update transfers set status = 'cancelled', bank_line_id = null, cancelled_at = now(),
         notes = coalesce(notes, '') || ' [Cancelled: ' || coalesce(p_reason, '') || ']' where id = p_id;
end $$;

-- ---------------------------------------------------------------------
-- Manual journal voucher (capital, drawings, loans, depreciation, adjustments)
-- ---------------------------------------------------------------------
create or replace function save_journal_voucher(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_req uuid := ju(p, 'client_request_id'); v_date date := jd(p, 'jv_date'); v_id uuid; v_vno text;
  v_je uuid; v_l jsonb; v_dr numeric := 0; v_cr numeric := 0; v_n int := 0;
begin
  perform require_writer();
  if v_req is not null then
    select id, voucher_no into v_id, v_vno from manual_journals where client_request_id = v_req;
    if found then return jsonb_build_object('id', v_id, 'voucher_no', v_vno, 'duplicate', true); end if;
  end if;
  if v_date is null then raise exception 'Date is required'; end if;
  for v_l in select * from jsonb_array_elements(coalesce(p->'lines', '[]'::jsonb)) loop
    if coalesce(jn(v_l, 'debit'), 0) < 0 or coalesce(jn(v_l, 'credit'), 0) < 0 then raise exception 'Amounts cannot be negative'; end if;
    if coalesce(jn(v_l, 'debit'), 0) > 0 and coalesce(jn(v_l, 'credit'), 0) > 0 then raise exception 'A line cannot have both debit and credit'; end if;
    if coalesce(jn(v_l, 'debit'), 0) + coalesce(jn(v_l, 'credit'), 0) > 0 then
      if not exists (select 1 from accounts where id = ju(v_l, 'account_id')) then raise exception 'Invalid account in journal line'; end if;
      v_n := v_n + 1;
    end if;
    v_dr := v_dr + coalesce(jn(v_l, 'debit'), 0); v_cr := v_cr + coalesce(jn(v_l, 'credit'), 0);
  end loop;
  if v_n < 2 then raise exception 'A journal needs at least two lines'; end if;
  if round(v_dr, 2) <> round(v_cr, 2) then raise exception 'Debit total (%) must equal credit total (%)', v_dr, v_cr; end if;
  v_vno := next_voucher_no('journal', v_date);
  insert into manual_journals (voucher_no, jv_date, narration, total, client_request_id)
  values (v_vno, v_date, jt(p, 'narration'), v_dr, v_req) returning id into v_id;
  v_je := _new_journal(v_date, v_vno, 'journal', v_id, jt(p, 'narration'));
  for v_l in select * from jsonb_array_elements(p->'lines') loop
    perform _jl(v_je, ju(v_l, 'account_id'), coalesce(jn(v_l, 'debit'), 0) - coalesce(jn(v_l, 'credit'), 0), jt(v_l, 'narration'));
  end loop;
  update manual_journals set journal_id = v_je where id = v_id;
  return jsonb_build_object('id', v_id, 'voucher_no', v_vno);
end $$;

create or replace function cancel_journal_voucher(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare v manual_journals%rowtype;
begin
  perform require_writer();
  select * into v from manual_journals where id = p_id for update;
  if not found or v.status = 'cancelled' then raise exception 'Journal not found or already cancelled'; end if;
  perform _reverse_journal(v.journal_id, v.jv_date, 'Cancelled ' || v.voucher_no || ': ' || coalesce(p_reason, ''));
  update manual_journals set status = 'cancelled' where id = p_id;
end $$;

-- ---------------------------------------------------------------------
-- Stock adjustment
-- ---------------------------------------------------------------------
create or replace function stock_adjust(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_item items%rowtype; v_qty numeric := jn(p, 'qty'); v_date date := coalesce(jd(p, 'move_date'), current_date); v_vno text; v_id uuid;
begin
  perform require_writer();
  select * into v_item from items where id = ju(p, 'item_id');
  if not found then raise exception 'Item not found'; end if;
  if v_item.item_type <> 'goods' then raise exception 'Stock cannot be adjusted for a service item'; end if;
  if coalesce(v_qty, 0) = 0 then raise exception 'Adjustment quantity cannot be zero'; end if;
  if jt(p, 'remarks') is null then raise exception 'Reason/remarks required for stock adjustment'; end if;
  v_vno := next_voucher_no('stock_adj', v_date);
  insert into stock_movements (item_id, move_date, qty, rate, source_type, voucher_no, remarks)
  values (v_item.id, v_date, v_qty, v_item.purchase_rate, 'adjustment', v_vno, jt(p, 'remarks')) returning id into v_id;
  return jsonb_build_object('id', v_id, 'voucher_no', v_vno);
end $$;

create or replace function delete_stock_adjustment(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_writer();
  delete from stock_movements where id = p_id and source_type = 'adjustment';
  if not found then raise exception 'Only manual stock adjustments can be deleted'; end if;
end $$;

-- ---------------------------------------------------------------------
-- Bank statement import & matching
-- ---------------------------------------------------------------------
create or replace function import_bank_lines(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_acc accounts%rowtype; v_stmt uuid; v_l jsonb; v_key text; v_hash text; v_seen jsonb := '{}'::jsonb; v_occ int;
  v_ins int := 0; v_dup int := 0; v_n int; v_min date; v_max date; v_dr numeric; v_cr numeric;
begin
  perform require_writer();
  select * into v_acc from accounts where id = ju(p, 'account_id');
  if not found or v_acc.subtype <> 'bank' then raise exception 'Select a bank account for this statement'; end if;
  if jsonb_typeof(p->'lines') is distinct from 'array' or jsonb_array_length(p->'lines') = 0 then
    raise exception 'No transactions found in statement';
  end if;
  insert into bank_statements (account_id, file_name, document_id) values (v_acc.id, jt(p, 'file_name'), ju(p, 'document_id'))
  returning id into v_stmt;
  for v_l in select * from jsonb_array_elements(p->'lines') loop
    v_dr := round(coalesce(jn(v_l, 'debit'), 0), 2); v_cr := round(coalesce(jn(v_l, 'credit'), 0), 2);
    if jd(v_l, 'txn_date') is null or (v_dr = 0 and v_cr = 0) then continue; end if;
    v_key := concat_ws('|', jd(v_l, 'txn_date'), v_dr, v_cr, coalesce(round(jn(v_l, 'balance'), 2)::text, ''),
                       lower(regexp_replace(coalesce(jt(v_l, 'description'), ''), '\s+', '', 'g')),
                       lower(coalesce(jt(v_l, 'utr'), jt(v_l, 'reference'), '')));
    v_occ := coalesce((v_seen->>v_key)::int, 0) + 1;
    v_seen := v_seen || jsonb_build_object(v_key, v_occ);
    v_hash := md5(v_key || '#' || v_occ);
    insert into bank_statement_lines (statement_id, account_id, txn_date, value_date, description, debit, credit, balance, utr, reference, line_hash)
    values (v_stmt, v_acc.id, jd(v_l, 'txn_date'), jd(v_l, 'value_date'), jt(v_l, 'description'), v_dr, v_cr,
            round(jn(v_l, 'balance'), 2), jt(v_l, 'utr'), jt(v_l, 'reference'), v_hash)
    on conflict (account_id, line_hash) do nothing;
    get diagnostics v_n = row_count;
    if v_n = 1 then v_ins := v_ins + 1; else v_dup := v_dup + 1; end if;
  end loop;
  select min(txn_date), max(txn_date) into v_min, v_max from bank_statement_lines where statement_id = v_stmt;
  update bank_statements set imported = v_ins, duplicates = v_dup, period_from = v_min, period_to = v_max where id = v_stmt;
  return jsonb_build_object('statement_id', v_stmt, 'imported', v_ins, 'duplicates', v_dup);
end $$;

create or replace function link_bank_line(p_line uuid, p_type text, p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare l bank_statement_lines%rowtype; v_ok boolean := false; v_existing uuid;
begin
  perform require_writer();
  select * into l from bank_statement_lines where id = p_line for update;
  if not found then raise exception 'Statement line not found'; end if;
  if l.status = 'matched' and (l.matched_type <> p_type or l.matched_id <> p_id) then
    raise exception 'Statement line is already matched to another entry';
  end if;
  if p_type = 'payment' then
    select bank_line_id into v_existing from payments where id = p_id;
    select true into v_ok from payments where id = p_id and status = 'active' and account_id = l.account_id
       and ((direction = 'in' and l.credit > 0 and amount = l.credit) or (direction = 'out' and l.debit > 0 and amount = l.debit));
    update payments set bank_line_id = p_line where id = p_id and coalesce(v_ok, false);
  elsif p_type = 'expense' then
    select bank_line_id into v_existing from expenses where id = p_id;
    select true into v_ok from expenses where id = p_id and status = 'active' and l.debit > 0 and total = l.debit
       and (account_id = l.account_id or settled_account_id = l.account_id);
    update expenses set bank_line_id = p_line where id = p_id and coalesce(v_ok, false);
  elsif p_type = 'transfer' then
    select bank_line_id into v_existing from transfers where id = p_id;
    select true into v_ok from transfers where id = p_id and status = 'active'
       and ((to_account_id = l.account_id and l.credit = amount) or (from_account_id = l.account_id and l.debit = amount));
    update transfers set bank_line_id = p_line where id = p_id and coalesce(v_ok, false);
  else
    raise exception 'Unknown match type %', p_type;
  end if;
  if not coalesce(v_ok, false) then
    raise exception 'Entry does not match this statement line (account, direction and amount must be identical)';
  end if;
  if v_existing is not null and v_existing <> p_line then
    raise exception 'That entry is already reconciled with another statement line';
  end if;
  update bank_statement_lines set status = 'matched', matched_type = p_type, matched_id = p_id, matched_at = now() where id = p_line;
end $$;

create or replace function unlink_bank_line(p_line uuid) returns void
language plpgsql security definer set search_path = public as $$
declare l bank_statement_lines%rowtype;
begin
  perform require_writer();
  select * into l from bank_statement_lines where id = p_line for update;
  if not found then raise exception 'Statement line not found'; end if;
  update payments set bank_line_id = null where bank_line_id = p_line;
  update expenses set bank_line_id = null where bank_line_id = p_line;
  update transfers set bank_line_id = null where bank_line_id = p_line;
  update bank_statement_lines set status = 'unmatched', matched_type = null, matched_id = null, matched_at = null where id = p_line;
end $$;

create or replace function set_bank_line_status(p_line uuid, p_status text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_writer();
  if p_status not in ('ignored', 'unmatched') then raise exception 'Invalid status'; end if;
  update bank_statement_lines set status = p_status where id = p_line and status <> 'matched';
  if not found then raise exception 'Matched lines must be unlinked first'; end if;
end $$;

create or replace function delete_bank_statement(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_writer();
  if exists (select 1 from bank_statement_lines where statement_id = p_id and status = 'matched') then
    raise exception 'Unlink matched lines before deleting this statement import';
  end if;
  delete from bank_statements where id = p_id;
end $$;

-- ---------------------------------------------------------------------
-- Service reports
-- ---------------------------------------------------------------------
create or replace function save_service_report(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_id uuid := ju(p, 'id'); v_req uuid := ju(p, 'client_request_id'); v_date date := jd(p, 'service_date');
  v_parts jsonb := '[]'::jsonb; v_l jsonb; v_ptot numeric := 0; v_amt numeric; v_no text; v_chg numeric := coalesce(jn(p, 'service_charges'), 0);
begin
  perform require_writer();
  if v_id is null and v_req is not null then
    select id, report_no into v_id, v_no from service_reports where client_request_id = v_req;
    if found then return jsonb_build_object('id', v_id, 'report_no', v_no, 'duplicate', true); end if;
    v_id := null;
  end if;
  if v_date is null then raise exception 'Service date is required'; end if;
  if not exists (select 1 from parties where id = ju(p, 'party_id')) then raise exception 'Select a customer'; end if;
  if v_chg < 0 then raise exception 'Charges cannot be negative'; end if;
  for v_l in select * from jsonb_array_elements(coalesce(p->'spare_parts', '[]'::jsonb)) loop
    if jt(v_l, 'name') is null then continue; end if;
    v_amt := round(coalesce(jn(v_l, 'qty'), 0) * coalesce(jn(v_l, 'rate'), 0), 2);
    v_parts := v_parts || jsonb_build_array(jsonb_build_object('item_id', ju(v_l, 'item_id'), 'name', jt(v_l, 'name'),
               'qty', coalesce(jn(v_l, 'qty'), 0), 'rate', coalesce(jn(v_l, 'rate'), 0), 'amount', v_amt));
    v_ptot := v_ptot + v_amt;
  end loop;
  if v_id is null then
    v_no := next_voucher_no('service', v_date);
    insert into service_reports (report_no, service_date, party_id, client_request_id) values (v_no, v_date, ju(p, 'party_id'), v_req)
    returning id into v_id;
  else
    select report_no into v_no from service_reports where id = v_id;
    if v_no is null then raise exception 'Service report not found'; end if;
  end if;
  update service_reports set service_date = v_date, party_id = ju(p, 'party_id'),
    machine_make = jt(p, 'machine_make'), machine_model = jt(p, 'machine_model'), serial_no = jt(p, 'serial_no'),
    machine_details = jt(p, 'machine_details'), running_hours = jt(p, 'running_hours'),
    complaint = jt(p, 'complaint'), work_performed = jt(p, 'work_performed'), technician = jt(p, 'technician'),
    spare_parts = v_parts, parts_total = v_ptot, service_charges = v_chg, total = v_ptot + v_chg,
    status = coalesce(jt(p, 'status'), status), customer_rep = jt(p, 'customer_rep'),
    signature_data = case when p ? 'signature_data' then jt(p, 'signature_data') else signature_data end, remarks = jt(p, 'remarks'), updated_at = now()
  where id = v_id;
  return jsonb_build_object('id', v_id, 'report_no', v_no);
end $$;

create or replace function link_service_invoice(p_report uuid, p_invoice uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_writer();
  update service_reports set invoice_id = p_invoice, status = 'billed', updated_at = now() where id = p_report;
end $$;

create or replace function delete_service_report(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_writer();
  if exists (select 1 from service_reports where id = p_id and invoice_id is not null) then
    raise exception 'Billed service report cannot be deleted';
  end if;
  update documents set entity_id = null, entity_type = null where entity_type = 'service_report' and entity_id = p_id;
  delete from service_reports where id = p_id;
end $$;

-- ---------------------------------------------------------------------
-- Safe deletion of master records (only when never used)
-- ---------------------------------------------------------------------
create or replace function delete_party(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v parties%rowtype;
begin
  perform require_writer();
  select * into v from parties where id = p_id for update;
  if not found then raise exception 'Party not found'; end if;
  if exists (select 1 from invoices where party_id = p_id) or exists (select 1 from payments where party_id = p_id)
     or exists (select 1 from service_reports where party_id = p_id) or exists (select 1 from expenses where party_id = p_id)
     or exists (select 1 from journal_lines l join journal_entries e on e.id = l.entry_id
                where l.account_id = v.account_id and e.source_type <> 'opening') then
    raise exception 'Party has transactions and cannot be deleted. Mark it inactive instead.';
  end if;
  delete from journal_entries where source_type = 'opening' and source_id = v.account_id;
  update documents set party_id = null where party_id = p_id;
  update parties set account_id = null where id = p_id;
  update accounts set party_id = null where id = v.account_id;
  delete from parties where id = p_id;
  delete from accounts where id = v.account_id;
end $$;

create or replace function delete_item(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_writer();
  if exists (select 1 from invoice_lines where item_id = p_id) or exists (select 1 from stock_movements where item_id = p_id) then
    raise exception 'Item has transactions and cannot be deleted. Mark it inactive instead.';
  end if;
  delete from items where id = p_id;
end $$;

create or replace function delete_account(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v accounts%rowtype;
begin
  perform require_writer();
  select * into v from accounts where id = p_id;
  if not found then raise exception 'Account not found'; end if;
  if v.is_system or v.party_id is not null then raise exception 'System/party accounts cannot be deleted here'; end if;
  if exists (select 1 from journal_lines l join journal_entries e on e.id = l.entry_id where l.account_id = p_id and e.source_type <> 'opening')
     or exists (select 1 from expense_categories where account_id = p_id) then
    raise exception 'Account has transactions and cannot be deleted. Mark it inactive instead.';
  end if;
  delete from journal_entries where source_type = 'opening' and source_id = p_id;
  delete from accounts where id = p_id;
end $$;

create or replace function add_expense_category(p_name text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_acc uuid; v_id uuid; v_code int;
begin
  perform require_writer();
  if coalesce(trim(p_name), '') = '' then raise exception 'Category name required'; end if;
  select coalesce(max(code::int), 6000) + 1 into v_code from accounts where code ~ '^6[0-9]{3}$';
  insert into accounts (code, name, type, subtype) values (v_code::text, trim(p_name), 'expense', 'indirect_expense')
  on conflict do nothing returning id into v_acc;
  if v_acc is null then select id into v_acc from accounts where lower(name) = lower(trim(p_name)); end if;
  insert into expense_categories (name, account_id) values (trim(p_name), v_acc) returning id into v_id;
  return v_id;
end $$;

-- >>>>> 03_reports.sql
-- =====================================================================
-- ADHYASHAKTI AIR TECHNOLOGY ERP — 03 REPORTS (all from posted journals)
-- =====================================================================

-- Balances per account: opening (before p_from), period Dr/Cr, closing. Dr is positive.
create or replace function account_balances(p_from date, p_to date)
returns table (account_id uuid, code text, name text, type text, subtype text, party_id uuid,
               opening numeric, debit numeric, credit numeric, closing numeric)
language sql stable security definer set search_path = public as $$
  select a.id, a.code, a.name, a.type, a.subtype, a.party_id,
         coalesce(sum(l.debit - l.credit) filter (where e.entry_date < p_from), 0) as opening,
         coalesce(sum(l.debit)  filter (where e.entry_date between p_from and p_to), 0) as debit,
         coalesce(sum(l.credit) filter (where e.entry_date between p_from and p_to), 0) as credit,
         coalesce(sum(l.debit - l.credit) filter (where e.entry_date <= p_to), 0) as closing
    from accounts a
    left join journal_lines l on l.account_id = a.id
    left join journal_entries e on e.id = l.entry_id
   where is_member()
   group by a.id
   order by a.type, a.code nulls last, a.name
$$;

-- Ledger with running balance (party ledger, cash book, bank book, general ledger)
create or replace function account_ledger(p_account uuid, p_from date, p_to date)
returns table (entry_id uuid, entry_date date, voucher_no text, source_type text, source_id uuid,
               narration text, particulars text, debit numeric, credit numeric, balance numeric)
language sql stable security definer set search_path = public as $$
  with op as (
    select coalesce(sum(l.debit - l.credit), 0) as bal
      from journal_lines l join journal_entries e on e.id = l.entry_id
     where l.account_id = p_account and e.entry_date < p_from
  ), rows as (
    select e.id as entry_id, e.entry_date, e.voucher_no, e.source_type, e.source_id, e.narration,
           (select string_agg(distinct a2.name, ', ') from journal_lines l2 join accounts a2 on a2.id = l2.account_id
             where l2.entry_id = e.id and l2.account_id <> p_account) as particulars,
           sum(l.debit) as debit, sum(l.credit) as credit, min(e.created_at) as created_at
      from journal_lines l join journal_entries e on e.id = l.entry_id
     where l.account_id = p_account and e.entry_date between p_from and p_to
     group by e.id
  )
  select null::uuid, p_from, null, 'opening', null::uuid, 'Opening Balance', null, null::numeric, null::numeric, (select bal from op)
   where is_member()
  union all
  select r.entry_id, r.entry_date, r.voucher_no, r.source_type, r.source_id, r.narration, r.particulars, r.debit, r.credit,
         (select bal from op) + sum(r.debit - r.credit) over (order by r.entry_date, r.created_at, r.entry_id)
    from rows r where is_member()
  order by 2, 10 nulls first
$$;

-- Day book: every journal line in the period
create or replace function day_book(p_from date, p_to date)
returns table (entry_id uuid, entry_date date, voucher_no text, source_type text, source_id uuid,
               narration text, is_reversal boolean, account_name text, debit numeric, credit numeric)
language sql stable security definer set search_path = public as $$
  select e.id, e.entry_date, e.voucher_no, e.source_type, e.source_id, e.narration, e.is_reversal,
         a.name, l.debit, l.credit
    from journal_entries e join journal_lines l on l.entry_id = e.id join accounts a on a.id = l.account_id
   where is_member() and e.entry_date between p_from and p_to
   order by e.entry_date, e.created_at, e.id, l.debit desc
$$;

-- Stock quantity on a date and value at current purchase rate
create or replace function stock_summary(p_to date)
returns table (item_id uuid, name text, sku text, category text, hsn text, unit text, item_type text,
               opening numeric, inward numeric, outward numeric, closing numeric,
               purchase_rate numeric, sale_rate numeric, value numeric, min_stock numeric, low_stock boolean)
language sql stable security definer set search_path = public as $$
  select i.id, i.name, i.sku, i.category, i.hsn, i.unit, i.item_type, i.opening_stock,
         coalesce(sum(m.qty) filter (where m.qty > 0), 0),
         coalesce(-sum(m.qty) filter (where m.qty < 0), 0),
         i.opening_stock + coalesce(sum(m.qty), 0),
         i.purchase_rate, i.sale_rate,
         round(greatest(i.opening_stock + coalesce(sum(m.qty), 0), 0) * i.purchase_rate, 2),
         i.min_stock,
         i.item_type = 'goods' and i.opening_stock + coalesce(sum(m.qty), 0) <= i.min_stock and i.min_stock > 0
    from items i left join stock_movements m on m.item_id = i.id and m.move_date <= p_to
   where is_member()
   group by i.id
   order by i.name
$$;

create or replace function stock_value(p_to date) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce(sum(value), 0) from stock_summary(p_to) where item_type = 'goods'
$$;

-- Profit & Loss (trading + P&L), periodic stock method
create or replace function _bal_rows(p_from date, p_to date) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(to_jsonb(b)), '[]'::jsonb) from account_balances(p_from, p_to) b
$$;

create or replace function profit_loss(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_rows jsonb; v_sales numeric; v_sret numeric; v_pur numeric; v_pret numeric; v_open numeric; v_close numeric;
  v_direct jsonb; v_direct_t numeric; v_ind jsonb; v_ind_t numeric; v_oinc jsonb; v_oinc_t numeric;
  v_gross numeric; v_net numeric;
begin
  perform require_member();
  v_rows := _bal_rows(p_from, p_to);
  select coalesce(sum(credit - debit) filter (where subtype = 'sales'), 0),
         coalesce(sum(debit - credit) filter (where subtype = 'sales_return'), 0),
         coalesce(sum(debit - credit) filter (where subtype = 'purchase'), 0),
         coalesce(sum(credit - debit) filter (where subtype = 'purchase_return'), 0)
    into v_sales, v_sret, v_pur, v_pret
    from jsonb_to_recordset(v_rows) as b(subtype text, debit numeric, credit numeric);
  v_open  := stock_value(p_from - 1);
  v_close := stock_value(p_to);
  select coalesce(jsonb_agg(jsonb_build_object('account_id', account_id, 'name', name, 'amount', debit - credit) order by name)
                  filter (where debit - credit <> 0), '[]'), coalesce(sum(debit - credit), 0)
    into v_direct, v_direct_t
    from jsonb_to_recordset(v_rows) as b(account_id uuid, name text, type text, subtype text, debit numeric, credit numeric)
   where type = 'expense' and subtype = 'direct_expense';
  select coalesce(jsonb_agg(jsonb_build_object('account_id', account_id, 'name', name, 'amount', debit - credit) order by name)
                  filter (where debit - credit <> 0), '[]'), coalesce(sum(debit - credit), 0)
    into v_ind, v_ind_t
    from jsonb_to_recordset(v_rows) as b(account_id uuid, name text, type text, subtype text, debit numeric, credit numeric)
   where type = 'expense' and subtype not in ('purchase', 'purchase_return', 'direct_expense');
  select coalesce(jsonb_agg(jsonb_build_object('account_id', account_id, 'name', name, 'amount', credit - debit) order by name)
                  filter (where credit - debit <> 0), '[]'), coalesce(sum(credit - debit), 0)
    into v_oinc, v_oinc_t
    from jsonb_to_recordset(v_rows) as b(account_id uuid, name text, type text, subtype text, debit numeric, credit numeric)
   where type = 'income' and subtype not in ('sales', 'sales_return');
  v_gross := (v_sales - v_sret) + v_close - v_open - (v_pur - v_pret) - v_direct_t;
  v_net := v_gross + v_oinc_t - v_ind_t;
  return jsonb_build_object(
    'from', p_from, 'to', p_to,
    'sales', v_sales, 'sales_returns', v_sret, 'net_sales', v_sales - v_sret,
    'purchases', v_pur, 'purchase_returns', v_pret, 'net_purchases', v_pur - v_pret,
    'opening_stock', v_open, 'closing_stock', v_close,
    'direct_expenses', v_direct, 'direct_total', v_direct_t,
    'cogs', v_open + (v_pur - v_pret) + v_direct_t - v_close,
    'gross_profit', v_gross,
    'other_income', v_oinc, 'other_income_total', v_oinc_t,
    'indirect_expenses', v_ind, 'indirect_total', v_ind_t,
    'net_profit', v_net);
end $$;

-- Balance sheet as on a date
create or replace function balance_sheet(p_to date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_rows jsonb; v_start date; v_stock_acct numeric; v_stock numeric; v_inc numeric; v_exp numeric; v_profit numeric;
  v_assets jsonb; v_liab jsonb; v_eq jsonb; v_ta numeric; v_tl numeric; v_te numeric; v_cur_profit numeric;
begin
  perform require_member();
  select books_start_date into v_start from company where id = 1;
  v_rows := _bal_rows(least(v_start, p_to), p_to);
  select coalesce(sum(closing) filter (where subtype = 'stock'), 0),
         coalesce(sum(-closing) filter (where type = 'income'), 0),
         coalesce(sum(closing) filter (where type = 'expense'), 0)
    into v_stock_acct, v_inc, v_exp
    from jsonb_to_recordset(v_rows) as b(type text, subtype text, closing numeric);
  v_stock := stock_value(p_to);
  v_profit := v_inc - v_exp + v_stock - v_stock_acct;     -- accumulated profit to date
  v_cur_profit := (profit_loss(greatest(fy_start(p_to), v_start), p_to)->>'net_profit')::numeric;

  with b as (select * from jsonb_to_recordset(v_rows) as x(name text, type text, subtype text, closing numeric)
              where type in ('asset', 'liability') and subtype <> 'stock'),
  g as (
    select case when subtype = 'cash' then 'Cash in Hand'
                when subtype = 'bank' then 'Bank Accounts'
                when subtype in ('receivable', 'payable') then 'Sundry Debtors'
                when subtype in ('gst_input', 'gst_output') then 'GST Input Credit / Tax Receivable'
                when subtype = 'fixed_asset' then 'Fixed Assets'
                else 'Other Current Assets' end as grp, name, closing as amt
      from b where closing > 0
    union all select 'Stock in Hand', 'Closing Stock (at purchase rate)', v_stock where v_stock <> 0
  )
  select coalesce(jsonb_agg(jsonb_build_object('group', grp, 'name', name, 'amount', amt) order by grp, name), '[]'),
         coalesce(sum(amt), 0) into v_assets, v_ta from g;

  with b as (select * from jsonb_to_recordset(v_rows) as x(name text, type text, subtype text, closing numeric)
              where type in ('asset', 'liability') and subtype <> 'stock'),
  g as (
    select case when subtype in ('receivable', 'payable') then 'Sundry Creditors'
                when subtype in ('gst_output', 'gst_input') then 'Duties & Taxes (GST Payable)'
                when subtype = 'expense_payable' then 'Expenses Payable'
                when subtype = 'loan' then 'Loans'
                when subtype in ('bank', 'cash') then 'Bank Overdraft / Negative Cash'
                else 'Other Liabilities' end as grp, name, -closing as amt
      from b where closing < 0
  )
  select coalesce(jsonb_agg(jsonb_build_object('group', grp, 'name', name, 'amount', amt) order by grp, name), '[]'),
         coalesce(sum(amt), 0) into v_liab, v_tl from g;

  with g as (
    select name, -closing as amt from jsonb_to_recordset(v_rows) as x(name text, type text, closing numeric)
     where type = 'equity' and closing <> 0
    union all select 'Profit & Loss (accumulated)', v_profit
  )
  select coalesce(jsonb_agg(jsonb_build_object('group', 'Capital & Reserves', 'name', name, 'amount', amt) order by name), '[]'),
         coalesce(sum(amt), 0) into v_eq, v_te from g;

  return jsonb_build_object('as_on', p_to, 'assets', v_assets, 'liabilities', v_liab, 'equity', v_eq,
    'total_assets', v_ta, 'total_liabilities', v_tl, 'total_equity', v_te,
    'profit_to_date', v_profit, 'current_year_profit', v_cur_profit,
    'difference', round(v_ta - v_tl - v_te, 2));
end $$;

-- GST summary by rate (outward, inward, expenses with ITC)
create or replace function gst_summary(p_from date, p_to date)
returns table (section text, gst_rate numeric, doc_count bigint, taxable numeric, cgst numeric, sgst numeric, igst numeric, total_tax numeric)
language sql stable security definer set search_path = public as $$
  select case i.doc_type when 'sale' then '1. Outward supplies (Sales)'
                         when 'sale_return' then '2. Less: Credit notes (Sales returns)'
                         when 'purchase' then '3. Inward supplies (Purchases - ITC)'
                         else '4. Less: Debit notes (Purchase returns)' end,
         l.gst_rate, count(distinct i.id), sum(l.taxable_value), sum(l.cgst), sum(l.sgst), sum(l.igst),
         sum(l.cgst + l.sgst + l.igst)
    from invoices i join invoice_lines l on l.invoice_id = i.id
   where is_member() and i.status <> 'cancelled' and i.doc_date between p_from and p_to
     and i.doc_type in ('sale', 'sale_return', 'purchase', 'purchase_return')
     and (i.doc_type in ('sale', 'sale_return') or i.itc_eligible)
   group by 1, 2
  union all
  select '5. Expenses with ITC', e.gst_rate, count(*), sum(e.amount), sum(e.cgst), sum(e.sgst), sum(e.igst), sum(e.cgst + e.sgst + e.igst)
    from expenses e
   where is_member() and e.status = 'active' and e.itc_eligible and e.exp_date between p_from and p_to
   group by 2
  order by 1, 2
$$;

create or replace function hsn_summary(p_from date, p_to date, p_side text)
returns table (hsn text, description text, unit text, qty numeric, taxable numeric, cgst numeric, sgst numeric, igst numeric, total numeric)
language sql stable security definer set search_path = public as $$
  select coalesce(l.hsn, '-'), min(l.description), min(l.unit),
         sum(case when i.doc_type like '%return' then -l.qty else l.qty end),
         sum(case when i.doc_type like '%return' then -l.taxable_value else l.taxable_value end),
         sum(case when i.doc_type like '%return' then -l.cgst else l.cgst end),
         sum(case when i.doc_type like '%return' then -l.sgst else l.sgst end),
         sum(case when i.doc_type like '%return' then -l.igst else l.igst end),
         sum(case when i.doc_type like '%return' then -l.total else l.total end)
    from invoices i join invoice_lines l on l.invoice_id = i.id
   where is_member() and i.status <> 'cancelled' and i.doc_date between p_from and p_to
     and i.doc_type in (case when p_side = 'sales' then 'sale' else 'purchase' end,
                        case when p_side = 'sales' then 'sale_return' else 'purchase_return' end)
   group by coalesce(l.hsn, '-')
   order by 1
$$;

-- Party balances (positive = receivable from party, negative = payable to party)
create or replace function party_balances(p_to date)
returns table (party_id uuid, name text, party_type text, phone text, gstin text, account_id uuid, balance numeric,
               pending_docs bigint, oldest_due date)
language sql stable security definer set search_path = public as $$
  select p.id, p.name, p.party_type, p.phone, p.gstin, p.account_id,
         coalesce((select sum(l.debit - l.credit) from journal_lines l join journal_entries e on e.id = l.entry_id
                    where l.account_id = p.account_id and e.entry_date <= p_to), 0),
         (select count(*) from invoices i where i.party_id = p.id and i.doc_type in ('sale', 'purchase')
             and i.status in ('open', 'partial')),
         (select min(coalesce(i.due_date, i.doc_date)) from invoices i where i.party_id = p.id
             and i.doc_type in ('sale', 'purchase') and i.status in ('open', 'partial'))
    from parties p where is_member()
   order by p.name
$$;

-- Dashboard figures
create or replace function dashboard_summary(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_pl jsonb; r jsonb;
begin
  perform require_member();
  v_pl := profit_loss(p_from, p_to);
  select jsonb_build_object(
    'revenue', (v_pl->>'net_sales')::numeric,
    'purchases', (v_pl->>'net_purchases')::numeric,
    'expenses', (v_pl->>'indirect_total')::numeric + (v_pl->>'direct_total')::numeric,
    'gross_profit', (v_pl->>'gross_profit')::numeric,
    'profit', (v_pl->>'net_profit')::numeric,
    'receivables', (select coalesce(sum(balance), 0) from party_balances(p_to) where balance > 0),
    'payables', (select coalesce(sum(-balance), 0) from party_balances(p_to) where balance < 0),
    'cash_balance', (select coalesce(sum(l.debit - l.credit), 0) from journal_lines l join journal_entries e on e.id = l.entry_id
                      join accounts a on a.id = l.account_id where a.subtype = 'cash' and e.entry_date <= p_to),
    'bank_balance', (select coalesce(sum(l.debit - l.credit), 0) from journal_lines l join journal_entries e on e.id = l.entry_id
                      join accounts a on a.id = l.account_id where a.subtype = 'bank' and e.entry_date <= p_to),
    'total_invoices', (select count(*) from invoices where doc_type = 'sale' and status <> 'cancelled' and doc_date between p_from and p_to),
    'invoice_value', (select coalesce(sum(grand_total), 0) from invoices where doc_type = 'sale' and status <> 'cancelled' and doc_date between p_from and p_to),
    'pending_invoices', (select count(*) from invoices where doc_type = 'sale' and status in ('open', 'partial')),
    'pending_amount', (select coalesce(sum(grand_total - paid_amount), 0) from invoices where doc_type = 'sale' and status in ('open', 'partial')),
    'overdue_invoices', (select count(*) from invoices where doc_type = 'sale' and status in ('open', 'partial') and due_date < current_date),
    'payment_in', (select coalesce(sum(amount), 0) from payments where direction = 'in' and status = 'active' and pay_date between p_from and p_to),
    'payment_out', (select coalesce(sum(amount), 0) from payments where direction = 'out' and status = 'active' and pay_date between p_from and p_to),
    'low_stock', (select count(*) from stock_summary(p_to) where low_stock),
    'unmatched_bank_lines', (select count(*) from bank_statement_lines where status = 'unmatched'),
    'gst_payable', (select coalesce(sum(-closing), 0) from account_balances(p_to, p_to) where subtype in ('gst_output', 'gst_input'))
  ) into r;
  return r;
end $$;

-- Monthly series for charts (FY containing p_date)
create or replace function monthly_summary(p_fy_start date)
returns table (month date, label text, sales numeric, purchases numeric, expenses numeric, profit numeric)
language plpgsql stable security definer set search_path = public as $$
declare m date; v jsonb;
begin
  perform require_member();
  for i in 0..11 loop
    m := (p_fy_start + make_interval(months => i))::date;
    v := profit_loss(m, (m + interval '1 month' - interval '1 day')::date);
    month := m; label := to_char(m, 'Mon YY');
    sales := (v->>'net_sales')::numeric;
    purchases := (v->>'net_purchases')::numeric;
    expenses := (v->>'indirect_total')::numeric + (v->>'direct_total')::numeric;
    profit := (v->>'net_profit')::numeric;
    return next;
  end loop;
end $$;

-- Book balance vs statement for reconciliation
create or replace function bank_reconciliation(p_account uuid, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_book numeric; v_stmt numeric; v_unrec_in numeric; v_unrec_out numeric; v_unmatched_cr numeric; v_unmatched_dr numeric;
begin
  perform require_member();
  select coalesce(sum(l.debit - l.credit), 0) into v_book from journal_lines l join journal_entries e on e.id = l.entry_id
   where l.account_id = p_account and e.entry_date <= p_to;
  select balance into v_stmt from bank_statement_lines where account_id = p_account and txn_date <= p_to and balance is not null
   order by txn_date desc, created_at desc limit 1;
  select coalesce(sum(amount) filter (where direction = 'in'), 0), coalesce(sum(amount) filter (where direction = 'out'), 0)
    into v_unrec_in, v_unrec_out from payments
   where account_id = p_account and status = 'active' and bank_line_id is null and pay_date <= p_to;
  select v_unrec_in + coalesce(sum(amount), 0) into v_unrec_in from transfers
   where to_account_id = p_account and status = 'active' and bank_line_id is null and tr_date <= p_to;
  select v_unrec_out + coalesce(sum(amount), 0) into v_unrec_out from transfers
   where from_account_id = p_account and status = 'active' and bank_line_id is null and tr_date <= p_to;
  select v_unrec_out + coalesce(sum(total), 0) into v_unrec_out from expenses
   where status = 'active' and bank_line_id is null and exp_date <= p_to
     and (account_id = p_account or settled_account_id = p_account);
  select coalesce(sum(credit), 0), coalesce(sum(debit), 0) into v_unmatched_cr, v_unmatched_dr
    from bank_statement_lines where account_id = p_account and status <> 'matched' and txn_date <= p_to;
  return jsonb_build_object('book_balance', v_book, 'statement_balance', v_stmt,
    'book_receipts_not_in_statement', v_unrec_in, 'book_payments_not_in_statement', v_unrec_out,
    'statement_credits_not_in_books', v_unmatched_cr, 'statement_debits_not_in_books', v_unmatched_dr);
end $$;

-- >>>>> 04_security.sql
-- =====================================================================
-- ADHYASHAKTI AIR TECHNOLOGY ERP — 04 SECURITY: RLS, GRANTS, AUDIT
-- Reading: any active user. Masters: admin/accountant directly.
-- Transactions & journals: ONLY through the posting functions (no direct writes),
-- so ledgers can never be edited out of balance from the browser.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Audit trail
-- ---------------------------------------------------------------------
create or replace function trg_audit() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_old jsonb; v_new jsonb;
begin
  if tg_op <> 'INSERT' then v_old := to_jsonb(old) - 'signature_data'; end if;
  if tg_op <> 'DELETE' then v_new := to_jsonb(new) - 'signature_data'; end if;
  insert into audit_log (table_name, record_id, action, old_data, new_data, user_id)
  values (tg_table_name, coalesce(v_new->>'id', v_old->>'id'), tg_op, v_old, v_new, auth.uid());
  return null;
end $$;

do $$
declare t text;
begin
  foreach t in array array['company','profiles','accounts','parties','items','invoices','payments','allocations',
                           'expenses','expense_categories','transfers','manual_journals','service_reports',
                           'documents','bank_statements','stock_movements']
  loop
    execute format('drop trigger if exists audit_%1$s on %1$I', t);
    execute format('create trigger audit_%1$s after insert or update or delete on %1$I for each row execute function trg_audit()', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['company','profiles','accounts','parties','items','stock_movements','voucher_series',
                           'voucher_sequences','journal_entries','journal_lines','invoices','invoice_lines','payments',
                           'allocations','expense_categories','expenses','transfers','manual_journals','bank_statements',
                           'bank_statement_lines','documents','service_reports','audit_log']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists %1$s_read on %1$I', t);
    execute format('create policy %1$s_read on %1$I for select to authenticated using (is_member())', t);
  end loop;
end $$;

-- profiles: everyone can see own row (to know if approved), admin manages users
drop policy if exists profiles_read on profiles;
create policy profiles_read on profiles for select to authenticated using (id = auth.uid() or is_member());
drop policy if exists profiles_admin_update on profiles;
create policy profiles_admin_update on profiles for update to authenticated using (is_admin()) with check (is_admin());

-- audit log: admin only
drop policy if exists audit_log_read on audit_log;
create policy audit_log_read on audit_log for select to authenticated using (is_admin());

-- company settings: admin
drop policy if exists company_write on company;
create policy company_write on company for update to authenticated using (is_admin()) with check (is_admin());

-- voucher prefixes: admin
drop policy if exists voucher_series_upd on voucher_series;
create policy voucher_series_upd on voucher_series for update to authenticated using (is_admin()) with check (is_admin());

-- masters writable by admin/accountant
do $$
declare t text;
begin
  foreach t in array array['parties','items','accounts','documents']
  loop
    execute format('drop policy if exists %1$s_ins on %1$I', t);
    execute format('drop policy if exists %1$s_upd on %1$I', t);
    execute format('create policy %1$s_ins on %1$I for insert to authenticated with check (can_write())', t);
    execute format('create policy %1$s_upd on %1$I for update to authenticated using (can_write()) with check (can_write())', t);
  end loop;
end $$;
drop policy if exists documents_del on documents;
create policy documents_del on documents for delete to authenticated using (can_write());
drop policy if exists expense_categories_upd on expense_categories;
create policy expense_categories_upd on expense_categories for update to authenticated using (can_write()) with check (can_write());

-- Direct account inserts may only create plain ledgers (bank/cash/other), never party/system ones
create or replace function trg_accounts_insert_guard() returns trigger language plpgsql as $$
begin
  if current_user = 'authenticated' and (new.is_system or new.party_id is not null or new.subtype in ('receivable','payable')) then
    raise exception 'Use the Party screen to create customer/supplier ledgers';
  end if;
  return new;
end $$;
drop trigger if exists accounts_insert_guard on accounts;
create trigger accounts_insert_guard before insert on accounts for each row execute function trg_accounts_insert_guard();

-- ---------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------
grant usage on schema public to authenticated;
grant select on all tables in schema public to authenticated;
grant insert, update on parties, items, accounts, documents, expense_categories, company, profiles to authenticated;
grant update on voucher_series to authenticated;
grant delete on documents to authenticated;
grant usage, select on all sequences in schema public to authenticated;

revoke all on all functions in schema public from public;
revoke all on all functions in schema public from anon;
grant execute on all functions in schema public to authenticated;
-- internal helpers are not callable from the API
revoke execute on function _new_journal(date, text, text, uuid, text), _jl(uuid, uuid, numeric, text),
  _delete_journals(text, uuid), _reverse_journal(uuid, date, text), _post_opening(uuid), _post_opening_stock(),
  _remove_invoice_effects(uuid), _post_invoice(uuid), _allocate(uuid, uuid, numeric, date),
  _remove_payment_effects(uuid), next_voucher_no(text, date), refresh_invoice_status(uuid)
  from authenticated;

-- >>>>> 05_storage.sql
-- =====================================================================
-- ADHYASHAKTI AIR TECHNOLOGY ERP — 05 DOCUMENT STORAGE (Supabase Storage)
-- Private bucket; files are read through short-lived signed URLs.
-- =====================================================================
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('documents', 'documents', false, 26214400,
        array['application/pdf','image/png','image/jpeg','image/webp','image/heic',
              'text/csv','application/vnd.ms-excel',
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
              'application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "aat docs read" on storage.objects;
create policy "aat docs read" on storage.objects for select to authenticated
  using (bucket_id = 'documents' and public.is_member());

drop policy if exists "aat docs insert" on storage.objects;
create policy "aat docs insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'documents' and public.can_write());

drop policy if exists "aat docs delete" on storage.objects;
create policy "aat docs delete" on storage.objects for delete to authenticated
  using (bucket_id = 'documents' and public.can_write());

-- >>>>> 06_seed.sql
-- =====================================================================
-- ADHYASHAKTI AIR TECHNOLOGY ERP — 06 MASTER SETUP (no dummy transactions)
-- Chart of accounts, voucher series, expense categories. Safe to re-run.
-- =====================================================================
insert into voucher_series (kind, prefix, label) values
  ('sale',             'AAT',  'Sales Invoice'),
  ('sale_return',      'CN',   'Credit Note / Sales Return'),
  ('purchase',         'PUR',  'Purchase Bill'),
  ('purchase_return',  'DN',   'Debit Note / Purchase Return'),
  ('quotation',        'QT',   'Quotation'),
  ('delivery_challan', 'DC',   'Delivery Challan'),
  ('payment_in',       'RCT',  'Receipt Voucher'),
  ('payment_out',      'PMT',  'Payment Voucher'),
  ('expense',          'EXP',  'Expense Voucher'),
  ('transfer',         'CTR',  'Contra Voucher'),
  ('journal',          'JV',   'Journal Voucher'),
  ('stock_adj',        'ADJ',  'Stock Adjustment'),
  ('service',          'SR',   'Service Report')
on conflict (kind) do nothing;

insert into accounts (code, name, type, subtype, is_system) values
  ('1000', 'Cash in Hand',                 'asset',     'cash',            true),
  ('1300', 'Stock in Hand',                'asset',     'stock',           true),
  ('1400', 'Input CGST',                   'asset',     'gst_input',       true),
  ('1401', 'Input SGST',                   'asset',     'gst_input',       true),
  ('1402', 'Input IGST',                   'asset',     'gst_input',       true),
  ('1500', 'Advances & Deposits',          'asset',     'current_asset',   true),
  ('1600', 'Furniture & Equipment',        'asset',     'fixed_asset',     true),
  ('1610', 'Vehicles',                     'asset',     'fixed_asset',     true),
  ('2000', 'Output CGST',                  'liability', 'gst_output',      true),
  ('2001', 'Output SGST',                  'liability', 'gst_output',      true),
  ('2002', 'Output IGST',                  'liability', 'gst_output',      true),
  ('2010', 'TDS Payable',                  'liability', 'duties_taxes',    true),
  ('2100', 'Expenses Payable',             'liability', 'expense_payable', true),
  ('2200', 'Loans (Liability)',            'liability', 'loan',            true),
  ('3000', 'Capital Account',              'equity',    'capital',         true),
  ('3100', 'Opening Balance Equity',       'equity',    'opening_equity',  true),
  ('3200', 'Drawings',                     'equity',    'drawings',        true),
  ('4000', 'Sales',                        'income',    'sales',           true),
  ('4010', 'Sales Returns',                'income',    'sales_return',    true),
  ('4100', 'Other Income',                 'income',    'other_income',    true),
  ('4110', 'Interest Received',            'income',    'other_income',    true),
  ('4120', 'Discount Received',            'income',    'other_income',    true),
  ('5000', 'Purchases',                    'expense',   'purchase',        true),
  ('5010', 'Purchase Returns',             'expense',   'purchase_return', true),
  ('5100', 'Freight Inward',               'expense',   'direct_expense',  true),
  ('5900', 'Round Off',                    'expense',   'round_off',       true),
  ('5910', 'Discount Allowed',             'expense',   'indirect_expense',true),
  ('5920', 'Depreciation',                 'expense',   'indirect_expense',true)
on conflict do nothing;

-- Expense categories (each with its own ledger)
do $$
declare r record; v_acc uuid;
begin
  for r in select * from (values
    ('6001','Electricity'),('6002','Telephone'),('6003','Internet'),('6004','Rent'),('6005','Salary'),
    ('6006','Petrol'),('6007','Diesel'),('6008','Transport'),('6009','Repair'),('6010','Maintenance'),
    ('6011','Travelling'),('6012','Bank Charges'),('6013','Office Expenses'),('6014','Other Expenses')) as t(code, name)
  loop
    insert into accounts (code, name, type, subtype, is_system)
    values (r.code, r.name || ' Expense', 'expense', 'indirect_expense', true)
    on conflict do nothing;
    select id into v_acc from accounts where code = r.code;
    insert into expense_categories (name, account_id) values (r.name, v_acc) on conflict (name) do nothing;
  end loop;
end $$;

-- >>>>> 07_upgrade.sql
-- =====================================================================
-- ADHYASHAKTI AIR TECHNOLOGY ERP — 07 UPGRADE (Dec 2026)
--  * Admin panel: user list with login info, role/access changes, last-admin guard
--  * Bulk Payment In / Payment Out / Expense / Transfer entry from bank statement lines
--  * FIFO auto-adjustment of payments against oldest pending bills
-- Safe to run on an existing database (run after 01..06) and safe to re-run.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Users & access
-- ---------------------------------------------------------------------
create or replace function trg_profiles_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' then
    if old.role = 'admin' and old.active and (new.role <> 'admin' or not new.active)
       and not exists (select 1 from profiles where id <> old.id and role = 'admin' and active) then
      raise exception 'At least one active Admin is required. Make another user Admin first.';
    end if;
    return new;
  else
    if old.role = 'admin' and old.active
       and not exists (select 1 from profiles where id <> old.id and role = 'admin' and active) then
      raise exception 'The last active Admin cannot be removed.';
    end if;
    return old;
  end if;
end $$;
drop trigger if exists profiles_guard on profiles;
create trigger profiles_guard before update or delete on profiles
  for each row execute function trg_profiles_guard();

-- Full user list for the admin panel (includes login / email-confirmation info)
create or replace function admin_list_users()
returns table (id uuid, email text, full_name text, role text, active boolean, created_at timestamptz,
               last_sign_in_at timestamptz, email_confirmed_at timestamptz)
language plpgsql stable security definer set search_path = public, auth as $$
begin
  if not is_admin() then raise exception 'Only an Admin can manage users'; end if;
  return query
    select p.id, coalesce(u.email::text, p.email), p.full_name, p.role, p.active, p.created_at,
           u.last_sign_in_at, u.email_confirmed_at
      from profiles p left join auth.users u on u.id = p.id
     order by p.created_at;
end $$;

-- Change role / access / name of a user
create or replace function admin_set_user(p_id uuid, p_role text, p_active boolean, p_full_name text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Only an Admin can manage users'; end if;
  if p_role not in ('admin', 'accountant', 'viewer') then raise exception 'Invalid role'; end if;
  update profiles set role = p_role, active = p_active,
         full_name = coalesce(nullif(trim(p_full_name), ''), full_name)
   where id = p_id;
  if not found then raise exception 'User not found'; end if;
end $$;

-- Remove a user's access completely (login account stays in Supabase Auth but can do nothing)
create or replace function admin_remove_user(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Only an Admin can manage users'; end if;
  if p_id = auth.uid() then raise exception 'You cannot remove your own user'; end if;
  delete from profiles where id = p_id;
end $$;

-- Admin overview numbers
create or replace function admin_overview() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_tb numeric;
begin
  if not is_admin() then raise exception 'Only an Admin can view this'; end if;
  select coalesce(sum(debit) - sum(credit), 0) into v_tb from journal_lines;
  return jsonb_build_object(
    'users', (select count(*) from profiles), 'active_users', (select count(*) from profiles where active),
    'admins', (select count(*) from profiles where active and role = 'admin'),
    'pending_users', (select count(*) from profiles where not active),
    'parties', (select count(*) from parties), 'items', (select count(*) from items),
    'invoices', (select count(*) from invoices where doc_type = 'sale'), 'purchases', (select count(*) from invoices where doc_type = 'purchase'),
    'payments', (select count(*) from payments), 'expenses', (select count(*) from expenses),
    'documents', (select count(*) from documents), 'journal_entries', (select count(*) from journal_entries),
    'unbalanced_entries', (select count(*) from (select entry_id from journal_lines group by entry_id having sum(debit) <> sum(credit)) x),
    'trial_balance_difference', v_tb,
    'bank_lines_pending', (select count(*) from bank_statement_lines where status = 'unmatched'),
    'last_activity', (select max(at) from audit_log));
end $$;

-- ---------------------------------------------------------------------
-- FIFO adjustment of a payment against the party's oldest pending bills
-- ---------------------------------------------------------------------
create or replace function _auto_allocate(p_payment uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v payments%rowtype; r record; v_left numeric; v_amt numeric;
begin
  select * into v from payments where id = p_payment;
  v_left := v.amount - v.allocated_amount;
  for r in select id, grand_total - paid_amount as bal from invoices
            where party_id = v.party_id and status in ('open', 'partial')
              and doc_type = any (case when v.direction = 'in' then array['sale', 'purchase_return'] else array['purchase', 'sale_return'] end)
            order by coalesce(due_date, doc_date), doc_date, doc_no loop
    exit when v_left <= 0;
    v_amt := least(v_left, r.bal);
    if v_amt > 0 then
      perform _allocate(p_payment, r.id, v_amt, v.pay_date);
      v_left := v_left - v_amt;
    end if;
  end loop;
end $$;

-- save_payment: same as before + optional "auto_allocate": true
create or replace function save_payment(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid := ju(p, 'id'); v_req uuid := ju(p, 'client_request_id'); v_dir text := jt(p, 'direction');
  v_amt numeric := jn(p, 'amount'); v_date date := jd(p, 'pay_date');
  v_ref text := jt(p, 'reference_no'); v_party parties%rowtype; v_acc accounts%rowtype; v_old payments%rowtype;
  v_vno text; v_je uuid; v_a jsonb; v_n int := 0;
begin
  perform require_writer();
  if v_dir not in ('in', 'out') then raise exception 'Invalid payment direction'; end if;
  if v_id is null and v_req is not null then
    select id, voucher_no into v_id, v_vno from payments where client_request_id = v_req;
    if found then return jsonb_build_object('id', v_id, 'voucher_no', v_vno, 'duplicate', true); end if;
    v_id := null;
  end if;
  if v_date is null then raise exception 'Payment date is required'; end if;
  if coalesce(v_amt, 0) <= 0 then raise exception 'Amount must be greater than zero'; end if;
  select * into v_party from parties where id = ju(p, 'party_id');
  if not found then raise exception 'Please select a party'; end if;
  select * into v_acc from accounts where id = ju(p, 'account_id');
  if not found or v_acc.subtype not in ('cash', 'bank') or not v_acc.active then
    raise exception 'Please select an active cash or bank account';
  end if;
  if v_ref is not null and not jb(p, 'allow_duplicate_ref', false) and exists (
       select 1 from payments where direction = v_dir and status = 'active'
          and lower(reference_no) = lower(v_ref) and id is distinct from v_id) then
    raise exception 'DUPLICATE_REFERENCE: a payment with reference % already exists', v_ref;
  end if;

  if v_id is not null then
    select * into v_old from payments where id = v_id for update;
    if not found then raise exception 'Payment not found'; end if;
    if v_old.status <> 'active' then raise exception 'Cancelled payment cannot be edited'; end if;
    if v_old.direction <> v_dir then raise exception 'Direction cannot be changed'; end if;
    perform _remove_payment_effects(v_id);
    v_vno := v_old.voucher_no;
    update payments set pay_date = v_date, party_id = v_party.id, account_id = v_acc.id,
      mode = coalesce(jt(p, 'mode'), 'bank'), reference_no = v_ref, cheque_no = jt(p, 'cheque_no'),
      cheque_date = jd(p, 'cheque_date'), amount = v_amt, notes = jt(p, 'notes'), updated_at = now()
    where id = v_id;
  else
    v_vno := next_voucher_no(case when v_dir = 'in' then 'payment_in' else 'payment_out' end, v_date);
    insert into payments (direction, voucher_no, pay_date, party_id, account_id, mode, reference_no,
                          cheque_no, cheque_date, amount, notes, client_request_id)
    values (v_dir, v_vno, v_date, v_party.id, v_acc.id, coalesce(jt(p, 'mode'), 'bank'), v_ref,
            jt(p, 'cheque_no'), jd(p, 'cheque_date'), v_amt, jt(p, 'notes'), v_req)
    returning id into v_id;
  end if;

  v_je := _new_journal(v_date, v_vno, 'payment_' || v_dir, v_id,
          case when v_dir = 'in' then 'Received from ' else 'Paid to ' end || v_party.name
          || coalesce(' via ' || jt(p, 'mode'), '') || coalesce(' Ref ' || v_ref, ''));
  if v_dir = 'in' then
    perform _jl(v_je, v_acc.id, v_amt);
    perform _jl(v_je, v_party.account_id, -v_amt);
  else
    perform _jl(v_je, v_party.account_id, v_amt);
    perform _jl(v_je, v_acc.id, -v_amt);
  end if;
  update payments set journal_id = v_je where id = v_id;

  for v_a in select * from jsonb_array_elements(coalesce(p->'allocations', '[]'::jsonb)) loop
    if coalesce(jn(v_a, 'amount'), 0) > 0 then v_n := v_n + 1; end if;
    perform _allocate(v_id, ju(v_a, 'invoice_id'), jn(v_a, 'amount'), v_date);
  end loop;
  if v_n = 0 and jb(p, 'auto_allocate', false) then
    perform _auto_allocate(v_id);
  end if;

  if ju(p, 'bank_line_id') is not null then
    perform link_bank_line(ju(p, 'bank_line_id'), 'payment', v_id);
  end if;
  select voucher_no into v_vno from payments where id = v_id;
  return jsonb_build_object('id', v_id, 'voucher_no', v_vno,
    'allocated', (select allocated_amount from payments where id = v_id));
end $$;

-- ---------------------------------------------------------------------
-- Bulk posting of bank statement lines (each line in its own savepoint:
-- one bad line never blocks the others; a posted line can never post twice)
-- items: [{ line_id, action: payment_in|payment_out|expense|transfer|match|ignore,
--           party_id, invoice_id, auto_allocate, category_id, paid_to, other_account_id,
--           mode, notes, match_type, match_id }]
-- ---------------------------------------------------------------------
create or replace function _guess_mode(p_desc text) returns text language sql immutable as $$
  select case when p_desc ~* 'UPI' then 'upi' when p_desc ~* 'RTGS' then 'rtgs' when p_desc ~* 'IMPS' then 'imps'
              when p_desc ~* 'NEFT' then 'neft' when p_desc ~* '(CHQ|CHEQUE|CLG|CLEARING)' then 'cheque'
              when p_desc ~* '(ATM|CASH)' then 'cash' else 'bank' end
$$;

create or replace function post_bank_lines(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  it jsonb; l bank_statement_lines%rowtype; v_amt numeric; v_res jsonb; v_out jsonb := '[]'::jsonb;
  v_inv invoices%rowtype; v_alloc jsonb; v_mode text; v_ok int := 0; v_fail int := 0; v_action text;
begin
  perform require_writer();
  if jsonb_typeof(p->'items') is distinct from 'array' then raise exception 'Nothing to post'; end if;
  for it in select * from jsonb_array_elements(p->'items') loop
    v_action := jt(it, 'action');
    begin
      select * into l from bank_statement_lines where id = ju(it, 'line_id') for update;
      if not found then raise exception 'Statement line not found'; end if;
      if l.status <> 'unmatched' then
        v_out := v_out || jsonb_build_array(jsonb_build_object('line_id', l.id, 'ok', true, 'skipped', true, 'message', 'Already ' || l.status));
        continue;
      end if;
      v_amt := case when l.credit > 0 then l.credit else l.debit end;
      v_mode := coalesce(jt(it, 'mode'), _guess_mode(coalesce(l.description, '')));
      if v_mode = 'cash' then v_mode := 'bank'; end if;

      if v_action in ('payment_in', 'payment_out') then
        if v_action = 'payment_in' and l.credit = 0 then raise exception 'Payment In needs a credit (money-in) line'; end if;
        if v_action = 'payment_out' and l.debit = 0 then raise exception 'Payment Out needs a debit (money-out) line'; end if;
        if ju(it, 'party_id') is null then raise exception 'Select a party'; end if;
        v_alloc := '[]'::jsonb;
        if ju(it, 'invoice_id') is not null then
          select * into v_inv from invoices where id = ju(it, 'invoice_id');
          if found and v_inv.grand_total - v_inv.paid_amount > 0 then
            v_alloc := jsonb_build_array(jsonb_build_object('invoice_id', v_inv.id,
                         'amount', least(v_amt, v_inv.grand_total - v_inv.paid_amount)));
          end if;
        end if;
        v_res := save_payment(jsonb_build_object(
          'client_request_id', gen_random_uuid(), 'direction', case when v_action = 'payment_in' then 'in' else 'out' end,
          'pay_date', l.txn_date, 'party_id', ju(it, 'party_id'), 'account_id', l.account_id, 'mode', v_mode,
          'reference_no', coalesce(l.utr, l.reference), 'amount', v_amt, 'notes', coalesce(jt(it, 'notes'), l.description),
          'allocations', v_alloc, 'auto_allocate', jb(it, 'auto_allocate', true), 'bank_line_id', l.id,
          'allow_duplicate_ref', jb(it, 'allow_duplicate_ref', false)));
      elsif v_action = 'expense' then
        if l.debit = 0 then raise exception 'Expense needs a debit (money-out) line'; end if;
        if ju(it, 'category_id') is null then raise exception 'Select an expense category'; end if;
        v_res := save_expense(jsonb_build_object(
          'client_request_id', gen_random_uuid(), 'exp_date', l.txn_date, 'category_id', ju(it, 'category_id'),
          'paid_to', coalesce(jt(it, 'paid_to'), left(coalesce(l.description, 'Bank'), 60)), 'description', l.description,
          'amount', v_amt, 'payment_status', 'paid', 'account_id', l.account_id, 'mode', v_mode,
          'reference_no', coalesce(l.utr, l.reference), 'bank_line_id', l.id));
      elsif v_action = 'transfer' then
        if ju(it, 'other_account_id') is null then raise exception 'Select the other cash/bank account'; end if;
        v_res := save_transfer(jsonb_build_object(
          'client_request_id', gen_random_uuid(), 'tr_date', l.txn_date, 'amount', v_amt,
          'from_account_id', case when l.credit > 0 then ju(it, 'other_account_id') else l.account_id end,
          'to_account_id', case when l.credit > 0 then l.account_id else ju(it, 'other_account_id') end,
          'mode', v_mode, 'reference_no', coalesce(l.utr, l.reference), 'notes', l.description, 'bank_line_id', l.id));
      elsif v_action = 'match' then
        perform link_bank_line(l.id, jt(it, 'match_type'), ju(it, 'match_id'));
        v_res := jsonb_build_object('voucher_no', 'matched');
      elsif v_action = 'ignore' then
        update bank_statement_lines set status = 'ignored' where id = l.id;
        v_res := jsonb_build_object('voucher_no', 'ignored');
      else
        raise exception 'Choose an action';
      end if;
      v_ok := v_ok + 1;
      v_out := v_out || jsonb_build_array(jsonb_build_object('line_id', l.id, 'ok', true, 'voucher_no', v_res->>'voucher_no'));
    exception when others then
      v_fail := v_fail + 1;
      v_out := v_out || jsonb_build_array(jsonb_build_object('line_id', ju(it, 'line_id'), 'ok', false,
               'message', regexp_replace(sqlerrm, '^DUPLICATE_REFERENCE: ', 'Duplicate UTR: ')));
    end;
  end loop;
  return jsonb_build_object('posted', v_ok, 'failed', v_fail, 'results', v_out);
end $$;

grant execute on function admin_list_users(), admin_set_user(uuid, text, boolean, text), admin_remove_user(uuid),
  admin_overview(), post_bank_lines(jsonb), save_payment(jsonb) to authenticated;
revoke execute on function _auto_allocate(uuid) from public, anon, authenticated;
revoke execute on function admin_list_users(), admin_set_user(uuid, text, boolean, text), admin_remove_user(uuid),
  admin_overview(), post_bank_lines(jsonb), _guess_mode(text) from anon;

-- >>>>> 08_create_admin.sql
-- =====================================================================
-- ADHYASHAKTI AIR TECHNOLOGY ERP — 08 CREATE ADMIN LOGIN
-- Creates (or repairs) the owner's Admin login:
--     Email: adhyashaktiair17@gmail.com
-- The password is stored only as a bcrypt hash (never as plain text).
-- Safe to re-run: if the user already exists it is confirmed and made Admin;
-- the existing password is left unchanged.
-- Change the password after first login (Login screen > Forgot password).
-- =====================================================================
do $$
declare
  v_email text := 'adhyashaktiair17@gmail.com';
  v_hash  text := '$2a$10$zI9MjdVviYnz4HFZVys11uwCr2KnSBDWOpkwJ0TpKz8Wt.zHfyTj2';
  v_id    uuid;
  c text;
begin
  select id into v_id from auth.users where lower(email) = v_email;

  if v_id is null then
    v_id := gen_random_uuid();
    insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                            raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    values ('00000000-0000-0000-0000-000000000000', v_id, 'authenticated', 'authenticated', v_email, v_hash, now(),
            '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Admin"}'::jsonb, now(), now());

    insert into auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
    values (v_id::text, v_id, jsonb_build_object('sub', v_id::text, 'email', v_email, 'email_verified', true),
            'email', now(), now(), now());
  else
    update auth.users set email_confirmed_at = coalesce(email_confirmed_at, now()) where id = v_id;
  end if;

  -- Supabase Auth cannot log in if these text columns are NULL; set '' where they exist
  foreach c in array array['confirmation_token','recovery_token','email_change_token_new','email_change',
                           'email_change_token_current','phone_change','phone_change_token','reauthentication_token']
  loop
    if exists (select 1 from information_schema.columns where table_schema = 'auth' and table_name = 'users' and column_name = c) then
      execute format('update auth.users set %I = coalesce(%I, '''') where id = $1', c, c) using v_id;
    end if;
  end loop;

  -- make sure the profile exists and is an active Admin
  insert into public.profiles (id, email, full_name, role, active)
  values (v_id, v_email, 'Admin', 'admin', true)
  on conflict (id) do update set role = 'admin', active = true, email = excluded.email;
end $$;

-- >>>>> 09_delete_cancelled.sql
-- =====================================================================
-- ADHYASHAKTI AIR TECHNOLOGY ERP — 09 DELETE CANCELLED ENTRIES (Admin only)
-- A CANCELLED invoice / payment / expense can be removed permanently together
-- with its original and reversal postings. Active entries can never be deleted
-- (cancel first). The deletion itself is kept in the audit log.
-- If the deleted entry had the latest number, numbering continues from it again.
-- Safe to re-run.
-- =====================================================================

-- recompute the last used number of a series from what still exists
create or replace function _resequence(p_kind text, p_doc_no text) returns void
language plpgsql security definer set search_path = public as $$
declare v_prefix text; v_fy text; v_max int;
begin
  v_prefix := split_part(p_doc_no, '/', 1);
  v_fy := substring(p_doc_no from '/(\d{2}-\d{2})/');
  if v_fy is null then return; end if;
  select coalesce(max(nullif(regexp_replace(no, '^.*/', ''), '')::int), 0) into v_max from (
    select doc_no as no from invoices where doc_type = p_kind and doc_no like v_prefix || '/' || v_fy || '/%'
    union all select voucher_no from payments where ('payment_' || direction) = p_kind and voucher_no like v_prefix || '/' || v_fy || '/%'
    union all select voucher_no from expenses where p_kind = 'expense' and voucher_no like v_prefix || '/' || v_fy || '/%'
  ) x where no ~ '/\d+$';
  update voucher_sequences set last_no = v_max where kind = p_kind and fy = v_fy and last_no > v_max;
end $$;

create or replace function delete_cancelled_invoice(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v invoices%rowtype;
begin
  if not is_admin() then raise exception 'Only an Admin can delete entries'; end if;
  select * into v from invoices where id = p_id for update;
  if not found then raise exception 'Document not found'; end if;
  if v.status <> 'cancelled' and v.doc_type not in ('quotation', 'delivery_challan') then
    raise exception 'Only CANCELLED documents can be deleted. Cancel it first.';
  end if;
  if exists (select 1 from invoices where id <> p_id and (against_invoice_id = p_id or quotation_id = p_id or challan_id = p_id) and status <> 'cancelled') then
    raise exception 'Another active document refers to this one. Cancel/delete that first.';
  end if;
  update invoices set against_invoice_id = null where against_invoice_id = p_id;
  update invoices set quotation_id = null where quotation_id = p_id;
  update invoices set challan_id = null where challan_id = p_id;
  delete from allocations where invoice_id = p_id or (source_type = 'return' and source_id = p_id);
  delete from stock_movements where source_id = p_id;
  delete from journal_entries where source_id = p_id and source_type = v.doc_type;
  update service_reports set invoice_id = null, status = 'completed' where invoice_id = p_id;
  update documents set entity_type = null, entity_id = null where entity_type = 'invoice' and entity_id = p_id;
  delete from invoices where id = p_id;
  perform _resequence(v.doc_type, v.doc_no);
end $$;

create or replace function delete_cancelled_payment(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v payments%rowtype;
begin
  if not is_admin() then raise exception 'Only an Admin can delete entries'; end if;
  select * into v from payments where id = p_id for update;
  if not found then raise exception 'Payment not found'; end if;
  if v.status <> 'cancelled' then raise exception 'Only CANCELLED payments can be deleted. Cancel it first.'; end if;
  delete from allocations where source_type = 'payment' and source_id = p_id;
  delete from journal_entries where source_id = p_id and source_type = 'payment_' || v.direction;
  update documents set entity_type = null, entity_id = null where entity_type = 'payment' and entity_id = p_id;
  delete from payments where id = p_id;
  perform _resequence('payment_' || v.direction, v.voucher_no);
end $$;

create or replace function delete_cancelled_expense(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v expenses%rowtype;
begin
  if not is_admin() then raise exception 'Only an Admin can delete entries'; end if;
  select * into v from expenses where id = p_id for update;
  if not found then raise exception 'Expense not found'; end if;
  if v.status <> 'cancelled' then raise exception 'Only CANCELLED expenses can be deleted. Cancel it first.'; end if;
  delete from journal_entries where source_id = p_id and source_type in ('expense', 'expense_settle');
  update documents set entity_type = null, entity_id = null where entity_type = 'expense' and entity_id = p_id;
  delete from expenses where id = p_id;
  perform _resequence('expense', v.voucher_no);
end $$;

-- delete every cancelled document of one type (used by "Delete all cancelled")
create or replace function delete_all_cancelled(p_doc_type text) returns int
language plpgsql security definer set search_path = public as $$
declare r record; n int := 0;
begin
  if not is_admin() then raise exception 'Only an Admin can delete entries'; end if;
  for r in select id from invoices where doc_type = p_doc_type and status = 'cancelled' order by doc_no desc loop
    perform delete_cancelled_invoice(r.id); n := n + 1;
  end loop;
  return n;
end $$;

grant execute on function delete_cancelled_invoice(uuid), delete_cancelled_payment(uuid), delete_cancelled_expense(uuid), delete_all_cancelled(text) to authenticated;
revoke execute on function delete_cancelled_invoice(uuid), delete_cancelled_payment(uuid), delete_cancelled_expense(uuid), delete_all_cancelled(text), _resequence(text, text) from anon;
revoke execute on function _resequence(text, text) from authenticated;

-- >>>>> 10_numbering.sql
-- =====================================================================
-- ADHYASHAKTI AIR TECHNOLOGY ERP — 10 INVOICE NUMBER FORMAT
-- Sales invoice numbers like  AAT/INV/2026/022
-- Format tokens:  {prefix}  {fyyear}=FY start year (2026 for Apr-26..Mar-27)
--                 {year}=calendar year of the date   {fy}=26-27
--                 {n3}=022  {n4}=0022  (numbers grow beyond 999 automatically)
-- Numbering restarts every financial year. Admin can set the next number.
-- Safe to re-run.
-- =====================================================================
alter table voucher_series add column if not exists num_format text not null default '{prefix}/{fy}/{n4}';

-- Sales invoices: AAT/INV/2026/022
update voucher_series set prefix = 'AAT/INV', num_format = '{prefix}/{fyyear}/{n3}'
 where kind = 'sale' and (prefix = 'AAT' and num_format = '{prefix}/{fy}/{n4}');

create or replace function _format_voucher(p_format text, p_prefix text, p_date date, p_no int) returns text
language sql immutable as $$
  select replace(replace(replace(replace(replace(replace(coalesce(nullif(p_format, ''), '{prefix}/{fy}/{n4}'),
    '{prefix}', p_prefix),
    '{fyyear}', extract(year from fy_start(p_date))::int::text),
    '{year}', extract(year from p_date)::int::text),
    '{fy}', fy_label(p_date)),
    '{n3}', case when p_no >= 1000 then p_no::text else lpad(p_no::text, 3, '0') end),
    '{n4}', case when p_no >= 10000 then p_no::text else lpad(p_no::text, 4, '0') end)
$$;

-- is this number already used by any document of this kind?
create or replace function _voucher_used(p_kind text, p_no text) returns boolean
language sql stable security definer set search_path = public as $$
  select case
    when p_kind in ('sale','sale_return','purchase','purchase_return','quotation','delivery_challan')
      then exists (select 1 from invoices where doc_type = p_kind and doc_no = p_no)
    when p_kind in ('payment_in','payment_out') then exists (select 1 from payments where voucher_no = p_no)
    when p_kind = 'expense' then exists (select 1 from expenses where voucher_no = p_no)
    when p_kind = 'transfer' then exists (select 1 from transfers where voucher_no = p_no)
    when p_kind = 'journal' then exists (select 1 from manual_journals where voucher_no = p_no)
    when p_kind = 'service' then exists (select 1 from service_reports where report_no = p_no)
    else false end
$$;

create or replace function next_voucher_no(p_kind text, p_date date) returns text
language plpgsql security definer set search_path = public as $$
declare v_fy text := fy_label(p_date); v_no int; s voucher_series%rowtype; v_out text; i int := 0;
begin
  select * into s from voucher_series where kind = p_kind;
  if not found then raise exception 'Unknown voucher series %', p_kind; end if;
  loop
    insert into voucher_sequences (kind, fy, last_no) values (p_kind, v_fy, 1)
    on conflict (kind, fy) do update set last_no = voucher_sequences.last_no + 1
    returning last_no into v_no;
    v_out := _format_voucher(s.num_format, s.prefix, p_date, v_no);
    exit when not _voucher_used(p_kind, v_out);
    i := i + 1;
    if i > 5000 then raise exception 'Could not find a free number for %', p_kind; end if;
  end loop;
  return v_out;
end $$;

-- preview of the next number (does not use it up)
create or replace function preview_voucher_no(p_kind text, p_date date) returns text
language sql stable security definer set search_path = public as $$
  select _format_voucher(s.num_format, s.prefix, p_date,
         coalesce((select last_no from voucher_sequences where kind = p_kind and fy = fy_label(p_date)), 0) + 1)
    from voucher_series s where kind = p_kind
$$;

-- Admin: change format / prefix and the next number for the financial year of p_date
create or replace function set_voucher_series(p_kind text, p_prefix text, p_format text, p_date date, p_next int)
returns text language plpgsql security definer set search_path = public as $$
declare v_fy text := fy_label(coalesce(p_date, current_date)); v_try text;
begin
  if not is_admin() then raise exception 'Only an Admin can change numbering'; end if;
  if coalesce(trim(p_prefix), '') = '' or p_prefix !~ '^[A-Za-z0-9/\-]{1,20}$' then raise exception 'Prefix: 1-20 letters, digits, / or -'; end if;
  if p_format !~ '\{n[34]\}' then raise exception 'Format must contain {n3} or {n4}'; end if;
  update voucher_series set prefix = upper(trim(p_prefix)), num_format = trim(p_format) where kind = p_kind;
  if not found then raise exception 'Unknown series'; end if;
  if p_next is not null then
    if p_next < 1 then raise exception 'Next number must be 1 or more'; end if;
    v_try := _format_voucher(trim(p_format), upper(trim(p_prefix)), coalesce(p_date, current_date), p_next);
    if _voucher_used(p_kind, v_try) then raise exception 'Number % is already used', v_try; end if;
    insert into voucher_sequences (kind, fy, last_no) values (p_kind, v_fy, p_next - 1)
    on conflict (kind, fy) do update set last_no = p_next - 1;
  end if;
  return preview_voucher_no(p_kind, coalesce(p_date, current_date));
end $$;

-- after deleting a cancelled entry: if it was the latest number, give that number back
create or replace function _resequence(p_kind text, p_doc_no text) returns void
language plpgsql security definer set search_path = public as $$
declare v_n int; v_fy text;
begin
  v_n := nullif(substring(p_doc_no from '(\d+)$'), '')::int;
  if v_n is null then return; end if;
  -- find the FY whose counter issued this number
  select fy into v_fy from voucher_sequences where kind = p_kind and last_no = v_n order by fy desc limit 1;
  if v_fy is not null then
    update voucher_sequences set last_no = v_n - 1 where kind = p_kind and fy = v_fy;
  end if;
end $$;

grant execute on function preview_voucher_no(text, date), set_voucher_series(text, text, text, date, int) to authenticated;
revoke execute on function _format_voucher(text, text, date, int), _voucher_used(text, text), _resequence(text, text) from anon, authenticated;
revoke execute on function preview_voucher_no(text, date), set_voucher_series(text, text, text, date, int) from anon;

-- >>>>> 11_import_numbers.sql
-- =====================================================================
-- ADHYASHAKTI AIR TECHNOLOGY ERP — 11 KEEP ORIGINAL INVOICE NUMBERS
--  * Old invoices uploaded from the previous software keep their own number
--    (e.g. AAT/INV/2026/011) and date.
--  * New invoices of FY 2026-27 continue automatically from AAT/INV/2026/022.
--  * Numbers already taken by uploaded invoices are skipped automatically.
-- Safe to re-run.
-- =====================================================================

-- next automatic sales invoice in FY 2026-27 = 022 (never moves the counter backwards)
insert into voucher_sequences (kind, fy, last_no) values ('sale', '26-27', 21)
on conflict (kind, fy) do update set last_no = greatest(voucher_sequences.last_no, 21);

-- Save a document with a number chosen by the user (used for importing old bills).
-- Same checks and postings as save_invoice; the automatic number is given back.
create or replace function save_invoice_with_number(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_no text := upper(jt(p, 'doc_no')); v_type text := jt(p, 'doc_type'); v_res jsonb; v_id uuid; v_auto text;
begin
  perform require_writer();
  if v_no is null then return save_invoice(p); end if;
  if ju(p, 'id') is not null then raise exception 'Number can only be chosen for a new document'; end if;
  if v_no !~ '^[A-Z0-9][A-Z0-9/\-_.]{0,39}$' then raise exception 'Invoice number may contain letters, digits, / - _ . (max 40)'; end if;
  -- retry-safe: same request again returns the saved document
  if ju(p, 'client_request_id') is not null then
    select id into v_id from invoices where client_request_id = ju(p, 'client_request_id');
    if found then return jsonb_build_object('id', v_id, 'doc_no', (select doc_no from invoices where id = v_id), 'duplicate', true); end if;
  end if;
  if exists (select 1 from invoices where doc_type = v_type and doc_no = v_no) then
    raise exception 'Invoice number % already exists', v_no;
  end if;
  v_res := save_invoice(p - 'doc_no');
  v_id := (v_res->>'id')::uuid;
  v_auto := v_res->>'doc_no';
  update invoices set doc_no = v_no, updated_at = now() where id = v_id;
  update journal_entries set voucher_no = v_no where source_id = v_id and source_type = v_type;
  update stock_movements set voucher_no = v_no where source_id = v_id;
  perform _resequence(v_type, v_auto);          -- the automatic number is not wasted
  return v_res || jsonb_build_object('doc_no', v_no, 'imported_number', true);
end $$;

grant execute on function save_invoice_with_number(jsonb) to authenticated;
revoke execute on function save_invoice_with_number(jsonb) from anon;
notify pgrst, 'reload schema';

-- =====================================================================
-- 13: bank statement -> Salary as Journal Voucher (Dr Salary / Cr Bank)
-- Safe to re-run.
-- =====================================================================
create or replace function post_bank_lines(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  it jsonb; l bank_statement_lines%rowtype; v_amt numeric; v_res jsonb; v_out jsonb := '[]'::jsonb;
  v_inv invoices%rowtype; v_alloc jsonb; v_mode text; v_ok int := 0; v_fail int := 0; v_action text; v_acc uuid;
begin
  perform require_writer();
  if jsonb_typeof(p->'items') is distinct from 'array' then raise exception 'Nothing to post'; end if;
  for it in select * from jsonb_array_elements(p->'items') loop
    v_action := jt(it, 'action');
    begin
      select * into l from bank_statement_lines where id = ju(it, 'line_id') for update;
      if not found then raise exception 'Statement line not found'; end if;
      if l.status <> 'unmatched' then
        v_out := v_out || jsonb_build_array(jsonb_build_object('line_id', l.id, 'ok', true, 'skipped', true, 'message', 'Already ' || l.status));
        continue;
      end if;
      v_amt := case when l.credit > 0 then l.credit else l.debit end;
      v_mode := coalesce(jt(it, 'mode'), _guess_mode(coalesce(l.description, '')));
      if v_mode = 'cash' then v_mode := 'bank'; end if;

      if v_action in ('payment_in', 'payment_out') then
        if v_action = 'payment_in' and l.credit = 0 then raise exception 'Payment In needs a credit (money-in) line'; end if;
        if v_action = 'payment_out' and l.debit = 0 then raise exception 'Payment Out needs a debit (money-out) line'; end if;
        if ju(it, 'party_id') is null then raise exception 'Select a party'; end if;
        v_alloc := '[]'::jsonb;
        if ju(it, 'invoice_id') is not null then
          select * into v_inv from invoices where id = ju(it, 'invoice_id');
          if found and v_inv.grand_total - v_inv.paid_amount > 0 then
            v_alloc := jsonb_build_array(jsonb_build_object('invoice_id', v_inv.id,
                         'amount', least(v_amt, v_inv.grand_total - v_inv.paid_amount)));
          end if;
        end if;
        v_res := save_payment(jsonb_build_object(
          'client_request_id', gen_random_uuid(), 'direction', case when v_action = 'payment_in' then 'in' else 'out' end,
          'pay_date', l.txn_date, 'party_id', ju(it, 'party_id'), 'account_id', l.account_id, 'mode', v_mode,
          'reference_no', coalesce(l.utr, l.reference), 'amount', v_amt, 'notes', coalesce(jt(it, 'notes'), l.description),
          'allocations', v_alloc, 'auto_allocate', jb(it, 'auto_allocate', true), 'bank_line_id', l.id,
          'allow_duplicate_ref', jb(it, 'allow_duplicate_ref', false)));
      elsif v_action = 'expense' then
        if l.debit = 0 then raise exception 'Expense needs a debit (money-out) line'; end if;
        if ju(it, 'category_id') is null then raise exception 'Select an expense category'; end if;
        v_res := save_expense(jsonb_build_object(
          'client_request_id', gen_random_uuid(), 'exp_date', l.txn_date, 'category_id', ju(it, 'category_id'),
          'paid_to', coalesce(jt(it, 'paid_to'), left(coalesce(l.description, 'Bank'), 60)), 'description', l.description,
          'amount', v_amt, 'payment_status', 'paid', 'account_id', l.account_id, 'mode', v_mode,
          'reference_no', coalesce(l.utr, l.reference), 'bank_line_id', l.id));
      elsif v_action = 'journal' then
        -- salary paid from the bank: Journal Voucher  Dr Salary  /  Cr Bank
        if l.debit = 0 then raise exception 'Salary JV needs a debit (money-out) line'; end if;
        v_acc := ju(it, 'debit_account_id');
        if v_acc is null then
          select account_id into v_acc from expense_categories where lower(name) in ('salary', 'salaries', 'wages') order by name limit 1;
        end if;
        if v_acc is null then raise exception 'Salary expense account not found (add an expense category named Salary)'; end if;
        v_res := save_journal_voucher(jsonb_build_object(
          'client_request_id', gen_random_uuid(), 'jv_date', l.txn_date,
          'narration', 'Salary paid from bank - ' || coalesce(nullif(jt(it, 'paid_to'), ''), l.description, ''),
          'lines', jsonb_build_array(
            jsonb_build_object('account_id', v_acc, 'debit', v_amt, 'narration', coalesce(nullif(jt(it, 'paid_to'), ''), 'Salary')),
            jsonb_build_object('account_id', l.account_id, 'credit', v_amt, 'narration', l.description))));
        update bank_statement_lines set status = 'matched', matched_type = 'journal', matched_id = (v_res->>'id')::uuid, matched_at = now()
          where id = l.id;
      elsif v_action = 'transfer' then
        if ju(it, 'other_account_id') is null then raise exception 'Select the other cash/bank account'; end if;
        v_res := save_transfer(jsonb_build_object(
          'client_request_id', gen_random_uuid(), 'tr_date', l.txn_date, 'amount', v_amt,
          'from_account_id', case when l.credit > 0 then ju(it, 'other_account_id') else l.account_id end,
          'to_account_id', case when l.credit > 0 then l.account_id else ju(it, 'other_account_id') end,
          'mode', v_mode, 'reference_no', coalesce(l.utr, l.reference), 'notes', l.description, 'bank_line_id', l.id));
      elsif v_action = 'match' then
        perform link_bank_line(l.id, jt(it, 'match_type'), ju(it, 'match_id'));
        v_res := jsonb_build_object('voucher_no', 'matched');
      elsif v_action = 'ignore' then
        update bank_statement_lines set status = 'ignored' where id = l.id;
        v_res := jsonb_build_object('voucher_no', 'ignored');
      else
        raise exception 'Choose an action';
      end if;
      v_ok := v_ok + 1;
      v_out := v_out || jsonb_build_array(jsonb_build_object('line_id', l.id, 'ok', true, 'voucher_no', v_res->>'voucher_no'));
    exception when others then
      v_fail := v_fail + 1;
      v_out := v_out || jsonb_build_array(jsonb_build_object('line_id', ju(it, 'line_id'), 'ok', false,
               'message', regexp_replace(sqlerrm, '^DUPLICATE_REFERENCE: ', 'Duplicate UTR: ')));
    end;
  end loop;
  return jsonb_build_object('posted', v_ok, 'failed', v_fail, 'results', v_out);
end $$;

grant execute on function post_bank_lines(jsonb) to authenticated;
notify pgrst, 'reload schema';
