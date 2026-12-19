-- =====================================================================
-- ADHYASHAKTI AIR TECHNOLOGY ERP — 03 REPORTS (all from posted journals)
-- =====================================================================

-- Balances per account: opening (before p_from), period Dr/Cr, closing. Dr is positive.
create or replace function account_balances(p_from date, p_to date)
returns table (account_id uuid, code text, name text, type text, subtype text, party_id uuid,
               opening numeric, debit numeric, credit numeric, closing numeric)
language sql stable security definer set search_path = public as $$
  select a.id, a.code, a.name, a.type, a.subtype, a.party_id,
         coalesce(sum(l.debit - l.credit) filter (where e.entry_date < p_from), 0) as opening,
         coalesce(sum(l.debit)  filter (where e.entry_date between p_from and p_to), 0) as debit,
         coalesce(sum(l.credit) filter (where e.entry_date between p_from and p_to), 0) as credit,
         coalesce(sum(l.debit - l.credit) filter (where e.entry_date <= p_to), 0) as closing
    from accounts a
    left join journal_lines l on l.account_id = a.id
    left join journal_entries e on e.id = l.entry_id
   where is_member()
   group by a.id
   order by a.type, a.code nulls last, a.name
$$;

-- Ledger with running balance (party ledger, cash book, bank book, general ledger)
create or replace function account_ledger(p_account uuid, p_from date, p_to date)
returns table (entry_id uuid, entry_date date, voucher_no text, source_type text, source_id uuid,
               narration text, particulars text, debit numeric, credit numeric, balance numeric)
language sql stable security definer set search_path = public as $$
  with op as (
    select coalesce(sum(l.debit - l.credit), 0) as bal
      from journal_lines l join journal_entries e on e.id = l.entry_id
     where l.account_id = p_account and e.entry_date < p_from
  ), rows as (
    select e.id as entry_id, e.entry_date, e.voucher_no, e.source_type, e.source_id, e.narration,
           (select string_agg(distinct a2.name, ', ') from journal_lines l2 join accounts a2 on a2.id = l2.account_id
             where l2.entry_id = e.id and l2.account_id <> p_account) as particulars,
           sum(l.debit) as debit, sum(l.credit) as credit, min(e.created_at) as created_at
      from journal_lines l join journal_entries e on e.id = l.entry_id
     where l.account_id = p_account and e.entry_date between p_from and p_to
     group by e.id
  )
  select null::uuid, p_from, null, 'opening', null::uuid, 'Opening Balance', null, null::numeric, null::numeric, (select bal from op)
   where is_member()
  union all
  select r.entry_id, r.entry_date, r.voucher_no, r.source_type, r.source_id, r.narration, r.particulars, r.debit, r.credit,
         (select bal from op) + sum(r.debit - r.credit) over (order by r.entry_date, r.created_at, r.entry_id)
    from rows r where is_member()
  order by 2, 10 nulls first
$$;

-- Day book: every journal line in the period
create or replace function day_book(p_from date, p_to date)
returns table (entry_id uuid, entry_date date, voucher_no text, source_type text, source_id uuid,
               narration text, is_reversal boolean, account_name text, debit numeric, credit numeric)
language sql stable security definer set search_path = public as $$
  select e.id, e.entry_date, e.voucher_no, e.source_type, e.source_id, e.narration, e.is_reversal,
         a.name, l.debit, l.credit
    from journal_entries e join journal_lines l on l.entry_id = e.id join accounts a on a.id = l.account_id
   where is_member() and e.entry_date between p_from and p_to
   order by e.entry_date, e.created_at, e.id, l.debit desc
$$;

-- Stock quantity on a date and value at current purchase rate
create or replace function stock_summary(p_to date)
returns table (item_id uuid, name text, sku text, category text, hsn text, unit text, item_type text,
               opening numeric, inward numeric, outward numeric, closing numeric,
               purchase_rate numeric, sale_rate numeric, value numeric, min_stock numeric, low_stock boolean)
language sql stable security definer set search_path = public as $$
  select i.id, i.name, i.sku, i.category, i.hsn, i.unit, i.item_type, i.opening_stock,
         coalesce(sum(m.qty) filter (where m.qty > 0), 0),
         coalesce(-sum(m.qty) filter (where m.qty < 0), 0),
         i.opening_stock + coalesce(sum(m.qty), 0),
         i.purchase_rate, i.sale_rate,
         round(greatest(i.opening_stock + coalesce(sum(m.qty), 0), 0) * i.purchase_rate, 2),
         i.min_stock,
         i.item_type = 'goods' and i.opening_stock + coalesce(sum(m.qty), 0) <= i.min_stock and i.min_stock > 0
    from items i left join stock_movements m on m.item_id = i.id and m.move_date <= p_to
   where is_member()
   group by i.id
   order by i.name
$$;

create or replace function stock_value(p_to date) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce(sum(value), 0) from stock_summary(p_to) where item_type = 'goods'
$$;

-- Profit & Loss (trading + P&L), periodic stock method
create or replace function _bal_rows(p_from date, p_to date) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(to_jsonb(b)), '[]'::jsonb) from account_balances(p_from, p_to) b
$$;

create or replace function profit_loss(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_rows jsonb; v_sales numeric; v_sret numeric; v_pur numeric; v_pret numeric; v_open numeric; v_close numeric;
  v_direct jsonb; v_direct_t numeric; v_ind jsonb; v_ind_t numeric; v_oinc jsonb; v_oinc_t numeric;
  v_gross numeric; v_net numeric;
begin
  perform require_member();
  v_rows := _bal_rows(p_from, p_to);
  select coalesce(sum(credit - debit) filter (where subtype = 'sales'), 0),
         coalesce(sum(debit - credit) filter (where subtype = 'sales_return'), 0),
         coalesce(sum(debit - credit) filter (where subtype = 'purchase'), 0),
         coalesce(sum(credit - debit) filter (where subtype = 'purchase_return'), 0)
    into v_sales, v_sret, v_pur, v_pret
    from jsonb_to_recordset(v_rows) as b(subtype text, debit numeric, credit numeric);
  v_open  := stock_value(p_from - 1);
  v_close := stock_value(p_to);
  select coalesce(jsonb_agg(jsonb_build_object('account_id', account_id, 'name', name, 'amount', debit - credit) order by name)
                  filter (where debit - credit <> 0), '[]'), coalesce(sum(debit - credit), 0)
    into v_direct, v_direct_t
    from jsonb_to_recordset(v_rows) as b(account_id uuid, name text, type text, subtype text, debit numeric, credit numeric)
   where type = 'expense' and subtype = 'direct_expense';
  select coalesce(jsonb_agg(jsonb_build_object('account_id', account_id, 'name', name, 'amount', debit - credit) order by name)
                  filter (where debit - credit <> 0), '[]'), coalesce(sum(debit - credit), 0)
    into v_ind, v_ind_t
    from jsonb_to_recordset(v_rows) as b(account_id uuid, name text, type text, subtype text, debit numeric, credit numeric)
   where type = 'expense' and subtype not in ('purchase', 'purchase_return', 'direct_expense');
  select coalesce(jsonb_agg(jsonb_build_object('account_id', account_id, 'name', name, 'amount', credit - debit) order by name)
                  filter (where credit - debit <> 0), '[]'), coalesce(sum(credit - debit), 0)
    into v_oinc, v_oinc_t
    from jsonb_to_recordset(v_rows) as b(account_id uuid, name text, type text, subtype text, debit numeric, credit numeric)
   where type = 'income' and subtype not in ('sales', 'sales_return');
  v_gross := (v_sales - v_sret) + v_close - v_open - (v_pur - v_pret) - v_direct_t;
  v_net := v_gross + v_oinc_t - v_ind_t;
  return jsonb_build_object(
    'from', p_from, 'to', p_to,
    'sales', v_sales, 'sales_returns', v_sret, 'net_sales', v_sales - v_sret,
    'purchases', v_pur, 'purchase_returns', v_pret, 'net_purchases', v_pur - v_pret,
    'opening_stock', v_open, 'closing_stock', v_close,
    'direct_expenses', v_direct, 'direct_total', v_direct_t,
    'cogs', v_open + (v_pur - v_pret) + v_direct_t - v_close,
    'gross_profit', v_gross,
    'other_income', v_oinc, 'other_income_total', v_oinc_t,
    'indirect_expenses', v_ind, 'indirect_total', v_ind_t,
    'net_profit', v_net);
end $$;

-- Balance sheet as on a date
create or replace function balance_sheet(p_to date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_rows jsonb; v_start date; v_stock_acct numeric; v_stock numeric; v_inc numeric; v_exp numeric; v_profit numeric;
  v_assets jsonb; v_liab jsonb; v_eq jsonb; v_ta numeric; v_tl numeric; v_te numeric; v_cur_profit numeric;
begin
  perform require_member();
  select books_start_date into v_start from company where id = 1;
  v_rows := _bal_rows(least(v_start, p_to), p_to);
  select coalesce(sum(closing) filter (where subtype = 'stock'), 0),
         coalesce(sum(-closing) filter (where type = 'income'), 0),
         coalesce(sum(closing) filter (where type = 'expense'), 0)
    into v_stock_acct, v_inc, v_exp
    from jsonb_to_recordset(v_rows) as b(type text, subtype text, closing numeric);
  v_stock := stock_value(p_to);
  v_profit := v_inc - v_exp + v_stock - v_stock_acct;     -- accumulated profit to date
  v_cur_profit := (profit_loss(greatest(fy_start(p_to), v_start), p_to)->>'net_profit')::numeric;

  with b as (select * from jsonb_to_recordset(v_rows) as x(name text, type text, subtype text, closing numeric)
              where type in ('asset', 'liability') and subtype <> 'stock'),
  g as (
    select case when subtype = 'cash' then 'Cash in Hand'
                when subtype = 'bank' then 'Bank Accounts'
                when subtype in ('receivable', 'payable') then 'Sundry Debtors'
                when subtype in ('gst_input', 'gst_output') then 'GST Input Credit / Tax Receivable'
                when subtype = 'fixed_asset' then 'Fixed Assets'
                else 'Other Current Assets' end as grp, name, closing as amt
      from b where closing > 0
    union all select 'Stock in Hand', 'Closing Stock (at purchase rate)', v_stock where v_stock <> 0
  )
  select coalesce(jsonb_agg(jsonb_build_object('group', grp, 'name', name, 'amount', amt) order by grp, name), '[]'),
         coalesce(sum(amt), 0) into v_assets, v_ta from g;

  with b as (select * from jsonb_to_recordset(v_rows) as x(name text, type text, subtype text, closing numeric)
              where type in ('asset', 'liability') and subtype <> 'stock'),
  g as (
    select case when subtype in ('receivable', 'payable') then 'Sundry Creditors'
                when subtype in ('gst_output', 'gst_input') then 'Duties & Taxes (GST Payable)'
                when subtype = 'expense_payable' then 'Expenses Payable'
                when subtype = 'loan' then 'Loans'
                when subtype in ('bank', 'cash') then 'Bank Overdraft / Negative Cash'
                else 'Other Liabilities' end as grp, name, -closing as amt
      from b where closing < 0
  )
  select coalesce(jsonb_agg(jsonb_build_object('group', grp, 'name', name, 'amount', amt) order by grp, name), '[]'),
         coalesce(sum(amt), 0) into v_liab, v_tl from g;

  with g as (
    select name, -closing as amt from jsonb_to_recordset(v_rows) as x(name text, type text, closing numeric)
     where type = 'equity' and closing <> 0
    union all select 'Profit & Loss (accumulated)', v_profit
  )
  select coalesce(jsonb_agg(jsonb_build_object('group', 'Capital & Reserves', 'name', name, 'amount', amt) order by name), '[]'),
         coalesce(sum(amt), 0) into v_eq, v_te from g;

  return jsonb_build_object('as_on', p_to, 'assets', v_assets, 'liabilities', v_liab, 'equity', v_eq,
    'total_assets', v_ta, 'total_liabilities', v_tl, 'total_equity', v_te,
    'profit_to_date', v_profit, 'current_year_profit', v_cur_profit,
    'difference', round(v_ta - v_tl - v_te, 2));
end $$;

-- GST summary by rate (outward, inward, expenses with ITC)
create or replace function gst_summary(p_from date, p_to date)
returns table (section text, gst_rate numeric, doc_count bigint, taxable numeric, cgst numeric, sgst numeric, igst numeric, total_tax numeric)
language sql stable security definer set search_path = public as $$
  select case i.doc_type when 'sale' then '1. Outward supplies (Sales)'
                         when 'sale_return' then '2. Less: Credit notes (Sales returns)'
                         when 'purchase' then '3. Inward supplies (Purchases - ITC)'
                         else '4. Less: Debit notes (Purchase returns)' end,
         l.gst_rate, count(distinct i.id), sum(l.taxable_value), sum(l.cgst), sum(l.sgst), sum(l.igst),
         sum(l.cgst + l.sgst + l.igst)
    from invoices i join invoice_lines l on l.invoice_id = i.id
   where is_member() and i.status <> 'cancelled' and i.doc_date between p_from and p_to
     and i.doc_type in ('sale', 'sale_return', 'purchase', 'purchase_return')
     and (i.doc_type in ('sale', 'sale_return') or i.itc_eligible)
   group by 1, 2
  union all
  select '5. Expenses with ITC', e.gst_rate, count(*), sum(e.amount), sum(e.cgst), sum(e.sgst), sum(e.igst), sum(e.cgst + e.sgst + e.igst)
    from expenses e
   where is_member() and e.status = 'active' and e.itc_eligible and e.exp_date between p_from and p_to
   group by 2
  order by 1, 2
$$;

create or replace function hsn_summary(p_from date, p_to date, p_side text)
returns table (hsn text, description text, unit text, qty numeric, taxable numeric, cgst numeric, sgst numeric, igst numeric, total numeric)
language sql stable security definer set search_path = public as $$
  select coalesce(l.hsn, '-'), min(l.description), min(l.unit),
         sum(case when i.doc_type like '%return' then -l.qty else l.qty end),
         sum(case when i.doc_type like '%return' then -l.taxable_value else l.taxable_value end),
         sum(case when i.doc_type like '%return' then -l.cgst else l.cgst end),
         sum(case when i.doc_type like '%return' then -l.sgst else l.sgst end),
         sum(case when i.doc_type like '%return' then -l.igst else l.igst end),
         sum(case when i.doc_type like '%return' then -l.total else l.total end)
    from invoices i join invoice_lines l on l.invoice_id = i.id
   where is_member() and i.status <> 'cancelled' and i.doc_date between p_from and p_to
     and i.doc_type in (case when p_side = 'sales' then 'sale' else 'purchase' end,
                        case when p_side = 'sales' then 'sale_return' else 'purchase_return' end)
   group by coalesce(l.hsn, '-')
   order by 1
$$;

-- Party balances (positive = receivable from party, negative = payable to party)
create or replace function party_balances(p_to date)
returns table (party_id uuid, name text, party_type text, phone text, gstin text, account_id uuid, balance numeric,
               pending_docs bigint, oldest_due date)
language sql stable security definer set search_path = public as $$
  select p.id, p.name, p.party_type, p.phone, p.gstin, p.account_id,
         coalesce((select sum(l.debit - l.credit) from journal_lines l join journal_entries e on e.id = l.entry_id
                    where l.account_id = p.account_id and e.entry_date <= p_to), 0),
         (select count(*) from invoices i where i.party_id = p.id and i.doc_type in ('sale', 'purchase')
             and i.status in ('open', 'partial')),
         (select min(coalesce(i.due_date, i.doc_date)) from invoices i where i.party_id = p.id
             and i.doc_type in ('sale', 'purchase') and i.status in ('open', 'partial'))
    from parties p where is_member()
   order by p.name
$$;

-- Dashboard figures
create or replace function dashboard_summary(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_pl jsonb; r jsonb;
begin
  perform require_member();
  v_pl := profit_loss(p_from, p_to);
  select jsonb_build_object(
    'revenue', (v_pl->>'net_sales')::numeric,
    'purchases', (v_pl->>'net_purchases')::numeric,
    'expenses', (v_pl->>'indirect_total')::numeric + (v_pl->>'direct_total')::numeric,
    'gross_profit', (v_pl->>'gross_profit')::numeric,
    'profit', (v_pl->>'net_profit')::numeric,
    'receivables', (select coalesce(sum(balance), 0) from party_balances(p_to) where balance > 0),
    'payables', (select coalesce(sum(-balance), 0) from party_balances(p_to) where balance < 0),
    'cash_balance', (select coalesce(sum(l.debit - l.credit), 0) from journal_lines l join journal_entries e on e.id = l.entry_id
                      join accounts a on a.id = l.account_id where a.subtype = 'cash' and e.entry_date <= p_to),
    'bank_balance', (select coalesce(sum(l.debit - l.credit), 0) from journal_lines l join journal_entries e on e.id = l.entry_id
                      join accounts a on a.id = l.account_id where a.subtype = 'bank' and e.entry_date <= p_to),
    'total_invoices', (select count(*) from invoices where doc_type = 'sale' and status <> 'cancelled' and doc_date between p_from and p_to),
    'invoice_value', (select coalesce(sum(grand_total), 0) from invoices where doc_type = 'sale' and status <> 'cancelled' and doc_date between p_from and p_to),
    'pending_invoices', (select count(*) from invoices where doc_type = 'sale' and status in ('open', 'partial')),
    'pending_amount', (select coalesce(sum(grand_total - paid_amount), 0) from invoices where doc_type = 'sale' and status in ('open', 'partial')),
    'overdue_invoices', (select count(*) from invoices where doc_type = 'sale' and status in ('open', 'partial') and due_date < current_date),
    'payment_in', (select coalesce(sum(amount), 0) from payments where direction = 'in' and status = 'active' and pay_date between p_from and p_to),
    'payment_out', (select coalesce(sum(amount), 0) from payments where direction = 'out' and status = 'active' and pay_date between p_from and p_to),
    'low_stock', (select count(*) from stock_summary(p_to) where low_stock),
    'unmatched_bank_lines', (select count(*) from bank_statement_lines where status = 'unmatched'),
    'gst_payable', (select coalesce(sum(-closing), 0) from account_balances(p_to, p_to) where subtype in ('gst_output', 'gst_input'))
  ) into r;
  return r;
end $$;

-- Monthly series for charts (FY containing p_date)
create or replace function monthly_summary(p_fy_start date)
returns table (month date, label text, sales numeric, purchases numeric, expenses numeric, profit numeric)
language plpgsql stable security definer set search_path = public as $$
declare m date; v jsonb;
begin
  perform require_member();
  for i in 0..11 loop
    m := (p_fy_start + make_interval(months => i))::date;
    v := profit_loss(m, (m + interval '1 month' - interval '1 day')::date);
    month := m; label := to_char(m, 'Mon YY');
    sales := (v->>'net_sales')::numeric;
    purchases := (v->>'net_purchases')::numeric;
    expenses := (v->>'indirect_total')::numeric + (v->>'direct_total')::numeric;
    profit := (v->>'net_profit')::numeric;
    return next;
  end loop;
end $$;

-- Book balance vs statement for reconciliation
create or replace function bank_reconciliation(p_account uuid, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_book numeric; v_stmt numeric; v_unrec_in numeric; v_unrec_out numeric; v_unmatched_cr numeric; v_unmatched_dr numeric;
begin
  perform require_member();
  select coalesce(sum(l.debit - l.credit), 0) into v_book from journal_lines l join journal_entries e on e.id = l.entry_id
   where l.account_id = p_account and e.entry_date <= p_to;
  select balance into v_stmt from bank_statement_lines where account_id = p_account and txn_date <= p_to and balance is not null
   order by txn_date desc, created_at desc limit 1;
  select coalesce(sum(amount) filter (where direction = 'in'), 0), coalesce(sum(amount) filter (where direction = 'out'), 0)
    into v_unrec_in, v_unrec_out from payments
   where account_id = p_account and status = 'active' and bank_line_id is null and pay_date <= p_to;
  select v_unrec_in + coalesce(sum(amount), 0) into v_unrec_in from transfers
   where to_account_id = p_account and status = 'active' and bank_line_id is null and tr_date <= p_to;
  select v_unrec_out + coalesce(sum(amount), 0) into v_unrec_out from transfers
   where from_account_id = p_account and status = 'active' and bank_line_id is null and tr_date <= p_to;
  select v_unrec_out + coalesce(sum(total), 0) into v_unrec_out from expenses
   where status = 'active' and bank_line_id is null and exp_date <= p_to
     and (account_id = p_account or settled_account_id = p_account);
  select coalesce(sum(credit), 0), coalesce(sum(debit), 0) into v_unmatched_cr, v_unmatched_dr
    from bank_statement_lines where account_id = p_account and status <> 'matched' and txn_date <= p_to;
  return jsonb_build_object('book_balance', v_book, 'statement_balance', v_stmt,
    'book_receipts_not_in_statement', v_unrec_in, 'book_payments_not_in_statement', v_unrec_out,
    'statement_credits_not_in_books', v_unmatched_cr, 'statement_debits_not_in_books', v_unmatched_dr);
end $$;
