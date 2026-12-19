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
