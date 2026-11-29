import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Clock, Download, MapPin, Pencil, Plus, Share2, Stamp, Trash2 } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { useAuth } from '../../context/AuthContext';
import { useCommunity } from '../../context/CommunityContext';
import { hasStopPin } from '../../context/useJourneys';
import { formatINR } from '../../lib/utils';
import { isNative, nativeAction } from '../../lib/device';
import { EmptyState, Modal, TravelImage } from '../social/Primitives';
import { useSocial } from '../../context/SocialContext';
import { useServerData } from '../../context/ServerDataContext';
import type { DestinationHub, Trip, TripStop } from '../../types';
import { VisitEditor } from '../social/VisitEditor';
import { ShareJourney } from './ShareJourney';
import { dateForJourneyDay } from './journeyDates';
import { JourneyDayMap } from './JourneyDayMap';
import { TripExpenses } from './TripExpenses';
import { ImportJourney, JourneyPrint, PrivateJourneyDetails, exportJourneyCalendar } from './JourneyExtras';
import './journeys.css';

export function TripBuilder() {
  const { journeys, setActiveTab } = useApp();
  const storage = useServerData();
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  function openCreate() {
    if (journeys.requireAccount()) { journeys.clearError(); setNameDraft(''); }
  }

  return <section className="sn-secondary-page" aria-labelledby="journey-title">
    <header className="sn-page-heading sn-journey-heading">
      <div><h1 id="journey-title">My journeys<span>.</span></h1><p>Plan your stops, time, and budget for each trip.</p></div>
      {!journeys.readOnly && <button className="sn-button" disabled={!journeys.ready || journeys.saving || journeys.trips.length >= 20} onClick={openCreate}><Plus size={17} /> New journey</button>}
    </header>
    {!journeys.readOnly && <button className="sn-community-link" onClick={() => {
      if (journeys.requireAccount()) { journeys.clearError(); setImporting(true); }
    }}>Import itinerary</button>}
    {!journeys.readOnly && journeys.offlinePacks.filter(pack => pack.dirty && pack.trip.id !== journeys.current?.id).map(pack =>
      <OfflineReview key={pack.key} trip={pack.trip} />)}
    {journeys.current ? <>
      {journeys.trips.length > 1 && <label className="sn-secondary-label sn-journey-select">Choose journey
        <select className="sn-field" value={journeys.current.id} disabled={journeys.saving} onChange={event => journeys.selectTrip(event.target.value)}>
          {journeys.trips.map(trip => <option key={trip.id} value={trip.id}>{trip.title}</option>)}
        </select>
      </label>}
      <JourneyPlan key={journeys.current.id} trip={journeys.current} />
    </> : journeys.readOnly && journeys.ready ? <EmptyState title="No offline journeys" description="When you’re online, open a journey and choose Make available offline." />
      : journeys.ready ? <EmptyState title="No journeys yet" description="Create a journey here or add a stop from a place guide or travel story."
      action={<button className="sn-button secondary" onClick={() => setActiveTab('explore')}>Explore places</button>} />
      : !storage.error && <p role="status" className="sn-secondary-body">Loading your journeys…</p>}
    {importing && <ImportJourney close={() => setImporting(false)} />}
    {nameDraft !== null && <Modal title="New journey" onClose={() => { if (!journeys.saving) { journeys.clearError(); setNameDraft(null); } }}>
      <form className="sn-secondary-form" onSubmit={async event => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        if (await journeys.createTrip(nameDraft, undefined, 1, String(data.get('startDate') ?? '') || undefined)) setNameDraft(null);
      }}>
        <label className="sn-secondary-label">Journey name<input className="sn-field" value={nameDraft} onChange={event => setNameDraft(event.target.value)} maxLength={100} required autoFocus /></label>
        <label className="sn-secondary-label">Start date (optional)<input className="sn-field" name="startDate" type="date" /></label>
        {journeys.error && <p className="sn-form-feedback" role="alert">{journeys.error}</p>}
        <div className="sn-secondary-actions"><button className="sn-button" disabled={!nameDraft.trim() || journeys.saving}>Create journey</button></div>
      </form>
    </Modal>}
  </section>;
}

function OfflineReview({ trip }: { trip: Trip }) {
  const { journeys } = useApp();
  const { destinations } = useCommunity();
  const [confirm, setConfirm] = useState(false);
  const conflict = journeys.hasOfflineConflict(trip.id);
  const apply = (action: 'apply' | 'copy' | 'discard') => void journeys.reconcileOffline(trip.id, action, destinations);
  return <details className="sn-panel sn-panel-padding">
    <summary>Review offline edits · {trip.title}</summary>
    <p>{trip.stops.length} stops · {trip.expenses?.length ?? 0} expenses</p>
    {conflict ? <p>The online journey has changed or was removed. Save these edits as a separate copy.</p> : <p>Review the offline version before syncing.</p>}
    <ol>{trip.stops.slice(0, 20).map(stop => <li key={stop.id}>Day {stop.dayNumber} · {stop.spotName} · {stop.progress ?? 'planned'}</li>)}</ol>
    <div className="sn-secondary-actions">
      {!conflict && <button className="sn-button" disabled={journeys.saving} onClick={() => apply('apply')}>Sync offline edits</button>}
      <button className="sn-button secondary" disabled={journeys.saving} onClick={() => apply('copy')}>Keep as a separate copy</button>
      <button className="sn-button secondary" disabled={journeys.saving} onClick={() => confirm ? apply('discard') : setConfirm(true)}>{confirm ? 'Confirm discard' : 'Discard offline edits'}</button>
    </div>
    {journeys.error && <p role="alert">{journeys.error}</p>}
  </details>;
}

function JourneyPlan({ trip }: { trip: Trip }) {
  const { journeys, openSpotOnMap, setActiveTab } = useApp();
  const { profile } = useAuth();
  const { destinations } = useCommunity();
  const { notify } = useSocial();
  const [selectedDay, setSelectedDay] = useState<number>(1);
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [stopDraft, setStopDraft] = useState<TripStop | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [addingStop, setAddingStop] = useState(false);
  const [editingDay, setEditingDay] = useState(false);
  const [showDayMap, setShowDayMap] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [stamping, setStamping] = useState<DestinationHub>();
  const [inputError, setInputError] = useState('');
  const offline = journeys.offlinePacks.find(pack => pack.trip.id === trip.id);
  const availableDays = [...new Set([...trip.stops.map(stop => stop.dayNumber), ...Object.keys(trip.dayTitles ?? {}).map(Number)])].sort((a, b) => a - b);
  const visibleDay = availableDays.includes(selectedDay) ? selectedDay : availableDays[0] ?? 1;
  const currentDayStops = trip.stops.filter(stop => stop.dayNumber === visibleDay).sort((a, b) => a.orderInDay - b.orderInDay);
  const daily = currentDayStops.reduce((total, stop) => ({ cost: total.cost + (stop.costInInr ?? 0), minutes: total.minutes + stop.stayMinutes }), { cost: 0, minutes: 0 });
  const hours = Math.floor(daily.minutes / 60);
  const minutes = daily.minutes % 60;
  const dayTime = hours ? `${hours} hr${minutes ? ` ${minutes} min` : ''}` : `${minutes} min`;
  const error = journeys.error && <p className="sn-form-feedback" role="alert">{journeys.error}</p>;
  const date = dateForJourneyDay(trip.startDate, visibleDay);
  const catalogue = new Map(destinations.map(place => [place.id, place]));

  function closeEditor(close: () => void) {
    if (journeys.saving) return;
    journeys.clearError();
    setInputError('');
    close();
  }

  function readCustomStop(data: FormData) {
    const latitude = String(data.get('latitude') ?? '').trim();
    const longitude = String(data.get('longitude') ?? '').trim();
    if (Boolean(latitude) !== Boolean(longitude)) {
      setInputError('Enter both coordinates, or leave both blank.');
      return;
    }
    setInputError('');
    return {
      spotName: String(data.get('name')).trim(), state: String(data.get('state')).trim(),
      latitude: latitude ? Number(latitude) : undefined, longitude: longitude ? Number(longitude) : undefined,
    };
  }

  const handleExportOffline = async () => {
    const filename = `Nomadspace_${trip.shareSlug}.json`;
    if (isNative) {
      try {
        await nativeAction({ action: 'exportItinerary', filename, itinerary: trip });
        notify('Itinerary saved.');
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'Export canceled') notify('Could not save the itinerary.');
      }
      return;
    }
    const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(trip, null, 2));
    const downloadAnchor = document.createElement('a');
    downloadAnchor.setAttribute("href", dataStr);
    downloadAnchor.setAttribute("download", filename);
    document.body.appendChild(downloadAnchor);
    downloadAnchor.click();
    downloadAnchor.remove();
    notify('Itinerary download started.');
  };

  return <>
    {journeys.readOnly && offline && <p className="sn-offline" role="status">{offline.dirty ? 'Offline edits saved on this device' : 'Offline copy'} · Saved {new Date(offline.savedAt).toLocaleString('en-IN')}</p>}
    {!journeys.readOnly && offline?.dirty && <OfflineReview trip={offline.trip} />}
    <div className="sn-secondary-grid sn-journey-grid">
      <div className="sn-secondary-stack">
        <section className="sn-panel sn-panel-padding sn-secondary-stack" aria-label="Journey overview">
          <div className="sn-row-heading"><h2>{trip.title}</h2><button className="sn-icon" aria-label="Edit journey details" onClick={() => { journeys.clearError(); setNameDraft(trip.title); }}><Pencil size={17} /></button></div>
          {trip.description && <p className="sn-secondary-body">{trip.description}</p>}
          {trip.startDate && <p className="sn-secondary-body">Starts {dateForJourneyDay(trip.startDate, 1)}</p>}
          <dl className="sn-journey-facts">
            <div><dt>Stops</dt><dd>{trip.stops.length}</dd></div>
            <div><dt>Est. budget</dt><dd>{formatINR(trip.totalBudgetInr)}</dd></div>
            <div><dt>Days planned</dt><dd>{availableDays.length}</dd></div>
          </dl>
          <div className="sn-secondary-actions">
            {!journeys.readOnly && <button className="sn-button" onClick={() => setSharing(true)}><Share2 size={16} /> Share itinerary</button>}
            <button className="sn-button secondary" onClick={handleExportOffline}><Download size={16} /> Export</button>
          </div>
          {(profile || !journeys.readOnly) && <details className="sn-journey-collapsible">
            <summary>Journey options</summary>
            <div className="sn-secondary-actions">
              {!journeys.readOnly && <button className="sn-button secondary" disabled={journeys.saving} onClick={() => void journeys.copyTrip(trip)}>Duplicate journey</button>}
              {trip.startDate && <button className="sn-button secondary" onClick={() => void exportJourneyCalendar(trip).catch(() => notify('Calendar export was unavailable or canceled.'))}>Calendar file</button>}
              <button className="sn-button secondary" onClick={() => setPrinting(true)}>Print itinerary</button>
              {profile && !journeys.readOnly && <button className="sn-button secondary" disabled={journeys.offlineSaving} onClick={async () => {
                if (await journeys.cacheTrip(trip.id, destinations)) notify('Journey saved on this device.');
              }}><Download size={15} /> {journeys.offlineSaving ? 'Working…' : offline ? 'Refresh offline copy' : 'Make available offline'}</button>}
              {offline && !offline.dirty && <button className="sn-button secondary" disabled={journeys.offlineSaving} onClick={async () => {
                if (await journeys.clearPack(trip.id)) notify('Offline copy removed.');
              }}>Remove offline copy</button>}
              {!journeys.readOnly && <button className="sn-button secondary" onClick={() => { journeys.clearError(); setConfirmDelete(true); }}><Trash2 size={15} /> Delete journey</button>}
            </div>
            {offline && !journeys.readOnly && <p className="sn-secondary-body">Available offline · Saved {new Date(offline.savedAt).toLocaleString('en-IN')}</p>}
          </details>}
        </section>
        <TripExpenses trip={trip} />
        <PrivateJourneyDetails trip={trip} />
      </div>
      <section className="sn-secondary-stack sn-journey-route" aria-label="Daily itinerary">
        <div className="sn-row-heading"><h2>Itinerary</h2>{currentDayStops.length > 0 && <span className="sn-meta">{currentDayStops.length} {currentDayStops.length === 1 ? 'stop' : 'stops'} on day {visibleDay}</span>}</div>
        {availableDays.length > 0 && <div className="sn-segment" role="group" aria-label="Itinerary days">
          {availableDays.map(day => <button key={day} aria-pressed={visibleDay === day} onClick={() => setSelectedDay(day)}>Day {day}</button>)}
        </div>}
        {(date || trip.dayTitles?.[visibleDay]) && <p className="sn-secondary-body">{[trip.dayTitles?.[visibleDay], date].filter(Boolean).join(' · ')}</p>}
        <div className="sn-secondary-actions">
          {<><button className="sn-button secondary" disabled={journeys.saving || trip.stops.length >= 250}
            onClick={() => { journeys.clearError(); setAddingStop(true); }}><Plus size={15} /> Add custom stop</button>
          <button className="sn-button secondary" disabled={journeys.saving} onClick={() => { journeys.clearError(); setEditingDay(true); }}><Pencil size={15} /> Name day</button></>}
          {currentDayStops.some(hasStopPin) && <button className="sn-button secondary" onClick={() => setShowDayMap(true)}><MapPin size={15} /> View day on map</button>}
        </div>
        {currentDayStops.length > 0 && <dl className="sn-journey-facts sn-journey-daily" aria-label={`Day ${visibleDay} totals`}>
          <div><dt>Estimated cost</dt><dd>{formatINR(daily.cost)}</dd></div>
          <div><dt>Time at stops</dt><dd>{dayTime}</dd></div>
        </dl>}
        {nameDraft === null && !stopDraft && !confirmDelete && !addingStop && !editingDay && error}
        {currentDayStops.length === 0 ? <EmptyState title="No stops yet" description="Open a place guide or travel story to start building your itinerary." action={<button className="sn-button secondary" onClick={() => setActiveTab('explore')}>Explore places</button>} />
          : <ol className="sn-panel">
            {currentDayStops.map((stop, index) => {
              const visitPlace = stop.destinationId ? catalogue.get(stop.destinationId) : undefined;
              const guide = journeys.readOnly ? offline?.guides.find(place => place.id === stop.destinationId) : undefined;
              const pin = hasStopPin(stop) ? { lat: stop.latitude, lng: stop.longitude } : undefined;
              return <li key={stop.id} className="sn-list-row sn-journey-stop">
              <span className="sn-soft-icon">{index + 1}</span>
              {stop.thumbnailUrl && (journeys.readOnly ? <OfflineThumbnail blob={offline?.images[stop.thumbnailUrl]} /> :
                <TravelImage src={stop.thumbnailUrl} alt="" className="sn-journey-thumbnail" />)}
              <div className="sn-list-text">
                <h3>{stop.spotName}</h3>
                <p className="sn-secondary-body">{stop.state}</p>
                <p className="sn-secondary-actions"><span className="sn-meta"><Clock size={14} /> About {stop.stayMinutes} min</span>{stop.costInInr !== undefined && <span className="sn-meta">{formatINR(stop.costInInr)}</span>}</p>
                {stop.notes && <p className="sn-secondary-body sn-journey-notes">{stop.notes}</p>}
                <label className="sn-secondary-label">Stop status
                  <select className="sn-field" value={stop.progress ?? 'planned'} disabled={journeys.saving}
                    onChange={event => void journeys.setStopProgress(trip.id, stop.id, event.target.value as TripStop['progress'])}>
                    <option value="planned">Planned</option><option value="done">Done</option><option value="skipped">Skipped</option><option value="moved">Moved</option>
                  </select>
                </label>
                {guide && (guide.tagline || guide.bestTimeToVisit || guide.permitsRequired) && <details className="sn-secondary-body">
                  <summary>Guide essentials</summary>
                  {guide.tagline && <p>{guide.tagline}</p>}
                  {guide.bestTimeToVisit && <p>Best time to visit: {guide.bestTimeToVisit}</p>}
                  {guide.permitsRequired && <p>Permits: {guide.permitsRequired}</p>}
                </details>}
                <div className="sn-secondary-actions sn-journey-stop-actions">
                  {pin && <button className="sn-button secondary" onClick={() => openSpotOnMap(pin.lat, pin.lng, stop.spotName)}><MapPin size={15} /> View on map</button>}
                  {!journeys.readOnly && visitPlace && profile?.activeRole === 'traveler' && <button className="sn-button secondary" onClick={() => setStamping(visitPlace)}><Stamp size={15} /> Mark visited</button>}
                  <button className="sn-button secondary" onClick={() => { journeys.clearError(); setStopDraft(stop); }}><Pencil size={15} /> Edit stop</button>
                  {currentDayStops.length > 1 && <div className="sn-journey-order" role="group" aria-label={`Reorder ${stop.spotName}`}>
                    <button className="sn-icon" aria-label={`Move ${stop.spotName} up`} disabled={journeys.saving || index === 0}
                      onClick={() => void journeys.moveStop(trip.id, stop.id, visibleDay, -1)}><ArrowUp size={17} /></button>
                    <button className="sn-icon" aria-label={`Move ${stop.spotName} down`} disabled={journeys.saving || index === currentDayStops.length - 1}
                      onClick={() => void journeys.moveStop(trip.id, stop.id, visibleDay, 1)}><ArrowDown size={17} /></button>
                  </div>}
                </div>
              </div>
              <button className="sn-icon" aria-label={`Remove ${stop.spotName} from journey`} disabled={journeys.saving}
                onClick={() => void journeys.removeStop(trip.id, stop.id)}><Trash2 size={17} /></button>
            </li>;
            })}
          </ol>}
      </section>
    </div>
    {printing && <JourneyPrint trip={trip} close={() => setPrinting(false)} />}

    {nameDraft !== null && <Modal title="Edit journey details" onClose={() => closeEditor(() => setNameDraft(null))}>
      <form className="sn-secondary-form" onSubmit={async event => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        if (await journeys.editTripDetails(trip.id, nameDraft, String(data.get('startDate') ?? ''))) setNameDraft(null);
      }}>
        <label className="sn-secondary-label">Journey name<input className="sn-field" value={nameDraft} onChange={event => setNameDraft(event.target.value)} maxLength={100} required autoFocus /></label>
        <label className="sn-secondary-label">Start date (optional)<input className="sn-field" name="startDate" type="date" defaultValue={trip.startDate} /></label>
        {error}
        <div className="sn-secondary-actions"><button className="sn-button" disabled={!nameDraft.trim() || journeys.saving}>Save details</button></div>
      </form>
    </Modal>}
    {addingStop && <Modal title="Add custom stop" onClose={() => closeEditor(() => setAddingStop(false))}>
      <form className="sn-secondary-form" onSubmit={async event => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const custom = readCustomStop(data);
        if (!custom) return;
        const day = Number(data.get('day'));
        const saved = await journeys.addStop(trip.id, { ...custom, custom: true }, day);
        if (saved) { setSelectedDay(day); setAddingStop(false); }
      }}>
        <CustomStopFields />
        <label className="sn-secondary-label">Day<input className="sn-field" name="day" type="number" min={1} max={99} defaultValue={visibleDay} required /></label>
        {inputError && <p className="sn-form-feedback" role="alert">{inputError}</p>}
        {error}
        <button className="sn-button" disabled={journeys.saving}>Add stop</button>
      </form>
    </Modal>}
    {editingDay && <Modal title={`Name day ${visibleDay}`} onClose={() => closeEditor(() => setEditingDay(false))}>
      <form className="sn-secondary-form" onSubmit={async event => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        if (await journeys.setDayTitle(trip.id, visibleDay, String(data.get('title')))) setEditingDay(false);
      }}>
        <label className="sn-secondary-label">Day title (optional)<input className="sn-field" name="title" maxLength={80} defaultValue={trip.dayTitles?.[visibleDay]} autoFocus /></label>
        {error}
        <button className="sn-button" disabled={journeys.saving}>Save title</button>
      </form>
    </Modal>}
    {showDayMap && <JourneyDayMap day={visibleDay} stops={currentDayStops} onClose={() => setShowDayMap(false)} />}
    {sharing && <ShareJourney trip={trip} onClose={() => setSharing(false)} />}
    {stamping && <VisitEditor destination={stamping} onClose={() => setStamping(undefined)} />}
    {stopDraft && <Modal title={`Edit ${stopDraft.spotName}`} onClose={() => closeEditor(() => setStopDraft(null))}>
      <form className="sn-secondary-form" onSubmit={async event => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const dayNumber = Number(data.get('day'));
        const custom = stopDraft.custom ? readCustomStop(data) : undefined;
        if (stopDraft.custom && !custom) return;
        const saved = await journeys.editStop(trip.id, stopDraft.id, { dayNumber, notes: String(data.get('notes')),
          stayMinutes: Number(data.get('minutes')), costInInr: Number(data.get('cost')) }, custom);
        if (saved) { setSelectedDay(dayNumber); setStopDraft(null); }
      }}>
        {stopDraft.custom && <CustomStopFields stop={stopDraft} />}
        <label className="sn-secondary-label">Day<input className="sn-field" name="day" type="number" min={1} max={99} required defaultValue={stopDraft.dayNumber} /></label>
        <div className="sn-journey-edit-fields">
          <label className="sn-secondary-label">Time (minutes)<input className="sn-field" name="minutes" type="number" min={0} max={1440} required defaultValue={stopDraft.stayMinutes} /></label>
          <label className="sn-secondary-label">Estimated cost (₹)<input className="sn-field" name="cost" type="number" min={0} max={1000000} step="0.01" defaultValue={stopDraft.costInInr} /></label>
        </div>
        <label className="sn-secondary-label">Notes<textarea className="sn-field" name="notes" defaultValue={stopDraft.notes} rows={3} maxLength={1000} /></label>
        {inputError && <p className="sn-form-feedback" role="alert">{inputError}</p>}
        {error}
        <div className="sn-secondary-actions"><button className="sn-button" disabled={journeys.saving}>Save changes</button></div>
      </form>
    </Modal>}
    {confirmDelete && <Modal title="Delete journey?" onClose={() => closeEditor(() => setConfirmDelete(false))}>
      <div className="sn-secondary-form">
        <p className="sn-secondary-body">Delete {trip.title} and all of its planned stops?</p>
        {error}
        <div className="sn-secondary-actions">
          <button className="sn-button secondary" disabled={journeys.saving} onClick={() => closeEditor(() => setConfirmDelete(false))}>Cancel</button>
          <button className="sn-button" disabled={journeys.saving} onClick={async () => {
            if (await journeys.deleteTrip(trip.id)) notify('Journey deleted.');
          }}>Delete journey</button>
        </div>
      </div>
    </Modal>}
  </>;
}

function CustomStopFields({ stop }: { stop?: TripStop }) {
  return <>
    <label className="sn-secondary-label">Stop name<input className="sn-field" name="name" required maxLength={100} defaultValue={stop?.spotName} autoFocus /></label>
    <label className="sn-secondary-label">State or area (optional)<input className="sn-field" name="state" maxLength={65} defaultValue={stop?.state} /></label>
    <details className="sn-journey-collapsible"><summary>Coordinates (optional)</summary>
      <div className="sn-journey-edit-fields">
        <label className="sn-secondary-label">Latitude<input className="sn-field" type="number" name="latitude" min={-90} max={90} step="any" defaultValue={stop?.latitude} /></label>
        <label className="sn-secondary-label">Longitude<input className="sn-field" type="number" name="longitude" min={-180} max={180} step="any" defaultValue={stop?.longitude} /></label>
      </div>
    </details>
  </>;
}

function OfflineThumbnail({ blob }: { blob?: Blob }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!blob) { setUrl(''); return; }
    const objectUrl = URL.createObjectURL(blob);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [blob]);
  return url ? <img className="sn-journey-thumbnail" src={url} alt="" /> : null;
}
