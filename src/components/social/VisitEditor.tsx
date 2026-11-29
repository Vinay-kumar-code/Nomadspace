import { useState, type FormEvent } from 'react';
import { Plus, Stamp, X } from 'lucide-react';
import { useSocial } from '../../context/SocialContext';
import { datesForStamp, todayInIndia } from '../../lib/passport';
import type { DestinationHub } from '../../types';
import { Modal } from './Primitives';

export function VisitEditor({ destination, onClose }: {
  destination: Pick<DestinationHub, 'id' | 'name' | 'state'>;
  onClose: () => void;
}) {
  const { passport, saveVisit, removeVisit, notify } = useSocial();
  const stamp = passport.find(visit => visit.destinationId === destination.id);
  const [dates, setDates] = useState(() => {
    const previous = datesForStamp(stamp);
    return (previous.length ? previous : ['']).map(value => ({ id: crypto.randomUUID(), value }));
  });
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (removing) {
        await removeVisit(destination.id);
        notify('Passport stamp removed.');
      } else {
        await saveVisit(destination, dates.map(item => item.value));
        notify(stamp ? 'Passport stamp updated.' : 'Stamp added to your passport.');
      }
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save your passport.');
    } finally { setBusy(false); }
  }

  return <Modal title={removing ? 'Remove this stamp?' : stamp ? 'Edit passport stamp' : 'Stamp your passport'} onClose={() => { if (!busy) onClose(); }}>
    <form className="sn-secondary-form" onSubmit={submit}>
      <div className="sn-passport-destination">
        <span className="sn-soft-icon"><Stamp size={20} /></span>
        <div><strong>{destination.name}</strong><p>{destination.state}</p></div>
      </div>
      {removing ? <p>Remove this destination and its visit dates from your passport?</p> : <div className="sn-secondary-stack">
        {dates.map((date, index) => <div key={date.id} className="sn-row-heading">
          <label className="sn-secondary-label">Visit date {dates.length > 1 ? index + 1 : '(optional)'}
            <input className="sn-field" type="date" value={date.value} max={todayInIndia()} onChange={event => {
              const value = event.target.value;
              setDates(previous => previous.map(item => item.id === date.id ? { ...item, value } : item));
            }} />
          </label>
          <button type="button" className="sn-icon" aria-label={`Remove visit date ${index + 1}`} onClick={() => setDates(previous => previous.filter(item => item.id !== date.id))}><X size={17} /></button>
        </div>)}
        {dates.length < 50 && <button type="button" className="sn-button secondary" onClick={() => setDates(previous => [...previous, { id: crypto.randomUUID(), value: '' }])}>
          <Plus size={15} /> {dates.length ? 'Add another visit date' : 'Add a visit date'}
        </button>}
      </div>}
      {error && <p className="sn-form-feedback" role="alert">{error}</p>}
      <div className="sn-secondary-actions">
        {stamp && <button type="button" disabled={busy} className="sn-button secondary" onClick={() => { setRemoving(!removing); setError(''); }}>
          {removing ? 'Keep stamp' : 'Remove stamp'}
        </button>}
        <button className="sn-button" disabled={busy}>{busy ? 'Saving…' : removing ? 'Remove stamp' : stamp ? 'Save changes' : 'Add stamp'}</button>
      </div>
    </form>
  </Modal>;
}
