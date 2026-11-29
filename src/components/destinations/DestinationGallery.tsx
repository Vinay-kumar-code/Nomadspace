import { useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Images } from 'lucide-react';
import type { DestinationHub, PhotoCredit } from '../../types';
import { Modal, TravelImage } from '../social/Primitives';

function PhotoCreditText({ credit }: { credit: PhotoCredit }) {
  return <p className="sn-secondary-body sn-photo-credit">
    <a href={credit.source} target="_blank" rel="noopener noreferrer">Photo by {credit.author}</a> ·{' '}
    <a href={credit.licenseUrl} target="_blank" rel="noopener noreferrer">{credit.license}</a> · resized and converted to WebP
  </p>;
}

export function DestinationGallery({ place }: { place: DestinationHub }) {
  const [selected, setSelected] = useState<number>();
  const origin = useRef<{ x: number; y: number } | undefined>(undefined);
  const sources = [...new Set([place.coverImage, ...place.galleryImages].filter(Boolean))];
  if (!sources.length) return null;
  const photos = sources.map((src, index) => {
    const metadata = place.galleryPhotos?.find(item => item.src === src);
    return { src, alt: metadata?.alt ?? (src === place.coverImage ? place.name : `${place.name}, view ${index + 1}`),
      credit: metadata?.credit ?? (src === place.coverImage ? place.photoCredit : undefined) };
  });
  const active = selected === undefined ? undefined : photos[selected];
  function move(offset: number) {
    setSelected(current => current === undefined ? undefined : Math.max(0, Math.min(photos.length - 1, current + offset)));
  }

  return <section className="sn-secondary-stack" aria-label="Destination photos">
    <div className="sn-row-heading"><h3>Photos</h3><button type="button" className="sn-community-link" onClick={() => setSelected(0)}><Images size={16} /> View {photos.length === 1 ? 'photo' : `all ${photos.length} photos`}</button></div>
    {photos.length > 1 && <div className="sn-gallery-thumbnails">{photos.slice(1, 5).map((photo, index) => <button type="button" key={photo.src} onClick={() => setSelected(index + 1)} aria-label={`Open photo: ${photo.alt}`}>
      <TravelImage src={photo.src} alt={photo.alt} />
    </button>)}</div>}
    {active && selected !== undefined && <Modal title={place.name + ' photos'} onClose={() => setSelected(undefined)} className="sn-gallery-viewer">
      <div className="sn-gallery-viewer-content" onKeyDown={event => {
        if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
        event.preventDefault();
        move(event.key === 'ArrowLeft' ? -1 : 1);
      }}>
        <div className="sn-gallery-image-stage" tabIndex={0} aria-label="Photo, use left and right arrow keys to browse" onTouchStart={event => {
          const start = event.touches.length === 1 ? event.touches[0] : undefined;
          origin.current = start ? { x: start.clientX, y: start.clientY } : undefined;
        }} onTouchEnd={event => {
          const start = origin.current;
          const end = event.changedTouches[0];
          origin.current = undefined;
          if (!start || !end) return;
          const dx = start.x - end.clientX;
          if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(start.y - end.clientY)) move(dx > 0 ? 1 : -1);
        }}>
          <TravelImage key={active.src} src={active.src} alt={active.alt} />
        </div>
        <p className="sn-secondary-body" aria-live="polite">{active.alt}</p>
        {active.credit && <PhotoCreditText credit={active.credit} />}
        {photos.length > 1 && <div className="sn-row-heading">
          <button className="sn-icon" type="button" disabled={selected === 0} aria-label="Previous photo" onClick={() => move(-1)}><ArrowLeft size={20} /></button>
          <span role="status">{selected + 1} / {photos.length}</span>
          <button className="sn-icon" type="button" disabled={selected === photos.length - 1} aria-label="Next photo" onClick={() => move(1)}><ArrowRight size={20} /></button>
        </div>}
      </div>
    </Modal>}
  </section>;
}
