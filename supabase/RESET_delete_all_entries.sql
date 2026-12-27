-- =====================================================================
-- ADHYASHAKTI AIR TECHNOLOGY ERP — RESET (DELETES DATA PERMANENTLY)
-- Deletes: all sales / purchase / returns / quotations / challans, payments,
--          expenses, contra, journals, bank statement imports, stock entries,
--          service reports, document records, ALL PARTIES and ALL ITEMS.
-- Keeps:   company settings, users & roles, bank/cash accounts (with their
--          opening balances), chart of accounts, expense categories, audit log.
-- Numbering restarts from 001 (e.g. AAT/INV/2026/001).
-- NOT part of ALL_IN_ONE.sql. Run only when you really want to start fresh:
--          node run-sql.mjs supabase/RESET_delete_all_entries.sql
-- =====================================================================
begin;

delete from allocations;
delete from bank_statements;                 -- statement lines go with it
update service_reports set invoice_id = null;
delete from service_reports;
update invoices set against_invoice_id = null, quotation_id = null, challan_id = null;
delete from invoices;                        -- invoice lines go with it
delete from payments;
delete from expenses;
delete from transfers;
delete from manual_journals;
delete from stock_movements;
delete from documents;

-- journals: keep only opening balances of bank / cash / other non-party ledgers
delete from journal_entries
 where source_type <> 'opening'
    or source_id in (select id from accounts where party_id is not null or subtype in ('receivable', 'payable'));

-- parties and their ledgers
update parties set account_id = null;
update accounts set party_id = null where party_id is not null;
delete from accounts a
 where a.subtype in ('receivable', 'payable') and not a.is_system
   and not exists (select 1 from journal_lines l where l.account_id = a.id);
delete from parties;

-- items (opening stock entry is removed by the items trigger)
delete from items;

-- numbering restarts at 001 for every document type
delete from voucher_sequences;

commit;

notify pgrst, 'reload schema';
