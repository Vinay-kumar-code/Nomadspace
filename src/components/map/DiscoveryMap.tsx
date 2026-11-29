import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, ArrowUpRight, ChevronDown, ChevronUp, Crosshair, LocateFixed, MapPin, Navigation, Plus, Search, X } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { useAuth } from '../../context/AuthContext';
import { useCommunity } from '../../context/CommunityContext';
import { useSocial } from '../../context/SocialContext';
import type { DestinationHub, Post } from '../../types';
import { haversineDistanceKm, matchesSearch, normalizeSearch } from '../../lib/utils';
import { DestinationEditor } from '../destinations/DestinationEditor';
import { EmptyState, Modal, TravelImage } from '../social/Primitives';
import { PostCard } from '../social/PostCard';
import { GoogleMapView, type MapPinItem, type MapViewport } from './GoogleMapView';
import { localLocations, searchLocation, type SearchLocation } from './locationSearch';
import { clearNextMapQuery, placeKeyword, rankDestinations, readNextMapQuery } from '../../lib/destinationDiscovery';
import './discovery.css';

type MapEntry = MapPinItem & { guide?: DestinationHub; story?: Post; distance?: number };
const PAGE_SIZE = 24;
let remembered: {
  query: string; keyword: string; focus?: SearchLocation; radius: number; mode: 'Places' | 'Stories';
  selectedId: string; expanded: boolean; visibleCount: number; bounds?: MapViewport['bounds']; viewport?: MapViewport;
} = { query: '', keyword: '', radius: 100, mode: 'Places', selectedId: '', expanded: false, visibleCount: PAGE_SIZE };

function includesPin(bounds: MapViewport['bounds'], pin: MapPinItem) {
  return pin.latitude >= bounds.south && pin.latitude <= bounds.north && (bounds.west <= bounds.east
    ? pin.longitude >= bounds.west && pin.longitude <= bounds.east
    : pin.longitude >= bounds.west || pin.longitude <= bounds.east);
}

export function DiscoveryMap() {
  const { posts, selectedMapSpot, clearSelectedMapSpot, setActiveDestination, closeMap, openSpotOnMap } = useApp();
  const { destinations } = useCommunity();
  const { profile, openAuthModal } = useAuth();
  const { notify, isVisible, passport } = useSocial();
  const [prefilled] = useState(readNextMapQuery);
  const [query, setQuery] = useState(prefilled ?? remembered.query);
  const [keyword, setKeyword] = useState(prefilled ? placeKeyword(prefilled) : remembered.keyword);
  const [focus, setFocus] = useState<SearchLocation | undefined>(prefilled ? undefined : remembered.focus);
  const [radius, setRadius] = useState(remembered.radius);
  const [mode, setMode] = useState<'Places' | 'Stories'>(prefilled ? 'Places' : remembered.mode);
  const [selectedId, setSelectedId] = useState(prefilled ? '' : remembered.selectedId);
  const [storyId, setStoryId] = useState('');
  const [expanded, setExpanded] = useState(Boolean(selectedMapSpot || prefilled) || remembered.expanded);
  const [picking, setPicking] = useState(false);
  const [editor, setEditor] = useState<{ location?: SearchLocation }>();
  const [searching, setSearching] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [overviewRevision, setOverviewRevision] = useState(0);
  const [visibleCount, setVisibleCount] = useState(prefilled ? PAGE_SIZE : remembered.visibleCount);
  const [choices, setChoices] = useState<SearchLocation[]>([]);
  const [area, setArea] = useState<MapViewport['bounds'] | undefined>(prefilled ? undefined : remembered.bounds);
  const [showAreaAction, setShowAreaAction] = useState(false);
  const restoredViewport = useRef(prefilled || selectedMapSpot ? undefined : remembered.viewport);
  const viewport = useRef<MapViewport | undefined>(restoredViewport.current);
  const [isCompact, setIsCompact] = useState(() => typeof window !== 'undefined' && window.innerWidth <= 760);
  const request = useRef(0);

  useEffect(() => { clearNextMapQuery(); return () => { request.current++; }; }, []);
  useEffect(() => {
    remembered = { ...remembered, query, keyword, focus: focus?.name === 'Near me' ? undefined : focus, radius, mode, selectedId, expanded, visibleCount, bounds: area };
  }, [query, keyword, focus, radius, mode, selectedId, expanded, visibleCount, area]);

  useEffect(() => {
    const media = window.matchMedia('(max-width: 760px)');
    const sync = () => setIsCompact(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);

  const visitedIds = useMemo(() => new Set(passport.map(visit => visit.destinationId)), [passport]);
  const places = useMemo<MapEntry[]>(
    () => destinations.map(guide => ({ ...guide, guide, visited: visitedIds.has(guide.id) })),
    [destinations, visitedIds],
  );
  const stories = useMemo<MapEntry[]>(
    () => posts
      .filter((post): post is Post & { latitude: number; longitude: number } =>
        isVisible(post) && Number.isFinite(post.latitude) && Number.isFinite(post.longitude))
      .map(story => ({ ...story, name: story.spotName, story, visited: Boolean(story.destinationId && visitedIds.has(story.destinationId)) })),
    [posts, isVisible, visitedIds],
  );
  const openedStory = posts.find(post => post.id === storyId);
  const linked = useMemo<MapEntry | undefined>(() => {
    if (!selectedMapSpot) return;
    const pins = [...places, ...stories];
    return pins.find(pin => pin.id === selectedMapSpot.id) ?? pins.find(pin => pin.name === selectedMapSpot.spotName &&
      haversineDistanceKm(pin.latitude, pin.longitude, selectedMapSpot.lat, selectedMapSpot.lng) < 0.2) ??
      { id: 'linked-spot', name: selectedMapSpot.spotName, state: '', latitude: selectedMapSpot.lat, longitude: selectedMapSpot.lng };
  }, [places, stories, selectedMapSpot]);
  const activeMode = linked ? linked.story ? 'Stories' : 'Places' : mode;
  const entries = activeMode === 'Places' ? places : stories;
  const activeFocus = linked ? undefined : focus;
  const results = useMemo(() => {
    const terms = keyword.split(' ').filter(Boolean);
    if (area && !linked) return entries.filter(entry => includesPin(area, entry));
    if (activeFocus) {
      return entries.map(entry => ({
        ...entry, distance: haversineDistanceKm(activeFocus.latitude, activeFocus.longitude, entry.latitude, entry.longitude),
      })).filter(entry => entry.distance <= radius).sort((a, b) => a.distance - b.distance);
    }
    if (linked || !terms.length) return entries;
    if (activeMode === 'Places') {
      const matches = new Map(entries.map(entry => [entry.id, entry]));
      return rankDestinations(destinations, keyword, false).map(place => matches.get(place.id)).filter((entry): entry is MapEntry => Boolean(entry));
    }
    return entries.filter(entry => matchesSearch(terms, placeKeyword(entry.name), placeKeyword(entry.state)));
  }, [activeFocus, activeMode, area, destinations, entries, keyword, linked, radius]);

  const selected = linked ?? results.find(entry => entry.id === selectedId);
  const pins = useMemo<MapEntry[]>(
    () => linked && !results.some(entry => entry.id === linked.id) ? [linked, ...results] : results,
    [linked, results],
  );
  const searchPin = useMemo(
    () => activeFocus ? { ...activeFocus, id: 'search-center', anchor: true } : undefined,
    [activeFocus],
  );
  const mapPins = useMemo(
    () => searchPin ? [searchPin, ...pins] : pins,
    [searchPin, pins],
  );
  const showCards = !isCompact || expanded;
  const shownResults = useMemo(() => results.slice(0, visibleCount), [results, visibleCount]);

  function clearSearch() {
    request.current++;
    setSearching(false);
    setQuery('');
    setKeyword('');
    setFocus(undefined);
    setSelectedId('');
    setFeedback('');
    setChoices([]);
    setArea(undefined);
    setShowAreaAction(false);
    setVisibleCount(PAGE_SIZE);
    clearSelectedMapSpot();
    setOverviewRevision(value => value + 1);
  }

  async function find(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const term = query.trim();
    if (!term) { clearSearch(); return; }
    const candidates = localLocations(term, destinations);
    if (candidates.length > 1) { setChoices(candidates.slice(0, 8)); setExpanded(true); return; }
    const current = ++request.current;
    setMode(activeMode);
    clearSelectedMapSpot();
    setSelectedId('');
    setFeedback('');
    setVisibleCount(PAGE_SIZE);
    setChoices([]);
    setArea(undefined);
    setShowAreaAction(false);
    setSearching(true);
    let location: SearchLocation | undefined;
    try { location = candidates[0] ?? await searchLocation(term, destinations); }
    catch { /* Catalogue text search is still available. */ }
    if (current !== request.current) return;
    setSearching(false);
    setFocus(location);
    setKeyword(location ? '' : placeKeyword(term) || normalizeSearch(term) || term);
    setExpanded(true);
  }

  function focusOn(location: SearchLocation) {
    request.current++;
    clearSelectedMapSpot();
    setMode('Places');
    setChoices([]);
    setArea(undefined);
    setShowAreaAction(false);
    setKeyword('');
    setFocus(location);
    setSelectedId('');
    setSearching(false);
    setFeedback('');
    setVisibleCount(PAGE_SIZE);
    setExpanded(true);
  }

  function nearMe() {
    setExpanded(true);
    if (!navigator.geolocation) { setFeedback('Location isn’t available here. Search for a city or enter coordinates.'); return; }
    const current = ++request.current;
    setChoices([]);
    setSearching(true);
    setFeedback('Waiting for your location…');
    navigator.geolocation.getCurrentPosition(position => {
      if (current !== request.current) return;
      setQuery('');
      focusOn({ name: 'Near me', state: '', latitude: position.coords.latitude, longitude: position.coords.longitude });
    }, () => {
      if (current !== request.current) return;
      setSearching(false);
      setFeedback('Couldn’t get your location. Check permission or search for a city instead.');
    }, { enableHighAccuracy: false, timeout: 12_000, maximumAge: 120_000 });
  }

  function searchArea() {
    if (!viewport.current) return;
    request.current++;
    setSearching(false);
    clearSelectedMapSpot();
    setQuery('');
    setKeyword('');
    setFocus(undefined);
    setSelectedId('');
    setChoices([]);
    setArea(viewport.current.bounds);
    setShowAreaAction(false);
    setVisibleCount(PAGE_SIZE);
    setExpanded(true);
  }

  function select(id: string) {
    if (id === 'search-center') { setSelectedId(''); setOverviewRevision(value => value + 1); return; }
    if (linked?.id === id) { setExpanded(true); return; }
    setMode(activeMode);
    clearSelectedMapSpot();
    setSelectedId(id);
    setExpanded(true);
  }

  function addPlace(dropPin: boolean) {
    if (!profile) { openAuthModal(); return; }
    if (dropPin) setPicking(true);
    else setEditor({ location: focus });
  }

  function open(entry: MapEntry) {
    if (entry.guide) setActiveDestination(entry.guide);
    else if (entry.story) setStoryId(entry.story.id);
  }

  return <section className="sn-map-full" aria-label="Explore the map">
    <GoogleMapView
      pins={mapPins}
      selected={selected}
      focus={searchPin}
      radius={radius}
      onSelectPin={select}
      onPick={picking ? (latitude, longitude) => { setPicking(false); setEditor({ location: { name: '', state: focus?.state ?? '', latitude, longitude } }); } : undefined}
      overviewRevision={overviewRevision}
      restoreViewport={restoredViewport.current}
      keepViewport={Boolean(area && !selected)}
      onViewport={(next, movedByDrag) => {
        viewport.current = next;
        if (focus?.name !== 'Near me') remembered.viewport = next;
        if (movedByDrag) setShowAreaAction(true);
      }}
    />
    <header className="sn-map-top">
      <button className="sn-map-control" aria-label="Exit map" onClick={closeMap}><ArrowLeft size={21} /></button>
      <form className="sn-map-search-form" onSubmit={find}>
        <input type="search" aria-label="Search the map" placeholder="Search a city or destination" value={query} onChange={event => { setQuery(event.target.value); setChoices([]); }} />
        {query && <button className="sn-icon" type="button" aria-label="Clear map search" onClick={clearSearch}><X size={17} /></button>}
        <button className="sn-map-search-submit" aria-label="Find location" disabled={searching}><Search size={18} /><span>{searching ? 'Searching…' : 'Find'}</span></button>
      </form>
      <button className="sn-map-control sn-map-add" type="button" aria-label="Add a destination" onClick={() => addPlace(false)}><Plus size={20} /><span>Add place</span></button>
    </header>
    <div className="sn-map-tools">
      <button className="sn-map-control" aria-label="Show overview" title="Show overview" onClick={clearSearch}><LocateFixed size={20} /></button>
      <button className="sn-map-control" aria-label="Find places near me" title="Find places near me" onClick={nearMe}><Crosshair size={20} /></button>
      <button className="sn-map-control" aria-label={picking ? 'Cancel dropping a pin' : 'Drop a pin'} title={picking ? 'Cancel' : 'Drop a pin'} aria-pressed={picking} onClick={() => picking ? setPicking(false) : addPlace(true)}>{picking ? <X size={20} /> : <MapPin size={20} />}</button>
    </div>
    {showAreaAction && !picking && <button className="sn-button secondary sn-map-area-search" type="button" onClick={searchArea}>Search this area</button>}
    {picking && <div className="sn-map-pick-note" role="status">Tap the map where the destination belongs.</div>}
    <section className="sn-map-tray" data-expanded={expanded} aria-label="Map results">
      <div className="sn-map-tray-top">
        <div><h1>{activeFocus ? 'Destinations nearby' : area ? 'Results in this area' : 'Explore the map'}</h1><p>{activeFocus ? activeFocus.name : `${results.length} ${activeMode.toLowerCase()}`}</p></div>
        <button className="sn-icon sn-map-tray-toggle" aria-expanded={expanded} aria-label={expanded ? 'Collapse map results' : 'Expand map results'} onClick={() => setExpanded(!expanded)}>{expanded ? <ChevronDown size={22} /> : <ChevronUp size={22} />}</button>
      </div>
      {showCards && <div className="sn-map-tray-content">
        <div className="sn-row-heading">
          <div className="sn-segment" role="group" aria-label="Show on the map">
            {(['Places', 'Stories'] as const).map(label => <button key={label} aria-pressed={activeMode === label} onClick={() => {
              setMode(label); clearSelectedMapSpot(); setSelectedId(''); setVisibleCount(PAGE_SIZE); setExpanded(true);
            }}>{label}</button>)}
          </div>
          {activeFocus && <select className="sn-field sn-map-radius" aria-label="Search radius" value={radius} onChange={event => { setRadius(Number(event.target.value)); setVisibleCount(PAGE_SIZE); }}>{[25, 50, 100, 250, 500].map(km => <option key={km} value={km}>{km} km</option>)}</select>}
        </div>
        <div className="sn-map-legend" aria-hidden="true">
          <span><i style={{ background: '#a74428' }} /> Unvisited</span>
          <span><i style={{ background: '#16a34a' }} /> Visited / stamped</span>
        </div>
        {feedback && <p className="sn-secondary-body" role="status">{feedback}</p>}
        {choices.length > 0 && <div className="sn-map-choices sn-secondary-stack" aria-label="Possible locations">
          <strong>Choose a location</strong>{choices.map(choice => <button className="sn-button secondary" key={choice.id ?? choice.name} type="button" onClick={() => {
            setQuery(choice.name);
            focusOn({ id: choice.id, name: choice.name, state: choice.state, latitude: choice.latitude, longitude: choice.longitude });
          }}>{choice.name}{choice.state ? `, ${choice.state}` : ''}</button>)}
        </div>}
        {selected && <div className="sn-map-selection">
          <div className="sn-map-selection-title"><div><span className="sn-map-state">{selected.state || 'Selected pin'}</span><h2>{selected.name}</h2>{selected.visited && <span className="sn-map-visited-badge">Visited</span>}</div><button className="sn-icon" aria-label="Clear selected location" onClick={() => { setMode(activeMode); clearSelectedMapSpot(); setSelectedId(''); }}><X size={17} /></button></div>
          <div className="sn-secondary-actions">
            {(selected.guide || selected.story) && <button className="sn-button" onClick={() => open(selected)}>{selected.guide ? 'Open place guide' : 'Read story'}<ArrowUpRight size={15} /></button>}
            <a className="sn-button secondary" href={`https://www.google.com/maps/dir/?api=1&destination=${selected.latitude},${selected.longitude}`} target="_blank" rel="noopener noreferrer"><Navigation size={15} /> Directions</a>
          </div>
        </div>}
        {results.length ? <div className="sn-map-cards" role="list">
          {shownResults.map(entry => <article key={entry.id} className="sn-map-card" data-selected={selected?.id === entry.id} role="listitem">
            <button className="sn-map-card-pick" aria-pressed={selected?.id === entry.id} aria-label={`Show ${entry.name} on map`} onClick={() => select(entry.id)}>
              <TravelImage src={entry.guide?.coverImage ?? entry.story?.thumbnailUrl} alt="" className="sn-map-card-image" />
              <span><span className="sn-map-state">{entry.state}{entry.distance !== undefined && ` · ${entry.distance < 1 ? '<1' : Math.round(entry.distance)} km`}{entry.visited && ' · Visited'}</span><strong>{entry.name}</strong></span>
            </button>
            <button className="sn-map-link" aria-label={`Open ${entry.name}`} onClick={() => open(entry)}><ArrowUpRight size={18} /></button>
          </article>)}
          {results.length > visibleCount && <button type="button" className="sn-button secondary sn-map-more" onClick={() => setVisibleCount(count => count + PAGE_SIZE)}>
            Show more ({results.length - visibleCount} remaining)
          </button>}
        </div> : <EmptyState title={activeFocus ? 'No results in this radius' : 'No results'} description={activeFocus ? 'Try a wider search radius or add a destination you know.' : 'Search another location or switch to Places.'} />}
      </div>}
    </section>
    {editor && <DestinationEditor location={editor.location} onClose={() => setEditor(undefined)} onSave={place => {
      setEditor(undefined);
      setFocus(undefined);
      setKeyword('');
      setExpanded(true);
      openSpotOnMap(place.latitude, place.longitude, place.name, place.id);
      notify('Destination published.');
    }} />}
    {openedStory && <Modal title={openedStory.spotName} onClose={() => setStoryId('')} className="sn-map-story"><PostCard post={openedStory} onNavigate={() => setStoryId('')} /></Modal>}
  </section>;
}
