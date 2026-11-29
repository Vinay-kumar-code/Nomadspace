import { serverMediaUrl } from './serverStorage';
import type { DestinationHub, Trip } from '../types';

type Guide = Pick<DestinationHub, 'id' | 'name' | 'tagline' | 'bestTimeToVisit' | 'permitsRequired' | 'state'>;
export interface OfflineJourney {
  key: string;
  account: string;
  savedAt: string;
  trip: Trip;
  guides: Guide[];
  images: Partial<Record<string, Blob>>;
}

const generations = new Map<string, number>();
const databaseName = 'safarnama-offline-journeys';
const imageLimit = 200_000;

async function prepareBrowserInterface() {
  if (!import.meta.env.PROD || import.meta.env.MODE === 'android') return;
  if (!('serviceWorker' in navigator)) throw new Error('This browser does not support opening Nomadspace offline.');
  await navigator.serviceWorker.register('/journey-worker.js');
  const registration = await navigator.serviceWorker.ready;
  const worker = registration.active;
  if (!worker) throw new Error('Could not save the website for offline use.');
  const paths = performance.getEntriesByType('resource')
    .map(entry => new URL(entry.name)).filter(url => url.origin === location.origin && url.pathname.startsWith('/assets/'))
    .map(url => url.pathname);
  await new Promise<void>((resolve, reject) => {
    const channel = new MessageChannel();
    const timeout = window.setTimeout(() => {
      channel.port1.close();
      reject(new Error('The offline website took too long to save. Try again.'));
    }, 12_000);
    channel.port1.onmessage = event => {
      window.clearTimeout(timeout);
      channel.port1.close();
      if (event.data === true) resolve();
      else reject(new Error('Could not save the website for offline use.'));
    };
    worker.postMessage({ type: 'save-journey-interface', paths }, [channel.port2]);
  });
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('packs', { keyPath: 'key' }).createIndex('account', 'account');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withPacks<T>(mode: IDBTransactionMode, use: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const database = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction('packs', mode);
      const request = use(transaction.objectStore('packs'));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
      transaction.onerror = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
}

export function readOfflineJourneys(account: string) {
  return withPacks<OfflineJourney[]>('readonly', store => store.index('account').getAll(account));
}

export function deleteOfflineJourney(account: string, id: string) {
  return withPacks('readwrite', store => store.delete(`${account}:${id}`));
}

export async function clearOfflineJourneys(account: string) {
  generations.set(account, (generations.get(account) ?? 0) + 1);
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction('packs', 'readwrite');
      const cursor = transaction.objectStore('packs').index('account').openCursor(account);
      cursor.onsuccess = () => {
        if (!cursor.result) return;
        cursor.result.delete();
        cursor.result.continue();
      };
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
}

async function thumbnail(path: string): Promise<Blob | undefined> {
  if (!/^\/media\/(?:destinations\/|uploads\/)/.test(path)) return;
  const url = serverMediaUrl(path);
  if (!url) return;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(4000), credentials: 'omit' });
    const type = response.headers.get('Content-Type')?.split(';')[0];
    if (!response.ok || !response.body || !type?.startsWith('image/') || Number(response.headers.get('Content-Length')) > imageLimit) return;
    const reader = response.body.getReader();
    const chunks: BlobPart[] = [];
    let size = 0;
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.length;
        if (size > imageLimit) { await reader.cancel(); return; }
        chunks.push(new Uint8Array(chunk.value));
      }
    } finally {
      reader.releaseLock();
    }
    return new Blob(chunks, { type });
  } catch {
    // A pack can still provide the itinerary if a thumbnail is unavailable.
    return undefined;
  }
}

export async function saveOfflineJourney(account: string, trip: Trip, catalogue: DestinationHub[]) {
  if (!account) throw new Error('Sign in to save a journey for offline use.');
  const generation = generations.get(account) ?? 0;
  const existing = await readOfflineJourneys(account);
  if (existing.length >= 5 && !existing.some(pack => pack.trip.id === trip.id)) {
    throw new Error('Keep up to five offline journeys on this device. Remove an older pack first.');
  }
  await prepareBrowserInterface();
  const placeIds = new Set(trip.stops.map(stop => stop.destinationId).filter(Boolean));
  const places = catalogue.filter(place => placeIds.has(place.id));
  const guides = places.map(({ id, name, state, tagline, bestTimeToVisit, permitsRequired }) => ({ id, name, state, tagline, bestTimeToVisit, permitsRequired }));
  const paths = [...new Set([...trip.stops.map(stop => stop.thumbnailUrl), ...places.map(place => place.coverImage)])]
    .filter((path): path is string => Boolean(path)).slice(0, 20);
  const images: OfflineJourney['images'] = {};
  for (let index = 0; index < paths.length; index += 4) {
    if ((generations.get(account) ?? 0) !== generation) throw new Error('Offline save was canceled.');
    await Promise.all(paths.slice(index, index + 4).map(async path => {
      const blob = await thumbnail(path);
      if (blob) images[path] = blob;
    }));
  }
  const pack: OfflineJourney = { key: `${account}:${trip.id}`, account, trip, savedAt: new Date().toISOString(), guides, images };
  await withPacks('readwrite', store => {
    if ((generations.get(account) ?? 0) !== generation) throw new Error('Offline save was canceled.');
    return store.put(pack);
  });
  return pack;
}
