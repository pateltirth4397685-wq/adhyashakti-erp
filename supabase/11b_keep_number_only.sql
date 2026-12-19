create or replace function save_invoice_with_number(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_no text := upper(jt(p, 'doc_no')); v_type text := jt(p, 'doc_type'); v_res jsonb; v_id uuid; v_auto text;
begin
  perform require_writer();
  if v_no is null then return save_invoice(p); end if;
  if ju(p, 'id') is not null then raise exception 'Number can only be chosen for a new document'; end if;
  if v_no !~ '^[A-Z0-9][A-Z0-9/\-_.]{0,39}$' then raise exception 'Invoice number may contain letters, digits, / - _ . (max 40)'; end if;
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
  perform _resequence(v_type, v_auto);
  return v_res || jsonb_build_object('doc_no', v_no, 'imported_number', true);
end $$;
grant execute on function save_invoice_with_number(jsonb) to authenticated;
revoke execute on function save_invoice_with_number(jsonb) from anon;
notify pgrst, 'reload schema';
