import { useState } from 'react';
import { BellPlus, Bookmark, CalendarDays, Check, Clock, HeartHandshake, IndianRupee, MapPin, Pencil, Plus, Share2, Stamp } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { useAuth } from '../../context/AuthContext';
import { useCommunity } from '../../context/CommunityContext';
import { useSocial } from '../../context/SocialContext';
import { DestinationEditor } from '../destinations/DestinationEditor';
import { FollowAccount, FollowPlace, ListingCard, UpdateCard } from '../destinations/CommunityCards';
import { UpdateEditor } from '../destinations/UpdateEditor';
import { DestinationGallery } from '../destinations/DestinationGallery';
import { GuideHistory } from '../destinations/GuideHistory';
import { DestinationCorrectionQueue, SuggestDestinationCorrection } from '../destinations/DestinationCorrections';
import { AddToJourney } from '../trips/AddToJourney';
import { formatINR } from '../../lib/utils';
import { Modal, TravelImage, EmptyState } from './Primitives';
import { PostCard } from './PostCard';
import { VisitEditor } from './VisitEditor';
import { DestinationReviews } from './DestinationReviews';
import type { DestinationHub, DestinationUpdate } from '../../types';
import { hasServerStorage, placeShareUrl } from '../../lib/serverStorage';
import { isNative } from '../../lib/device';
import { shareLink } from '../../lib/share';
import { advisoryStatus, formatIndiaDate, indiaDate, months } from '../../lib/destinationDiscovery';

const tabs = ['Overview', 'Updates', 'Stories', 'Tours', 'Businesses', 'Reviews'] as const;

export function PlaceSheet({ destination, onClose }: { destination: DestinationHub; onClose: () => void }) {
  const { posts, openSpotOnMap, journeys } = useApp();
  const { profile, openAuthModal } = useAuth();
  const { destinations, canManage, canEditGuide, findManager, updates, listings } = useCommunity();
  const { state, togglePlace, notify, passport, openComposer, isVisible } = useSocial();
  const [tab, setTab] = useState<typeof tabs[number]>('Overview');
  const [editor, setEditor] = useState<'place' | 'update' | 'visit' | 'journey' | 'correction' | 'correction-queue' | 'guide-history'>();
  const [editingUpdate, setEditingUpdate] = useState<DestinationUpdate>();
  const [showHistory, setShowHistory] = useState(false);
  const [shareStatus, setShareStatus] = useState('');
  const place = destinations.find(item => item.id === destination.id) ?? destination;
  const stories = posts.filter(post => post.destinationId === place.id && isVisible(post));
  const placeUpdates = updates.filter(update => update.destinationId === place.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const today = indiaDate();
  const activeUpdates = placeUpdates.filter(item => advisoryStatus(item, today) === 'active');
  const pastAndUpcoming = placeUpdates.length > activeUpdates.length;
  const manager = canManage(place.id);
  const placeListings = listings.filter(item => item.destinationId === place.id && (tab === 'Tours' ? item.category === 'Tour package' : item.category !== 'Tour package'));
  const managerId = findManager(place.id) ?? placeUpdates[0]?.author.id;
  const saved = state.savedPlaces.includes(place.id);
  const visited = passport.some(visit => visit.destinationId === place.id);
  const facts = place.facts;
  const suggestedMonths = place.bestMonths?.filter(month => months[month - 1]).map(month => months[month - 1].slice(0, 3)).join(', ');

  return <Modal title={place.name} onClose={onClose} className="sn-place-modal">
    <div className={`sn-place-hero ${place.coverImage ? '' : 'sn-place-no-photo'}`}>
      {place.coverImage && <TravelImage src={place.coverImage} alt={place.name} />}
      <div><span>{place.state}{place.region !== place.state && ` · ${place.region}`}</span><h1>{place.name}</h1><p>{place.tagline}</p></div>
    </div>
    <div className="sn-place-content">
      <div className="sn-place-controls">
        <button className="sn-button" onClick={() => { openSpotOnMap(place.latitude, place.longitude, place.name, place.id); onClose(); }}><MapPin size={16} />Find on map</button>
        <button className="sn-button secondary" onClick={async () => {
          setShareStatus('');
          try {
            const url = isNative && !hasServerStorage ? `https://www.google.com/maps/search/?api=1&query=${place.latitude},${place.longitude}` : placeShareUrl(place.id);
            if (await shareLink(place.name, url) === 'copied') setShareStatus('Place link copied.');
          } catch (failure) { if (!(failure instanceof DOMException && failure.name === 'AbortError')) setShareStatus('Could not share this place.'); }
        }}><Share2 size={16} /> Share place</button>
        <FollowPlace id={place.id} />
        <button className="sn-button secondary" aria-pressed={saved} onClick={() => togglePlace(place.id)}><Bookmark size={16} fill={saved ? 'currentColor' : 'none'} />{saved ? 'Saved' : 'Save place'}</button>
        {(!profile || profile.activeRole === 'traveler') && <button className={`sn-button secondary sn-visit-action${visited ? ' is-visited' : ''}`} onClick={() => profile ? setEditor('visit') : openAuthModal()}>
          {visited ? <Check size={16} /> : <Stamp size={16} />}{visited ? 'Visited · Edit stamp' : 'Mark visited'}
        </button>}
        <button className="sn-button secondary" onClick={() => { if (journeys.requireAccount()) { journeys.clearError(); setEditor('journey'); } }}><Plus size={16} /> Add to journey</button>
        {managerId && <FollowAccount id={managerId} label="Follow manager" />}
      </div>
      {shareStatus && <p className="sn-secondary-body" role="status">{shareStatus}</p>}
      {manager && <div className="sn-secondary-actions sn-place-manage">
        <button className="sn-button secondary" onClick={() => setEditor('place')}><Pencil size={15} /> Edit page</button>
        <button className="sn-button secondary" onClick={() => { setEditingUpdate(undefined); setEditor('update'); }}><BellPlus size={15} /> Post update</button>
        {hasServerStorage && <button className="sn-community-link" onClick={() => setEditor('correction-queue')}>Review corrections</button>}
      </div>}
      {!manager && canEditGuide(place.id) && <button className="sn-button secondary" onClick={() => setEditor('place')}><Pencil size={15} /> Edit guide details</button>}
      <div className="sn-feed-tabs sn-place-tabs" role="group" aria-label="Destination sections">{tabs.map(name => <button key={name} aria-pressed={tab === name} className={tab === name ? 'active' : ''} onClick={() => setTab(name)}>{name}</button>)}</div>
      {tab === 'Overview' && <>
        <p className="sn-place-overview">{place.overview}</p>
        {place.sourceUrl && <a className="sn-community-link" href={place.sourceUrl} target="_blank" rel="noopener noreferrer">Destination reference</a>}
        {place.photoCredit && <p className="sn-secondary-body sn-photo-credit">
          <a href={place.photoCredit.source} target="_blank" rel="noopener noreferrer">Photo by {place.photoCredit.author}</a> · <a href={place.photoCredit.licenseUrl} target="_blank" rel="noopener noreferrer">{place.photoCredit.license}</a> · resized and converted to WebP
        </p>}
        {(place.estimatedDailyBudgetInr > 0 || place.bestTimeToVisit || place.openingHours) && <div className="sn-place-facts">
          {place.estimatedDailyBudgetInr > 0 && <div><IndianRupee size={20} /><span>Daily budget<strong>~ {formatINR(place.estimatedDailyBudgetInr)}</strong></span></div>}
          {place.bestTimeToVisit && <div><CalendarDays size={20} /><span>When to go<strong>{place.bestTimeToVisit}</strong></span></div>}
          {place.openingHours && <div><Clock size={20} /><span>Opening hours<strong>{place.openingHours}</strong></span></div>}
        </div>}
        {facts && <section className="sn-guide-facts sn-secondary-stack" aria-label="Practical visitor facts">
          <h3>Know before you go</h3>
          <dl>{([['Opening hours', facts.hours], ['Entry fees', facts.fees], ['Permits', facts.permits], ['Accessibility', facts.accessibility],
            ['Step-free entrance', facts.stepFreeEntrance], ['Paths and surfaces', facts.pathSurface], ['Accessible toilets', facts.accessibleToilets],
            ['Typical visit', facts.visitMinutes ? `About ${facts.visitMinutes} min` : ''], ['Getting there', facts.arrival], ['Recommended months', suggestedMonths]] as const)
            .filter(([, detail]) => detail).map(([label, detail]) => <div key={label}><dt>{label}</dt><dd>{detail}</dd></div>)}</dl>
          <p className="sn-secondary-body"><a className="sn-community-link" href={facts.sourceUrl} target="_blank" rel="noopener noreferrer">Source</a> · Checked <time dateTime={facts.checkedOn}>{formatIndiaDate(facts.checkedOn)}</time></p>
          {(Date.parse(today) - Date.parse(facts.checkedOn)) / 86_400_000 >= 180 && <p className="sn-meta">Due for reconfirmation. Check the linked source before travel.</p>}
        </section>}
        {!!place.walkingStops?.length && <details className="sn-guide-editor-details"><summary>Walking route</summary>
          <ol>{place.walkingStops.map((stop, index) => <li key={index}>{stop.name}
            {stop.latitude != null && stop.longitude != null && <a className="sn-community-link" href={`https://www.google.com/maps/search/?api=1&query=${stop.latitude},${stop.longitude}`} target="_blank" rel="noreferrer"> Open stop on map</a>}
          </li>)}</ol>
        </details>}
        {activeUpdates[0] && <div className="sn-secondary-stack"><div className="sn-row-heading"><h3>Latest update</h3><button className="sn-community-link" onClick={() => setTab('Updates')}>See all</button></div><UpdateCard update={activeUpdates[0]} /></div>}
        {place.culturalEtiquette && <section className="sn-culture-note"><HeartHandshake size={22} /><div><h3>Local customs</h3><p>{place.culturalEtiquette}</p></div></section>}
        <DestinationGallery place={place} />
        {hasServerStorage && <details className="sn-guide-editor-details"><summary>More options</summary>
          <button className="sn-community-link" onClick={() => profile ? setEditor('correction') : openAuthModal()}>Suggest a correction</button>
          <button className="sn-community-link" onClick={() => setEditor('guide-history')}>Guide history{manager ? ' and editors' : ''}</button>
        </details>}
      </>}
      {tab === 'Updates' && <>
        {!state.followedPlaces.includes(place.id) && <p className="sn-secondary-body sn-place-update-note">Follow this place to see its updates under Following on Home.</p>}
        {pastAndUpcoming && <button className="sn-button secondary" aria-pressed={showHistory} onClick={() => setShowHistory(value => !value)}>{showHistory ? 'Show only active updates' : 'Show upcoming and past updates'}</button>}
        {(showHistory ? placeUpdates : activeUpdates).length ? <div className="sn-secondary-stack">{(showHistory ? placeUpdates : activeUpdates).map(item =>
          <UpdateCard update={item} key={item.id} onEdit={manager ? () => { setEditingUpdate(item); setEditor('update'); } : undefined} />)}</div>
          : <EmptyState title="No active updates" description="Current weather, opening hours, and local news from the destination manager will appear here." />}
      </>}
      {tab === 'Stories' && <>
        <div className="sn-secondary-actions sn-place-manage"><button className="sn-button secondary" onClick={() => openComposer('carousel_note', place.id)}><Plus size={16} /> Share a story here</button></div>
        {stories.length ? stories.map(post => <PostCard key={post.id} post={post} compact onNavigate={target => { if (target === 'map') onClose(); }} />)
          : <EmptyState title="No stories from here yet" description="Share what you saw or a tip for the next traveler." />}
      </>}
      {(tab === 'Tours' || tab === 'Businesses') && (placeListings.length ? <div className="sn-community-grid">{placeListings.map(listing => <ListingCard listing={listing} key={listing.id} />)}</div> : <EmptyState title={tab === 'Tours' ? 'No tours listed yet' : 'No businesses listed yet'} description={tab === 'Tours' ? 'Tour packages published by local guides will appear here.' : 'Stays, agencies, and services listed for this destination will appear here.'} />)}
      {tab === 'Reviews' && <DestinationReviews place={place} />}
    </div>
    {editor === 'place' && <DestinationEditor place={place} onClose={() => setEditor(undefined)} onSave={() => { setEditor(undefined); notify('Destination updated.'); }} />}
    {editor === 'guide-history' && <GuideHistory id={place.id} close={() => setEditor(undefined)} />}
    {editor === 'update' && <UpdateEditor destination={place} update={editingUpdate} onClose={() => setEditor(undefined)} onSave={() => { setEditor(undefined); setTab('Updates'); notify(editingUpdate ? 'Update revised.' : 'Update published.'); }} />}
    {editor === 'correction' && <SuggestDestinationCorrection place={place} onClose={() => setEditor(undefined)} onSaved={() => { setEditor(undefined); notify('Correction sent for review.'); }} />}
    {editor === 'correction-queue' && <DestinationCorrectionQueue place={place} onClose={() => setEditor(undefined)} onEdit={() => setEditor('place')} />}
    {editor === 'visit' && <VisitEditor destination={place} onClose={() => setEditor(undefined)} />}
    {editor === 'journey' && <AddToJourney stop={{ destinationId: place.id, spotName: place.name, state: place.state, latitude: place.latitude, longitude: place.longitude,
      costInInr: place.estimatedDailyBudgetInr, thumbnailUrl: place.coverImage }} onClose={() => setEditor(undefined)} />}
  </Modal>;
}
