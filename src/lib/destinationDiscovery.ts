import type { DestinationCategory, DestinationHub, DestinationUpdate } from '../types';
import { haversineDistanceKm, normalizeSearch } from './utils';

export const destinationCategories: DestinationCategory[] = ['Heritage', 'Nature', 'Wildlife', 'Beach', 'Mountains', 'Culture', 'City'];
export const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

let mapQuery: string | undefined;

export function prefillMapQuery(query: string) { mapQuery = query; }

export function readNextMapQuery() {
  return mapQuery;
}

export function clearNextMapQuery() { mapQuery = undefined; }

const aliases = [
  [/\bbangalore\b/g, 'bengaluru'], [/\bcochin\b/g, 'kochi'], [/\bbombay\b/g, 'mumbai'],
  [/\bcalcutta\b/g, 'kolkata'], [/\bmadras\b/g, 'chennai'], [/\bpondicherry\b/g, 'puducherry'],
  [/\bmysore\b/g, 'mysuru'], [/\bbanaras\b|\bbenares\b/g, 'varanasi'], [/\borissa\b/g, 'odisha'],
  [/\btrivandrum\b/g, 'thiruvananthapuram'], [/\booty\b/g, 'udhagamandalam'],
] as const;
const cityNames = new Set(['ahmedabad', 'agra', 'amritsar', 'bengaluru', 'bhopal', 'chandigarh', 'chennai', 'delhi', 'gangtok', 'guwahati',
  'hyderabad', 'imphal', 'jaipur', 'jodhpur', 'kanpur', 'kochi', 'kolkata', 'lucknow', 'mumbai', 'mysuru', 'nagpur', 'panaji', 'patna',
  'prayagraj', 'puducherry', 'pune', 'raipur', 'ranchi', 'shillong', 'srinagar', 'surat', 'thiruvananthapuram', 'udaipur', 'vadodara', 'varanasi']);

export function placeKeyword(value: string) {
  return aliases.reduce((word, [pattern, replacement]) => word.replace(pattern, replacement), normalizeSearch(value));
}

export function rankDestinations(places: DestinationHub[], query: string, includeDescription = true) {
  const keyword = placeKeyword(query);
  if (!keyword) return [...places];
  const tokens = keyword.split(' ');
  function score(place: DestinationHub) {
    const name = placeKeyword(place.name);
    const namedState = `${name} ${placeKeyword(place.state)}`;
    if (name === keyword || namedState === keyword) return 6;
    if (name.startsWith(keyword)) return 5;
    if (tokens.every(token => name.split(' ').some(word => word.startsWith(token)))) return 4;
    if (placeKeyword(place.state) === keyword) return 3;
    const names = `${namedState} ${placeKeyword(place.region)}`;
    if (tokens.every(token => names.includes(token))) return 2;
    if (includeDescription && tokens.every(token => `${names} ${placeKeyword(place.tagline)} ${placeKeyword(place.overview)}`.includes(token))) return 1;
    return 0;
  }
  return places.map(place => ({ place, score: score(place) })).filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score).map(item => item.place);
}

export function destinationCategory(place: DestinationHub): DestinationCategory | undefined {
  if (place.category) return place.category;
  // Classify clear signals in titles only. The manager can choose a category for ambiguous entries.
  const name = placeKeyword(place.name);
  if (cityNames.has(name)) return 'City';
  if (/\b(wildlife sanctuary|national park|tiger reserve|bird sanctuary|marine park|zoo)\b/.test(name)) return 'Wildlife';
  if (/\b(beach|seafront)\b/.test(name)) return 'Beach';
  if (/\b(temple|fort|mahal|monastery|stupa|shrine|basilica|church|mosque|palace|ruins|minar|archaeological)\b/.test(name)) return 'Heritage';
  if (/\b(museum|handicraft|heritage village)\b/.test(name)) return 'Culture';
  if (/\b(mountain|hill station|mount|peak|pass|hills)\b/.test(name)) return 'Mountains';
  if (/\b(lake|waterfall|falls|river|garden|island|lagoon|valley|dam|caves)\b/.test(name)) return 'Nature';
}

export function nearbyDuplicates(places: DestinationHub[], name: string, state: string, lat: number, lng: number) {
  const keyword = placeKeyword(name);
  if (keyword.length < 3) return [];
  return rankDestinations(places, keyword, false).filter(place => {
    const candidate = placeKeyword(place.name);
    if (candidate === keyword) return true;
    const sameState = placeKeyword(state) === placeKeyword(place.state);
    const close = Number.isFinite(lat) && Number.isFinite(lng) && haversineDistanceKm(lat, lng, place.latitude, place.longitude) <= 15;
    return (sameState || close) && (candidate.includes(keyword) || keyword.includes(candidate));
  }).slice(0, 4);
}

const indianCalendar = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });

export function indiaDate(now = new Date()) {
  const fields = Object.fromEntries(indianCalendar.formatToParts(now).map(part => [part.type, part.value]));
  return `${fields.year}-${fields.month}-${fields.day}`;
}

export function formatIndiaDate(value: string) {
  return new Date(`${value}T00:00:00+05:30`).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' });
}

export function advisoryStatus({ startsOn, endsOn }: DestinationUpdate, today = indiaDate()): 'upcoming' | 'expired' | 'active' {
  if (endsOn && endsOn < today) return 'expired';
  if (startsOn && startsOn > today) return 'upcoming';
  return 'active';
}
