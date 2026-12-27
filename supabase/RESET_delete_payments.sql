-- Deletes ALL Payment In and Payment Out entries (with their ledger entries).
-- Sale / purchase bills go back to Unpaid / Partly paid. Parties, bills, expenses and settings are kept.
-- Bank statement lines that were linked to these payments become "unmatched" again.
begin;
create temp table _del_pay on commit drop as select id from payments;
create temp table _touch_inv on commit drop as
  select distinct invoice_id from allocations where source_type = 'payment' and source_id in (select id from _del_pay);
delete from allocations where source_type = 'payment' and source_id in (select id from _del_pay);
delete from journal_entries where source_type in ('payment_in', 'payment_out') and source_id in (select id from _del_pay);
update bank_statement_lines set status = 'unmatched', matched_type = null, matched_id = null, matched_at = null
  where matched_type = 'payment' and matched_id in (select id from _del_pay);
update documents set entity_type = null, entity_id = null where entity_type = 'payment' and entity_id in (select id from _del_pay);
delete from payments where id in (select id from _del_pay);
select refresh_invoice_status(invoice_id) from _touch_inv;
delete from voucher_sequences where kind in ('payment_in', 'payment_out');
commit;
