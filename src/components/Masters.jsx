import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase';
import { q, qAll } from '../lib/api';
import { appContext } from '../lib/exporters';
import { SearchSelect } from './ui';

const Ctx = createContext(null);

export function MastersProvider({ profile, children }) {
  const [state, setState] = useState({ company: null, parties: [], items: [], accounts: [], categories: [], loaded: false });
  const reload = useCallback(async () => {
    const [company, parties, items, accounts, categories] = await Promise.all([
      q(supabase.from('company').select('*').eq('id', 1).single()),
      qAll(() => supabase.from('parties').select('*').order('name')),
      qAll(() => supabase.from('items').select('*').order('name')),
      qAll(() => supabase.from('accounts').select('*').order('code', { nullsFirst: false }).order('name')),
      q(supabase.from('expense_categories').select('*').order('name')),
    ]);
    appContext.company = company;
    setState({ company, parties, items, accounts, categories, loaded: true });
  }, []);
  useEffect(() => { reload().catch((e) => setState((s) => ({ ...s, loaded: true, error: e.message }))); }, [reload]);
  const value = useMemo(() => ({
    ...state, reload, profile,
    canWrite: profile?.active && ['admin', 'accountant'].includes(profile.role),
    isAdmin: profile?.active && profile.role === 'admin',
    cashBank: state.accounts.filter((a) => ['cash', 'bank'].includes(a.subtype) && a.active),
    partyById: Object.fromEntries(state.parties.map((p) => [p.id, p])),
    itemById: Object.fromEntries(state.items.map((i) => [i.id, i])),
    accountById: Object.fromEntries(state.accounts.map((a) => [a.id, a])),
  }), [state, reload, profile]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
export const useMasters = () => useContext(Ctx);

export function PartySelect({ value, onChange, type, disabled, includeInactive }) {
  const { parties } = useMasters();
  const opts = parties
    .filter((p) => (includeInactive || p.active || p.id === value) && (!type || p.party_type === type || p.party_type === 'both'))
    .map((p) => ({ value: p.id, label: p.name, sub: [p.gstin, p.phone, p.city].filter(Boolean).join(' • ') }));
  return <SearchSelect options={opts} value={value} onChange={(v) => onChange(v)} placeholder="Select party…" disabled={disabled} />;
}

export function AccountSelect({ value, onChange, kinds = ['cash', 'bank'], disabled, all }) {
  const { accounts } = useMasters();
  const opts = accounts
    .filter((a) => (all || kinds.includes(a.subtype)) && (a.active || a.id === value))
    .map((a) => ({ value: a.id, label: a.name, sub: [a.code, a.type, a.subtype].filter(Boolean).join(' • ') }));
  return <SearchSelect options={opts} value={value} onChange={(v) => onChange(v)} placeholder="Select account…" disabled={disabled} />;
}

export function ItemSelect({ value, onChange, disabled }) {
  const { items } = useMasters();
  const opts = items.filter((i) => i.active || i.id === value)
    .map((i) => ({ value: i.id, label: i.name, sub: [i.sku, i.hsn && 'HSN ' + i.hsn, i.gst_rate + '%'].filter(Boolean).join(' • ') }));
  return <SearchSelect options={opts} value={value} onChange={(v, o) => onChange(v, o)} placeholder="Item…" disabled={disabled} />;
}
