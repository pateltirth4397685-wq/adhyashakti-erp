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
