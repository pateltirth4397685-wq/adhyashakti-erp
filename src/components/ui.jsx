import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { fyRange, monthRange, STATUS_LABEL, todayISO } from '../lib/format';

// ---------------- Toasts ----------------
const ToastCtx = createContext(() => {});
export function ToastProvider({ children }) {
  const [items, setItems] = useState([]);
  const push = useCallback((msg, type = 'success') => {
    const id = Math.random();
    setItems((s) => [...s, { id, msg, type }]);
    setTimeout(() => setItems((s) => s.filter((t) => t.id !== id)), type === 'error' ? 7000 : 3500);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts">{items.map((t) => <div key={t.id} className={`toast ${t.type}`}>{t.msg}</div>)}</div>
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

// ---------------- Confirm / prompt dialog ----------------
const ConfirmCtx = createContext(async () => false);
export function ConfirmProvider({ children }) {
  const [state, setState] = useState(null);
  const confirm = useCallback((opts) => new Promise((resolve) => setState({ ...opts, resolve, value: '' })), []);
  const close = (v) => { state.resolve(v); setState(null); };
  return (
    <ConfirmCtx.Provider value={confirm}>
      {children}
      {state && (
        <Modal title={state.title || 'Please confirm'} onClose={() => close(false)} width={460}>
          <p style={{ whiteSpace: 'pre-wrap' }}>{state.message}</p>
          {state.prompt && (
            <Field label={state.prompt}>
              <input autoFocus value={state.value} onChange={(e) => setState({ ...state, value: e.target.value })} />
            </Field>
          )}
          <div className="modal-actions">
            <button className="btn" onClick={() => close(false)}>Back</button>
            <button className={`btn ${state.danger ? 'danger' : 'primary'}`}
              disabled={state.prompt && !state.value.trim()}
              onClick={() => close(state.prompt ? state.value.trim() : true)}>{state.confirmText || 'Confirm'}</button>
          </div>
        </Modal>
      )}
    </ConfirmCtx.Provider>
  );
}
export const useConfirm = () => useContext(ConfirmCtx);

// ---------------- Modal ----------------
export function Modal({ title, children, onClose, width = 720, footer }) {
  useEffect(() => {
    const h = (e) => e.key === 'Escape' && onClose?.();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div className="modal" style={{ maxWidth: width }}>
        <div className="modal-head"><h3>{title}</h3><button className="icon-btn" onClick={onClose} aria-label="Close">×</button></div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-actions">{footer}</div>}
      </div>
    </div>
  );
}

export function Field({ label, children, hint, required, span }) {
  return (
    <label className={`field ${span ? 'span-' + span : ''}`}>
      <span className="field-label">{label}{required && <b className="req">*</b>}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

export function Badge({ status, children }) {
  return <span className={`badge b-${status}`}>{children || STATUS_LABEL[status] || status}</span>;
}

export const Loading = ({ text = 'Loading…' }) => <div className="loading"><span className="spinner" />{text}</div>;
export const ErrorBox = ({ error, onRetry }) =>
  error ? <div className="error-box">{error} {onRetry && <button className="btn small" onClick={onRetry}>Retry</button>}</div> : null;
export const Empty = ({ text = 'No records yet.' }) => <div className="empty">{text}</div>;

export function PageHeader({ title, sub, children }) {
  return (
    <div className="page-head">
      <div><h1>{title}</h1>{sub && <div className="sub">{sub}</div>}</div>
      <div className="page-actions">{children}</div>
    </div>
  );
}

export function Tabs({ tabs, value, onChange }) {
  return (
    <div className="tabs">
      {tabs.map(([k, l]) => <button key={k} className={value === k ? 'active' : ''} onClick={() => onChange(k)}>{l}</button>)}
    </div>
  );
}

export function useDateRange(initial = 'fy') {
  const [range, setRange] = useState(() => (initial === 'month' ? monthRange() : fyRange()));
  return [range, setRange];
}

export function DateRange({ value, onChange }) {
  const presets = useMemo(() => {
    const t = todayISO();
    const fy = fyRange(t);
    const prevFy = fyRange(`${Number(fy.from.slice(0, 4)) - 1}-06-01`);
    return [['This month', monthRange(t)], ['This FY', fy], ['Last FY', prevFy], ['Today', { from: t, to: t }]];
  }, []);
  return (
    <div className="daterange">
      <input type="date" value={value.from} onChange={(e) => onChange({ ...value, from: e.target.value })} />
      <span>to</span>
      <input type="date" value={value.to} onChange={(e) => onChange({ ...value, to: e.target.value })} />
      <select value="" onChange={(e) => { const p = presets[Number(e.target.value)]; if (p) onChange({ from: p[1].from, to: p[1].to }); }}>
        <option value="">Quick…</option>
        {presets.map((p, i) => <option key={p[0]} value={i}>{p[0]}</option>)}
      </select>
    </div>
  );
}

// Searchable dropdown
export function SearchSelect({ options, value, onChange, placeholder = 'Search…', disabled, allowClear = true }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [hi, setHi] = useState(0);
  const ref = useRef(null);
  const selected = options.find((o) => o.value === value);
  useEffect(() => {
    const h = (e) => ref.current && !ref.current.contains(e.target) && setOpen(false);
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);
  const filtered = useMemo(() => {
    const t = text.toLowerCase();
    return options.filter((o) => !t || o.label.toLowerCase().includes(t) || String(o.sub || '').toLowerCase().includes(t)).slice(0, 80);
  }, [options, text]);
  const pick = (o) => { onChange(o ? o.value : null, o); setOpen(false); setText(''); };
  return (
    <div className="ss" ref={ref}>
      <input
        disabled={disabled}
        value={open ? text : selected?.label || ''}
        placeholder={selected ? selected.label : placeholder}
        onFocus={() => { setOpen(true); setText(''); setHi(0); }}
        onChange={(e) => { setText(e.target.value); setOpen(true); setHi(0); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { setHi((h) => Math.min(h + 1, filtered.length - 1)); e.preventDefault(); }
          if (e.key === 'ArrowUp') { setHi((h) => Math.max(h - 1, 0)); e.preventDefault(); }
          if (e.key === 'Enter' && open && filtered[hi]) { pick(filtered[hi]); e.preventDefault(); }
        }}
      />
      {allowClear && value && !disabled && <button type="button" className="ss-clear" onClick={() => pick(null)}>×</button>}
      {open && (
        <div className="ss-menu">
          {filtered.length === 0 && <div className="ss-empty">No match</div>}
          {filtered.map((o, i) => (
            <div key={o.value} className={`ss-opt ${i === hi ? 'hi' : ''} ${o.value === value ? 'sel' : ''}`} onMouseDown={() => pick(o)}>
              <div>{o.label}</div>{o.sub && <small>{o.sub}</small>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function Stat({ label, value, tone, sub, onClick }) {
  return (
    <div className={`stat ${tone || ''} ${onClick ? 'clickable' : ''}`} onClick={onClick}>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
}

export function FilePicker({ files, onChange, label = 'Attach files (PDF / image)', accept = '.pdf,image/*' }) {
  return (
    <div className="filepicker">
      <label className="btn small">
        📎 {label}
        <input type="file" multiple accept={accept} hidden onChange={(e) => { onChange([...(files || []), ...e.target.files]); e.target.value = ''; }} />
      </label>
      {(files || []).map((f, i) => (
        <span key={i} className="chip">{f.name} <button type="button" onClick={() => onChange(files.filter((_, j) => j !== i))}>×</button></span>
      ))}
    </div>
  );
}
