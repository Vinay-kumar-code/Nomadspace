import { randomUUID } from 'node:crypto';

const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const expenseCategories = ['Transport', 'Stay', 'Food', 'Activities', 'Other'];
const indiaDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });
const normalizedName = name => name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

export function createJourneyFeatures(db, {
  ensure, str, number, idOf, uuidPattern, destination, find, decode, ownerData, putPrivate, removePrivate,
}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS journey_shares (
      token TEXT PRIMARY KEY, owner TEXT NOT NULL, trip_id TEXT NOT NULL,
      expires INTEGER NOT NULL, data TEXT NOT NULL, UNIQUE (owner, trip_id)
    )
  `);
  const getTrip = db.prepare("SELECT data FROM private WHERE owner=? AND kind='trip' AND (id=? OR (id='current' AND json_extract(data,'$.trip.id')=?))");
  const getShare = db.prepare('SELECT token, expires FROM journey_shares WHERE owner=? AND trip_id=? AND expires>?');
  const getShareByToken = db.prepare('SELECT owner, trip_id, data, expires FROM journey_shares WHERE token=? AND expires>?');
  const setShare = db.prepare(`INSERT INTO journey_shares VALUES(?,?,?,?,?)
    ON CONFLICT(owner, trip_id) DO UPDATE SET token=excluded.token, expires=excluded.expires, data=excluded.data`);
  const removeShare = db.prepare('DELETE FROM journey_shares WHERE owner=? AND trip_id=?');
  const pruneShares = db.prepare('DELETE FROM journey_shares WHERE expires<=?');
  const countCollections = db.prepare("SELECT count(*) AS n FROM private WHERE owner=? AND kind='collections'");

  function calendarDate(value, message) {
    if (!value) return '';
    ensure(typeof value === 'string' && dayPattern.test(value), message);
    const parsed = new Date(`${value}T00:00:00Z`);
    ensure(Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value, message);
    return value;
  }

  function tripDetails(trip, previous) {
    const startDate = trip.startDate === undefined ? previous?.startDate : calendarDate(trip.startDate, 'Enter a valid journey start date.') || undefined;
    const titles = trip.dayTitles ?? previous?.dayTitles ?? {};
    ensure(titles && typeof titles === 'object' && !Array.isArray(titles) && Object.keys(titles).length <= 99, 'Check the itinerary day titles.');
    const dayTitles = Object.fromEntries(Object.entries(titles).map(([day, title]) => {
      ensure(/^[1-9][0-9]?$/.test(day), 'A day must be between 1 and 99.');
      return [day, str(title, 80, true)];
    }));
    const entries = trip.expenses ?? previous?.expenses ?? [];
    ensure(Array.isArray(entries) && entries.length <= 250, 'A journey can contain up to 250 expenses.');
    const expenses = entries.map(expense => {
      ensure(expense && expenseCategories.includes(expense.category), 'Choose an expense category.');
      return {
        id: idOf(expense.id, uuidPattern),
        label: str(expense.label, 100, true),
        category: expense.category,
        amountInr: Math.round(number(expense.amountInr, 0.01, 1_000_000) * 100) / 100,
      };
    });
    ensure(new Set(expenses.map(expense => expense.id)).size === expenses.length, 'Each expense must have a unique ID.');
    function entriesOf(field, validate) {
      const list = trip[field] ?? previous?.[field] ?? [];
      ensure(Array.isArray(list) && list.length <= 50, 'Keep up to 50 entries in each journey list.');
      const clean = list.map(entry => {
        ensure(entry && typeof entry === 'object', 'Check the journey entries.');
        return { id: idOf(entry.id, uuidPattern), ...validate(entry) };
      });
      ensure(new Set(clean.map(entry => entry.id)).size === clean.length, 'Journey entries need unique IDs.');
      return clean;
    }
    const checklist = entriesOf('checklist', entry => {
      ensure(['Packing', 'Booking'].includes(entry.category), 'Choose Packing or Booking.');
      return { category: entry.category, text: str(entry.text, 100, true), checked: entry.checked === true };
    });
    const reservations = entriesOf('reservations', entry => {
      ensure(['Train', 'Flight', 'Hotel'].includes(entry.kind), 'Choose a reservation type.');
      return { kind: entry.kind, label: str(entry.label, 100, true), reference: str(entry.reference, 100, true) };
    });
    const splitCount = number(trip.splitCount ?? previous?.splitCount, 1, 50, 1);
    ensure(Number.isInteger(splitCount), 'Enter a whole number of travelers.');
    return { startDate, dayTitles, expenses, checklist, reservations, splitCount };
  }

  function stopLocation(stop, previous) {
    const custom = stop.custom === true || previous?.custom === true;
    const destinationId = stop.destinationId ?? previous?.destinationId;
    if (destinationId) destination(destinationId);
    ensure(!custom || !destinationId, 'A custom stop cannot be linked to a destination.');
    const progress = stop.progress ?? previous?.progress ?? 'planned';
    ensure(['planned', 'done', 'skipped', 'moved'].includes(progress), 'Choose a stop status.');
    if (custom && stop.latitude == null && stop.longitude == null) return { custom, progress };
    return {
      custom: custom || undefined, destinationId, progress,
      latitude: number(stop.latitude, -90, 90), longitude: number(stop.longitude, -180, 180),
    };
  }

  function samePlace(first, second) {
    if (first.destinationId && second.destinationId) return first.destinationId === second.destinationId;
    if (normalizedName(first.spotName) !== normalizedName(second.spotName) || normalizedName(first.state) !== normalizedName(second.state)) return false;
    if (first.latitude == null || second.latitude == null) return first.latitude == null && second.latitude == null;
    return Math.abs(first.latitude - second.latitude) < 0.002 && Math.abs(first.longitude - second.longitude) < 0.002;
  }

  function ensureDistinctStops(stops, savedStops = []) {
    const old = new Map(savedStops.map(stop => [stop.id, stop]));
    for (let index = 0; index < stops.length; index++) {
      const first = stops[index];
      for (let next = index + 1; next < stops.length; next++) {
        const second = stops[next];
        if (first.dayNumber !== second.dayNumber || !samePlace(first, second)) continue;
        const before = old.get(first.id);
        const otherBefore = old.get(second.id);
        ensure(before?.dayNumber === first.dayNumber && otherBefore?.dayNumber === first.dayNumber && samePlace(before, otherBefore),
          'This place is already planned for that day.');
      }
    }
  }

  function passportDates(body, previous) {
    function visitDate(value) {
      const result = calendarDate(value, 'Enter a valid visit date.');
      ensure(result <= indiaDate.format(new Date()), 'Choose a visit date up to today in India.');
      return result;
    }
    const visitedOn = visitDate(body.visitedOn);
    const otherDates = (previous?.visitDates ?? []).filter(value => value !== previous?.visitedOn);
    const dates = body.visitDates ?? [...otherDates, visitedOn];
    ensure(Array.isArray(dates) && dates.length <= 50, 'Record up to 50 visit dates per destination.');
    const visitDates = [...new Set(dates.map(visitDate).filter(Boolean))].sort().reverse();
    return { visitedOn: visitDates[0] ?? '', visitDates };
  }

  function mutateCollection(id, body, account, method) {
    idOf(id, uuidPattern);
    const owner = account.profile.id;
    if (method === 'DELETE') {
      removePrivate.run(owner, 'collections', id);
      return;
    }
    const existing = ownerData.get(owner, 'collections', id);
    ensure(existing || countCollections.get(owner).n < 40, 'You can keep up to 40 collections.');
    const name = str(body.name, 70, true);
    function savedIds(items, kind, lookup) {
      ensure(Array.isArray(items) && items.length <= 100, 'A collection can contain up to 100 stories and 100 places.');
      return [...new Set(items.map(item => {
        const target = idOf(item);
        ensure(ownerData.get(owner, kind, target) && lookup(target), 'Save an item before adding it to a collection.', 409);
        return target;
      }))];
    }
    const places = savedIds(body.places, 'savedPlaces', destination);
    const stories = savedIds(body.stories, 'saves', item => find.get('posts', item));
    putPrivate.run(owner, 'collections', id, JSON.stringify({ id, name, places, stories }));
  }

  function shareInfo(account, id) {
    const owner = account.profile.id;
    const row = getShare.get(owner, idOf(id, uuidPattern), Date.now());
    return row ? { token: row.token, expiresAt: new Date(row.expires).toISOString() } : {};
  }

  function share(account, id, body) {
    const owner = account.profile.id;
    idOf(id, uuidPattern);
    ensure(body && [1, 7, 30].includes(body.days), 'Choose a supported link expiry.');
    const trip = decode(getTrip.get(owner, id, id))?.trip;
    ensure(trip, 'Journey not found.', 404);
    const token = randomUUID();
    const now = Date.now();
    const expires = now + body.days * 86_400_000;
    const expiresAt = new Date(expires).toISOString();
    const stops = [...trip.stops].sort((a, b) => a.dayNumber - b.dayNumber || a.orderInDay - b.orderInDay)
      .map(({ id, spotName, state, dayNumber, stayMinutes, latitude, longitude, notes }) => ({
        id, spotName, state, dayNumber, stayMinutes, latitude, longitude,
        ...(body.includeNotes === true && notes ? { notes } : {}),
      }));
    const projection = {
      title: trip.title, startDate: trip.startDate, dayTitles: trip.dayTitles, stops, expiresAt,
      ...(body.includeBudget === true ? { totalBudgetInr: trip.totalBudgetInr } : {}),
    };
    pruneShares.run(now);
    setShare.run(token, owner, id, expires, JSON.stringify(projection));
    return { token, expiresAt };
  }

  function revokeShare(account, id) {
    removeShare.run(account.profile.id, idOf(id, uuidPattern));
    return {};
  }

  function readShared(token) {
    const now = Date.now();
    const row = getShareByToken.get(idOf(token, uuidPattern), now);
    ensure(row && getTrip.get(row.owner, row.trip_id, row.trip_id), 'This journey link is unavailable.', 404);
    return JSON.parse(row.data);
  }

  return { tripDetails, stopLocation, ensureDistinctStops, passportDates, mutateCollection, shareInfo, share, revokeShare, readShared };
}
