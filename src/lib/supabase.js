import { createClient } from '@supabase/supabase-js';

// Public project URL + publishable key (safe for the browser; data is protected by RLS).
// Used when the .env / hosting environment variables are missing.
const DEFAULT_URL = 'https://aqzjdwjebqpfgomjezqn.supabase.co';
const DEFAULT_KEY = 'sb_publishable_hzUdlPAcRqmGxg6T-NTMug_lvBTH3Ll';
const clean = (v) => String(v || '').trim().replace(/^https?:\/\/(https?:\/\/)/i, '$1');
const url = clean(import.meta.env.VITE_SUPABASE_URL) || DEFAULT_URL;
const key = clean(import.meta.env.VITE_SUPABASE_ANON_KEY) || DEFAULT_KEY;

export const configured = Boolean(url && key);

export const supabase = configured
  ? createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true } })
  : null;

// A second, non-persistent client used only by the Admin Panel to create a new
// login without signing the admin out of their own session.
export function createIsolatedClient() {
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: 'aat-admin-create-user' } });
}
