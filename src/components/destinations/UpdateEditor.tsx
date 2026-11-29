import { useState, type FormEvent } from 'react';
import { useCommunity } from '../../context/CommunityContext';
import type { DestinationHub, DestinationUpdate } from '../../types';
import { Modal } from '../social/Primitives';

const updateCategories: DestinationUpdate['category'][] = ['Weather', 'Opening hours', 'Travel advisory', 'Local news'];

export function UpdateEditor({ destination, update, onClose, onSave }: { destination: DestinationHub; update?: DestinationUpdate; onClose: () => void; onSave: () => void }) {
  const { publishUpdate } = useCommunity();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [draftId] = useState(() => update?.id ?? crypto.randomUUID());
  async function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    const startsOn = String(fields.get('starts') ?? '');
    const endsOn = String(fields.get('ends') ?? '');
    const sourceUrl = String(fields.get('source') ?? '').trim();
    if (startsOn && endsOn && startsOn > endsOn) { setError('Choose an end date on or after the start date.'); return; }
    if (sourceUrl && !sourceUrl.startsWith('https://')) { setError('Use a source address that starts with HTTPS.'); return; }
    setError('');
    setBusy(true);
    try {
      await publishUpdate(destination.id, {
        category: fields.get('category') as DestinationUpdate['category'],
        title: String(fields.get('title')), detail: String(fields.get('detail')), startsOn, endsOn, sourceUrl,
      }, draftId);
      onSave();
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not publish the update.'); }
    finally { setBusy(false); }
  }
  return <Modal title={update ? 'Edit destination update' : `Update ${destination.name}`} onClose={() => { if (!busy) onClose(); }}>
    <form className="sn-secondary-form" onSubmit={publish}>
      <label className="sn-secondary-label">Update type<select className="sn-field" name="category" defaultValue={update?.category}>{updateCategories.map(category => <option key={category}>{category}</option>)}</select></label>
      <label className="sn-secondary-label">Title<input className="sn-field" name="title" maxLength={120} defaultValue={update?.title} required autoFocus /></label>
      <label className="sn-secondary-label">What should travelers know?<textarea className="sn-field" name="detail" maxLength={2000} rows={5} required defaultValue={update?.detail} /></label>
      <div className="sn-account-fields">
        <label className="sn-secondary-label">Active from (India time)<input className="sn-field" type="date" name="starts" defaultValue={update?.startsOn} /></label>
        <label className="sn-secondary-label">Active through (India time)<input className="sn-field" type="date" name="ends" defaultValue={update?.endsOn} /></label>
      </div>
      <label className="sn-secondary-label">Source link<input className="sn-field" type="url" name="source" maxLength={2048} defaultValue={update?.sourceUrl} /></label>
      {error && <p className="sn-form-feedback" role="alert">{error}</p>}
      <div className="sn-secondary-actions"><button className="sn-button" disabled={busy}>{busy ? 'Saving…' : update ? 'Save changes' : 'Publish update'}</button></div>
    </form>
  </Modal>;
}
