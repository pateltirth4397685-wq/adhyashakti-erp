# ADHYASHAKTI AIR TECHNOLOGY – COMPLETE BUSINESS ACCOUNTING SOFTWARE (ERP)

## Project Objective

Develop a fully functional business accounting and ERP software for Adhyashakti Air Technology.

REFERENCE SOFTWARE:
https://app-aat.netlify.app/dashboard

Use the existing dashboard screenshot and application as the reference for the software interface and existing modules.

IMPORTANT:
This is an ACCOUNTING SOFTWARE APPLICATION, not a business website.

Do not create:
- Business landing pages.
- Marketing pages.
- Website banners.
- Blog sections.
- Product advertising pages.

Build an actual working accounting application with permanent database storage, financial calculations, transaction processing and document management.

## 1. Software Interface

Create a professional desktop-style ERP application.

The software should include:
- Login screen.
- Main accounting dashboard.
- Sidebar navigation.
- Multiple working modules.
- Data entry forms.
- Transaction tables.
- Financial reports.
- Database integration.
- File upload system.
- Admin settings.

Maintain the existing Adhyashakti dashboard design and navigation wherever possible.

## 2. Complete Accounting Modules

### A. Party Account
- Customer account.
- Supplier account.
- Customer opening balance.
- Supplier opening balance.
- GST details.
- Address and contact details.
- Customer ledger.
- Supplier ledger.
- Outstanding balances.
- Complete transaction history.

### B. Sales Management
- Sales invoice.
- GST invoice.
- Sales return.
- Credit note.
- Partial payment.
- Full payment.
- Pending invoice.
- Automatic invoice numbering.
- PDF invoice generation.
- Invoice printing.

### C. Purchase Management
- Purchase invoice.
- Purchase bill entry.
- Purchase return.
- Debit note.
- Supplier bill upload.
- Purchase PDF attachment.
- Purchase image attachment.
- GST input calculation.
- Purchase outstanding.
- Supplier payment tracking.

### D. Payment In – Automatic Receipt Entry

Create a separate Payment In module.

Whenever money is received:
- Select customer.
- Select pending invoice.
- Enter received amount.
- Select payment mode.
- Select cash or bank account.
- Enter UTR/reference number.
- Upload receipt.

Automatically:
- Create receipt voucher.
- Update invoice paid amount.
- Update remaining amount.
- Update customer ledger.
- Update cash/bank balance.
- Update outstanding report.

Support advance and partial receipts.

### E. Payment Out – Automatic Payment Entry

Create a separate Payment Out module.

Whenever money is paid:
- Select supplier.
- Select purchase bill.
- Enter payment amount.
- Select bank or cash account.
- Select payment mode.
- Enter transaction reference.
- Upload payment proof.

Automatically:
- Generate payment voucher.
- Update supplier ledger.
- Update purchase bill.
- Update payable balance.
- Update bank/cash balance.

Support advance and partial payments.

### F. Direct Expense Entry WITHOUT Purchase Bill

This feature is compulsory.

Allow expenses without creating any purchase invoice.

Expense categories:
- Electricity.
- Telephone.
- Internet.
- Rent.
- Salary.
- Petrol.
- Diesel.
- Transport.
- Repair.
- Maintenance.
- Travelling.
- Bank Charges.
- Office Expenses.
- Other Expenses.

Enter:
- Expense Date.
- Expense Category.
- Paid To.
- Description.
- Amount.
- GST details if applicable.
- Cash/Bank Account.
- Payment Mode.
- Upload Bill.
- Remarks.

Automatically update expense ledger, bank/cash balance and profit and loss.

Do not create a purchase invoice for direct expenses.

### G. Bank Statement Import

Allow the user to upload:
- PDF bank statement.
- Excel statement.
- CSV statement.

Automatically read:
- Transaction date.
- Description.
- Debit.
- Credit.
- Balance.
- UTR number.
- Reference number.

Identify and match:
- Customer receipts.
- Supplier payments.
- Expenses.
- Bank charges.
- Bank transfers.

Show matching suggestions before saving entries.

Allow the user to:
- Accept matching transactions.
- Create Payment In.
- Create Payment Out.
- Create Expense.
- Mark as bank transfer.
- Leave unmatched for later review.

Prevent duplicate statement transactions.

Never automatically classify uncertain transactions without user confirmation.

### H. Bank Account Management

- Multiple bank accounts.
- Cash account.
- Opening balance.
- Current balance.
- Bank deposits.
- Withdrawals.
- Transfers.
- Bank ledger.
- Reconciliation.

### I. Inventory

- Item creation.
- Item category.
- HSN.
- GST rate.
- Purchase rate.
- Sales rate.
- Stock quantity.
- Stock adjustment.
- Stock history.
- Low-stock alert.
- Automatic purchase and sales stock updates.

### J. Quotation and Delivery Challan

- Create quotation.
- Convert quotation to sales invoice.
- Generate PDF.
- Delivery challan.
- Transport information.
- Delivery history.

### K. Service Report

- Customer.
- Service date.
- Machine details.
- Complaint.
- Work performed.
- Technician.
- Spare parts.
- Charges.
- Customer signature.
- PDF report.

## 3. Automatic Accounting System

Implement a real double-entry accounting engine.

Every financial transaction must create appropriate debit and credit entries.

Example:

Sales Invoice:
- Debit: Customer Account.
- Credit: Sales Account.
- Credit: GST Payable.

Payment In:
- Debit: Bank/Cash.
- Credit: Customer Account.

Purchase Invoice:
- Debit: Purchase/Inventory or appropriate account.
- Debit: Eligible Input GST.
- Credit: Supplier Account.

Payment Out:
- Debit: Supplier Account.
- Credit: Bank/Cash.

Direct Expense:
- Debit: Expense Account.
- Credit: Bank/Cash or Expense Payable.

Every journal entry must balance.

Prevent duplicate posting when users save, refresh or retry a transaction.

## 4. Financial Reports

Create live reports:

- Day Book.
- Cash Book.
- Bank Book.
- Sales Register.
- Purchase Register.
- Expense Register.
- Payment In Register.
- Payment Out Register.
- Customer Ledger.
- Supplier Ledger.
- General Ledger.
- Trial Balance.
- Profit and Loss.
- Balance Sheet.
- Outstanding Receivables.
- Outstanding Payables.
- Stock Report.
- GST Summary.

All reports must use actual saved transactions.

Provide date filters and Excel/PDF export.

## 5. Permanent Database

Use PostgreSQL with Supabase or an equivalent production database.

Create relational tables for all business modules.

Use:
- Secure authentication.
- Database relationships.
- Transaction-safe updates.
- Unique voucher numbers.
- Database indexes.
- Row-level security.
- Audit history.
- Automated backups.

Do not use localStorage as the primary database.

Every entry must be permanently saved.

Data must remain available after:
- Browser refresh.
- Logout.
- Login.
- Computer restart.
- Application update.
- New software deployment.

## 6. Document and Statement Storage

Create permanent cloud document storage.

Save:
- Purchase bills.
- Sales invoices.
- Expense bills.
- Bank statements.
- Payment receipts.
- Supplier documents.
- Customer documents.
- Service reports.
- Delivery challans.

Allow preview, download, search and attachment linking.

Store documents securely and associate them with their database transactions.

## 7. Automatic Dashboard

The dashboard must show actual values:

- Total Revenue.
- Total Purchases.
- Total Expenses.
- Total Profit.
- Total Receivables.
- Total Payables.
- Cash Balance.
- Bank Balance.
- Total Invoices.
- Pending Invoices.
- Payment In.
- Payment Out.

Create monthly sales, purchases, profit and expense graphs.

Update everything automatically after transactions.

## 8. Company Configuration

Company: Adhyashakti Air Technology

Address: D-14, Saket Appartment, Nr. G.S.T Railway Crossing, Ranip, Ahmedabad - 382480.

Email: adhyashaktiair17@gmail.com

Phone: +91-7203058845

GSTIN: 24AQYPP5656K1ZW

Currency: INR (₹)

Timezone: Asia/Kolkata

Financial Year: April to March.

## 9. Software Quality Requirements

- All modules must be functional.
- All forms must save to the database.
- All calculations must be accurate.
- All payments must update ledgers.
- All purchases must update stock.
- All expenses must update financial reports.
- All invoices must maintain payment status.
- All uploaded documents must be retained.
- All financial reports must reconcile with accounting entries.
- All actions must have proper validation.
- Add, edit, view and delete/reversal functionality.
- Use confirmation before deleting transactions.
- Maintain audit logs.

## 10. Development Instructions

First inspect the existing application's code, database, API and current functionality.

Do not unnecessarily rebuild or delete existing records.

Upgrade the existing accounting software.

Implement the actual backend and database before declaring modules complete.

Test every module using real test transactions.

The final deliverable must be a working business ERP accounting software, not a UI prototype.

FINAL REQUIREMENT:

I want to operate my complete Adhyashakti Air Technology business from this one software.

I must be able to enter every sales bill, purchase bill, payment received, payment made, expense, bank statement and other financial transaction.

The software must automatically maintain all accounts, customer balances, supplier balances, cash, bank, stock, GST, outstanding amounts, profit and loss.

Every entry and uploaded document must be permanently saved in the database.

No dummy data. No fake calculations. No non-functional buttons. No website-only implementation.