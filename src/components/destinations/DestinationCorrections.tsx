import { useEffect, useState, type FormEvent } from 'react';
import { requestStorage } from '../../lib/serverStorage';
import { timeAgo } from '../../lib/utils';
import type { DestinationHub } from '../../types';
import { Modal } from '../social/Primitives';

const kinds = ['Pin', 'Photo', 'Guide details', 'Duplicate'];
interface Correction { id: string; kind: string; detail: string; sourceUrl?: string; createdAt: string }

export function SuggestDestinationCorrection({ place, onClose, onSaved }: { place: DestinationHub; onClose: () => void; onSaved: () => void }) {
  const [id] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      await requestStorage(`public/corrections/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        destinationId: place.id, kind: fields.get('kind'), detail: fields.get('detail'), sourceUrl: fields.get('source'),
      }) }, true);
      onSaved();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not send your suggestion.');
    } finally { setBusy(false); }
  }

  return <Modal title={`Suggest a correction for ${place.name}`} onClose={() => { if (!busy) onClose(); }}>
    <form className="sn-secondary-form" onSubmit={submit}>
      <label className="sn-secondary-label">What needs updating?<select className="sn-field" name="kind">{kinds.map(kind => <option key={kind}>{kind}</option>)}</select></label>
      <label className="sn-secondary-label">Suggested change<textarea className="sn-field" name="detail" rows={4} minLength={8} maxLength={1000} required autoFocus /></label>
      <label className="sn-secondary-label">Source link (optional)<input className="sn-field" type="url" name="source" maxLength={500} /></label>
      {error && <p className="sn-form-feedback" role="alert">{error}</p>}
      <button className="sn-button" disabled={busy}>{busy ? 'Sending…' : 'Send suggestion'}</button>
    </form>
  </Modal>;
}

export function DestinationCorrectionQueue({ place, onClose, onEdit }: { place: DestinationHub; onClose: () => void; onEdit: () => void }) {
  const [corrections, setCorrections] = useState<Correction[]>();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    requestStorage<{ corrections: Correction[] }>(`destinations/${encodeURIComponent(place.id)}/corrections`, { signal: controller.signal }, true)
      .then(result => { if (!controller.signal.aborted) setCorrections(result.corrections); })
      .catch(failure => { if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Could not load corrections.'); });
    return () => controller.abort();
  }, [place.id, attempt]);

  async function review(id: string, status: 'accepted' | 'dismissed') {
    setBusy(id);
    setError('');
    try {
      await requestStorage(`public/corrections/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status }) }, true);
      setCorrections(previous => previous?.filter(item => item.id !== id));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not review this suggestion.');
    } finally { setBusy(''); }
  }

  return <Modal title="Suggested corrections" onClose={() => { if (!busy) onClose(); }}>
    <div className="sn-panel-padding sn-secondary-stack">
      {error && <p className="sn-form-feedback" role="alert">{error} <button className="sn-community-link" onClick={() => { setError(''); setAttempt(value => value + 1); }}>Reload</button></p>}
      {!corrections && !error && <p role="status">Loading suggestions…</p>}
      {corrections?.length === 0 && <p>No pending suggestions.</p>}
      {corrections?.map(item => <article className="sn-panel sn-panel-padding sn-secondary-stack" key={item.id}>
        <h3>{item.kind}</h3><time className="sn-meta" dateTime={item.createdAt}>{timeAgo(item.createdAt)}</time>
        <p className="sn-community-detail">{item.detail}</p>
        {item.sourceUrl && <a className="sn-community-link" href={item.sourceUrl} target="_blank" rel="noopener noreferrer">Open source</a>}
        <div className="sn-secondary-actions">
          <button className="sn-button secondary" disabled={Boolean(busy)} onClick={onEdit}>Edit guide</button>
          <button className="sn-button secondary" disabled={Boolean(busy)} onClick={() => void review(item.id, 'accepted')}>Mark addressed</button>
          <button className="sn-community-link" disabled={Boolean(busy)} onClick={() => void review(item.id, 'dismissed')}>Dismiss</button>
        </div>
      </article>)}
    </div>
  </Modal>;
}
