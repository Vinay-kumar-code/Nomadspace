import { useState } from 'react';
import { ArrowUpRight, BookOpen, Check, Compass, MapPin, Stamp } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { useAuth } from '../../context/AuthContext';
import { useCommunity } from '../../context/CommunityContext';
import { useSocial } from '../../context/SocialContext';
import type { DestinationHub } from '../../types';
import { EmptyState, TravelImage } from '../social/Primitives';
import { VisitEditor } from '../social/VisitEditor';

const trails = [
  {
    slug: 'agra-heritage',
    title: 'Agra’s Mughal landmarks',
    area: 'Uttar Pradesh',
    description: 'Explore the Taj Mahal and Agra Fort, then take a separate day for Fatehpur Sikri.',
    stops: [{ id: 'dest-taj-mahal', day: 1 }, { id: 'dest-agra-fort', day: 1 }, { id: 'dest-fatehpur-sikri', day: 2 }],
  },
  {
    slug: 'chalukya-heritage',
    title: 'Badami, Pattadakal, and Aihole',
    area: 'Karnataka',
    description: 'Start with Badami’s rock-cut temples and continue to the stone temple complexes at Pattadakal and Aihole.',
    stops: [{ id: 'dest-badami-cave-temples', day: 1 }, { id: 'dest-pattadakal', day: 2 }, { id: 'dest-aihole', day: 2 }],
  },
  {
    slug: 'tamil-temple-trail',
    title: 'Tamil Nadu’s temple trail',
    area: 'Tamil Nadu',
    description: 'Start on the coast at Mahabalipuram before heading inland to the Chola temples at Darasuram and Thanjavur.',
    stops: [{ id: 'dest-mahabalipuram', day: 1 }, { id: 'dest-airavatesvara-temple-darasuram', day: 2 }, { id: 'dest-brihadisvara-temple', day: 3 }],
  },
] as const;

export function CampaignHub() {
  const { journeys, setActiveDestination, setActiveTab } = useApp();
  const { profile, openAuthModal } = useAuth();
  const { destinations } = useCommunity();
  const { passport, notify } = useSocial();
  const [slug, setSlug] = useState<string>(trails[0].slug);
  const [stamping, setStamping] = useState<DestinationHub>();
  const active = trails.find(trail => trail.slug === slug) ?? trails[0];
  const catalogue = new Map(destinations.map(place => [place.id, place]));
  const stops = active.stops.flatMap(({ id, day }) => {
    const place = catalogue.get(id);
    return place ? [{ place, day }] : [];
  });
  const stamps = new Set(passport.map(visit => visit.destinationId));
  const visited = stops.filter(({ place }) => stamps.has(place.id)).length;
  const fullTrail = stops.length === active.stops.length;
  const traveler = profile?.activeRole === 'traveler';

  async function copyTrail() {
    if (!journeys.requireAccount() || !fullTrail) return;
    const created = await journeys.createTripFromStops(active.title, stops.map(({ place, day }) => ({
      day,
      stop: {
        destinationId: place.id, spotName: place.name, state: place.state,
        latitude: place.latitude, longitude: place.longitude, thumbnailUrl: place.coverImage,
        costInInr: place.estimatedDailyBudgetInr || undefined,
      },
    })));
    if (created) { notify('Trail copied into My journeys.'); setActiveTab('trips'); }
  }

  return <section className="sn-secondary-page" aria-labelledby="trails-title">
    <header className="sn-page-heading"><div><h1 id="trails-title">Celebrate India<span>.</span></h1><p>Follow a trail at your own pace and keep track in your Passport.</p></div></header>
    <div className="sn-segment sn-campaign-switcher" role="group" aria-label="Choose a trail">
      {trails.map(trail => <button key={trail.slug} aria-pressed={slug === trail.slug} onClick={() => setSlug(trail.slug)}>{trail.area}</button>)}
    </div>
    <div className="sn-secondary-grid">
      <section className="sn-panel sn-campaign-main">
        <div className="sn-campaign-hero">
          <TravelImage src={stops[0]?.place.coverImage} alt="" />
          <div><span>{active.area}</span><h2>{active.title}</h2></div>
        </div>
        <div className="sn-panel-padding sn-secondary-stack">
          <p className="sn-secondary-body">{active.description}</p>
          {traveler && <div className="sn-campaign-progress">
            <div className="sn-row-heading"><strong>Your Passport progress</strong><span className="sn-meta">{visited} of {active.stops.length} visited</span></div>
            <progress aria-label="Trail progress" value={visited} max={active.stops.length} />
          </div>}
          {journeys.error && <p className="sn-form-feedback" role="alert">{journeys.error}</p>}
          <div className="sn-secondary-actions">
            <button className="sn-button" disabled={!fullTrail || journeys.saving || journeys.readOnly} onClick={() => void copyTrail()}>
              <BookOpen size={16} /> Copy to My journeys
            </button>
            {!profile && <button className="sn-button secondary" onClick={() => openAuthModal()}><Compass size={15} /> Sign in to track visits</button>}
          </div>
        </div>
      </section>
      <section className="sn-secondary-stack" aria-label="Trail stops">
        <h2>Suggested stops</h2>
        {stops.length ? <ol className="sn-panel">{stops.map(({ place, day }) => <li className="sn-list-row sn-checkpoint" key={place.id}>
          <span className="sn-soft-icon">{stamps.has(place.id) ? <Check size={19} aria-label="Visited" /> : <MapPin size={19} aria-hidden="true" />}</span>
          <div className="sn-list-text">
            <button className="sn-stamp-place" onClick={() => setActiveDestination(place)}>{place.name}<ArrowUpRight size={14} /></button>
            <p className="sn-meta">Day {day}</p>
          </div>
          {traveler && !stamps.has(place.id) && <button className="sn-button secondary" onClick={() => setStamping(place)} aria-label={`Mark ${place.name} visited`}>
            <Stamp size={15} /> Mark visited
          </button>}
        </li>)}</ol> : <EmptyState title="Trail stops unavailable" description="Try another trail or check your connection." />}
      </section>
    </div>
    {stamping && <VisitEditor destination={stamping} onClose={() => setStamping(undefined)} />}
  </section>;
}
