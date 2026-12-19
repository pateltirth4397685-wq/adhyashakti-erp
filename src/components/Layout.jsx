import { useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { useMasters } from './Masters';

const NAV = [
  ['Main', [['/', '📊', 'Dashboard'], ['/parties', '👥', 'Parties'], ['/party-ledger', '📘', 'Party Ledger']]],
  ['Sales', [['/docs/sale', '🧾', 'Sales Invoices'], ['/payments/in', '💰', 'Payment In'], ['/docs/sale_return', '↩️', 'Sales Return / CN'],
    ['/docs/quotation', '📝', 'Quotations'], ['/docs/delivery_challan', '🚚', 'Delivery Challans']]],
  ['Purchase', [['/bill-upload', '⬆️', 'Upload Bill (Auto Entry)'], ['/docs/purchase', '📥', 'Purchase Bills'], ['/payments/out', '💸', 'Payment Out'], ['/docs/purchase_return', '↪️', 'Purchase Return / DN']]],
  ['Expenses', [['/expenses', '🧮', 'Expenses']]],
  ['Cash & Bank', [['/payments/in?new=1', '\u2795', 'Create Payment In'], ['/payments/out?new=1', '\u2796', 'Create Payment Out'], ['/banking', '🏦', 'Bank & Cash'], ['/bank-import', '📑', 'Bank Statement Upload'], ['/transfers', '🔁', 'Contra / Transfers']]],
  ['Inventory', [['/items', '📦', 'Items & Stock']]],
  ['Service', [['/service', '🛠️', 'Service Reports']]],
  ['Accounts', [['/reports', '📈', 'Reports'], ['/reports/gstr1', '🧾', 'GSTR-1 / GSTR-3B'], ['/journals', '📒', 'Journal Vouchers'], ['/accounts', '🗂️', 'Chart of Accounts'], ['/documents', '📁', 'Documents']]],
  ['Admin', [['/admin', '🛡️', 'Admin Panel', true], ['/settings', '⚙️', 'Settings']]],
];

export default function Layout() {
  const { company, profile, isAdmin } = useMasters();
  const [open, setOpen] = useState(false);
  const loc = useLocation();
  return (
    <div className={`app ${open ? 'nav-open' : ''}`}>
      <aside className="sidebar" onClick={() => setOpen(false)}>
        <div className="brand">
          <div className="logo">AAT</div>
          <div><div className="brand-name">{company?.name || 'Adhyashakti Air Technology'}</div><div className="brand-sub">Accounting ERP</div></div>
        </div>
        <nav>
          {NAV.map(([group, links]) => (
            <div key={group} className="nav-group">
              <div className="nav-title">{group}</div>
              {links.filter((x) => !x[3] || isAdmin).map(([to, icon, label]) => (
                <NavLink key={to} to={to} end={to === '/'} className={({ isActive }) => (isActive || (to !== '/' && loc.pathname.startsWith(to + '/')) ? 'active' : '')}>
                  <span className="ni">{icon}</span>{label}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
      </aside>
      <div className="main">
        <header className="topbar">
          <button className="icon-btn hamburger" onClick={() => setOpen(!open)}>☰</button>
          <div className="topbar-co">GSTIN {company?.gstin} • FY Apr–Mar • ₹ INR</div>
          <div className="topbar-user">
            <span>{profile?.full_name || profile?.email}</span>
            <span className={`badge b-${profile?.role}`}>{profile?.role}</span>
            <button className="btn small" onClick={() => supabase.auth.signOut()}>Logout</button>
          </div>
        </header>
        <main className="content"><Outlet /></main>
      </div>
    </div>
  );
}
