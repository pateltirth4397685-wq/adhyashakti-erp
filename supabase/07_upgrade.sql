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
