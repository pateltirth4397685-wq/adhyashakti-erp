import { useState } from 'react';
import { supabase } from '../lib/supabase';
import { friendlyError } from '../lib/api';

export default function Login() {
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ email: '', password: '', name: '' });
  const [show, setShow] = useState(false);
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setMsg(null);
    try {
      if (mode === 'login') {
        const { error } = await supabase.auth.signInWithPassword({ email: form.email.trim(), password: form.password });
        if (error) throw error;
      } else if (mode === 'signup') {
        if (form.password.length < 8) throw new Error('Password must be at least 8 characters');
        const { data, error } = await supabase.auth.signUp({ email: form.email.trim(), password: form.password, options: { data: { full_name: form.name } } });
        if (error) throw error;
        setMsg({ ok: true, text: data.session ? 'Account created.' : 'Account created. Check your email to confirm, then log in. The administrator must approve new users.' });
        setMode('login');
      } else {
        const { error } = await supabase.auth.resetPasswordForEmail(form.email.trim(), { redirectTo: window.location.origin });
        if (error) throw error;
        setMsg({ ok: true, text: 'Password reset link sent to your email.' });
      }
    } catch (err) { setMsg({ ok: false, text: friendlyError(err) }); }
    setBusy(false);
  };

  return (
    <div className="login2">
      <div className="login2-side">
        <img src="/logo.png" alt="" className="login2-logo" onError={(e) => { e.currentTarget.style.display = 'none'; }} />
        <h1>Adhyashakti Air Technology</h1>
        <p>Accounting &amp; Billing</p>
        <ul>
          <li>GST Sale &amp; Purchase invoices (Tally Prime layout)</li>
          <li>Upload bill PDF - party and entry created automatically</li>
          <li>Bank statement upload - Payment In / Out &amp; expenses auto entry</li>
          <li>Party ledger, GSTR-1, GSTR-3B and all reports</li>
        </ul>
      </div>
      <div className="login2-main">
        <form className="login2-card" onSubmit={submit}>
          <h2>{mode === 'login' ? 'Welcome back' : mode === 'signup' ? 'Create user' : 'Reset password'}</h2>
          <p className="muted">{mode === 'login' ? 'Sign in to continue' : mode === 'signup' ? 'The administrator must approve new users' : 'We will email you a reset link'}</p>
          {mode === 'signup' && <label className="field"><span className="field-label">Full name</span><input value={form.name} onChange={set('name')} required /></label>}
          <label className="field"><span className="field-label">Email</span>
            <input type="email" autoComplete="username" placeholder="you@example.com" value={form.email} onChange={set('email')} required /></label>
          {mode !== 'reset' && (
            <label className="field"><span className="field-label">Password</span>
              <div className="pw-wrap">
                <input type={show ? 'text' : 'password'} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} value={form.password} onChange={set('password')} required />
                <button type="button" className="pw-eye" onClick={() => setShow(!show)}>{show ? 'Hide' : 'Show'}</button>
              </div>
            </label>
          )}
          {msg && <div className={msg.ok ? 'ok-box' : 'error-box'}>{msg.text}</div>}
          <button className="btn primary block big" disabled={busy}>{busy ? 'Please wait...' : mode === 'login' ? 'Login' : mode === 'signup' ? 'Create user' : 'Send reset link'}</button>
          <div className="login-links">
            {mode !== 'login' && <button type="button" className="linklike" onClick={() => { setMode('login'); setMsg(null); }}>Back to login</button>}
            {mode === 'login' && <button type="button" className="linklike" onClick={() => { setMode('reset'); setMsg(null); }}>Forgot password?</button>}
            {mode === 'login' && <button type="button" className="linklike" onClick={() => { setMode('signup'); setMsg(null); }}>New user</button>}
          </div>
        </form>
      </div>
    </div>
  );
}
