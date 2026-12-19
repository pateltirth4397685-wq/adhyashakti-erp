import { useState } from 'react';
import { supabase } from '../lib/supabase';
import { friendlyError } from '../lib/api';

export default function Login() {
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ email: '', password: '', name: '' });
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
    <div className="login-screen">
      <form className="card login-card" onSubmit={submit}>
        <div className="brand login-brand"><div className="logo">AAT</div>
          <div><div className="brand-name">Adhyashakti Air Technology</div><div className="brand-sub">Business Accounting ERP</div></div></div>
        <h2>{mode === 'login' ? 'Sign in' : mode === 'signup' ? 'Create user' : 'Reset password'}</h2>
        {mode === 'signup' && <label className="field"><span className="field-label">Full name</span><input value={form.name} onChange={set('name')} required /></label>}
        <label className="field"><span className="field-label">Email</span><input type="email" autoComplete="username" value={form.email} onChange={set('email')} required /></label>
        {mode !== 'reset' && <label className="field"><span className="field-label">Password</span><input type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} value={form.password} onChange={set('password')} required /></label>}
        {msg && <div className={msg.ok ? 'ok-box' : 'error-box'}>{msg.text}</div>}
        <button className="btn primary block" disabled={busy}>{busy ? 'Please wait…' : mode === 'login' ? 'Login' : mode === 'signup' ? 'Create user' : 'Send reset link'}</button>
        <div className="login-links">
          {mode !== 'login' && <button type="button" className="linklike" onClick={() => setMode('login')}>Back to login</button>}
          {mode === 'login' && <button type="button" className="linklike" onClick={() => setMode('signup')}>New user? Create account</button>}
          {mode === 'login' && <button type="button" className="linklike" onClick={() => setMode('reset')}>Forgot password</button>}
        </div>
      </form>
    </div>
  );
}
