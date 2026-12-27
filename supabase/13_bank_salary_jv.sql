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
