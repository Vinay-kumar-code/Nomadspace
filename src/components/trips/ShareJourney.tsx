import { useEffect, useState } from 'react';
import { Link, Share2 } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { hasServerStorage, placeShareUrl, requestStorage } from '../../lib/serverStorage';
import { copyLink, shareLink } from '../../lib/share';
import { isNative, nativeAction } from '../../lib/device';
import { clearSharedLocation, routeFromLocation } from '../../lib/routes';
import { formatINR } from '../../lib/utils';
import type { JourneyShareStatus, SharedJourney, Trip } from '../../types';
import { Modal } from '../social/Primitives';
import { dateForJourneyDay } from './journeyDates';

const shareTokenPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function ShareJourney({ trip, onClose }: { trip: Trip; onClose: () => void }) {
  const { user } = useAuth();
  const [includeNotes, setIncludeNotes] = useState(false);
  const [includeBudget, setIncludeBudget] = useState(false);
  const [days, setDays] = useState(7);
  const [link, setLink] = useState<JourneyShareStatus>({});
  const [loadingLink, setLoadingLink] = useState(hasServerStorage);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const path = `me/journeyShares/${trip.id}`;
  const text = [
    trip.title,
    ...[...trip.stops].sort((a, b) => a.dayNumber - b.dayNumber || a.orderInDay - b.orderInDay)
      .flatMap(stop => [
        `Day ${stop.dayNumber}: ${[stop.spotName, stop.state].filter(Boolean).join(', ')}`,
        ...(includeNotes && stop.notes ? [stop.notes] : []),
      ]),
    ...(includeBudget ? [`Estimated budget: ${formatINR(trip.totalBudgetInr)}`] : []),
  ].join('\n');
  const shareUrl = link.token ? journeyShareUrl(link.token) : '';

  useEffect(() => {
    if (!hasServerStorage || !user?.id) { setLoadingLink(false); return; }
    const controller = new AbortController();
    requestStorage<JourneyShareStatus>(path, { signal: controller.signal }, true, user.id).then(result => {
      if (!controller.signal.aborted) setLink(result);
    }).catch(() => {
      if (!controller.signal.aborted) setError('Could not check for an existing shared link.');
    }).finally(() => {
      if (!controller.signal.aborted) setLoadingLink(false);
    });
    return () => controller.abort();
  }, [path, user?.id]);

  async function updateLink(remove: boolean) {
    if (busy || !user?.id) return;
    setBusy(true);
    setError('');
    setStatus('');
    try {
      const result = await requestStorage<JourneyShareStatus>(path, remove ? { method: 'DELETE' } : {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ days, includeNotes, includeBudget }),
      }, true, user.id);
      setLink(result);
      setStatus(remove ? 'Link revoked.' : 'Link created.');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not update the shared link.');
    } finally {
      setBusy(false);
    }
  }

  async function sendText() {
    setError('');
    try {
      if (isNative) await nativeAction({ action: 'share', title: trip.title, text });
      else if (navigator.share) await navigator.share({ title: trip.title, text });
      else { await copyLink(text); setStatus('Itinerary copied.'); }
    } catch (failure) {
      if (!(failure instanceof DOMException && failure.name === 'AbortError')) setError('Could not share the itinerary.');
    }
  }

  async function sendLink() {
    setError('');
    try {
      if (await shareLink(trip.title, shareUrl) === 'copied') setStatus('Link copied.');
    } catch (failure) {
      if (!(failure instanceof DOMException && failure.name === 'AbortError')) setError('Could not share the link.');
    }
  }

  return <Modal title="Share itinerary" onClose={() => { if (!busy) onClose(); }}>
    <div className="sn-secondary-form">
      <label><input type="checkbox" checked={includeNotes} onChange={event => setIncludeNotes(event.target.checked)} /> Include stop notes</label>
      <label><input type="checkbox" checked={includeBudget} onChange={event => setIncludeBudget(event.target.checked)} /> Include estimated budget</label>
      <label className="sn-secondary-label">Share preview<textarea className="sn-field" readOnly rows={5} value={text} /></label>
      <button className="sn-button secondary" onClick={() => void sendText()}><Share2 size={15} /> Share as text</button>
      {hasServerStorage && <div className="sn-secondary-stack">
        {shareUrl && <div className="sn-secondary-actions">
          <button className="sn-button" onClick={() => void sendLink()}><Share2 size={15} /> Share link</button>
          <button className="sn-button secondary" disabled={busy} onClick={() => void updateLink(true)}>Revoke link</button>
        </div>}
        <label className="sn-secondary-label">New link expires after<select className="sn-field" value={days}
          onChange={event => setDays(Number(event.target.value))}>
          <option value={1}>1 day</option><option value={7}>7 days</option><option value={30}>30 days</option>
        </select></label>
        <button className="sn-button secondary" disabled={busy || loadingLink} onClick={() => void updateLink(false)}>
          <Link size={15} /> {shareUrl ? 'Replace link' : 'Create read-only link'}
        </button>
        {shareUrl && link.expiresAt && <p className="sn-secondary-body">Current link expires {new Date(link.expiresAt).toLocaleString('en-IN')}.</p>}
      </div>}
      {status && <p role="status">{status}</p>}
      {error && <p className="sn-form-feedback" role="alert">{error}</p>}
    </div>
  </Modal>;
}

function journeyShareUrl(token: string) {
  const url = new URL(placeShareUrl(''));
  url.pathname = `/journey/${token}`;
  return url.href;
}

export function SharedJourneySheet() {
  const [token, setToken] = useState('');

  useEffect(() => {
    const read = () => {
      const route = routeFromLocation();
      setToken(route?.kind === 'journey' ? route.id : '');
    };
    read();
    window.addEventListener('hashchange', read);
    window.addEventListener('popstate', read);
    return () => {
      window.removeEventListener('hashchange', read);
      window.removeEventListener('popstate', read);
    };
  }, []);
  if (!token) return null;
  return <SharedJourneyContents key={token} token={token} onClose={() => {
    setToken('');
    clearSharedLocation();
  }} />;
}

function SharedJourneyContents({ token, onClose }: { token: string; onClose: () => void }) {
  const validToken = shareTokenPattern.test(token);
  const [journey, setJourney] = useState<SharedJourney>();
  const [error, setError] = useState(validToken ? '' : 'This journey link is unavailable.');
  useEffect(() => {
    if (!validToken) return;
    const controller = new AbortController();
    requestStorage<SharedJourney>(`trips/shared/${token}`, { signal: controller.signal }, false, null).then(result => {
      if (!controller.signal.aborted) setJourney(result);
    }).catch(failure => {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'This journey link is unavailable.');
    });
    return () => controller.abort();
  }, [token, validToken]);

  const days = [...new Set(journey?.stops.map(stop => stop.dayNumber))];
  return <Modal title={journey?.title ?? 'Shared itinerary'} onClose={onClose}>
    <div className="sn-secondary-form">
      {error ? <p className="sn-form-feedback" role="alert">{error}</p>
        : !journey ? <p role="status">Loading itinerary…</p> : <>
          {journey.totalBudgetInr !== undefined && <p>Estimated budget {formatINR(journey.totalBudgetInr)}</p>}
          {days.map(day => <section key={day} className="sn-secondary-stack">
            <h3>{journey.dayTitles?.[day] || `Day ${day}`}</h3>
            {journey.startDate && <p className="sn-secondary-body">{dateForJourneyDay(journey.startDate, day)}</p>}
            <ol className="sn-panel">
              {journey.stops.filter(stop => stop.dayNumber === day).map(stop => <li className="sn-list-row" key={stop.id}>
                <div className="sn-list-text"><strong>{stop.spotName}</strong><p>{stop.state}</p>{stop.notes && <p>{stop.notes}</p>}</div>
              </li>)}
            </ol>
          </section>)}
          {days.length === 0 && <p className="sn-secondary-body">This itinerary hasn’t added any stops yet.</p>}
        </>}
    </div>
  </Modal>;
}
