import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  changeAuthPassword,
  isLocalAuthConfigured,
  onAuthSessionChange,
  readStoredSession,
  refreshAuthSession,
  signInWithPassword,
  signOutSession,
  signUpWithEmail,
  updateAuthUser,
  type AuthSession,
  type AuthUser,
} from '../lib/localAuth';
import type { AccountType, Profile } from '../types';
import { isAccountType, profileDetails, profileFromUser } from '../lib/authHelpers';
import { hasServerStorage, requestStorage } from '../lib/serverStorage';
import { clearOfflineJourneys } from '../lib/offlineJourneys';

type AuthResult = { error: Error | null };

interface SignUpDetails {
  fullName: string;
  username: string;
  role: AccountType;
}

interface AuthContextType {
  user: AuthUser | null;
  profile: Profile | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  isAdmin: boolean;
  isAdminPortalOpen: boolean;
  openAdminPortal: () => void;
  closeAdminPortal: () => void;
  signIn: (email: string, password: string) => Promise<AuthResult>;
  signUp: (email: string, password: string, details: SignUpDetails) => Promise<AuthResult>;
  changePassword: (currentPassword: string, newPassword: string) => Promise<AuthResult>;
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
  if (!navigator.onLine) return new Error('Connect to the server to sign in.');
  if (!isLocalAuthConfigured) return new Error('Sign-in is unavailable on this build.');
  return null;
}

function asError(error: unknown) {
  return error instanceof Error ? error : new Error('Something went wrong. Please try again.');
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const previousAccount = useRef<string | undefined>(undefined);
  const shownOnboarding = useRef(new Set<string>());
  const [session, setSession] = useState<AuthSession | null>(() => readStoredSession());
  const [busy, setBusy] = useState(false);
  const [initializing, setInitializing] = useState(() => Boolean(isLocalAuthConfigured && readStoredSession()));
  const [authModalMode, setAuthModalMode] = useState<'signin' | 'signup'>('signin');
  const [isAuthModalOpen, setAuthModalOpen] = useState(false);
  const [isOnboardingOpen, setOnboardingOpen] = useState(false);
  const [isAdminPortalOpen, setAdminPortalOpen] = useState(false);
  const user = session?.user ?? null;
  const userId = user?.id;
  const profile = user ? profileFromUser(user) : null;
  const isAdmin = profile?.activeRole === 'admin';

  useEffect(() => {
    if (!isLocalAuthConfigured) {
      setInitializing(false);
      return;
    }
    const unsubscribe = onAuthSessionChange(nextSession => {
      if (!nextSession && previousAccount.current) {
        void clearOfflineJourneys(previousAccount.current).catch(() => {});
      }
      previousAccount.current = nextSession?.user.id;
      setSession(nextSession);
    });
    const controller = new AbortController();
    if (readStoredSession()) {
      void refreshAuthSession(controller.signal).finally(() => {
        if (!controller.signal.aborted) setInitializing(false);
      });
    } else {
      setInitializing(false);
    }
    return () => {
      controller.abort();
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!user || user.user_metadata.safarnama_profile || shownOnboarding.current.has(user.id)) return;
    shownOnboarding.current.add(user.id);
    setOnboardingOpen(true);
  }, [user]);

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
      const nextSession = await signInWithPassword(email, password);
      setSession(nextSession);
      setAuthModalOpen(false);
      return { error: null };
    });
  }

  function signUp(email: string, password: string, details: SignUpDetails) {
    return runAuth(async () => {
      const nextSession = await signUpWithEmail(email, password, details);
      setSession(nextSession);
      setAuthModalOpen(false);
      setOnboardingOpen(true);
      return { error: null };
    });
  }

  function changePassword(currentPassword: string, newPassword: string) {
    return runAuth(async () => {
      const updatedUser = await changeAuthPassword(currentPassword, newPassword);
      setSession(previous => previous && previous.user.id === updatedUser.id ? { ...previous, user: updatedUser } : previous);
      return { error: null };
    });
  }

  async function signOut() {
    const signingOut = userId;
    await signOutSession();
    setSession(null);
    setAdminPortalOpen(false);
    setOnboardingOpen(false);
    if (signingOut) await clearOfflineJourneys(signingOut).catch(() => {});
  }

  async function updateProfile(updates: Partial<Profile>): Promise<AuthResult> {
    if (!profile || !user) return { error: new Error('Sign in to update your profile.') };
    const details = profileDetails({ ...profile, ...updates });
    if (hasServerStorage) {
      try {
        await requestStorage('me/handle/current', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: details.username }),
        }, true, user.id);
      } catch (error) {
        return { error: asError(error) };
      }
    }
    const role = isAccountType(updates.activeRole) ? updates.activeRole : profile.activeRole;
    try {
      const updatedUser = await updateAuthUser({
        safarnama_profile: details,
        ...(isAccountType(role) ? { account_type: role } : {}),
      });
      setSession(previous => previous && previous.user.id === updatedUser.id ? { ...previous, user: updatedUser } : previous);
      return { error: null };
    } catch (error) {
      return { error: asError(error) };
    }
  }

  function openAuthModal(mode: 'signin' | 'signup' = 'signin') {
    setAuthModalMode(mode);
    setAuthModalOpen(true);
  }

  return <AuthContext.Provider value={{
    user, profile, isAuthenticated: Boolean(user), isLoading: initializing || busy, isAdmin,
    signIn, signUp, changePassword, signOut, updateProfile,
    isAuthModalOpen, authModalMode, openAuthModal, closeAuthModal: () => setAuthModalOpen(false),
    isOnboardingOpen: isOnboardingOpen && Boolean(user), openOnboarding: () => user ? setOnboardingOpen(true) : openAuthModal(),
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
