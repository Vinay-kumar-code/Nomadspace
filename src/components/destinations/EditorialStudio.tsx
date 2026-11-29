import { useState, type FormEvent } from 'react';
import { ShieldCheck } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useCommunity } from '../../context/CommunityContext';
import { useServerData } from '../../context/ServerDataContext';
import { useSocial } from '../../context/SocialContext';
import { hasServerStorage } from '../../lib/serverStorage';
import { formatIndiaDate } from '../../lib/destinationDiscovery';
import type { DestinationHub } from '../../types';
import { DestinationPicker } from '../common/DestinationPicker';
import { Modal } from '../social/Primitives';

type Action = 'verification' | 'claim' | 'transfer';

export function EditorialStudio({ managed }: { managed: DestinationHub[] }) {
  const { profile } = useAuth();
  const { destinations, findManager } = useCommunity();
  const { snapshot, write } = useServerData();
  const { profiles, notify } = useSocial();
  const [action, setAction] = useState<Action>();
  const [destination, setDestination] = useState('');
  const [search, setSearch] = useState('');
  const [recipient, setRecipient] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  if (!hasServerStorage || !profile) return null;
  const ownId = profile.id;
  const isGuide = profile.activeRole === 'local_guide';
  const isManager = profile.activeRole === 'destination_manager';
  const guide = snapshot?.guideApplications?.find(request => request.accountId === ownId);
  const approvedGuide = guide?.status === 'approved' && (guide.expiresAt ?? '') > new Date().toISOString();
  const activeGuide = approvedGuide || (!guide && profile.isVerifiedGuide);
  const claims = (snapshot?.managerClaims ?? []).filter(request => request.accountId === ownId);
  const owned = managed.filter(place => findManager(place.id) === ownId);
  const candidates = profiles.filter(person => person.id !== ownId && person.activeRole === 'destination_manager' &&
    (person.username.toLowerCase().includes(search.toLowerCase().trim().replace(/^@/, '')) ||
      person.fullName.toLowerCase().includes(search.toLowerCase().trim()))).slice(0, 10);

  function open(next: Action) {
    setAction(next); setDestination(''); setRecipient(''); setSearch(''); setError('');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !action) return;
    const evidence = String(new FormData(event.currentTarget).get('evidence') ?? '').trim();
    setBusy(true); setError('');
    try {
      if (action === 'verification') await write('public', 'guideApplications', ownId, { evidence });
      if (action === 'claim') await write('public', 'managerClaims', destination, { evidence });
      if (action === 'transfer') await write('public', 'managerTransfers', destination, { accountId: recipient });
      setAction(undefined);
      notify(action === 'transfer' ? 'Transfer offered.' : 'Request sent for review.');
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not send this request.'); }
    finally { setBusy(false); }
  }

  async function accept(placeId: string) {
    setBusy(true); setError('');
    try { await write('public', 'managerTransfers', placeId, { accept: true }); notify('Destination transferred.'); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not accept this transfer.'); }
    finally { setBusy(false); }
  }

  if (!isGuide && !isManager && !owned.length) return null;
  return <details className="sn-panel sn-panel-padding sn-secondary-stack">
    <summary>Verification and page access</summary>
    <div className="sn-secondary-stack">
      {isGuide && <div className="sn-row-heading">
        <span className="sn-list-text"><strong>Guide verification</strong>
          {activeGuide ? <small>Verified{guide?.expiresAt ? ' until ' + formatIndiaDate(guide.expiresAt.slice(0, 10)) : ''}</small>
            : guide && <small>{guide.status === 'pending' ? 'Awaiting review' : guide.status === 'approved' ? 'Expired' : guide.status}</small>}
        </span>
        {!activeGuide && guide?.status !== 'pending' && <button type="button" className="sn-button secondary" onClick={() => open('verification')}><ShieldCheck size={16} /> Apply</button>}
      </div>}
      <div className="sn-secondary-actions">
        {isManager && <button type="button" className="sn-button secondary" onClick={() => open('claim')}>Claim a destination</button>}
        {!!owned.length && <button type="button" className="sn-button secondary" onClick={() => open('transfer')}>Transfer a page</button>}
      </div>
      {isManager && claims.map(request => <div className="sn-row-heading" key={request.kind + request.target}>
        <span className="sn-list-text"><strong>{request.placeName}</strong><small>{request.kind === 'transfer' ? 'Transfer' : 'Claim'} · {request.status}</small></span>
        {request.kind === 'transfer' && request.status === 'pending' && <button type="button" className="sn-button secondary" disabled={busy} onClick={() => void accept(request.target)}>Accept transfer</button>}
      </div>)}
      {!action && error && <p className="sn-form-feedback" role="alert">{error}</p>}
    </div>
    {action && <Modal title={action === 'verification' ? 'Apply for guide verification' : action === 'claim' ? 'Claim a destination page' : 'Transfer a destination page'} onClose={() => { if (!busy) setAction(undefined); }}>
      <form className="sn-secondary-form sn-secondary-stack" onSubmit={submit}>
        {action !== 'verification' && <DestinationPicker destinations={action === 'transfer' ? owned : destinations.filter(place => !findManager(place.id))}
          value={destination} onChange={setDestination} required disabled={busy} />}
        {action === 'transfer' ? <>
          <p className="sn-secondary-body">The other manager must accept before the page changes hands.</p>
          <label className="sn-secondary-label">Find a destination manager<input className="sn-field" type="search" value={search} disabled={busy} onChange={event => { setSearch(event.target.value); setRecipient(''); }} /></label>
          {search.trim() && <label className="sn-secondary-label">New manager<select className="sn-field" required value={recipient} disabled={busy} onChange={event => setRecipient(event.target.value)}>
            <option value="">{candidates.length ? 'Choose a manager' : 'No matching managers'}</option>
            {candidates.map(person => <option value={person.id} key={person.id}>{person.fullName} (@{person.username})</option>)}
          </select></label>}
        </> : <label className="sn-secondary-label">{action === 'claim' ? 'Why should you manage this place?' : 'Tell us about your work as a guide'}
          <textarea className="sn-field" name="evidence" rows={5} required maxLength={1200} disabled={busy}
            placeholder="Add public professional links and relevant experience. Avoid identity or financial documents." />
        </label>}
        {error && <p className="sn-form-feedback" role="alert">{error}</p>}
        <button className="sn-button" disabled={busy || (action !== 'verification' && !destination) || (action === 'transfer' && !recipient)}>
          {busy ? 'Sending…' : action === 'transfer' ? 'Offer transfer' : 'Send request'}
        </button>
      </form>
    </Modal>}
  </details>;
}
