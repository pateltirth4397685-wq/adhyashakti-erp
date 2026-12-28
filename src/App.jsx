import { Component, useEffect, useState } from 'react';

class PageErrorBoundary extends Component {
  constructor(props) { super(props); this.state = { err: null }; }
  static getDerivedStateFromError(err) { return { err }; }
  render() {
    if (!this.state.err) return this.props.children;
    return (
      <div className="center-screen"><div className="card login-card">
        <h2>Something went wrong on this page</h2>
        <p className="error-box">{String(this.state.err?.message || this.state.err)}</p>
        <p className="muted">Send this message to support. Your data is safe.</p>
        <button className="btn primary" onClick={() => { window.location.hash = '#/'; window.location.reload(); }}>Go to Dashboard</button>
      </div></div>
    );
  }
}
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { configured, supabase } from './lib/supabase';
import { ConfirmProvider, Loading, ToastProvider } from './components/ui';
import { MastersProvider, useMasters } from './components/Masters';
import Layout from './components/Layout';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import Parties, { PartyDetail } from './pages/Parties';
import DocList from './pages/DocList';
import DocForm from './pages/DocForm';
import DocView from './pages/DocView';
import { PaymentList, PaymentView } from './pages/Payments';
import Expenses from './pages/Expenses';
import { BankAccounts, BankAccountDetail, Transfers } from './pages/Banking';
import BankImport from './pages/BankImport';
import { Items, ItemDetail } from './pages/Items';
import { ServiceList, ServiceForm } from './pages/Service';
import Reports from './pages/Reports';
import { ChartOfAccounts, Journals } from './pages/Accounts';
import Documents from './pages/Documents';
import Settings from './pages/Settings';
import Admin from './pages/Admin';
import PartyLedger from './pages/PartyLedger';
import BillUpload from './pages/BillUpload';

function Shell() {
  const { loaded, error } = useMasters();
  if (error) return <div className="center-screen"><div className="error-box">Could not load data: {error}</div></div>;
  if (!loaded) return <div className="center-screen"><Loading text="Loading company data…" /></div>;
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Dashboard />} />
        <Route path="parties" element={<Parties />} />
        <Route path="parties/:id" element={<PartyDetail />} />
        <Route path="docs/:type" element={<DocList />} />
        <Route path="docs/:type/new" element={<DocForm />} />
        <Route path="docs/:type/:id/edit" element={<DocForm />} />
        <Route path="docs/:type/:id" element={<DocView />} />
        <Route path="payments/:dir" element={<PaymentList />} />
        <Route path="payments/:dir/:id" element={<PaymentView />} />
        <Route path="expenses" element={<Expenses />} />
        <Route path="banking" element={<BankAccounts />} />
        <Route path="banking/:id" element={<BankAccountDetail />} />
        <Route path="transfers" element={<Transfers />} />
        <Route path="bank-import" element={<BankImport />} />
        <Route path="items" element={<Items />} />
        <Route path="items/:id" element={<ItemDetail />} />
        <Route path="service" element={<ServiceList />} />
        <Route path="service/new" element={<ServiceForm />} />
        <Route path="service/:id" element={<ServiceForm />} />
        <Route path="reports" element={<Reports />} />
        <Route path="reports/:report" element={<Reports />} />
        <Route path="journals" element={<Journals />} />
        <Route path="accounts" element={<ChartOfAccounts />} />
        <Route path="documents" element={<Documents />} />
        <Route path="settings" element={<Settings />} />
        <Route path="admin" element={<Admin />} />
        <Route path="bill-upload" element={<BillUpload />} />
        <Route path="party-ledger" element={<PartyLedger />} />
        <Route path="party-ledger/:id" element={<PartyLedger />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

function AuthGate() {
  const [session, setSession] = useState(undefined);
  const [profile, setProfile] = useState(undefined);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    // token refresh / tab focus sends a new session object for the SAME user: keep the old one so nothing reloads
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession((prev) => (prev && s && prev.user?.id === s.user?.id ? prev : s)));
    return () => sub.subscription.unsubscribe();
  }, []);

  const uid = session?.user?.id;
  useEffect(() => {
    if (!session) { setProfile(null); return; }
    setProfile(undefined);
    supabase.from('profiles').select('*').eq('id', session.user.id).maybeSingle()
      .then(({ data }) => setProfile(data || { id: session.user.id, email: session.user.email, active: false }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid]);

  if (session === undefined || (session && profile === undefined)) return <div className="center-screen"><Loading /></div>;
  if (!session) return <Login />;
  if (!profile?.active) {
    return (
      <div className="center-screen">
        <div className="card login-card">
          <h2>Access pending</h2>
          <p>Your login <b>{session.user.email}</b> is created but not yet approved. Ask the administrator to activate your user in <i>Admin Panel → Users &amp; Access</i>.</p>
          <button className="btn" onClick={() => supabase.auth.signOut()}>Logout</button>
        </div>
      </div>
    );
  }
  return (
    <MastersProvider profile={profile}>
      <HashRouter><PageErrorBoundary><Shell /></PageErrorBoundary></HashRouter>
    </MastersProvider>
  );
}

export default function App() {
  if (!configured) {
    return (
      <div className="center-screen">
        <div className="card login-card">
          <h2>Database not configured</h2>
          <p>Create a <code>.env</code> file (or set environment variables in Netlify) with <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_ANON_KEY</code>, then rebuild. See README.md.</p>
        </div>
      </div>
    );
  }
  return (
    <ToastProvider>
      <ConfirmProvider>
        <AuthGate />
      </ConfirmProvider>
    </ToastProvider>
  );
}
