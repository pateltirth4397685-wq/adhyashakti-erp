-- Deletes ALL Sale Invoices (with their ledger, GST and stock entries).
-- Parties, items, purchases, payments, expenses and settings are kept.
-- Payments that were adjusted against these invoices stay saved as advance (on-account).
-- Numbering of sale invoices restarts at AAT/INV/2026/001.
begin;
create temp table _del_sale on commit drop as select id from invoices where doc_type = 'sale';
update payments p set allocated_amount = greatest(0, p.allocated_amount - x.amt), updated_at = now()
  from (select a.source_id, sum(a.amount) amt from allocations a
        where a.source_type = 'payment' and a.invoice_id in (select id from _del_sale) group by a.source_id) x
  where p.id = x.source_id;
update invoices set against_invoice_id = null where against_invoice_id in (select id from _del_sale);
delete from allocations where invoice_id in (select id from _del_sale) or (source_type = 'return' and source_id in (select id from _del_sale));
delete from stock_movements where source_id in (select id from _del_sale);
delete from journal_entries where source_type = 'sale' and source_id in (select id from _del_sale);
update service_reports set invoice_id = null, status = 'completed' where invoice_id in (select id from _del_sale);
update documents set entity_type = null, entity_id = null where entity_type = 'invoice' and entity_id in (select id from _del_sale);
delete from invoices where id in (select id from _del_sale);
delete from voucher_sequences where kind = 'sale';
commit;
