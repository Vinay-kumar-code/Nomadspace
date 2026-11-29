import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { User, Session } from '@supabase/supabase-js';
import { supabase, isSupabaseConfigured, hasGoogleSignIn } from '../lib/supabase';
import type { AccountType, Profile } from '../types';
import { isAccountType, profileDetails, profileFromUser } from '../lib/authHelpers';
import { getAndroidAuthRedirect, isNative, nativeAction } from '../lib/device';
import { hasServerStorage, requestStorage } from '../lib/serverStorage';
import { clearOfflineJourneys } from '../lib/offlineJourneys';

type AuthResult = { error: Error | null; needsEmailConfirmation?: boolean };

interface SignUpDetails {
  fullName: string;
  username: string;
  role: AccountType;
}

interface AuthContextType {
  user: User | null;
  profile: Profile | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  isAdmin: boolean;
  isAdminPortalOpen: boolean;
  openAdminPortal: () => void;
  closeAdminPortal: () => void;
  signIn: (email: string, password: string) => Promise<AuthResult>;
  signUp: (email: string, password: string, details: SignUpDetails) => Promise<AuthResult>;
  signInWithGoogle: () => Promise<AuthResult>;
  googleEnabled: boolean;
  resetPassword: (email: string) => Promise<AuthResult>;
  resendConfirmation: (email: string) => Promise<AuthResult>;
  updatePassword: (password: string) => Promise<AuthResult>;
  recovering: boolean;
  exitRecovery: () => void;
  signOut: () => Promise<void>;
  updateProfile: (updates: Partial<Profile>) => Promise<AuthResult>;
  isAuthModalOpen: boolean;
  authModalMode: 'signin' | 'signup';
  openAuthModal: (mode?: 'signin' | 'signup') => void;
  closeAuthModal: () => void;
  isOnboardingOpen: boolean;
  openOnboarding: () => void;
  closeOnboarding: () => void;
}

const AuthContext = createContext<AuthContextType | null>(null);

function authUnavailable() {
  if (!navigator.onLine) return new Error('Connect to the internet to sign in.');
  if (!isSupabaseConfigured) return new Error('Sign-in is unavailable on this build.');
  return null;
}

function asError(error: unknown) {
  return error instanceof Error ? error : new Error('Something went wrong. Please try again.');
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const previousAccount = useRef<string | undefined>(undefined);
  const recoveryDetected = useRef(false);
  const shownOnboarding = useRef(new Set<string>());
  const [session, setSession] = useState<Session | null>(null);
  const [row, setRow] = useState<{ id: string; value: Record<string, unknown> }>();
  const [busy, setBusy] = useState(false);
  const [initializing, setInitializing] = useState(isSupabaseConfigured);
  const [authModalMode, setAuthModalMode] = useState<'signin' | 'signup'>('signin');
  const [isAuthModalOpen, setAuthModalOpen] = useState(false);
  const [isOnboardingOpen, setOnboardingOpen] = useState(false);
  const [isAdminPortalOpen, setAdminPortalOpen] = useState(false);
  const [googleEnabled, setGoogleEnabled] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const user = session?.user ?? null;
  const userId = user?.id;
  const profile = user ? profileFromUser(user, row?.id === user.id ? row.value : null) : null;
  const isAdmin = profile?.activeRole === 'admin';

  useEffect(() => {
    if (!isSupabaseConfigured) return;
    const { data } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (event === 'SIGNED_OUT' && previousAccount.current) void clearOfflineJourneys(previousAccount.current).catch(() => {});
      previousAccount.current = nextSession?.user.id;
      if (event === 'PASSWORD_RECOVERY' && nextSession) {
        recoveryDetected.current = true;
        setRecovering(true);
        setAuthModalOpen(true);
        setOnboardingOpen(false);
      }
      setSession(nextSession);
      setInitializing(false);
    });
    return () => data.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!isAuthModalOpen || recovering) return;
    const controller = new AbortController();
    void hasGoogleSignIn(controller.signal).then(value => {
      if (!controller.signal.aborted) setGoogleEnabled(value);
    }, () => {});
    return () => controller.abort();
  }, [isAuthModalOpen, recovering]);

  useEffect(() => {
    if (!user || recovering || user.user_metadata.safarnama_profile || shownOnboarding.current.has(user.id)) return;
    if (!user.email_confirmed_at && user.app_metadata.provider === 'email') return;
    shownOnboarding.current.add(user.id);
    setOnboardingOpen(true);
  }, [user, recovering]);

  useEffect(() => {
    if (!isNative && !initializing && window.location.pathname === '/auth/recover' && !recovering) {
      const params = new URLSearchParams(window.location.search || window.location.hash.slice(1));
      if (!params.has('access_token') || params.has('error')) {
        window.history.replaceState(window.history.state, '', '/');
        setAuthModalOpen(true);
      }
    }
  }, [initializing, recovering]);

  useEffect(() => {
    if (!userId) return;
    let active = true;
    void supabase.from('profiles').select('*').eq('id', userId).maybeSingle().then(({ data }) => {
      if (active && data) setRow({ id: userId, value: data });
    });
    return () => { active = false; };
  }, [userId]);

  useEffect(() => {
    if (!isNative || !isSupabaseConfigured) return;
    async function completeSignIn(event: Event) {
      const { code, error, flow, flowId } = (event as CustomEvent<{ code?: string; error?: string; flow?: string; flowId?: string }>).detail;
      try {
        if (error || !code) throw new Error('Sign-in was not completed');
        const result = await supabase.auth.exchangeCodeForSession(code, { flowId });
        if (result.error) throw result.error;
        const isRecovery = flow === 'recovery' || recoveryDetected.current;
        setRecovering(isRecovery);
        setAuthModalOpen(isRecovery);
      } catch {
        const detail = flow === 'recovery' ? 'The recovery link is invalid or expired. Request a new link on this device.' : 'Sign-in couldn’t be completed. Please try again.';
        if (flow === 'recovery') setAuthModalOpen(true);
        window.dispatchEvent(new CustomEvent('nomadspace:notice', { detail }));
      }
    }
    window.addEventListener('nomadspace:auth-callback', completeSignIn);
    return () => window.removeEventListener('nomadspace:auth-callback', completeSignIn);
  }, []);

  async function runAuth(action: () => Promise<AuthResult>): Promise<AuthResult> {
    const unavailable = authUnavailable();
    if (unavailable) return { error: unavailable };
    setBusy(true);
    try { return await action(); }
    catch (error) { return { error: asError(error) }; }
    finally { setBusy(false); }
  }

  function signIn(email: string, password: string) {
    return runAuth(async () => {
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) return { error };
      setSession(data.session);
      setAuthModalOpen(false);
      return { error: null };
    });
  }

  function signUp(email: string, password: string, details: SignUpDetails) {
    return runAuth(async () => {
      const { data, error } = await supabase.auth.signUp({
        email, password,
        options: {
          emailRedirectTo: isNative ? getAndroidAuthRedirect() + '?flow=signup' : window.location.origin,
          data: { full_name: details.fullName, username: details.username, account_type: details.role },
        },
      });
      if (error) return { error };
      if (!data.session) return { error: null, needsEmailConfirmation: true };
      setSession(data.session);
      setAuthModalOpen(false);
      setOnboardingOpen(true);
      return { error: null };
    });
  }

  function resetPassword(email: string) {
    return runAuth(async () => {
      const redirectTo = isNative ? getAndroidAuthRedirect() + '?flow=recovery' : new URL('/auth/recover', window.location.origin).href;
      const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo });
      return { error };
    });
  }

  function resendConfirmation(email: string) {
    return runAuth(async () => {
      const emailRedirectTo = isNative ? getAndroidAuthRedirect() + '?flow=signup' : window.location.origin;
      const { error } = await supabase.auth.resend({ type: 'signup', email, options: { emailRedirectTo } });
      return { error };
    });
  }

  function closeRecovery() {
    recoveryDetected.current = false;
    setRecovering(false);
    setAuthModalOpen(false);
    if (!isNative && window.location.pathname === '/auth/recover') window.history.replaceState(window.history.state, '', '/');
  }

  function updatePassword(password: string) {
    return runAuth(async () => {
      if (!recovering || !session) return { error: new Error('Request a new recovery link to reset your password.') };
      const { error } = await supabase.auth.updateUser({ password });
      if (!error) closeRecovery();
      return { error };
    });
  }

  function signInWithGoogle() {
    return runAuth(async () => {
      const { data, error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: isNative ? getAndroidAuthRedirect() : window.location.origin, skipBrowserRedirect: isNative },
      });
      if (error) return { error };
      if (isNative) {
        if (!data.url) return { error: new Error('Google sign-in is unavailable.') };
        await nativeAction({ action: 'openAuth', url: data.url });
      }
      return { error: null };
    });
  }

  async function signOut() {
    const signingOut = userId;
    const { error } = await supabase.auth.signOut({ scope: 'local' });
    if (error) {
      window.dispatchEvent(new CustomEvent('nomadspace:notice', { detail: 'Could not sign out. Please try again.' }));
      return;
    }
    setSession(null);
    setRow(undefined);
    setAdminPortalOpen(false);
    setOnboardingOpen(false);
    if (signingOut) await clearOfflineJourneys(signingOut).catch(() => {});
  }

  async function updateProfile(updates: Partial<Profile>): Promise<AuthResult> {
    if (!profile || !user) return { error: new Error('Sign in to update your profile.') };
    const details = profileDetails({ ...profile, ...updates });
    if (hasServerStorage) {
      try { await requestStorage('me/handle/current', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: details.username }) }, true, user.id); }
      catch (error) { return { error: asError(error) }; }
    }
    const role = isAccountType(updates.activeRole) ? updates.activeRole : profile.activeRole;
    const { data, error } = await supabase.auth.updateUser({
      data: { safarnama_profile: details, ...(isAccountType(role) && { account_type: role }) },
    });
    if (error) return { error };
    if (data.user) setSession(previous => previous && previous.user.id === data.user.id ? { ...previous, user: data.user } : previous);
    return { error: null };
  }

  function openAuthModal(mode: 'signin' | 'signup' = 'signin') {
    setAuthModalMode(mode);
    setAuthModalOpen(true);
  }

  return <AuthContext.Provider value={{
    user, profile, isAuthenticated: Boolean(user), isLoading: initializing || busy, isAdmin,
    signIn, signUp, signInWithGoogle, googleEnabled, resetPassword, resendConfirmation, updatePassword, recovering,
    exitRecovery: () => { closeRecovery(); void signOut(); }, signOut, updateProfile,
    isAuthModalOpen, authModalMode, openAuthModal, closeAuthModal: () => setAuthModalOpen(false),
    isOnboardingOpen: isOnboardingOpen && Boolean(user) && !recovering, openOnboarding: () => user ? setOnboardingOpen(true) : openAuthModal(),
    closeOnboarding: () => setOnboardingOpen(false),
    isAdminPortalOpen: isAdminPortalOpen && isAdmin, openAdminPortal: () => { if (isAdmin) setAdminPortalOpen(true); },
    closeAdminPortal: () => setAdminPortalOpen(false),
  }}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('AuthProvider is required');
  return context;
}
