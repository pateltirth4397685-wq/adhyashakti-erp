# Adhyashakti Air Technology — Accounting ERP

A complete accounting ERP for **Adhyashakti Air Technology**. The frontend is React (Vite) and the backend is **Supabase**: PostgreSQL, Auth and Storage.
All accounting runs inside the database as a double-entry engine. The browser never writes journal lines directly.

## Quick start on Windows
1. In Supabase → **SQL Editor**, paste the whole of `supabase/ALL_IN_ONE.sql` and click **Run**. This creates the database **and the Admin login** `adhyashaktiair17@gmail.com`, with the password you chose.
2. Double-click **START-ERP.bat**. It installs everything on the first run and opens http://localhost:5173.
3. Log in. The Admin Panel is at http://localhost:5173/admin.
4. Change the password after the first login (Login → Forgot password).

`.env` already contains your Supabase URL and publishable key. Check that the key matches Supabase → Project Settings → API Keys.

## Old invoices keep their number; new ones continue from AAT/INV/2026/022
- `supabase/11_import_numbers.sql` sets the next automatic sales invoice of FY 2026-27 to **AAT/INV/2026/022** (then 023, 024…).
- **Upload Bill → Sales invoice tab:** select all old invoice PDFs together. They open in number order, and each one keeps its **original number and date** (choose “Keep original number”), so the lists, month-wise view and GSTR reports show them in the right month. Auto numbering skips any number already taken by an uploaded invoice.
- The old software prints dates as MM/DD/YYYY (10/19/2026). This is detected automatically; you can also choose the date format on the review screen.
- Order No / Order Date / Challan No / E-way bill are read from the bill when present.

Run once:  `node run-sql.mjs supabase/11_import_numbers.sql`

## Invoice numbers, month-wise bills, GSTR-1 / GSTR-3B (Dec 2026)
- **Invoice number format:** `AAT/INV/2026/022`. The year is the year the financial year starts (FY Apr 2026–Mar 2027 = 2026), the number has 3 digits and restarts every April. Change the format or the next number in **Settings → Voucher Numbering**. For example, enter 22 to continue from your old software. Numbers that are already used are skipped automatically.
- **Month-wise bills:** Sales Invoices / Purchase Bills → **Month-wise** tab. It shows bills, taxable value, GST, total and balance for each month; click a month to open its bills.
- **GSTR-1** (Reports → GST Returns, or menu “GSTR-1 / GSTR-3B”) covers B2B, B2CL, B2CS, CDNR, CDNUR, nil-rated, HSN summary (B2B / B2C) and documents issued. It downloads as an Excel file in the GST Offline Tool layout, or as a PDF, and lists items to check before filing (missing HSN codes, invalid GSTINs, other charges without GST).
- **GSTR-3B** covers 3.1, 3.2, 4 (ITC), 5, and 6.1 payment of tax with ITC set-off in the order the law requires. You can enter the ITC balance brought forward from the previous return. Downloads as Excel or PDF.
- These reports are prepared from your saved data. Have your CA verify them before you file.

**Upgrading an existing database:** run `supabase/10_numbering.sql` (and `09_delete_cancelled.sql` if not done yet) with `node run-sql.mjs supabase/10_numbering.sql`, or in the Supabase SQL Editor.

## Upload Bill → Auto Entry (menu: Purchase → Upload Bill)
Upload supplier tax invoices (PDF or photo; you can select many at once). For each bill the software reads the party GSTIN, name and address, the bill number and date, the item rows and the GST totals. It then:
1. finds the party by GSTIN (or name), or **creates the new party first**;
2. enters the **purchase bill for that same party**, posting the ledger, GST input credit and stock (link item rows to your items for stock), and attaches the original file.

A review screen shows the bill next to the extracted fields and checks that the entry total matches the bill total before you save. A duplicate supplier bill number is refused. Sales invoices (for example from the old software) can be uploaded the same way under the "Sales invoice" tab.
PDF bills from billing software read best. Photos and scanned PDFs use OCR, which downloads its language file once from the internet, so check the figures carefully.

## New in this update (Dec 2026)
- **Admin Panel** (menu → Admin, admins only): create users with email and password, choose their access level (Admin / Accountant / Viewer), give or remove admin access, block or unblock users, send password resets, and see last login. It also has an overview health check, the audit log and backup. The system always keeps at least one active Admin.
- **Bank Statement Upload → Payment In / Payment Out:** upload a PDF/Excel/CSV statement, then use the **Bulk entry** table. Each line is pre-filled (party, Payment In/Out, expense, contra, or match to an existing entry) when the match is confident. You check the rows, tick them and click **Post selected**. Receipts and payments are adjusted against the selected bill or the oldest pending bills, and anything left over stays as an advance. A line can never be posted twice. You can also open this from the Payment In and Payment Out pages with **⬆ From bank statement**.
- **Party Ledger** (menu → Party Ledger): **Create Party Ledger** (a new customer or supplier with an opening balance), choose a party to view the ledger with running balance, opening and closing balance, and pending bills. You can download or print a **ledger statement PDF**, export to Excel, or send a WhatsApp balance message.

**Upgrading an existing database:** run `supabase/07_upgrade.sql` once in the SQL Editor. A new install runs `ALL_IN_ONE.sql`, which already includes it.

## What's inside

| Area | Features |
|---|---|
| Parties | Customers and suppliers, GSTIN with automatic state, opening Dr/Cr, credit days, a ledger for each party, balances, documents |
| Sales | GST invoices (CGST+SGST or IGST), automatic numbering `AAT/26-27/0001`, partial and full payment status, PDF and print, sales return / credit note |
| Purchases | Purchase bills with the supplier bill no. (duplicates blocked), bill PDF or image upload, ITC on/off, purchase return / debit note |
| Payment In / Out | Pick a party, adjust against pending bills (or auto-adjust oldest first), advances, UTR, cheque details, receipt upload, voucher PDF |
| Expenses | Direct expenses **without a purchase bill**: 14 categories plus your own, GST and ITC, paid or payable (settle later), bill upload |
| Banking | Many bank accounts plus cash, contra (deposit, withdrawal, transfer), bank book, reconciliation |
| Statement import | PDF (text), Excel, CSV. Column mapping is guessed automatically, UTR is extracted, and duplicate lines are blocked. Matching **suggestions** are shown and nothing posts until you confirm |
| Inventory | Items, HSN, GST, rates, opening stock, automatic stock in/out from purchases, sales and returns, adjustments, history, low-stock alert |
| Quotation / Challan | Quotation → invoice, challan → invoice, transport details, PDF |
| Service reports | Machine details, complaint, work done, technician, spare parts, charges, **customer signature**, PDF, create invoice from a report |
| Reports | Day Book, Cash Book, Bank Book, General Ledger, Sales/Purchase/Expense/Payment registers, Customer/Supplier ledger, Trial Balance, P&L, Balance Sheet, Receivables/Payables with ageing, Stock, GST summary plus HSN. Every report has date filters and **Excel and PDF export** |
| Dashboard | Revenue, purchases, expenses, profit, receivables, payables, cash, bank, invoices, pending, payment in/out, monthly chart |
| Admin | Company settings, users and roles (Admin / Accountant / Viewer), voucher prefixes, expense categories, audit log, full Excel backup |

### Accounting rules (posted automatically)
- **Sales invoice:** Dr Customer / Cr Sales / Cr Output CGST+SGST or IGST (and round off)
- **Credit note:** the reverse, using the Sales Returns account. It automatically reduces the original invoice balance.
- **Purchase bill:** Dr Purchases / Dr Input GST (if ITC is eligible) / Cr Supplier
- **Debit note:** the reverse, using the Purchase Returns account
- **Payment In:** Dr Bank/Cash / Cr Customer. **Payment Out:** Dr Supplier / Cr Bank/Cash
- **Expense:** Dr Expense (+ Input GST) / Cr Bank/Cash or Expenses Payable
- **Contra:** Dr To-account / Cr From-account
- **Opening balances:** posted against Opening Balance Equity on the books start date
- **Stock valuation:** quantity × the item's purchase rate (periodic method). Closing stock flows into P&L and the Balance Sheet.

### Safety guarantees
- A deferred database trigger **refuses any journal entry that does not balance**.
- Every create call carries a `client_request_id`. A double-click, refresh or network retry **cannot post twice**.
- Posted documents are never deleted. **Cancel** posts a reversal entry with a mandatory reason. Edits re-post the entry and keep the same voucher number.
- Row-Level Security is on for every table. Transactions can only be written through the posting functions.
- An audit log records every insert, update and delete: who did it, when, and the old and new values.
- Uploaded files go into a private bucket and are opened through 10-minute signed links.

---

## Setup (about 15 minutes)

### 1. Create the database
1. Create a project at https://supabase.com. Choose the **Mumbai (ap-south-1)** region.
2. Open **SQL Editor → New query**, paste all of `supabase/ALL_IN_ONE.sql` and click **Run**.
   This creates the tables, accounting engine, reports, security, storage bucket and chart of accounts. It adds no dummy data.
3. Under **Authentication → Providers → Email**, keep Email enabled. For an office system, you can turn off "Allow new users to sign up" after creating your users.

### 2. Create the first (admin) user
- Open the app and click **Create account**. The **first user automatically becomes Admin**.
- Every later user is created by the admin in **Admin Panel → Users & Access → Create user**. Self-signups stay blocked until an admin approves them there.
- For staff logins to work right away, turn off **Confirm email** in Supabase → Authentication → Providers → Email. Otherwise each new user must click the confirmation email first. Supabase's built-in email service only sends a few emails per hour.

### 3. Run locally
```bash
npm install
cp .env.example .env      # put your Project URL and anon key (Supabase → Project Settings → API)
npm run dev               # http://localhost:5173
```

### 4. Deploy (Netlify, same as your current app-aat.netlify.app)
- Push this folder to GitHub, then in Netlify choose **Add new site → Import from Git**.
- Build command `npm run build`, publish directory `dist` (already in `netlify.toml`).
- Under **Site settings → Environment variables**, add `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`, then deploy.
- In Supabase **Authentication → URL Configuration**, set the Site URL to your Netlify URL.

The same build also works on Cloudflare Pages or Render (static site, `dist`, SPA fallback in `public/_redirects`).

### 5. First-time configuration in the app
1. **Settings → Company:** check the details, set the **Books start date** (e.g. 2026-04-01), and add the bank details printed on invoices.
2. **Bank & Cash:** add each bank account with its opening balance. Edit "Cash in Hand" to set the opening cash.
3. **Parties:** add customers and suppliers with their opening balances.
4. **Items:** add products and spares with HSN, GST, rates and opening stock.
5. Check **Reports → Trial Balance**. It must show "agrees".

---

## Moving data from the existing app
This build was written against your specification. The current app's code and database were not accessible, so nothing was overwritten.
If the old app holds records you want to keep, export them to Excel/CSV and enter them as opening balances (parties, bank, stock) on the books start date. That is the cleanest way to start new books.

## Backups
- Supabase takes automatic daily backups on the Pro plan. Point-in-Time Recovery is optional.
- **Settings → Backup** downloads every table as one Excel workbook at any time.

## Tests
`tests/engine.test.mjs` runs the whole SQL setup on an embedded PostgreSQL (PGlite) and posts real test transactions:
sales, purchases, partial and advance receipts, payments, expenses with GST, payable expenses, contra, credit notes, edits, cancellations, quotation conversion, bank import de-duplication and matching, and a balanced journal.
It then checks the Trial Balance, P&L, Balance Sheet (difference 0), ledgers and dashboard figures against each other.
```bash
cd tests && npm init -y && npm i @electric-sql/pglite && node engine.test.mjs
```

## Project layout
```
supabase/      01_schema … 06_seed (+ ALL_IN_ONE.sql)
src/lib/       supabase client, API helpers, formatting, PDF, Excel/PDF export, bank statement parser
src/components layout, tables, dialogs, selects, attachments, signature pad, ledger
src/pages/     one file per module
```

## Notes and limits
- Scanned (image-only) PDF bank statements cannot be read. Download the Excel/CSV statement from net banking instead.
- The GST summary helps you prepare GSTR-1 and GSTR-3B. Have your GST practitioner confirm returns before you file them.
- E-invoicing (IRN/QR) and e-way bill generation through the government portals are not included. You can type the e-way bill number on invoices and challans.
