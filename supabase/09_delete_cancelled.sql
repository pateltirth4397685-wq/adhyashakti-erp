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
