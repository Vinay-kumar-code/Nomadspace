import { useState } from 'react';
import type { DestinationHub } from '../../types';
import { indiaDate } from '../../lib/destinationDiscovery';
import { formatINR } from '../../lib/utils';
import { searchLocation, type SearchLocation } from '../map/locationSearch';
import { Modal, TravelImage } from './Primitives';

const hubs: SearchLocation[] = [
  { name: 'New Delhi railway station (NDLS)', state: 'Delhi', latitude: 28.6428, longitude: 77.2209 },
  { name: 'Delhi airport (DEL)', state: 'Delhi', latitude: 28.5562, longitude: 77.1000 },
  { name: 'Mumbai airport (BOM)', state: 'Maharashtra', latitude: 19.0896, longitude: 72.8656 },
  { name: 'Mumbai CSMT railway station', state: 'Maharashtra', latitude: 18.9401, longitude: 72.8354 },
  { name: 'Bengaluru airport (BLR)', state: 'Karnataka', latitude: 13.1986, longitude: 77.7066 },
  { name: 'Bengaluru KSR railway station', state: 'Karnataka', latitude: 12.9781, longitude: 77.5685 },
  { name: 'Chennai Central railway station', state: 'Tamil Nadu', latitude: 13.0838, longitude: 80.2753 },
  { name: 'Kochi airport (COK)', state: 'Kerala', latitude: 10.1520, longitude: 76.3919 },
];
export function HubPicker({ choose, close }: { choose: (hub: SearchLocation) => void; close: () => void }) {
  const [hub, setHub] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return <Modal title="Places near a station or airport" onClose={close}>
    <form className="sn-secondary-form" onSubmit={async event => {
      event.preventDefault();
      const value = hub.trim();
      if (!value || busy) return;
      setBusy(true); setError('');
      try {
        const local = hubs.find(option => option.name === value);
        const found = local ?? await searchLocation(value, []);
        if (!found || !local && !found.fromGoogle) throw new Error('Choose a listed hub or enter a full station or airport name.');
        choose(found); close();
      } catch (error) { setError(error instanceof Error ? error.message : 'Could not find this hub.'); }
      finally { setBusy(false); }
    }}>
      <label>Station or airport<input className="sn-field" list="sn-transport-hubs" value={hub} maxLength={120} onChange={event => setHub(event.target.value)} required /></label>
      <datalist id="sn-transport-hubs">{hubs.map(item => <option key={item.name} value={item.name} />)}</datalist>
      {error && <p role="alert">{error}</p>}
      <button className="sn-button" disabled={busy}>{busy ? 'Looking up…' : 'Find places within 75 km'}</button>
    </form>
  </Modal>;
}

export function ComparePlaces({ comparisons, open, close }: { comparisons: DestinationHub[]; open: (place: DestinationHub) => void; close: () => void }) {
  return <Modal title="Compare destinations" onClose={close}><div className="sn-secondary-form sn-compare-places">
    {comparisons.map(place => <article key={place.id} className="sn-secondary-stack">
      <TravelImage src={place.coverImage} alt="" />
      <h3>{place.name}</h3><p>{place.state}</p>
      <dl><dt>Best time</dt><dd>{place.bestTimeToVisit || 'Unconfirmed'}</dd><dt>Daily budget</dt><dd>{place.estimatedDailyBudgetInr ? formatINR(place.estimatedDailyBudgetInr) : 'Unconfirmed'}</dd>
        <dt>Entry fees</dt><dd>{place.facts?.fees || 'Unconfirmed'}</dd><dt>Accessibility</dt><dd>{place.facts?.accessibility || 'Unconfirmed'}</dd></dl>
      <button className="sn-button secondary" onClick={() => { close(); open(place); }}>Open guide</button>
    </article>)}
  </div></Modal>;
}

const officialFestivals = [
  { name: 'Republic Day', at: '01-26', source: 'https://www.india.gov.in/explore-india/facts-of-india/republic-day' },
  { name: 'International Day of Yoga', at: '06-21', source: 'https://yoga.ayush.gov.in/uploads/assets/IDY/IDY-Handbook-English-2026.pdf' },
  { name: 'Independence Day', at: '08-15', source: 'https://www.india.gov.in/explore-india/facts-of-india/independence-day' },
  { name: 'Goa Carnival', at: '', source: 'https://utsav.gov.in/view-event/carnival-3' },
  { name: 'Surajkund International Crafts Mela', at: '', source: 'https://utsav.gov.in/view-event/surajkund-international-crafts-mela' },
];
export function FestivalCalendar({ close }: { close: () => void }) {
  const today = indiaDate();
  const year = Number(today.slice(0, 4));
  const calendar = officialFestivals.map(item => ({ ...item, date: item.at ? `${today.slice(5) > item.at ? year + 1 : year}-${item.at}` : '' }));
  const date = new Intl.DateTimeFormat('en-IN', { dateStyle: 'long', timeZone: 'UTC' });
  return <Modal title="Festival calendar" onClose={close}><ul className="sn-secondary-form sn-secondary-stack">
    {calendar.sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999')).map(item => <li key={item.name}>
      <h3>{item.name}</h3>
      <p>{item.date ? <time dateTime={item.date}>{date.format(new Date(item.date))}</time> : 'Next dates awaiting official confirmation'}</p>
      <a href={item.source} target="_blank" rel="noreferrer">Official information</a>
    </li>)}
    <li><a href="https://www.utsav.gov.in/event-calenders" target="_blank" rel="noreferrer">More events from India’s Ministry of Tourism</a></li>
  </ul></Modal>;
}
