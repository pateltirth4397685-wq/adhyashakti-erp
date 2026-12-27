-- Deletes ALL entries: sales / purchase / returns / quotations / challans, payments,
-- expenses, contra, journals, bank statement uploads, stock entries, service reports, documents.
-- KEEPS: parties, items, their opening balances / opening stock, bank accounts, settings, users.
-- Numbering restarts from 001.
begin;
delete from allocations;
delete from bank_statements;
update service_reports set invoice_id = null;
delete from service_reports;
update invoices set against_invoice_id = null, quotation_id = null, challan_id = null;
delete from invoices;
delete from payments;
delete from expenses;
delete from transfers;
delete from manual_journals;
delete from stock_movements;
delete from documents;
delete from journal_entries where source_type not in ('opening', 'opening_stock');
delete from voucher_sequences;
commit;
