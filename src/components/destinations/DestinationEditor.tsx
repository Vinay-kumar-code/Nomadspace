import { useEffect, useState, type FormEvent } from 'react';
import { MapPin, X } from 'lucide-react';
import { useCommunity, type DestinationGuideInput } from '../../context/CommunityContext';
import type { DestinationHub } from '../../types';
import type { SearchLocation } from '../map/locationSearch';
import { MediaPicker } from '../common/MediaPicker';
import { Modal, TravelImage } from '../social/Primitives';
import { storeMedia, removeMedia } from '../../lib/localMedia';
import { normalizeMediaFile } from '../../lib/storyDrafts';
import { destinationCategories, indiaDate, months, nearbyDuplicates } from '../../lib/destinationDiscovery';

export function DestinationEditor({ place, location, onClose, onSave }: {
  place?: DestinationHub;
  location?: SearchLocation;
  onClose: () => void;
  onSave: (destination: DestinationHub) => void;
}) {
  const { saveDestination, destinations, canManage } = useCommunity();
  const limited = Boolean(place && !canManage(place.id));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [existingCover, setExistingCover] = useState(place?.coverImage ?? '');
  const [duplicates, setDuplicates] = useState<DestinationHub[]>([]);

  useEffect(() => {
    return () => { if (previewUrl) URL.revokeObjectURL(previewUrl); };
  }, [previewUrl]);

  function handleSelectCover(selected: FileList | null) {
    const raw = selected?.[0];
    if (!raw) return;
    try {
      const file = normalizeMediaFile(raw, false);
      setPhotoFile(file);
      setPreviewUrl(URL.createObjectURL(file));
      setError('');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Choose a JPG, PNG, WebP, or GIF image under 8 MB.');
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError('');
    const fields = new FormData(event.currentTarget);
    const read = (key: string) => String(fields.get(key) ?? '').trim();
    const latitude = Number(read('latitude'));
    const longitude = Number(read('longitude'));
    if (!place && !duplicates.length) {
      const candidates = nearbyDuplicates(destinations, read('name'), read('state'), latitude, longitude);
      if (candidates.length) { setDuplicates(candidates); return; }
    }
    const bestMonths = fields.getAll('bestMonths').map(Number);
    const factDetails = { hours: read('fact-hours'), fees: read('fact-fees'), permits: read('fact-permits'),
      accessibility: read('fact-accessibility'), arrival: read('fact-arrival'), stepFreeEntrance: read('fact-stepFreeEntrance'),
      pathSurface: read('fact-pathSurface'), accessibleToilets: read('fact-accessibleToilets'),
      visitMinutes: read('fact-visitMinutes') ? Number(read('fact-visitMinutes')) : undefined };
    const sourceUrl = read('facts-source');
    const checkedOn = read('facts-date');
    const needsSource = bestMonths.length || Object.values(factDetails).some(Boolean) || sourceUrl || checkedOn;
    if (needsSource && (!sourceUrl.startsWith('https://') || !checkedOn || checkedOn > indiaDate())) {
      setError('Add a source with an HTTPS address and a date for the practical facts or recommended months.');
      return;
    }
    let uploaded: string | undefined;
    setBusy(true);
    try {
      const walkingStops = read('walking-stops').split('\n').map(line => line.trim()).filter(Boolean).map(line => {
        const [name, lat, lng, ...extra] = line.split('|').map(item => item.trim());
        if (!name || name.length > 100 || extra.length || Boolean(lat) !== Boolean(lng) ||
            lat && (!Number.isFinite(Number(lat)) || Math.abs(Number(lat)) > 90 || !Number.isFinite(Number(lng)) || Math.abs(Number(lng)) > 180)) {
          throw new Error('Use one stop name per line, with optional latitude and longitude separated by |.');
        }
        return { name, latitude: lat ? Number(lat) : undefined, longitude: lng ? Number(lng) : undefined };
      });
      if (walkingStops.length > 20) throw new Error('Add up to 20 walking stops.');
      if (photoFile) {
        uploaded = await storeMedia(photoFile);
      }
      const input: DestinationGuideInput = {
        name: read('name'), state: read('state'), region: read('region') || read('state'), overview: read('overview'),
        tagline: read('tagline') || read('overview').slice(0, 120), coverImage: uploaded ?? existingCover,
        latitude, longitude, bestTimeToVisit: read('season'), openingHours: read('hours'),
        estimatedDailyBudgetInr: Number(read('budget')) || 0,
        category: (read('category') || null) as DestinationGuideInput['category'], bestMonths,
        facts: needsSource ? { ...factDetails, sourceUrl, checkedOn } : null, walkingStops,
      };
      onSave(await saveDestination(input, place?.id));
    } catch (failure) {
      if (uploaded) await removeMedia(uploaded).catch(() => {});
      setError(failure instanceof Error ? failure.message : 'Could not save the destination.');
    } finally { setBusy(false); }
  }

  return <Modal title={place ? 'Edit destination' : 'Add a destination'} onClose={() => { if (!busy) onClose(); }}>
    <form className="sn-secondary-form" onSubmit={save} onChange={() => { if (duplicates.length) setDuplicates([]); }}>
      <label className="sn-secondary-label">Destination name<input className="sn-field" name="name" readOnly={limited} defaultValue={place?.name} maxLength={90} required autoFocus /></label>
      <div className="sn-account-fields">
        <label className="sn-secondary-label">State or territory<input className="sn-field" name="state" readOnly={limited} defaultValue={place?.state ?? location?.state} maxLength={65} required /></label>
        <label className="sn-secondary-label">Region<input className="sn-field" name="region" readOnly={limited} defaultValue={place?.region} maxLength={65} /></label>
      </div>
      <fieldset className="sn-editor-location">
        <legend><MapPin size={15} /> Map location</legend>
        <div className="sn-account-fields">
          <label className="sn-secondary-label">Latitude<input className="sn-field" name="latitude" readOnly={limited} type="number" min="-90" max="90" step="any" defaultValue={place?.latitude ?? (!location?.fromGoogle ? location?.latitude : undefined)} required /></label>
          <label className="sn-secondary-label">Longitude<input className="sn-field" name="longitude" readOnly={limited} type="number" min="-180" max="180" step="any" defaultValue={place?.longitude ?? (!location?.fromGoogle ? location?.longitude : undefined)} required /></label>
        </div>
        {!place && <small className="sn-secondary-body">Use the destination’s exact pin coordinates. You can search coordinates on the map to start from that point.</small>}
      </fieldset>
      <label className="sn-secondary-label">Short introduction<input className="sn-field" name="tagline" defaultValue={place?.tagline} maxLength={120} /></label>
      <label className="sn-secondary-label">About the destination<textarea className="sn-field" name="overview" defaultValue={place?.overview} rows={4} maxLength={2500} required /></label>
      <label className="sn-secondary-label">Category<select className="sn-field" name="category" defaultValue={place?.category ?? ''}>
        <option value="">Choose a category</option>{destinationCategories.map(category => <option key={category}>{category}</option>)}
      </select></label>
      {!limited && <div className="sn-secondary-label">
        <span>Cover photo</span>
        <MediaPicker
          variant="compact"
          accept="image/jpeg,image/png,image/webp,image/gif,.jpg,.jpeg,.png,.webp,.gif"
          captureKind="image"
          disabled={busy}
          fileLabel={photoFile ? 'Change photo' : 'Choose from files or gallery'}
          cameraLabel="Take photo"
          hint="JPG, PNG, WebP or GIF up to 8 MB"
          onSelect={handleSelectCover}
        />
        {(previewUrl || existingCover) && (
          <div className="sn-upload-previews">
            {previewUrl ? <img src={previewUrl} alt="Selected destination cover" /> : <TravelImage src={existingCover} alt="Current destination cover" />}
            <button type="button" aria-label="Remove cover photo" disabled={busy} onClick={() => { setPhotoFile(null); setPreviewUrl(''); setExistingCover(''); }}>
              <X size={16} />
            </button>
          </div>
        )}
      </div>}
      <div className="sn-account-fields">
        <label className="sn-secondary-label">Opening hours<input className="sn-field" name="hours" defaultValue={place?.openingHours} maxLength={180} /></label>
        <label className="sn-secondary-label">Best time to visit<input className="sn-field" name="season" defaultValue={place?.bestTimeToVisit} maxLength={180} /></label>
      </div>
      <label className="sn-secondary-label">Estimated daily budget (₹)<input className="sn-field" name="budget" type="number" min="0" step="1" defaultValue={place?.estimatedDailyBudgetInr || ''} /></label>
      <details className="sn-guide-editor-details">
        <summary>Practical visitor facts</summary>
        <div className="sn-secondary-stack">
          {([['hours', 'Opening hours'], ['fees', 'Entry fees'], ['permits', 'Permits'], ['accessibility', 'Accessibility'], ['arrival', 'Getting there'],
            ['stepFreeEntrance', 'Step-free entrance'], ['pathSurface', 'Paths and surfaces'], ['accessibleToilets', 'Accessible toilets']] as const).map(([key, label]) =>
            <label className="sn-secondary-label" key={key}>{label}<input className="sn-field" name={`fact-${key}`} maxLength={180} defaultValue={place?.facts?.[key]} /></label>)}
          <label className="sn-secondary-label">Typical visit (minutes)<input className="sn-field" type="number" min={5} max={1440} name="fact-visitMinutes" defaultValue={place?.facts?.visitMinutes} /></label>
          <fieldset className="sn-editor-location">
            <legend>Recommended months</legend>
            <div className="sn-month-picker">{months.map((month, index) => <label key={month}><input type="checkbox" name="bestMonths" value={index + 1} defaultChecked={place?.bestMonths?.includes(index + 1)} />{month.slice(0, 3)}</label>)}</div>
          </fieldset>
          <label className="sn-secondary-label">Source link<input className="sn-field" type="url" name="facts-source" maxLength={2048} defaultValue={place?.facts?.sourceUrl} /></label>
          <label className="sn-secondary-label">Date checked<input className="sn-field" type="date" name="facts-date" max={indiaDate()} defaultValue={place?.facts?.checkedOn} /></label>
        </div>
      </details>
      <details className="sn-guide-editor-details"><summary>Walking route</summary>
        <label className="sn-secondary-label">Walking stops<textarea className="sn-field" name="walking-stops" maxLength={4000} rows={4}
          defaultValue={place?.walkingStops?.map(stop => stop.latitude == null ? stop.name : `${stop.name} | ${stop.latitude} | ${stop.longitude}`).join('\n')} />
          <small>One per line. Optional format: Stop name | latitude | longitude.</small></label>
      </details>
      {duplicates.length > 0 && <section className="sn-panel sn-panel-padding" aria-label="Potential duplicates">
        <h3>Is this place already listed?</h3>
        <ul className="sn-secondary-body">{duplicates.map(match => <li key={match.id}>{match.name}, {match.state} ({match.latitude.toFixed(3)}, {match.longitude.toFixed(3)})</li>)}</ul>
      </section>}
      {error && <p className="sn-form-feedback" role="alert">{error}</p>}
      <div className="sn-secondary-actions"><button className="sn-button" disabled={busy}>{busy ? 'Saving…' : place ? 'Save changes' : duplicates.length ? 'Publish as a separate place' : 'Publish destination'}</button></div>
    </form>
  </Modal>;
}
