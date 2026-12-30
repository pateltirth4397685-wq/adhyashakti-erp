import { useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { useMasters } from './Masters';

// outline icons (24x24, stroke) - same look as the old Adhyashakti app
const P = {
  dashboard: 'M3 3h7v7H3zM14 3h7v7h-7zM14 14h7v7h-7zM3 14h7v7H3z',
  party: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
  item: 'M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16zM3.3 7 12 12l8.7-5M12 22V12',
  quotation: 'M6 2h12a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM8 6h8M8 10h2M12 10h2M16 10h0M8 14h2M12 14h2M16 14h0M8 18h2M12 18h4',
  invoice: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M8 13h8M8 17h8M8 9h2',
  purchase: 'M9 22a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM20 22a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6',
  service: 'M9 2h6a1 1 0 0 1 1 1v2H8V3a1 1 0 0 1 1-1zM16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2M9 12h6M9 16h4',
  challan: 'M21 8 12 3 3 8v8l9 5 4-2.2M3 8l9 5 9-5M12 13v8M15 18l2 2 4-4',
  expense: 'M6 2h12v20l-3-2-3 2-3-2-3 2zM9 7h6M9 11h6M9 15h4',
  bank: 'M3 5h18a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM2 10h20M2 8l10 5 10-5',
  payin: 'M3 5h18a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM2 9l10 5 10-5',
  upload: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12',
  statement: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M9 15l2 2 4-4',
  ledger: 'M4 19.5A2.5 2.5 0 0 1 6.5 17H20V2H6.5A2.5 2.5 0 0 0 4 4.5v15zM4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5',
  ret: 'M9 14 4 9l5-5M4 9h11a5 5 0 0 1 0 10h-1',
  contra: 'M17 1l4 4-4 4M3 11V9a4 4 0 0 1 4-4h14M7 23l-4-4 4-4M21 13v2a4 4 0 0 1-4 4H3',
  report: 'M3 3v18h18M7 15l4-4 3 3 5-6',
  gst: 'M9 14l6-6M9.5 8.5h.01M14.5 13.5h.01M5 3h14a2 2 0 0 1 2 2v16l-3-2-3 2-3-2-3 2-3-2-3 2V5a2 2 0 0 1 2-2z',
  journal: 'M12 20h9M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z',
  accounts: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  docs: 'M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z',
  admin: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68 1.65 1.65 0 0 0 10 3.17V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z',
  chevron: 'M9 6l6 6-6 6',
};
export function Icon({ name, size = 20 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={P[name] || P.invoice} />
    </svg>
  );
}

// main menu = same order as the old app
const MAIN = [
  ['/', 'dashboard', 'Dashboard'],
  ['/parties', 'party', 'Party'],
  ['/items', 'item', 'Item'],
  ['/docs/quotation', 'quotation', 'Quotation'],
  ['/docs/sale', 'invoice', 'Sale Invoice'],
  ['/docs/purchase', 'purchase', 'Purchase Invoice'],
  ['/service', 'service', 'Service Report'],
  ['/docs/delivery_challan', 'challan', 'Delivery Challan'],
  ['/expenses', 'expense', 'Expense'],
  ['/banking', 'bank', 'Bank Account'],
  ['/payments/in', 'payin', 'Payment In'],
  ['/payments/out', 'payin', 'Payment Out'],
  ['/reports/profit-loss', 'report', 'Profit & Loss'],
];
const MORE = [
  ['Auto entry', [['/bill-upload', 'upload', 'Upload Bill (auto entry)'], ['/bank-import', 'statement', 'Bank Statement Upload']]],
  ['Returns & ledger', [['/party-ledger', 'ledger', 'Party Ledger'], ['/docs/sale_return', 'ret', 'Sales Return / CN'], ['/docs/purchase_return', 'ret', 'Purchase Return / DN'], ['/transfers', 'contra', 'Contra / Transfers']]],
  ['Accounts', [['/reports', 'report', 'Reports'], ['/reports/gstr1', 'gst', 'GSTR-1 / GSTR-3B'], ['/journals', 'journal', 'Journal Vouchers'], ['/accounts', 'accounts', 'Chart of Accounts'], ['/documents', 'docs', 'Documents']]],
  ['Admin', [['/admin', 'admin', 'Admin Panel', true], ['/settings', 'settings', 'Settings']]],
];

export default function Layout() {
  const { company, profile, isAdmin } = useMasters();
  const [open, setOpen] = useState(false);
  const [more, setMore] = useState(() => { try { return localStorage.getItem('aat_menu_more') !== '0'; } catch { return true; } });
  const loc = useLocation();
  const isOn = (to) => (to === '/' ? loc.pathname === '/' : loc.pathname === to || loc.pathname.startsWith(to + '/'))
    && !(to === '/reports' && (loc.pathname.startsWith('/reports/gstr') || loc.pathname === '/reports/profit-loss'));
  const link = ([to, icon, label]) => (
    <NavLink key={to} to={to} end={to === '/'} className={() => (isOn(to) ? 'active' : '')}>
      <span className="ni"><Icon name={icon} /></span><span>{label}</span>
    </NavLink>
  );
  const toggleMore = () => { const v = !more; setMore(v); try { localStorage.setItem('aat_menu_more', v ? '1' : '0'); } catch { /* ignore */ } };
  return (
    <div className={`app v2 ${open ? 'nav-open' : ''}`}>
      <aside className="sidebar" onClick={() => setOpen(false)}>
        <div className="brand">
          <img src="/logo.png" alt="" className="brand-logo" onError={(e) => { e.currentTarget.style.display = 'none'; }} />
          <div className="brand-name">{(company?.name || 'Adhyashakti').split(' ')[0]}</div>
        </div>
        <nav>
          {MAIN.map(link)}
          <button type="button" className="nav-more" onClick={(e) => { e.stopPropagation(); toggleMore(); }}>
            <span>More</span><span className={`nav-chev ${more ? 'open' : ''}`}><Icon name="chevron" size={16} /></span>
          </button>
          {more && MORE.map(([group, links]) => (
            <div key={group} className="nav-group">
              <div className="nav-title">{group}</div>
              {links.filter((x) => !x[3] || isAdmin).map(link)}
            </div>
          ))}
        </nav>
      </aside>
      <div className="main">
        <header className="topbar">
          <button className="icon-btn hamburger" onClick={() => setOpen(!open)}>&#9776;</button>
          <div className="topbar-co">{company?.name} {company?.gstin ? `\u2022 GSTIN ${company.gstin}` : ''}</div>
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
