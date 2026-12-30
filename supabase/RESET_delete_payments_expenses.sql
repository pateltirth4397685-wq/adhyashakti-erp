begin;
create temp table _del_pay on commit drop as select id from payments;
create temp table _del_exp on commit drop as select id from expenses;
create temp table _touch_inv on commit drop as
  select distinct invoice_id from allocations where source_type = 'payment' and source_id in (select id from _del_pay);
delete from allocations where source_type = 'payment' and source_id in (select id from _del_pay);
delete from journal_entries where source_type in ('payment_in', 'payment_out') and source_id in (select id from _del_pay);
delete from journal_entries where source_type in ('expense', 'expense_settle') and source_id in (select id from _del_exp);
delete from journal_entries where source_type = 'journal' and source_id in (select matched_id from bank_statement_lines where matched_type = 'journal');
delete from manual_journals where id in (select matched_id from bank_statement_lines where matched_type = 'journal');
update bank_statement_lines set status = 'unmatched', matched_type = null, matched_id = null, matched_at = null
  where (matched_type = 'payment' and matched_id in (select id from _del_pay))
     or (matched_type = 'expense' and matched_id in (select id from _del_exp)) or matched_type = 'journal';
update documents set entity_type = null, entity_id = null
  where (entity_type = 'payment' and entity_id in (select id from _del_pay)) or (entity_type = 'expense' and entity_id in (select id from _del_exp));
delete from payments where id in (select id from _del_pay);
delete from expenses where id in (select id from _del_exp);
select refresh_invoice_status(invoice_id) from _touch_inv;
delete from voucher_sequences where kind in ('payment_in', 'payment_out', 'expense');
commit;
