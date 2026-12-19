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
