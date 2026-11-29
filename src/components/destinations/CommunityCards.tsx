import { useState } from 'react';
import { ArrowUpRight, Bell, BellRing, CalendarDays, MapPin } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { useAuth } from '../../context/AuthContext';
import { useCommunity } from '../../context/CommunityContext';
import { useSocial } from '../../context/SocialContext';
import { formatINR, timeAgo } from '../../lib/utils';
import type { DestinationListing, DestinationUpdate } from '../../types';
import { advisoryStatus, formatIndiaDate } from '../../lib/destinationDiscovery';
import { ReportContent } from '../social/ReportContent';
import { ListingExtras } from './ListingExtras';

export function FollowAccount({ id, label }: { id: string; label?: string }) {
  const { profile } = useAuth();
  const { state, toggleFollow } = useSocial();
  if (!id || id === profile?.id || state.blockedAuthors.includes(id)) return null;
  const following = state.following.includes(id);
  return <button className="sn-button secondary" aria-pressed={following} onClick={() => toggleFollow(id)}>
    <Bell size={15} /> {following ? 'Following' : label ?? 'Follow'}
  </button>;
}

export function FollowPlace({ id }: { id: string }) {
  const { state, toggleFollowPlace } = useSocial();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const following = state.followedPlaces.includes(id);

  async function toggle() {
    setWorking(true);
    setError('');
    try { await toggleFollowPlace(id); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not update your followed places.'); }
    finally { setWorking(false); }
  }

  return <div className="sn-place-follow">
    <button className="sn-button secondary" type="button" aria-pressed={following} disabled={working} onClick={toggle}>
      {following ? <BellRing size={16} /> : <Bell size={16} />} {following ? 'Following place' : 'Follow place'}
    </button>
    {error && <p className="sn-form-feedback" role="alert">{error}</p>}
  </div>;
}

export function UpdateCard({ update, showDestination = false, onEdit }: { update: DestinationUpdate; showDestination?: boolean; onEdit?: () => void }) {
  const { destinations } = useCommunity();
  const { setActiveDestination } = useApp();
  const place = destinations.find(item => item.id === update.destinationId);
  const status = advisoryStatus(update);
  return <article className="sn-panel sn-panel-padding sn-community-card">
    <div className="sn-row-heading"><span className="sn-meta">{update.category}{status !== 'active' && ` · ${status === 'expired' ? 'Expired' : 'Upcoming'}`}</span><time dateTime={update.createdAt}>{timeAgo(update.createdAt)}</time></div>
    <h3>{update.title}</h3><p className="sn-community-detail">{update.detail}</p>
    {(update.startsOn || update.endsOn) && <p className="sn-secondary-body">{update.startsOn && `From ${formatIndiaDate(update.startsOn)}`}{update.startsOn && update.endsOn ? ' · ' : ''}{update.endsOn && `Through ${formatIndiaDate(update.endsOn)}`}</p>}
    {update.sourceUrl && <a className="sn-community-link" href={update.sourceUrl} target="_blank" rel="noopener noreferrer">Source <ArrowUpRight size={14} /></a>}
    {update.editedAt && <small className="sn-meta">Edited {timeAgo(update.editedAt)}</small>}
    <div className="sn-row-heading sn-community-byline"><span>{update.author.fullName} · Destination manager</span><FollowAccount id={update.author.id} /></div>
    {showDestination && place && <button className="sn-community-link" onClick={() => setActiveDestination(place)}><MapPin size={14} /> {place.name}<ArrowUpRight size={14} /></button>}
    {onEdit && <button className="sn-community-link" type="button" onClick={onEdit}>Edit update</button>}
  </article>;
}

export function ListingCard({ listing, showDestination = false, preview = false }: { listing: DestinationListing; showDestination?: boolean; preview?: boolean }) {
  const { destinations } = useCommunity();
  const { setActiveDestination } = useApp();
  const { profile } = useAuth();
  const place = destinations.find(item => item.id === listing.destinationId);
  const tour = listing.category === 'Tour package';
  const tourDetails = listing.tourDetails;
  return <article className="sn-panel sn-panel-padding sn-community-card">
    <div className="sn-row-heading"><span className="sn-meta">{listing.category}</span>{listing.priceInr !== undefined &&
      <strong>From {formatINR(listing.priceInr)}{tourDetails?.priceBasis && <small> {tourDetails.priceBasis.toLowerCase()}</small>}</strong>}</div>
    <h3>{listing.title}</h3><p className="sn-community-byline">{listing.author.fullName}</p>
    {listing.duration && <span className="sn-meta"><CalendarDays size={15} /> {listing.duration}</span>}
    {tourDetails?.departureDate && <span className="sn-meta">Departs {formatIndiaDate(tourDetails.departureDate)}</span>}
    {tour ? <details className="sn-secondary-stack"><summary>Tour details</summary><div className="sn-secondary-stack">
      <p className="sn-community-detail">{listing.detail}</p>
      {tourDetails?.meetingPoint && <p className="sn-secondary-body">Meeting point · {tourDetails.meetingPoint}</p>}
      {tourDetails?.included && <p className="sn-secondary-body">Included · {tourDetails.included}</p>}
      {tourDetails?.accessibility && <p className="sn-secondary-body">Accessibility · {tourDetails.accessibility}</p>}
    </div></details> : <p className="sn-community-detail">{listing.detail}</p>}
    <ListingExtras listing={listing} preview={preview} />
    <div className="sn-secondary-actions">
      {listing.contactUrl && <a className="sn-button secondary" href={listing.contactUrl} target="_blank" rel="noopener noreferrer">{listing.category === 'Tour package' ? 'Tour website' : 'Business website'}<ArrowUpRight size={15} /></a>}
      {showDestination && place && <button className="sn-community-link" onClick={() => setActiveDestination(place)}><MapPin size={14} /> {place.name}</button>}
      {!preview && listing.author.id !== profile?.id && <ReportContent kind="listings" id={listing.id} />}
    </div>
  </article>;
}
