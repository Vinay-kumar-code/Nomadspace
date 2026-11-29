import { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, Bookmark, Map as MapIcon, MapPin, Plus, Search, SlidersHorizontal, X } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { useAuth } from '../../context/AuthContext';
import { useCommunity } from '../../context/CommunityContext';
import { useSocial } from '../../context/SocialContext';
import { formatINR, getStoredData, matchesSearch, normalizeSearch, setStoredData } from '../../lib/utils';
import { ListingCard, UpdateCard } from '../destinations/CommunityCards';
import { DestinationEditor } from '../destinations/DestinationEditor';
import { TravelImage, EmptyState, Modal } from './Primitives';
import { PeopleResults, StoryResults } from './CommunitySheets';
import { advisoryStatus, destinationCategories, destinationCategory, indiaDate, months, prefillMapQuery, rankDestinations } from '../../lib/destinationDiscovery';
import { haversineDistanceKm } from '../../lib/utils';
import type { SearchLocation } from '../map/locationSearch';
import { ComparePlaces, FestivalCalendar, HubPicker } from './ExploreExtras';
import type { DestinationCategory } from '../../types';

const views = ['Destinations', 'Stories', 'People', 'Tours', 'Businesses', 'Updates'] as const;
const DEST_PAGE_SIZE = 30;
const defaultFilters = { state: '', category: '' as DestinationCategory | '', month: 0, sort: 'featured' };
let remembered = { query: '', view: 'Destinations' as typeof views[number], filters: defaultFilters, visibleCount: DEST_PAGE_SIZE, scroll: 0 };

export function ExploreView() {
  const { setActiveDestination, setActiveTab, posts } = useApp();
  const { profile, openAuthModal } = useAuth();
  const { destinations, listings, updates } = useCommunity();
  const { state, togglePlace, notify, isVisible } = useSocial();
  const [query, setQuery] = useState(remembered.query);
  const [view, setView] = useState(remembered.view);
  const [adding, setAdding] = useState(false);
  const [filters, setFilters] = useState(remembered.filters);
  const [filterDraft, setFilterDraft] = useState<typeof filters>();
  const [visibleCount, setVisibleCount] = useState(remembered.visibleCount);
  const [recent, setRecent] = useState(() => getStoredData<string[]>('explore_recent', []));
  const [presets, setPresets] = useState(() => getStoredData<{ name: string; filters: typeof defaultFilters }[]>('explore_presets', []));
  const [hub, setHub] = useState<SearchLocation>();
  const [tools, setTools] = useState<'hub' | 'festivals' | 'compare'>();
  const [shortlist, setShortlist] = useState<string[]>([]);
  const [shortlisting, setShortlisting] = useState(false);
  useEffect(() => {
    const scroll = remembered.scroll;
    const restore = window.requestAnimationFrame(() => window.scrollTo(0, scroll));
    const saveScroll = () => { remembered.scroll = window.scrollY; };
    window.addEventListener('scroll', saveScroll, { passive: true });
    return () => { window.cancelAnimationFrame(restore); window.removeEventListener('scroll', saveScroll); };
  }, []);
  useEffect(() => { remembered = { ...remembered, query, view, filters, visibleCount }; }, [query, view, filters, visibleCount]);
  useEffect(() => {
    const term = query.trim().slice(0, 120);
    if (term.length < 2) return;
    const timer = setTimeout(() => setRecent(previous => {
      if (previous[0] === term) return previous;
      const next = [term, ...previous.filter(value => value.toLowerCase() !== term.toLowerCase())].slice(0, 8);
      setStoredData('explore_recent', next);
      return next;
    }), 900);
    return () => clearTimeout(timer);
  }, [query]);
  const terms = normalizeSearch(query).split(' ').filter(Boolean);
  const matches = (...values: Array<string | undefined>) => matchesSearch(terms, ...values);
  const states = useMemo(() => [...new Set(destinations.map(place => place.state).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [destinations]);
  const places = useMemo(() => {
    const ranked = rankDestinations(destinations.filter(place => (!filters.state || place.state === filters.state) &&
      (!filters.category || destinationCategory(place) === filters.category) && (!filters.month || place.bestMonths?.includes(filters.month))), query);
    const budget = (amount: number) => amount > 0 ? amount : Infinity;
    if (hub) return ranked.map(place => ({ place, distance: haversineDistanceKm(hub.latitude, hub.longitude, place.latitude, place.longitude) }))
      .filter(item => item.distance <= 75).sort((a, b) => a.distance - b.distance).map(item => item.place);
    if (filters.sort === 'name') ranked.sort((a, b) => a.name.localeCompare(b.name));
    if (filters.sort === 'budget') ranked.sort((a, b) => budget(a.estimatedDailyBudgetInr) - budget(b.estimatedDailyBudgetInr) || a.name.localeCompare(b.name));
    return ranked;
  }, [destinations, filters, query, hub]);
  const catalogue = new Map(destinations.map(place => [place.id, place]));
  const destinationName = (id: string) => catalogue.get(id)?.name;
  const shownListings = listings.filter(listing => (view === 'Tours' ? listing.category === 'Tour package' : listing.category !== 'Tour package') &&
    matches(listing.title, listing.category, listing.author.fullName, destinationName(listing.destinationId), listing.detail));
  const today = indiaDate();
  const shownUpdates = updates.filter(update => advisoryStatus(update, today) === 'active' && matches(update.title, update.detail, update.category, destinationName(update.destinationId)));
  const stories = view === 'Stories' ? posts.filter(post => isVisible(post) && matches(post.caption, post.spotName, post.state,
    post.author.fullName, post.author.username, post.sticker)) : [];
  const count = view === 'Destinations' ? places.length : view === 'Stories' ? stories.length : view === 'Updates' ? shownUpdates.length : shownListings.length;
  const appliedFilters = [filters.state, filters.category, filters.month ? months[filters.month - 1] : ''].filter(Boolean);
  const filtered = Boolean(terms.length || (view === 'Destinations' && (appliedFilters.length || hub)));
  function clearFilters() { setFilters(defaultFilters); setHub(undefined); setVisibleCount(DEST_PAGE_SIZE); }
  function savePresets(value: typeof presets) { setPresets(value); setStoredData('explore_presets', value); }
  return <section className="sn-explore">
    <header className="sn-page-heading sn-explore-heading"><div><h1>Find your kind of India<span>.</span></h1><p>Explore destinations, local updates, tours, and stays.</p></div>
      <div className="sn-secondary-actions"><button className="sn-button secondary" onClick={() => { if (view === 'Destinations' && (query || filters.state)) prefillMapQuery(query || filters.state); setActiveTab('map'); }}><MapIcon size={17} /> Map view</button>
        <button className="sn-button" onClick={() => profile ? setAdding(true) : openAuthModal()}><Plus size={16} /> Add destination</button></div>
    </header>
    <div className="sn-search"><Search size={20} /><input type="search" aria-label="Search Explore" placeholder={view === 'People' ? 'Search by name or @username' : view === 'Stories' ? 'Search by place, creator, or hashtag' : 'Search a name, place, or state'} value={query} onChange={event => { setQuery(event.target.value); setVisibleCount(DEST_PAGE_SIZE); }} />
      {query && <button aria-label="Clear search" onClick={() => { setQuery(''); setVisibleCount(DEST_PAGE_SIZE); }}><X size={18} /></button>}</div>
    {view === 'Destinations' && <details className="sn-secondary-stack">
      <summary>Explore tools</summary>
      <div className="sn-secondary-actions">
        <button className="sn-button secondary" onClick={() => setTools('hub')}>Near a station or airport</button>
        <button className="sn-button secondary" onClick={() => setTools('festivals')}>Festival calendar</button>
        <button className="sn-button secondary" aria-pressed={shortlisting} onClick={() => { setShortlisting(!shortlisting); setShortlist([]); }}>{shortlisting ? 'Finish shortlisting' : 'Compare places'}</button>
      </div>
      {recent.length > 0 && <div className="sn-secondary-actions" aria-label="Recent searches">
        {recent.map(item => <button className="sn-community-link" key={item} onClick={() => { setQuery(item); setVisibleCount(DEST_PAGE_SIZE); }}>{item}</button>)}
        <button className="sn-community-link" onClick={() => { setRecent([]); setStoredData('explore_recent', []); }}>Clear recent searches</button>
      </div>}
    </details>}
    <div className="sn-segment" role="group" aria-label="Explore categories">{views.map(item => <button key={item} aria-pressed={view === item} onClick={() => setView(item)}>{item}</button>)}</div>
    <div className="sn-section-heading sn-explore-section"><h2>{view}</h2><div className="sn-secondary-actions">
      {view !== 'People' && <span className="sn-meta" role="status">{count} {count === 1 ? 'result' : 'results'}</span>}
      {view === 'Destinations' && <button type="button" className="sn-button secondary" onClick={() => setFilterDraft(filters)}><SlidersHorizontal size={16} /> Filters{appliedFilters.length ? ` (${appliedFilters.length})` : ''}</button>}
    </div></div>
    {view === 'Destinations' && appliedFilters.length > 0 && <div className="sn-filter-summary"><span>{appliedFilters.join(' · ')}</span><button type="button" onClick={clearFilters}>Clear filters</button></div>}
    {view === 'Destinations' && hub && <div className="sn-filter-summary"><span>Within 75 km of {hub.name} · straight-line distance</span><button type="button" onClick={() => setHub(undefined)}>Clear hub</button></div>}
    {view === 'Destinations' && shortlisting && <button className="sn-button secondary" disabled={shortlist.length < 2} onClick={() => setTools('compare')}>Compare selected ({shortlist.length}/2)</button>}
    {view === 'Destinations' && <>
      <div className="sn-place-grid">{places.slice(0, visibleCount).map(place => <article className="sn-place-card" key={place.id}>
        <button className="sn-place-photo" onClick={() => setActiveDestination(place)}><TravelImage src={place.coverImage} alt={place.name} thumbnail /><span><MapPin size={13} />{place.state}</span></button>
        <button className={`sn-place-bookmark ${state.savedPlaces.includes(place.id) ? 'saved' : ''}`} aria-label={`${state.savedPlaces.includes(place.id) ? 'Unsave' : 'Save'} ${place.name}`} aria-pressed={state.savedPlaces.includes(place.id)} onClick={() => togglePlace(place.id)}><Bookmark size={18} fill={state.savedPlaces.includes(place.id) ? 'currentColor' : 'none'} /></button>
        <button className="sn-place-title" onClick={() => setActiveDestination(place)}><h3>{place.name}</h3><ArrowUpRight size={19} /></button><p>{place.tagline}</p>
        {shortlisting && <button className="sn-button secondary" aria-pressed={shortlist.includes(place.id)} disabled={!shortlist.includes(place.id) && shortlist.length === 2}
          onClick={() => setShortlist(previous => previous.includes(place.id) ? previous.filter(id => id !== place.id) : [...previous, place.id])}>{shortlist.includes(place.id) ? 'Selected for comparison' : 'Select for comparison'}</button>}
        {place.estimatedDailyBudgetInr > 0 && <footer><span>~ {formatINR(place.estimatedDailyBudgetInr)} <small>/ day</small></span></footer>}
      </article>)}</div>
      {places.length > visibleCount && <div className="sn-secondary-actions" style={{ marginTop: 16, justifyContent: 'center' }}>
        <button type="button" className="sn-button secondary" onClick={() => setVisibleCount(current => current + DEST_PAGE_SIZE)}>
          Show more destinations ({places.length - visibleCount} remaining)
        </button>
      </div>}
    </>}
    {view === 'Updates' && <div className="sn-community-grid">{shownUpdates.map(update => <UpdateCard key={update.id} update={update} showDestination />)}</div>}
    {view === 'Stories' && stories.length > 0 && <StoryResults posts={stories} />}
    {view === 'People' && <PeopleResults query={query} />}
    {(view === 'Tours' || view === 'Businesses') && <div className="sn-community-grid">{shownListings.map(listing => <ListingCard key={listing.id} listing={listing} showDestination />)}</div>}
    {view !== 'People' && count === 0 && <EmptyState title={filtered ? 'No matches' : `No ${view.toLowerCase()} yet`} description={filtered ? 'Change or clear your filters to see more results.' : 'Published information will appear here.'}
      action={filtered ? <button className="sn-button secondary" onClick={() => { setQuery(''); if (view === 'Destinations') clearFilters(); }}>Clear filters</button> : undefined} />}
    {filterDraft && <Modal title="Destination filters" onClose={() => setFilterDraft(undefined)}><form className="sn-secondary-form" onSubmit={event => {
      event.preventDefault(); setFilters(filterDraft); setVisibleCount(DEST_PAGE_SIZE); setFilterDraft(undefined);
    }}>
      <label className="sn-secondary-label">State or territory<select className="sn-field" value={filterDraft.state} onChange={event => setFilterDraft({ ...filterDraft, state: event.target.value })}>
        <option value="">All states and territories</option>{states.map(state => <option key={state}>{state}</option>)}
      </select></label>
      <label className="sn-secondary-label">Category<select className="sn-field" value={filterDraft.category} onChange={event => setFilterDraft({ ...filterDraft, category: event.target.value as DestinationCategory | '' })}>
        <option value="">Any category</option>{destinationCategories.map(category => <option key={category}>{category}</option>)}
      </select></label>
      <label className="sn-secondary-label">Recommended month<select className="sn-field" value={filterDraft.month} onChange={event => setFilterDraft({ ...filterDraft, month: Number(event.target.value) })}>
        <option value={0}>Any month</option>{months.map((month, index) => <option key={month} value={index + 1}>{month}</option>)}
      </select><small>Shows guides with a sourced recommendation for that month.</small></label>
      <label className="sn-secondary-label">Sort by<select className="sn-field" value={filterDraft.sort} onChange={event => setFilterDraft({ ...filterDraft, sort: event.target.value })}>
        <option value="featured">{query ? 'Best match' : 'Featured'}</option><option value="name">Name (A–Z)</option><option value="budget">Lowest daily budget</option>
      </select></label>
      <details>
        <summary>Saved filter presets</summary>
        {presets.map(item => <div className="sn-secondary-actions" key={item.name}><button type="button" className="sn-community-link" onClick={() => setFilterDraft(item.filters)}>{item.name}</button>
          <button type="button" className="sn-community-link" aria-label={`Remove ${item.name}`} onClick={() => savePresets(presets.filter(preset => preset.name !== item.name))}>Remove</button></div>)}
        <label>Preset name<input className="sn-field" name="preset" maxLength={40} /></label>
        <button type="button" className="sn-button secondary" onClick={event => {
          const name = String(new FormData(event.currentTarget.form!).get('preset') ?? '').trim().slice(0, 40);
          if (name) savePresets([{ name, filters: filterDraft }, ...presets.filter(item => item.name.toLowerCase() !== name.toLowerCase())].slice(0, 12));
        }}>Save filter preset</button>
      </details>
      <div className="sn-secondary-actions"><button type="button" className="sn-button secondary" onClick={() => setFilterDraft(defaultFilters)}>Reset</button><button className="sn-button">Show places</button></div>
    </form></Modal>}
    {tools === 'hub' && <HubPicker close={() => setTools(undefined)} choose={value => { setHub(value); setQuery(''); setVisibleCount(DEST_PAGE_SIZE); }} />}
    {tools === 'festivals' && <FestivalCalendar close={() => setTools(undefined)} />}
    {tools === 'compare' && <ComparePlaces comparisons={shortlist.flatMap(id => catalogue.get(id) ?? [])} open={setActiveDestination} close={() => setTools(undefined)} />}
    {adding && <DestinationEditor onClose={() => setAdding(false)} onSave={place => {
      setAdding(false); setQuery(''); clearFilters(); setView('Destinations'); setActiveDestination(place); notify('Destination added.');
    }} />}
  </section>;
}
