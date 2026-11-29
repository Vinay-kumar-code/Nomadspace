import { ArrowUpRight } from 'lucide-react';
import { coastlinePath, mapBounds } from '../../data/indiaCoast';
import { hasStopPin } from '../../context/useJourneys';
import { haversineDistanceKm } from '../../lib/utils';
import type { TripStop } from '../../types';
import { Modal } from '../social/Primitives';

export function JourneyDayMap({ day, stops, onClose }: { day: number; stops: TripStop[]; onClose: () => void }) {
  const pins = stops.flatMap((stop, index) => hasStopPin(stop) ? [{
    id: stop.id, name: stop.spotName, number: index + 1, lat: stop.latitude, lng: stop.longitude,
    x: (stop.longitude - mapBounds.west) * 20,
    y: (mapBounds.north - stop.latitude) * 20,
  }] : []);
  const xs = pins.map(pin => pin.x);
  const ys = pins.map(pin => pin.y);
  const xSpan = Math.max(0.12, Math.max(...xs) - Math.min(...xs));
  const ySpan = Math.max(0.12, Math.max(...ys) - Math.min(...ys));
  const width = Math.max(xSpan * 1.24, ySpan * 1.7);
  const height = Math.max(ySpan * 1.24, width * 0.56);
  const centerX = (Math.max(...xs) + Math.min(...xs)) / 2;
  const centerY = (Math.max(...ys) + Math.min(...ys)) / 2;
  const radius = height / 30;
  const segments = pins.flatMap((from, index) => {
    const to = pins[index + 1];
    return to && to.number === from.number + 1 ? [{ from, to }] : [];
  });
  return <Modal title={`Day ${day} on the map`} onClose={onClose}>
    <div className="sn-secondary-form">
      {pins.length ? <>
        <svg className="sn-journey-day-map" viewBox={`${centerX - width / 2} ${centerY - height / 2} ${width} ${height}`}
          role="img" aria-label={`Schematic map showing ${pins.length} numbered itinerary stops`}>
          <path d={coastlinePath} fill="#e9eee0" />
          {segments.map(({ from, to }) => <line key={from.id} x1={from.x} y1={from.y} x2={to.x} y2={to.y}
            stroke="#4d6556" strokeWidth={radius / 3} />)}
          {pins.map(pin => <g key={pin.id}><title>{pin.number}. {pin.name}</title>
            <circle cx={pin.x} cy={pin.y} r={radius} fill="#a74428" stroke="white" strokeWidth={radius / 6} />
            <text x={pin.x} y={pin.y} fill="white" textAnchor="middle" dominantBaseline="central" fontSize={radius * 1.05}>{pin.number}</text>
          </g>)}
        </svg>
        <p className="sn-secondary-body">Schematic map. Distances are straight line estimates.</p>
        <ol className="sn-panel">
          {pins.map(pin => <li className="sn-list-row" key={pin.id}><span className="sn-soft-icon">{pin.number}</span><strong>{pin.name}</strong></li>)}
        </ol>
        {segments.length > 0 && <ul className="sn-secondary-stack">
          {segments.map(({ from, to }) => <li key={from.id} className="sn-row-heading">
            <span>{from.number} → {to.number} · {haversineDistanceKm(from.lat, from.lng, to.lat, to.lng)} km</span>
            <a className="sn-button secondary" href={`https://www.google.com/maps/dir/?api=1&origin=${from.lat},${from.lng}&destination=${to.lat},${to.lng}`} target="_blank" rel="noreferrer">Directions <ArrowUpRight size={14} /></a>
          </li>)}
        </ul>}
        {pins.length < stops.length && <p className="sn-secondary-body">Stops without a location are still listed in your itinerary.</p>}
      </> : <p className="sn-secondary-body">Add a location to at least one stop to view this day on the map.</p>}
    </div>
  </Modal>;
}
