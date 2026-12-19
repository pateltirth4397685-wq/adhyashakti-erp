import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from './supabase';

export const newId = () =>
  (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  }));

const FRIENDLY = [
  [/inv_supplier_bill_uq/, 'This supplier bill number has already been entered for this supplier.'],
  [/parties_name_uq/, 'A party with this name already exists.'],
  [/items_name_uq/, 'An item with this name already exists.'],
  [/items_sku_uq/, 'An item with this code/SKU already exists.'],
  [/accounts_name_uq/, 'An account with this name already exists.'],
  [/expense_categories_name_key/, 'This expense category already exists.'],
  [/violates foreign key constraint/, 'This record is used by other entries and cannot be removed.'],
  [/row-level security|permission denied/i, 'You do not have permission for this action. Ask the admin to grant Accountant access.'],
  [/Failed to fetch|NetworkError/i, 'Network error — check your internet connection. Nothing was saved twice: retry safely.'],
];

export function friendlyError(e) {
  const msg = e?.message || String(e || 'Unknown error');
  for (const [re, text] of FRIENDLY) if (re.test(msg)) return text;
  return msg.replace(/^DUPLICATE_REFERENCE: /, '');
}

export class ApiError extends Error {
  constructor(raw) {
    super(friendlyError(raw));
    this.raw = raw?.message || String(raw);
    this.code = /DUPLICATE_REFERENCE/.test(this.raw) ? 'DUPLICATE_REFERENCE' : raw?.code;
  }
}

export async function rpc(fn, args = {}) {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new ApiError(error);
  return data;
}

// Throwing wrapper for query builders: await q(supabase.from('x').select())
export async function q(builder) {
  const { data, error } = await builder;
  if (error) throw new ApiError(error);
  return data;
}

// Fetch all rows (pages of 1000) for large registers
export async function qAll(makeBuilder) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await makeBuilder().range(from, from + 999);
    if (error) throw new ApiError(error);
    out.push(...data);
    if (data.length < 1000) break;
  }
  return out;
}

export function useQuery(fn, deps = []) {
  const [state, setState] = useState({ data: null, loading: true, error: null });
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const run = useCallback(async () => {
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const data = await fnRef.current();
      setState({ data, loading: false, error: null });
    } catch (e) {
      setState({ data: null, loading: false, error: friendlyError(e) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { run(); }, [run]);
  return { ...state, reload: run };
}
