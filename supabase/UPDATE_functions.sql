-- Re-applies all function upgrades (safe to run again). Does NOT change numbering or data.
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
notify pgrst, 'reload schema';
