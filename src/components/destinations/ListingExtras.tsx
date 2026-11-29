import { useEffect, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useServerData } from '../../context/ServerDataContext';
import { hasServerStorage, requestStorage } from '../../lib/serverStorage';
import { formatIndiaDate, indiaDate } from '../../lib/destinationDiscovery';
import { formatINR } from '../../lib/utils';
import type { DestinationListing } from '../../types';
import { Modal } from '../social/Primitives';

export function ListingExtras({ listing, preview = false }: { listing: DestinationListing; preview?: boolean }) {
  const { profile, user, openAuthModal } = useAuth();
  const { write } = useServerData();
  const [asking, setAsking] = useState(false);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [people, setPeople] = useState('2');
  const [nights, setNights] = useState('1');
  const tour = listing.tourDetails;
  const today = indiaDate();
  const departures = tour?.departures?.filter(slot => slot.date >= today) ?? [];
  const count = Number(people);
  const duration = Number(nights);
  const valid = count >= 1 && count <= 50 && Number.isInteger(count) && duration >= 1 && duration <= 60 && Number.isInteger(duration);
  const multiplier = tour?.priceBasis === 'Per person' ? count : tour?.priceBasis === 'Per night' ? duration : 1;
  return <div className="sn-secondary-stack">
    {departures.length > 0 && <details><summary>Departure availability</summary><ul>
      {departures.map(slot => <li key={slot.date}>{formatIndiaDate(slot.date)} · {slot.seats ? `${slot.seats} places available` : 'Full'}</li>)}
    </ul></details>}
    {tour?.priceBasis && listing.priceInr !== undefined && <details className="sn-secondary-stack"><summary>Estimate group price</summary>
      {tour.priceBasis === 'Per person' && <label>Travelers<input className="sn-field" type="number" min={1} max={50} value={people} onChange={event => setPeople(event.target.value)} /></label>}
      {tour.priceBasis === 'Per night' && <label>Nights<input className="sn-field" type="number" min={1} max={60} value={nights} onChange={event => setNights(event.target.value)} /></label>}
      {valid && <p><strong>From {formatINR(listing.priceInr * multiplier)}</strong> · Ask the listing owner for a final quote.</p>}
    </details>}
    {!preview && hasServerStorage && listing.author.id !== profile?.id && <button className="sn-community-link" onClick={() => {
      if (!profile) openAuthModal(); else { setSent(false); setError(''); setAsking(true); }
    }}>Ask about this listing</button>}
    {asking && <Modal title={'Ask about ' + listing.title} onClose={() => { if (!busy) setAsking(false); }}>
      {sent ? <div className="sn-secondary-form"><p role="status">Inquiry sent. The owner can reply by email.</p></div> :
      <form className="sn-secondary-form" onSubmit={async event => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        setBusy(true); setError('');
        try { await write('public', 'inquiries', listing.id, { message: data.get('message'), email: data.get('email') }); setSent(true); }
        catch (error) { setError((error as Error).message); }
        finally { setBusy(false); }
      }}>
        <label>Question<textarea className="sn-field" name="message" maxLength={900} rows={4} required /></label>
        <label>Email for replies<input className="sn-field" type="email" name="email" defaultValue={user?.email} maxLength={254} required /></label>
        <small>Your message and reply address are visible to the listing owner.</small>
        {error && <p role="alert">{error}</p>}
        <button className="sn-button" disabled={busy}>Send inquiry</button>
      </form>}
    </Modal>}
  </div>;
}

type Inquiry = { id: string; title?: string; message: string; reply_email: string; created: string; resolved: number };
export function InquiryInbox({ close }: { close: () => void }) {
  const { user } = useAuth();
  const { write, snapshot } = useServerData();
  const [inquiries, setInquiries] = useState<Inquiry[]>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void requestStorage<Inquiry[]>('me/inquiries', { signal: controller.signal }, true, user?.id).then(setInquiries, error => {
      if (!controller.signal.aborted) setError(error.message);
    });
    return () => controller.abort();
  }, [user?.id, snapshot?.revision]);
  return <Modal title="Listing inquiries" onClose={close}><div className="sn-secondary-form sn-secondary-stack">
    {error && <p role="alert">{error}</p>}
    {!inquiries && !error && <p role="status">Loading inquiries…</p>}
    {inquiries?.length === 0 && <p>No inquiries yet.</p>}
    {inquiries?.map(item => <article className="sn-panel sn-panel-padding sn-secondary-stack" key={item.id}>
      <h3>{item.title || 'Listing inquiry'}</h3><p>{item.message}</p><small>{new Date(item.created).toLocaleString('en-IN')}</small>
      <a className="sn-community-link" href={`mailto:${encodeURIComponent(item.reply_email)}`}>Reply by email</a>
      <button className="sn-community-link" disabled={busy} onClick={async () => {
        setBusy(true); setError('');
        try { await write('me', 'inquiryStatus', item.id, { resolved: !item.resolved }); }
        catch (error) { setError((error as Error).message); }
        finally { setBusy(false); }
      }}>{item.resolved ? 'Reopen' : 'Mark answered'}</button>
    </article>)}
  </div></Modal>;
}
