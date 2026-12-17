import type { AccountType } from '../types';

export interface AuthUser {
  id: string;
  email: string;
  email_confirmed_at?: string | null;
  user_metadata: {
    full_name?: string;
    name?: string;
    username?: string;
    account_type?: string;
    role?: string;
    avatar_url?: string;
    picture?: string;
    bio?: string;
    home_city?: string;
    safarnama_profile?: Record<string, unknown>;
    [key: string]: unknown;
  };
  app_metadata: {
    provider?: string;
    role?: string;
    verified_guide?: boolean;
    managed_destination_ids?: string[];
    [key: string]: unknown;
  };
  created_at?: string;
  updated_at?: string;
}

export interface AuthSession {
  access_token: string;
  token_type: 'bearer';
  expires_at: string;
  user: AuthUser;
}

const configuredUrl = (import.meta.env.VITE_API_URL ?? '').trim().replace(/\/+$/, '');
export const isLocalAuthConfigured = Boolean(
  configuredUrl || (import.meta.env.MODE !== 'android' && import.meta.env.VITE_SERVER_STORAGE !== '0'),
);

const storageKey = 'nomadspace.auth.session';
const listeners = new Set<(session: AuthSession | null) => void>();

export function readStoredSession(): AuthSession | null {
  if (typeof window === 'undefined' || !isLocalAuthConfigured) return null;
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AuthSession;
    if (!parsed?.access_token || !parsed?.user?.id) {
      window.localStorage.removeItem(storageKey);
      return null;
    }
    if (parsed.expires_at && Date.parse(parsed.expires_at) <= Date.now()) {
      window.localStorage.removeItem(storageKey);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writeStoredSession(session: AuthSession | null) {
  if (typeof window !== 'undefined') {
    if (session) window.localStorage.setItem(storageKey, JSON.stringify(session));
    else window.localStorage.removeItem(storageKey);
  }
  for (const listener of listeners) listener(session);
}

export function onAuthSessionChange(listener: (session: AuthSession | null) => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getAuthToken(): string | null {
  return readStoredSession()?.access_token ?? null;
}

export function clearInvalidSession() {
  if (readStoredSession()) writeStoredSession(null);
}

async function authFetch<T>(path: string, options: RequestInit = {}, token?: string | null): Promise<T> {
  const headers = new Headers(options.headers);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  let response: Response;
  try {
    response = await fetch(`${configuredUrl}/api/auth/${path}`, { ...options, headers, redirect: 'error' });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new Error('Could not reach the Nomadspace server. Check your connection and try again.');
  }
  const result = await response.json().catch(() => null);
  if (!response.ok || result === null) {
    if (response.status === 401 || response.status === 410) clearInvalidSession();
    throw new Error(typeof result?.error === 'string' ? result.error : 'Authentication request failed.');
  }
  return result as T;
}

export async function refreshAuthSession(signal?: AbortSignal): Promise<AuthSession | null> {
  const stored = readStoredSession();
  if (!stored) return null;
  try {
    const { user } = await authFetch<{ user: AuthUser }>('me', { signal }, stored.access_token);
    const updated: AuthSession = { ...stored, user };
    writeStoredSession(updated);
    return updated;
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return stored;
    return readStoredSession();
  }
}

export async function signInWithPassword(email: string, password: string): Promise<AuthSession> {
  const { session } = await authFetch<{ user: AuthUser; session: AuthSession }>('signin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  writeStoredSession(session);
  return session;
}

export async function signUpWithEmail(
  email: string,
  password: string,
  details: { fullName: string; username: string; role: AccountType },
): Promise<AuthSession> {
  const { session } = await authFetch<{ user: AuthUser; session: AuthSession }>('signup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, ...details }),
  });
  writeStoredSession(session);
  return session;
}

export async function signOutSession(): Promise<void> {
  const token = getAuthToken();
  try {
    if (token) {
      await fetch(`${configuredUrl}/api/auth/signout`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        redirect: 'error',
      }).catch(() => {});
    }
  } finally {
    writeStoredSession(null);
  }
}

export async function updateAuthUser(updates: {
  safarnama_profile?: Record<string, unknown>;
  account_type?: AccountType;
}): Promise<AuthUser> {
  const stored = readStoredSession();
  if (!stored) throw new Error('Sign in to update your profile.');
  const { user } = await authFetch<{ user: AuthUser }>('me', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(updates),
  }, stored.access_token);
  writeStoredSession({ ...stored, user });
  return user;
}

export async function changeAuthPassword(currentPassword: string, newPassword: string): Promise<AuthUser> {
  const stored = readStoredSession();
  if (!stored) throw new Error('Sign in to change your password.');
  const { user } = await authFetch<{ ok: boolean; user: AuthUser }>('password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ currentPassword, newPassword }),
  }, stored.access_token);
  writeStoredSession({ ...stored, user });
  return user;
}
