import { useState, type FormEvent } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { accountLabels } from '../../lib/authHelpers';
import type { AccountType } from '../../types';
import { Modal } from '../social/Primitives';

const accountDescriptions: Record<AccountType, string> = {
  traveler: 'Share stories and plan journeys.',
  local_guide: 'Share local knowledge and publish tours.',
  business: 'List a stay, agency, or local service.',
  destination_manager: 'Maintain destination pages and publish updates.',
};

export function AuthModal() {
  const auth = useAuth();
  if (!auth.isAuthModalOpen) return null;
  if (auth.recovering) return <RecoveryForm />;
  return <AccountForm key={auth.authModalMode} />;
}

function AccountForm() {
  const { authModalMode, closeAuthModal, signIn, signUp, signInWithGoogle, googleEnabled, resetPassword, resendConfirmation, isLoading } = useAuth();
  const [mode, setMode] = useState<'signin' | 'signup' | 'forgot' | 'resend'>(authModalMode);
  const [role, setRole] = useState<AccountType>('traveler');
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState('');
  const [confirmation, setConfirmation] = useState(false);
  const [notice, setNotice] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setConfirmation(false);
    setNotice('');
    if (mode === 'forgot' || mode === 'resend') {
      const result = await (mode === 'forgot' ? resetPassword(email.trim()) : resendConfirmation(email.trim()));
      if (result.error) setError(result.error.message);
      else setNotice(mode === 'forgot' ? 'If an account uses this address, a reset link will arrive shortly. Open it on this device.' : 'If this address has a pending signup, a new confirmation link will arrive shortly.');
      return;
    }
    if (mode === 'signup' && !fullName.trim()) {
      setError('Enter your name or business name.');
      return;
    }
    const result = mode === 'signin'
      ? await signIn(email.trim(), password)
      : await signUp(email.trim(), password, { fullName: fullName.trim(), username: username.trim().toLowerCase(), role });
    if (result.error) setError(result.error.message);
    else if (result.needsEmailConfirmation) setConfirmation(true);
  }

  function changeMode(value: typeof mode) {
    setMode(value); setError(''); setConfirmation(false); setNotice('');
  }

  const emailOnly = mode === 'forgot' || mode === 'resend';
  const title = { signin: 'Sign in to Nomadspace', signup: 'Join Nomadspace', forgot: 'Reset your password', resend: 'Resend confirmation' }[mode];
  const submitLabel = { signin: 'Sign in with email', signup: 'Create account', forgot: 'Send reset link', resend: 'Send confirmation link' }[mode];
  return <Modal title={title} onClose={closeAuthModal}>
    <div className="sn-secondary-form sn-account-dialog">
      <div className="sn-segment" role="group" aria-label="Access your account">
        {(['signin', 'signup'] as const).map(value => <button key={value} aria-pressed={mode === value} disabled={isLoading}
          onClick={() => changeMode(value)}>{value === 'signin' ? 'Sign in' : 'Create account'}</button>)}
      </div>
      {error && <p className="sn-form-feedback" role="alert">{error}</p>}
      {confirmation && <p className="sn-form-feedback success" role="status">Check your email for a confirmation link, then sign in.</p>}
      {notice && <p className="sn-form-feedback success" role="status">{notice}</p>}
      {mode === 'signin' && googleEnabled && <button className="sn-button secondary" disabled={isLoading} onClick={async () => {
        setError('');
        const result = await signInWithGoogle();
        if (result.error) setError(result.error.message);
      }}>Continue with Google</button>}
      <form className="sn-secondary-stack" onSubmit={submit}>
        {mode === 'signup' && <>
          <label className="sn-secondary-label">Account type<select className="sn-field" value={role} onChange={event => setRole(event.target.value as AccountType)}>
            {Object.entries(accountLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select><small className="sn-secondary-body">{accountDescriptions[role]}</small></label>
          <label className="sn-secondary-label">{role === 'business' ? 'Business name' : 'Full name'}<input className="sn-field" autoComplete="name" value={fullName} onChange={event => setFullName(event.target.value)} maxLength={80} required /></label>
          <label className="sn-secondary-label">Username<input className="sn-field" autoComplete="username" value={username} onChange={event => setUsername(event.target.value)} pattern="[A-Za-z0-9_]{3,24}" title="Use 3 to 24 letters, numbers, or underscores." required /></label>
        </>}
        <label className="sn-secondary-label">Email<input className="sn-field" type="email" autoComplete="email" value={email} onChange={event => setEmail(event.target.value)} required /></label>
        {!emailOnly && <div className="sn-secondary-label"><label htmlFor="account-password">Password</label><div className="sn-password-field">
          <input id="account-password" className="sn-field" type={visible ? 'text' : 'password'} value={password} onChange={event => setPassword(event.target.value)} autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} minLength={mode === 'signup' ? 6 : undefined} required />
          <button type="button" className="sn-icon" aria-label={visible ? 'Hide password' : 'Show password'} onClick={() => setVisible(!visible)}>{visible ? <EyeOff size={16} /> : <Eye size={16} />}</button>
        </div></div>}
        <button className="sn-button" disabled={isLoading || confirmation}>{isLoading ? 'Please wait…' : submitLabel}</button>
      </form>
      {mode === 'signin' && <div className="sn-secondary-actions">
        <button className="sn-community-link" type="button" onClick={() => changeMode('forgot')}>Forgot password?</button>
        <button className="sn-community-link" type="button" onClick={() => changeMode('resend')}>Resend confirmation</button>
      </div>}
      {mode === 'signup' && confirmation && <button className="sn-community-link" type="button" onClick={() => changeMode('resend')}>Resend confirmation</button>}
      {emailOnly && <button className="sn-community-link" type="button" onClick={() => changeMode('signin')}>Back to sign in</button>}
    </div>
  </Modal>;
}

function RecoveryForm() {
  const { exitRecovery, updatePassword, isLoading } = useAuth();
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (password !== confirmation) { setError('The passwords do not match.'); return; }
    setError('');
    const result = await updatePassword(password);
    if (result.error) setError(result.error.message);
    else window.dispatchEvent(new CustomEvent('nomadspace:notice', { detail: 'Password changed.' }));
  }

  return <Modal title="Choose a new password" onClose={() => { if (!isLoading) exitRecovery(); }}>
    <form className="sn-secondary-form sn-secondary-stack" onSubmit={submit}>
      <label className="sn-secondary-label">New password<input className="sn-field" type="password" required minLength={6}
        autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} /></label>
      <label className="sn-secondary-label">Confirm new password<input className="sn-field" type="password" required minLength={6}
        autoComplete="new-password" value={confirmation} onChange={event => setConfirmation(event.target.value)} /></label>
      {error && <p className="sn-form-feedback" role="alert">{error}</p>}
      <button className="sn-button" disabled={isLoading}>{isLoading ? 'Saving…' : 'Change password'}</button>
    </form>
  </Modal>;
}
