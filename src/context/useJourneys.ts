import { useEffect, useRef, useState } from 'react';
import { hasServerStorage } from '../lib/serverStorage';
import { getStoredData, setStoredData } from '../lib/utils';
import { deleteOfflineJourney, readOfflineJourneys, saveOfflineEdits, saveOfflineJourney, type OfflineJourney } from '../lib/offlineJourneys';
import { expenseCategories, type DestinationHub, type Trip, type TripExpense, type TripStop } from '../types';
import { useAuth } from './AuthContext';
import { useServerData, type JourneyRecord } from './ServerDataContext';

export type JourneyStopInput = Pick<TripStop, 'postId' | 'destinationId' | 'custom' | 'spotName' | 'state' | 'latitude' | 'longitude' | 'costInInr' | 'thumbnailUrl' | 'notes'>;

export function samePlace(a: JourneyStopInput, b: JourneyStopInput) {
  if (a.destinationId && b.destinationId) return a.destinationId === b.destinationId;
  const normalize = (name: string) => name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  if (normalize(a.spotName) !== normalize(b.spotName) || normalize(a.state) !== normalize(b.state)) return false;
  if (!hasStopPin(a) || !hasStopPin(b)) return !hasStopPin(a) && !hasStopPin(b);
  return Math.abs(a.latitude - b.latitude) < 0.002 && Math.abs(a.longitude - b.longitude) < 0.002;
}

export function hasStopPin(stop: Pick<TripStop, 'latitude' | 'longitude'>): stop is { latitude: number; longitude: number } {
  return typeof stop.latitude === 'number' && Number.isFinite(stop.latitude) &&
    typeof stop.longitude === 'number' && Number.isFinite(stop.longitude);
}

function appendStop(trip: Trip, stop: JourneyStopInput, dayNumber: number): Trip {
  if (!stop.spotName.trim() || (!stop.custom && !hasStopPin(stop))) throw new Error('Enter a valid stop name and location.');
  if (trip.stops.some(existing => existing.dayNumber === dayNumber && samePlace(existing, stop))) throw new Error('This place is already planned for that day.');
  if (trip.stops.length >= 250) throw new Error('A journey can contain up to 250 stops.');
  const orderInDay = nextOrder(trip, dayNumber);
  return { ...trip, stops: [...trip.stops, { ...stop, id: crypto.randomUUID(), tripId: trip.id, dayNumber, orderInDay, stayMinutes: 90 }] };
}

export function useJourneys(isOffline = false) {
  const { profile, openAuthModal } = useAuth();
  const { snapshot, write } = useServerData();
  const owner = profile?.id || 'guest';
  const key = `journeys_v1_${owner}`;
  const selectionKey = `selected_journey_${owner}`;
  const [localTrips, setLocalTrips] = useState<Trip[]>(() => {
    if (hasServerStorage) return [];
    const saved = getStoredData<Trip[] | null>(key, null);
    if (saved) return saved;
    const legacy = getStoredData<Trip | null>(`trip_v2_${owner}`, null);
    return legacy ? [legacy] : [];
  });
  const [selectedId, setSelectedId] = useState(() => getStoredData(selectionKey, ''));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [offlinePacks, setOfflinePacks] = useState<OfflineJourney[]>([]);
  const [offlineLoading, setOfflineLoading] = useState(Boolean(profile));
  const [offlineSaving, setOfflineSaving] = useState(false);
  const pending = useRef(false);
  const account = snapshot?.account;
  const records: JourneyRecord[] = account?.trips ?? (account?.trip ? [{ recordId: 'current', version: account.tripVersion, trip: account.trip }] : []);
  const localCopiesOnly = hasServerStorage && Boolean(profile) && (isOffline || !snapshot);
  const serverTrips = records.map(record => record.trip);
  const trips = hasServerStorage && localCopiesOnly ? offlinePacks.map(pack => pack.trip)
    : hasServerStorage ? serverTrips : localTrips;
  const current = trips.find(trip => trip.id === selectedId) ?? trips[0];
  const ready = !hasServerStorage || !profile || Boolean(snapshot) || (isOffline && !offlineLoading);

  useEffect(() => {
    if (!profile?.id) return;
    let active = true;
    readOfflineJourneys(profile.id).then(packs => {
      if (active) setOfflinePacks(packs);
    }).catch(() => {}).finally(() => {
      if (active) setOfflineLoading(false);
    });
    return () => { active = false; };
  }, [profile?.id]);

  async function cacheTrip(id: string, catalogue: DestinationHub[]) {
    const trip = (hasServerStorage ? serverTrips : localTrips).find(candidate => candidate.id === id);
    if (!profile || !trip || isOffline || offlineSaving) return false;
    setOfflineSaving(true);
    setError('');
    try {
      if (offlinePacks.some(pack => pack.trip.id === id && pack.dirty)) throw new Error('Review the unsynced edits before refreshing this pack.');
      const pack = await saveOfflineJourney(profile.id, trip, catalogue, records.find(record => record.trip.id === id)?.version);
      setOfflinePacks(previous => [...previous.filter(value => value.trip.id !== id), pack]);
      return true;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save an offline copy on this device.');
      return false;
    } finally {
      setOfflineSaving(false);
    }
  }

  async function clearPack(id: string) {
    if (!profile || offlineSaving) return false;
    setOfflineSaving(true);
    try {
      await deleteOfflineJourney(profile.id, id);
      setOfflinePacks(previous => previous.filter(pack => pack.trip.id !== id));
      return true;
    } catch {
      setError('Could not remove the offline copy.');
      return false;
    } finally {
      setOfflineSaving(false);
    }
  }

  async function reconcileOffline(id: string, action: 'apply' | 'copy' | 'discard', catalogue: DestinationHub[]) {
    const pack = offlinePacks.find(value => value.trip.id === id && value.dirty);
    if (localCopiesOnly || !snapshot || !pack || pending.current) return false;
    if (action === 'discard') return clearPack(id);
    const record = records.find(value => value.trip.id === id);
    if (action === 'apply' && (!record || record.version !== pack.baseVersion)) {
      setError('The online journey has changed. Save the offline edits as a separate copy.');
      return false;
    }
    pending.current = true;
    setSaving(true);
    setError('');
    try {
      const trip = action === 'copy' ? copyJourneyData(pack.trip, pack.trip.title + ' (offline copy)') : pack.trip;
      await write('me', 'trip', action === 'apply' ? record!.recordId : trip.id,
        { version: action === 'apply' ? record!.version : 0, trip });
      await deleteOfflineJourney(pack.account, id);
      setOfflinePacks(previous => previous.filter(value => value.key !== pack.key));
      selectTrip(trip.id);
      if (action === 'apply') {
        try {
          const refreshed = await saveOfflineJourney(pack.account, trip, catalogue, record!.version + 1);
          setOfflinePacks(previous => [...previous, refreshed]);
        } catch { /* Online save succeeded; the traveler can download a new pack. */ }
      }
      return true;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not apply offline changes.');
      return false;
    } finally { pending.current = false; setSaving(false); }
  }

  function selectTrip(id: string) {
    setError('');
    setSelectedId(id);
    setStoredData(selectionKey, id);
  }

  function requireAccount() {
    if (!hasServerStorage || profile) return true;
    openAuthModal();
    return false;
  }

  async function mutate(id: string, update: (trip: Trip | undefined) => Trip | undefined) {
    if (!requireAccount() || pending.current) return false;
    const pack = localCopiesOnly ? offlinePacks.find(value => value.trip.id === id) : undefined;
    if (localCopiesOnly && !pack) {
      setError('Download this journey before editing it offline.');
      return false;
    }
    if (!ready && !pack) {
      setError('Your journeys are still loading. Try again.');
      return false;
    }
    pending.current = true;
    setSaving(true);
    setError('');
    try {
      const existing = trips.find(trip => trip.id === id);
      const next = update(existing);
      if (next) {
        const orderByDay = new Map<number, number>();
        next.stops = [...next.stops].sort((a, b) => a.dayNumber - b.dayNumber || a.orderInDay - b.orderInDay).map(stop => {
          const orderInDay = (orderByDay.get(stop.dayNumber) ?? 0) + 1;
          orderByDay.set(stop.dayNumber, orderInDay);
          return { ...stop, orderInDay };
        });
        next.totalBudgetInr = next.stops.reduce((sum, stop) => sum + (stop.costInInr ?? 0), 0);
      }
      if (pack) {
        if (!next) throw new Error('Connect to delete this journey.');
        const saved = await saveOfflineEdits(pack, next);
        setOfflinePacks(previous => previous.map(value => value.key === saved.key ? saved : value));
      } else if (hasServerStorage) {
        const record = records.find(item => item.trip.id === id);
        await write('me', 'trip', record?.recordId ?? id, next
          ? { version: record?.version ?? 0, trip: next }
          : { version: record?.version, remove: true });
      } else {
        let updated: Trip[];
        if (!next) updated = localTrips.filter(trip => trip.id !== id);
        else if (existing) updated = localTrips.map(trip => trip.id === id ? next : trip);
        else updated = [next, ...localTrips];
        localStorage.setItem(`safarnama_${key}`, JSON.stringify(updated));
        setLocalTrips(updated);
      }
      if (!next && profile && offlinePacks.some(pack => pack.trip.id === id)) await clearPack(id);
      return true;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save the journey. Try again.');
      return false;
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  function changeTrip(id: string, update: (trip: Trip) => Trip | undefined) {
    return mutate(id, trip => {
      if (!trip) throw new Error('This journey is no longer available.');
      return update(trip);
    });
  }

  async function createTripFromStops(title: string, stops: { stop: JourneyStopInput; day: number }[] = [], startDate?: string) {
    if (!title.trim() || !stops.every(item => validDay(item.day))) return false;
    const id = crypto.randomUUID();
    const created = await mutate(id, () => {
      if (trips.length >= 20) throw new Error('You can keep up to 20 journeys.');
      const trip: Trip = { id, title: title.trim().slice(0, 100), description: '', totalBudgetInr: 0, startDate,
        isPublic: false, shareSlug: crypto.randomUUID(), stops: [], createdAt: new Date().toISOString() };
      return stops.reduce((result, item) => appendStop(result, item.stop, item.day), trip);
    });
    if (created) selectTrip(id);
    return created;
  }

  function createTrip(title: string, stop?: JourneyStopInput, day = 1, startDate?: string) {
    return createTripFromStops(title, stop ? [{ stop, day }] : [], startDate);
  }

  async function copyTrip(trip: Trip, title = trip.title + ' (copy)') {
    const copy = copyJourneyData(trip, title);
    const created = await mutate(copy.id, () => {
      if (trips.length >= 20) throw new Error('You can keep up to 20 journeys.');
      return copy;
    });
    if (created) selectTrip(copy.id);
    return created;
  }

  function addStop(id: string, stop: JourneyStopInput, day: number) {
    return validDay(day) ? changeTrip(id, trip => appendStop(trip, stop, day)) : Promise.resolve(false);
  }

  function editStop(id: string, stopId: string, details: Pick<TripStop, 'dayNumber' | 'notes' | 'stayMinutes' | 'costInInr'>,
    customDetails?: Pick<TripStop, 'spotName' | 'state' | 'latitude' | 'longitude'>) {
    const { dayNumber, notes, stayMinutes, costInInr = 0 } = details;
    if (!validDay(dayNumber) || !Number.isInteger(stayMinutes) || stayMinutes < 0 || stayMinutes > 1440 ||
      !Number.isFinite(costInInr) || costInInr < 0 || costInInr > 1_000_000) return Promise.resolve(false);
    return changeTrip(id, trip => {
      const edited = trip.stops.find(stop => stop.id === stopId);
      if (!edited) throw new Error('This stop is no longer available.');
      if (customDetails && (!edited.custom || !customDetails.spotName.trim())) throw new Error('Enter a name for this custom stop.');
      const replacement = customDetails ? { ...edited, ...customDetails } : edited;
      if ((customDetails || edited.dayNumber !== dayNumber) && trip.stops.some(stop => stop.id !== stopId && stop.dayNumber === dayNumber && samePlace(replacement, stop))) {
        throw new Error('This place is already planned for that day.');
      }
      return { ...trip, stops: trip.stops.map(stop => stop.id !== stopId ? stop : {
        ...replacement, dayNumber, stayMinutes, costInInr, notes: notes?.trim().slice(0, 1000),
        progress: stop.dayNumber === dayNumber ? stop.progress : 'moved',
        orderInDay: stop.dayNumber === dayNumber ? stop.orderInDay : nextOrder(trip, dayNumber),
      }) };
    });
  }

  function moveStop(id: string, stopId: string, day: number, offset: -1 | 1) {
    return changeTrip(id, trip => {
      const stops = trip.stops.filter(stop => stop.dayNumber === day).sort((a, b) => a.orderInDay - b.orderInDay);
      const index = stops.findIndex(stop => stop.id === stopId);
      const target = stops[index + offset];
      if (index < 0 || !target) throw new Error('This stop cannot move in that direction.');
      return { ...trip, stops: trip.stops.map(stop => {
        if (stop.id === stopId) return { ...stop, orderInDay: target.orderInDay };
        if (stop.id === target.id) return { ...stop, orderInDay: stops[index].orderInDay };
        return stop;
      }) };
    });
  }

  function changeExpense(id: string, entry: Omit<TripExpense, 'id'> & { id?: string }) {
    return changeTrip(id, trip => {
      if (!entry.label.trim() || !expenseCategories.includes(entry.category) || !Number.isFinite(entry.amountInr) || entry.amountInr < 0.01 || entry.amountInr > 1_000_000) {
        throw new Error('Enter an expense name, category and valid amount.');
      }
      const expenses = trip.expenses ?? [];
      const next = { ...entry, id: entry.id ?? crypto.randomUUID(), label: entry.label.trim().slice(0, 100), amountInr: Math.round(entry.amountInr * 100) / 100 };
      if (entry.id && !expenses.some(expense => expense.id === entry.id)) throw new Error('This expense is no longer available.');
      if (!entry.id && expenses.length >= 250) throw new Error('A journey can contain up to 250 expenses.');
      return { ...trip, expenses: entry.id ? expenses.map(expense => expense.id === entry.id ? next : expense) : [...expenses, next] };
    });
  }

  return { trips, current, ready, saving, error, offlineSaving, readOnly: localCopiesOnly, offlinePacks, cacheTrip, clearPack,
    clearError: () => setError(''), selectTrip, requireAccount, createTrip, createTripFromStops, copyTrip, addStop, editStop, moveStop, reconcileOffline,
    hasOfflineConflict: (id: string) => !records.some(record => record.trip.id === id && record.version === offlinePacks.find(pack => pack.trip.id === id)?.baseVersion),
    setPrivateDetails: (id: string, details: Pick<Trip, 'checklist' | 'reservations' | 'splitCount'>) => changeTrip(id, trip => ({ ...trip, ...details })),
    setStopProgress: (id: string, stopId: string, progress: TripStop['progress']) => changeTrip(id,
      trip => ({ ...trip, stops: trip.stops.map(stop => stop.id === stopId ? { ...stop, progress } : stop) })),
    changeExpense, removeExpense: (id: string, entry: string) => changeTrip(id, trip => ({ ...trip, expenses: trip.expenses?.filter(item => item.id !== entry) })),
    editTripDetails: (id: string, title: string, startDate: string) => changeTrip(id, trip => {
      if (!title.trim()) throw new Error('Enter a journey name.');
      return { ...trip, title: title.trim().slice(0, 100), startDate };
    }),
    setDayTitle: (id: string, day: number, title: string) => changeTrip(id, trip => {
      if (!validDay(day)) throw new Error('Choose a day between 1 and 99.');
      const dayTitles = { ...trip.dayTitles };
      if (title.trim()) dayTitles[day] = title.trim().slice(0, 80);
      else delete dayTitles[day];
      return { ...trip, dayTitles };
    }),
    deleteTrip: (id: string) => changeTrip(id, () => undefined),
    removeStop: (id: string, stopId: string) => changeTrip(id, trip => ({ ...trip, stops: trip.stops.filter(stop => stop.id !== stopId) })),
  };
}

function copyJourneyData(trip: Trip, title: string): Trip {
  const id = crypto.randomUUID();
  return { ...trip, id, title: title.trim().slice(0, 100), shareSlug: crypto.randomUUID(), isPublic: false,
    createdAt: new Date().toISOString(), stops: trip.stops.map(stop => ({ ...stop, id: crypto.randomUUID(), tripId: id })),
    expenses: trip.expenses?.map(entry => ({ ...entry, id: crypto.randomUUID() })),
    checklist: trip.checklist?.map(entry => ({ ...entry, id: crypto.randomUUID() })),
    reservations: trip.reservations?.map(entry => ({ ...entry, id: crypto.randomUUID() })) };
}

function validDay(day: number) {
  return Number.isInteger(day) && day >= 1 && day <= 99;
}

function nextOrder(trip: Trip, dayNumber: number) {
  return 1 + Math.max(0, ...trip.stops.filter(stop => stop.dayNumber === dayNumber).map(stop => stop.orderInDay));
}
