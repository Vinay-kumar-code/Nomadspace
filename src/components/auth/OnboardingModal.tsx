import { useEffect, useState, type FormEvent } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useSocial } from '../../context/SocialContext';
import { useServerData } from '../../context/ServerDataContext';
import { hasServerStorage } from '../../lib/serverStorage';
import { accountLabels, isAccountType } from '../../lib/authHelpers';
import { removeMedia, storeMedia } from '../../lib/localMedia';
import { normalizeMediaFile } from '../../lib/storyDrafts';
import type { AccountType, Profile, PublicProfileField } from '../../types';
import { AndroidAbout } from '../common/AndroidAbout';
import { AccountTools } from '../common/AccountTools';
import { MediaPicker } from '../common/MediaPicker';
import { Modal, ProfileAvatar } from '../social/Primitives';

const publicFields: { id: PublicProfileField; label: string }[] = [
  { id: 'homeCity', label: 'Home city' }, { id: 'bio', label: 'Bio' }, { id: 'languagesSpoken', label: 'Languages spoken' },
];

export function OnboardingModal() {
  const { isOnboardingOpen, profile } = useAuth();
  return isOnboardingOpen && profile ? <ProfileEditor key={profile.id} profile={profile} /> : null;
}

function ProfileEditor({ profile }: { profile: Profile }) {
  const { closeOnboarding, updateProfile, changePassword } = useAuth();
  const { notify } = useSocial();
  const { write } = useServerData();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordSaved, setPasswordSaved] = useState(false);
  const [avatar, setAvatar] = useState(profile.avatarUrl);
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [visitor, setVisitor] = useState<Profile>();

  function readProfile(form: HTMLFormElement) {
    const data = new FormData(form);
    const read = (key: string) => String(data.get(key) ?? '').trim();
    const visible = publicFields.map(field => field.id).filter(field => data.has('public-' + field));
    return {
      fullName: read('name'), username: read('username').toLowerCase(), bio: read('bio'), homeCity: read('city'),
      languagesSpoken: [...new Set(read('languages').split(',').map(language => language.trim()).filter(Boolean))],
      activeRole: (read('account') || profile.activeRole) as AccountType, publicFields: visible,
    };
  }

  useEffect(() => {
    return () => { if (previewUrl) URL.revokeObjectURL(previewUrl); };
  }, [previewUrl]);

  function handleSelectAvatar(files: FileList | null) {
    const raw = files?.[0];
    if (!raw) return;
    try {
      const file = normalizeMediaFile(raw, false);
      setAvatarFile(file);
      setPreviewUrl(URL.createObjectURL(file));
      setError('');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Choose a JPG, PNG, WebP, or GIF photo under 8 MB.');
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const updates = readProfile(event.currentTarget);
    if (!updates.fullName) { setError('Enter your name or business name.'); return; }
    setBusy(true);
    setError('');
    let uploaded: string | undefined;
    let savedIdentity = false;
    try {
      if (avatarFile) {
        uploaded = await storeMedia(avatarFile);
      }
      const avatarUrl = uploaded ?? avatar;
      const result = await updateProfile({ ...updates, avatarUrl });
      if (result.error) throw result.error;
      savedIdentity = true;
      if (uploaded) { setAvatar(uploaded); setAvatarFile(null); setPreviewUrl(''); }
      if (hasServerStorage) {
        try { await write('me', 'profile', 'current', {}); }
        catch { setError('Your account was saved. Try saving again to update your public profile.'); return; }
      }
      closeOnboarding();
      notify('Profile settings saved.');
    } catch (failure) {
      if (uploaded && !savedIdentity) await removeMedia(uploaded).catch(() => {});
      setError(failure instanceof Error ? failure.message : 'Could not save your profile.');
    } finally { setBusy(false); }
  }

  return <Modal title="Profile settings" onClose={() => { if (!busy) closeOnboarding(); }}>
    <form className="sn-secondary-form sn-account-dialog" onSubmit={save}>
      <div className="sn-profile-photo-settings">
        <ProfileAvatar profile={{ ...profile, avatarUrl: previewUrl || avatar }} />
        <div className="sn-secondary-stack">
          <MediaPicker
            variant="compact"
            accept="image/jpeg,image/png,image/webp,image/gif,.jpg,.jpeg,.png,.webp,.gif"
            captureKind="image"
            disabled={busy}
            fileLabel={avatarFile || avatar ? 'Change photo' : 'Choose from gallery / files'}
            cameraLabel="Take photo"
            onSelect={handleSelectAvatar}
          />
          {(avatarFile || avatar) && <button className="sn-button secondary" type="button" disabled={busy} onClick={() => { setAvatarFile(null); setPreviewUrl(''); setAvatar(''); }}>Remove photo</button>}
        </div>
      </div>
      <div className="sn-account-fields">
        <label className="sn-secondary-label">Display name<input className="sn-field" name="name" autoComplete="name" defaultValue={profile.fullName} maxLength={80} required /></label>
        <label className="sn-secondary-label">Username<input className="sn-field" name="username" autoComplete="username" defaultValue={profile.username} pattern="[A-Za-z0-9_]{3,24}" title="Use 3 to 24 letters, numbers, or underscores." required /></label>
      </div>
      {isAccountType(profile.activeRole) && <label className="sn-secondary-label">Account type<select className="sn-field" name="account" defaultValue={profile.activeRole}>
        {Object.entries(accountLabels).map(([role, label]) => <option value={role} key={role}>{label}</option>)}
      </select></label>}
      <label className="sn-secondary-label">Home city<input className="sn-field" name="city" defaultValue={profile.homeCity} maxLength={80} /></label>
      <label className="sn-secondary-label">Bio<textarea className="sn-field" name="bio" rows={3} defaultValue={profile.bio} maxLength={320} /></label>
      <label className="sn-secondary-label">Languages spoken<input className="sn-field" name="languages" defaultValue={profile.languagesSpoken.join(', ')} placeholder="English, Tamil" maxLength={160} /></label>
      <details className="sn-secondary-stack">
        <summary>Public profile</summary>
        <div className="sn-secondary-stack">
          {publicFields.map(field => <label key={field.id}><input type="checkbox" name={'public-' + field.id}
            defaultChecked={profile.publicFields?.includes(field.id)} /> Show {field.label.toLowerCase()}</label>)}
          <button className="sn-button secondary" type="button" onClick={event => {
            if (event.currentTarget.form) setVisitor({ ...profile, ...readProfile(event.currentTarget.form), avatarUrl: previewUrl || avatar });
          }}>View as visitor</button>
        </div>
      </details>
      {error && <p className="sn-form-feedback" role="alert">{error}</p>}
      <div className="sn-secondary-actions"><button className="sn-button secondary" type="button" disabled={busy} onClick={closeOnboarding}>Cancel</button><button className="sn-button" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button></div>
    </form>
    <div className="sn-secondary-form sn-secondary-stack">
      <details className="sn-secondary-stack">
        <summary>Change password</summary>
        <form className="sn-secondary-stack" onSubmit={async event => {
          event.preventDefault();
          if (passwordBusy) return;
          const form = event.currentTarget;
          const fields = new FormData(form);
          const currentPassword = String(fields.get('currentPassword') ?? '');
          const nextPassword = String(fields.get('newPassword') ?? '');
          const confirmPassword = String(fields.get('confirmPassword') ?? '');
          if (nextPassword !== confirmPassword) { setPasswordError('The new passwords do not match.'); return; }
          setPasswordBusy(true);
          setPasswordError('');
          setPasswordSaved(false);
          try {
            const result = await changePassword(currentPassword, nextPassword);
            if (result.error) throw result.error;
            form.reset();
            setPasswordSaved(true);
            notify('Password updated.');
          } catch (failure) {
            setPasswordError(failure instanceof Error ? failure.message : 'Could not update password.');
          } finally { setPasswordBusy(false); }
        }}>
          <label className="sn-secondary-label">Current password<input className="sn-field" type="password" name="currentPassword" autoComplete="current-password" required /></label>
          <label className="sn-secondary-label">New password<input className="sn-field" type="password" name="newPassword" autoComplete="new-password" minLength={6} required /></label>
          <label className="sn-secondary-label">Confirm new password<input className="sn-field" type="password" name="confirmPassword" autoComplete="new-password" minLength={6} required /></label>
          {passwordError && <p className="sn-form-feedback" role="alert">{passwordError}</p>}
          {passwordSaved && <p className="sn-form-feedback success" role="status">Password updated.</p>}
          <button className="sn-button secondary" disabled={passwordBusy}>{passwordBusy ? 'Updating…' : 'Update password'}</button>
        </form>
      </details>
      <AndroidAbout />
      <AccountTools />
    </div>
    {visitor && <Modal title="Public profile preview" onClose={() => setVisitor(undefined)}>
      <div className="sn-secondary-form sn-secondary-stack">
        <div className="sn-row-heading sn-mini-profile"><ProfileAvatar profile={visitor} /><span><strong>{visitor.fullName}</strong><small>@{visitor.username}</small></span></div>
        {visitor.publicFields?.includes('bio') && visitor.bio && <p className="sn-secondary-body">{visitor.bio}</p>}
        {visitor.publicFields?.includes('homeCity') && visitor.homeCity && <p className="sn-secondary-body">{visitor.homeCity}</p>}
        {visitor.publicFields?.includes('languagesSpoken') && visitor.languagesSpoken.length > 0 && <p className="sn-secondary-body">{visitor.languagesSpoken.join(', ')}</p>}
      </div>
    </Modal>}
  </Modal>;
}
