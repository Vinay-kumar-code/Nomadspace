import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { isNative } from './device';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || '';
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || '';

export const isSupabaseConfigured = Boolean(
  supabaseUrl && 
  supabaseAnonKey && 
  !supabaseUrl.includes('your-project') &&
  !supabaseAnonKey.includes('your-anon-key') &&
  supabaseUrl.startsWith('http')
);

export async function hasGoogleSignIn(signal: AbortSignal) {
  if (!isSupabaseConfigured) return false;
  const response = await fetch(new URL('/auth/v1/settings', supabaseUrl), { headers: { apikey: supabaseAnonKey }, signal });
  if (!response.ok) return false;
  const settings = await response.json();
  return settings.external?.google === true;
}

// Fallback dummy client if user hasn't added .env yet, allowing the app to run smoothly
export const supabase: SupabaseClient = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: !isNative,
        flowType: isNative ? 'pkce' : 'implicit',
      },
    })
  : createClient('https://placeholder.supabase.co', 'placeholder-key', {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
