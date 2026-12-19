-- =====================================================================
-- ADHYASHAKTI AIR TECHNOLOGY ERP — 06 MASTER SETUP (no dummy transactions)
-- Chart of accounts, voucher series, expense categories. Safe to re-run.
-- =====================================================================
insert into voucher_series (kind, prefix, label) values
  ('sale',             'AAT',  'Sales Invoice'),
  ('sale_return',      'CN',   'Credit Note / Sales Return'),
  ('purchase',         'PUR',  'Purchase Bill'),
  ('purchase_return',  'DN',   'Debit Note / Purchase Return'),
  ('quotation',        'QT',   'Quotation'),
  ('delivery_challan', 'DC',   'Delivery Challan'),
  ('payment_in',       'RCT',  'Receipt Voucher'),
  ('payment_out',      'PMT',  'Payment Voucher'),
  ('expense',          'EXP',  'Expense Voucher'),
  ('transfer',         'CTR',  'Contra Voucher'),
  ('journal',          'JV',   'Journal Voucher'),
  ('stock_adj',        'ADJ',  'Stock Adjustment'),
  ('service',          'SR',   'Service Report')
on conflict (kind) do nothing;

insert into accounts (code, name, type, subtype, is_system) values
  ('1000', 'Cash in Hand',                 'asset',     'cash',            true),
  ('1300', 'Stock in Hand',                'asset',     'stock',           true),
  ('1400', 'Input CGST',                   'asset',     'gst_input',       true),
  ('1401', 'Input SGST',                   'asset',     'gst_input',       true),
  ('1402', 'Input IGST',                   'asset',     'gst_input',       true),
  ('1500', 'Advances & Deposits',          'asset',     'current_asset',   true),
  ('1600', 'Furniture & Equipment',        'asset',     'fixed_asset',     true),
  ('1610', 'Vehicles',                     'asset',     'fixed_asset',     true),
  ('2000', 'Output CGST',                  'liability', 'gst_output',      true),
  ('2001', 'Output SGST',                  'liability', 'gst_output',      true),
  ('2002', 'Output IGST',                  'liability', 'gst_output',      true),
  ('2010', 'TDS Payable',                  'liability', 'duties_taxes',    true),
  ('2100', 'Expenses Payable',             'liability', 'expense_payable', true),
  ('2200', 'Loans (Liability)',            'liability', 'loan',            true),
  ('3000', 'Capital Account',              'equity',    'capital',         true),
  ('3100', 'Opening Balance Equity',       'equity',    'opening_equity',  true),
  ('3200', 'Drawings',                     'equity',    'drawings',        true),
  ('4000', 'Sales',                        'income',    'sales',           true),
  ('4010', 'Sales Returns',                'income',    'sales_return',    true),
  ('4100', 'Other Income',                 'income',    'other_income',    true),
  ('4110', 'Interest Received',            'income',    'other_income',    true),
  ('4120', 'Discount Received',            'income',    'other_income',    true),
  ('5000', 'Purchases',                    'expense',   'purchase',        true),
  ('5010', 'Purchase Returns',             'expense',   'purchase_return', true),
  ('5100', 'Freight Inward',               'expense',   'direct_expense',  true),
  ('5900', 'Round Off',                    'expense',   'round_off',       true),
  ('5910', 'Discount Allowed',             'expense',   'indirect_expense',true),
  ('5920', 'Depreciation',                 'expense',   'indirect_expense',true)
on conflict do nothing;

-- Expense categories (each with its own ledger)
do $$
declare r record; v_acc uuid;
begin
  for r in select * from (values
    ('6001','Electricity'),('6002','Telephone'),('6003','Internet'),('6004','Rent'),('6005','Salary'),
    ('6006','Petrol'),('6007','Diesel'),('6008','Transport'),('6009','Repair'),('6010','Maintenance'),
    ('6011','Travelling'),('6012','Bank Charges'),('6013','Office Expenses'),('6014','Other Expenses')) as t(code, name)
  loop
    insert into accounts (code, name, type, subtype, is_system)
    values (r.code, r.name || ' Expense', 'expense', 'indirect_expense', true)
    on conflict do nothing;
    select id into v_acc from accounts where code = r.code;
    insert into expense_categories (name, account_id) values (r.name, v_acc) on conflict (name) do nothing;
  end loop;
end $$;
