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
