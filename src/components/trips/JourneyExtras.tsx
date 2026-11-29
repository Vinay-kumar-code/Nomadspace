import { useState } from 'react';
import { useApp } from '../../context/AppContext';
import { useCommunity } from '../../context/CommunityContext';
import { isNative, nativeAction } from '../../lib/device';
import { expenseCategories, type DestinationHub, type Trip, type TripStop } from '../../types';
import { Modal } from '../social/Primitives';
import { dateForJourneyDay } from './journeyDates';

const newId = () => crypto.randomUUID();
const record = (value: unknown) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('This is not a Nomadspace itinerary.');
  return value as Record<string, unknown>;
};
const text = (value: unknown, limit: number) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const between = (value: unknown, min: number, max: number, fallback?: number) => {
  if (value == null && fallback !== undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw new Error('The itinerary contains an invalid number.');
  return value;
};

export function readJourneyExport(input: unknown, destinations: DestinationHub[] = []): Trip {
  const source = record(input);
  const item = source.trip ? record(source.trip) : source;
  const id = newId();
  const title = text(item.title, 100);
  if (!title || !Array.isArray(item.stops) || item.stops.length > 250) throw new Error('Choose an itinerary with a name and up to 250 stops.');
  const stops = item.stops.map((raw, index): TripStop => {
    const stop = record(raw);
    const spotName = text(stop.spotName, 100);
    if (!spotName) throw new Error('Every stop needs a name.');
    const latitude = stop.latitude == null ? undefined : between(stop.latitude, -90, 90);
    const longitude = stop.longitude == null ? undefined : between(stop.longitude, -180, 180);
    if ((latitude === undefined) !== (longitude === undefined)) throw new Error('A stop has incomplete coordinates.');
    const place = destinations.find(item => item.id === stop.destinationId);
    return { id: newId(), tripId: id, spotName, state: text(stop.state, 65), notes: text(stop.notes, 1000),
      custom: !place, destinationId: place?.id, thumbnailUrl: place?.coverImage,
      latitude: latitude ?? place?.latitude, longitude: longitude ?? place?.longitude, orderInDay: index + 1,
      dayNumber: Math.trunc(between(stop.dayNumber, 1, 99)), stayMinutes: Math.trunc(between(stop.stayMinutes, 0, 1440, 90)),
      costInInr: between(stop.costInInr, 0, 1_000_000, 0),
      progress: stop.progress === 'done' || stop.progress === 'skipped' || stop.progress === 'moved' ? stop.progress : 'planned' };
  });
  const start = text(item.startDate, 10);
  const startDate = /^\d{4}-\d{2}-\d{2}$/.test(start) && !Number.isNaN(Date.parse(start)) && new Date(start).toISOString().slice(0, 10) === start ? start : undefined;
  const dayTitles = item.dayTitles ? Object.fromEntries(Object.entries(record(item.dayTitles)).filter(([day, label]) =>
    /^[1-9][0-9]?$/.test(day) && text(label, 80)).map(([day, label]) => [day, text(label, 80)])) : {};
  const expenses = (Array.isArray(item.expenses) ? item.expenses.slice(0, 250) : []).map(raw => {
    const expense = record(raw);
    const category = expenseCategories.find(value => value === expense.category);
    const label = text(expense.label, 100);
    if (!category || !label) throw new Error('The itinerary has an invalid expense.');
    return { id: newId(), category, label, amountInr: between(expense.amountInr, 0.01, 1_000_000) };
  });
  const checklist = (Array.isArray(item.checklist) ? item.checklist.slice(0, 50) : []).map(raw => {
    const entry = record(raw);
    if ((entry.category !== 'Packing' && entry.category !== 'Booking') || !text(entry.text, 100)) throw new Error('The itinerary has an invalid checklist item.');
    return { id: newId(), text: text(entry.text, 100), checked: entry.checked === true, category: entry.category };
  }) as Trip['checklist'];
  const reservations = (Array.isArray(item.reservations) ? item.reservations.slice(0, 50) : []).map(raw => {
    const entry = record(raw);
    const kind = (['Train', 'Flight', 'Hotel'] as const).find(value => entry.kind === value);
    const label = text(entry.label, 100);
    const reference = text(entry.reference, 100);
    if (!kind || !label || !reference) throw new Error('The itinerary has an invalid reservation.');
    return { id: newId(), kind, label, reference };
  });
  return { id, title, description: text(item.description, 1000), startDate, dayTitles, expenses, stops, checklist, reservations,
    splitCount: Math.trunc(between(item.splitCount, 1, 50, 1)),
    totalBudgetInr: stops.reduce((sum, stop) => sum + (stop.costInInr ?? 0), 0),
    isPublic: false, shareSlug: newId(), createdAt: new Date().toISOString() };
}

export function ImportJourney({ close }: { close: () => void }) {
  const { journeys } = useApp();
  const { destinations } = useCommunity();
  const [trip, setTrip] = useState<Trip>();
  const [error, setError] = useState('');
  return <Modal title="Import an itinerary" onClose={close}>
    <div className="sn-secondary-form sn-secondary-stack">
      <label className="sn-secondary-label">Nomadspace itinerary file<input type="file" accept=".json,application/json" disabled={journeys.saving}
        onChange={async event => {
          const file = event.target.files?.[0];
          setTrip(undefined); setError('');
          if (!file) return;
          try {
            if (file.size > 512_000) throw new Error('Choose a file smaller than 500 KB.');
            setTrip(readJourneyExport(JSON.parse(await file.text()), destinations));
          } catch (error) { setError(error instanceof SyntaxError ? 'Choose a valid Nomadspace JSON file.' : (error as Error).message); }
        }} /></label>
      {trip && <div><h3>{trip.title}</h3><p>{trip.stops.length} stops · {trip.expenses?.length ?? 0} expenses</p><p>Imports as a new private journey. Stops from the file keep their names and coordinates.</p></div>}
      {(error || journeys.error) && <p role="alert">{error || journeys.error}</p>}
      <button className="sn-button" disabled={!trip || journeys.saving} onClick={async () => {
        if (trip && await journeys.copyTrip(trip, trip.title)) close();
      }}>Import as a new journey</button>
    </div>
  </Modal>;
}

const calendarText = (value: string) => value.replaceAll('\\', '\\\\').replaceAll('\r', '').replaceAll('\n', '\\n').replaceAll(',', '\\,').replaceAll(';', '\\;');
function foldCalendarLine(value: string) {
  const encoder = new TextEncoder();
  let size = 0;
  let result = '';
  for (const char of value) {
    const width = encoder.encode(char).length;
    if (size + width > 75) { result += '\r\n '; size = 1; }
    result += char;
    size += width;
  }
  return result;
}
function dayAt(date: string, offset: number) {
  const timestamp = Date.parse(date + 'T00:00:00Z') + offset * 86_400_000;
  return new Date(timestamp).toISOString().slice(0, 10).replaceAll('-', '');
}
export async function exportJourneyCalendar(trip: Trip) {
  if (!trip.startDate) throw new Error('Add a start date first.');
  const days = [...new Set([...trip.stops.map(stop => stop.dayNumber), ...Object.keys(trip.dayTitles ?? {}).map(Number)])];
  if (!days.length) days.push(1);
  const stamp = new Date().toISOString().replace(/[-:]|\.\d{3}/g, '');
  const payload = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Nomadspace//Journeys//EN', ...days.sort((a, b) => a - b).flatMap(day => [
    'BEGIN:VEVENT', `UID:${trip.id}-${day}@safarnama`, 'DTSTAMP:' + stamp,
    'DTSTART;VALUE=DATE:' + dayAt(trip.startDate!, day - 1), 'DTEND;VALUE=DATE:' + dayAt(trip.startDate!, day),
    'SUMMARY:' + calendarText(trip.title + ' · ' + (trip.dayTitles?.[day] || `Day ${day}`)),
    'DESCRIPTION:' + calendarText(trip.stops.filter(stop => stop.dayNumber === day).sort((a, b) => a.orderInDay - b.orderInDay).map(stop => stop.spotName).join('\n')),
    'END:VEVENT',
  ]), 'END:VCALENDAR', ''].map(foldCalendarLine).join('\r\n');
  if (isNative) { await nativeAction({ action: 'exportCalendar', text: payload }); return; }
  const url = URL.createObjectURL(new Blob([payload], { type: 'text/calendar' }));
  const link = document.createElement('a');
  link.href = url; link.download = 'Nomadspace-itinerary.ics'; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function JourneyPrint({ trip, close }: { trip: Trip; close: () => void }) {
  const days = [...new Set(trip.stops.map(stop => stop.dayNumber))].sort((a, b) => a - b);
  const [error, setError] = useState('');
  return <Modal title="Print itinerary" onClose={close} className="sn-print-dialog">
    <article className="sn-journey-print sn-secondary-form">
      <h1>{trip.title}</h1>
      {trip.startDate && <p>Starts {dateForJourneyDay(trip.startDate, 1)}</p>}
      {days.map(day => <section key={day}><h2>Day {day}{trip.dayTitles?.[day] && ' · ' + trip.dayTitles[day]}</h2><ol>
        {trip.stops.filter(stop => stop.dayNumber === day).sort((a, b) => a.orderInDay - b.orderInDay)
          .map(stop => <li key={stop.id}>{stop.spotName} · {stop.stayMinutes} min</li>)}
      </ol></section>)}
    </article>
    {error && <p role="alert">{error}</p>}
    <button className="sn-button" onClick={() => isNative ? void nativeAction({ action: 'printJourney' }).catch(() => setError('Printing is unavailable on this device.')) : window.print()}>Print or save as PDF</button>
  </Modal>;
}

export function PrivateJourneyDetails({ trip }: { trip: Trip }) {
  const { journeys } = useApp();
  const list = trip.checklist ?? [];
  const reservations = trip.reservations ?? [];
  const actual = (trip.expenses ?? []).reduce((sum, item) => sum + Math.round(item.amountInr * 100), 0);
  const count = trip.splitCount ?? 1;
  const baseShare = Math.floor(actual / count);
  const remaining = actual % count;
  const shareMoney = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return <details className="sn-panel sn-panel-padding sn-secondary-stack">
    <summary>Checklist, reservations and split</summary>
    <h3>Checklist</h3>
    {list.map(item => <div key={item.id} className="sn-row-heading">
      <label><input type="checkbox" checked={item.checked} disabled={journeys.saving} onChange={event => void journeys.setPrivateDetails(trip.id,
        { checklist: list.map(entry => entry.id === item.id ? { ...entry, checked: event.target.checked } : entry) })} /> {item.text} · {item.category}</label>
      <button className="sn-community-link" disabled={journeys.saving} aria-label={`Remove checklist item ${item.text}`} onClick={() => void journeys.setPrivateDetails(trip.id, { checklist: list.filter(entry => entry.id !== item.id) })}>Remove</button>
    </div>)}
    <form className="sn-secondary-stack" onSubmit={async event => {
      event.preventDefault();
      const form = event.currentTarget; const data = new FormData(form);
      const task = text(data.get('task'), 100);
      if (task && await journeys.setPrivateDetails(trip.id, { checklist: [...list, { id: newId(), text: task,
        category: data.get('category') === 'Booking' ? 'Booking' : 'Packing', checked: false }] })) form.reset();
    }}>
      <label>Checklist item<input className="sn-field" name="task" maxLength={100} required /></label>
      <label>List<select className="sn-field" name="category"><option>Packing</option><option>Booking</option></select></label>
      <button className="sn-button secondary" disabled={journeys.saving || list.length >= 50}>Add checklist item</button>
    </form>
    <h3>Private reservations</h3>
    {reservations.map(item => <div key={item.id} className="sn-row-heading"><span>{item.label} · {item.kind} · {item.reference}</span>
      <button className="sn-community-link" disabled={journeys.saving} aria-label={`Remove reservation ${item.label}`} onClick={() => void journeys.setPrivateDetails(trip.id, { reservations: reservations.filter(entry => entry.id !== item.id) })}>Remove</button>
    </div>)}
    <form className="sn-secondary-stack" onSubmit={async event => {
      event.preventDefault();
      const form = event.currentTarget; const data = new FormData(form);
      const kind = (['Train', 'Flight', 'Hotel'] as const).find(value => data.get('kind') === value);
      const label = text(data.get('label'), 100); const reference = text(data.get('reference'), 100);
      if (kind && label && reference && await journeys.setPrivateDetails(trip.id, { reservations: [...reservations, { id: newId(), kind, label, reference }] })) form.reset();
    }}>
      <label>Reservation type<select className="sn-field" name="kind"><option>Train</option><option>Flight</option><option>Hotel</option></select></label>
      <label>Reservation name<input className="sn-field" name="label" required maxLength={100} /></label>
      <label>Booking reference<input className="sn-field" name="reference" required maxLength={100} /></label>
      <button className="sn-button secondary" disabled={journeys.saving || reservations.length >= 50}>Save reservation</button>
    </form>
    <h3>Split actual expenses</h3>
    <form className="sn-secondary-stack" onSubmit={event => {
      event.preventDefault();
      const splitCount = Number(new FormData(event.currentTarget).get('people'));
      if (Number.isInteger(splitCount) && splitCount >= 1 && splitCount <= 50) void journeys.setPrivateDetails(trip.id, { splitCount });
    }}>
      <label>Travelers<input className="sn-field" name="people" type="number" min={1} max={50} defaultValue={count} required /></label>
      <button className="sn-button secondary" disabled={journeys.saving}>Set split</button>
    </form>
    <p>{remaining ? `${count - remaining} × ${shareMoney.format(baseShare / 100)} and ${remaining} × ${shareMoney.format((baseShare + 1) / 100)}` :
      `${shareMoney.format(baseShare / 100)} each`} · {count} travelers</p>
  </details>;
}
