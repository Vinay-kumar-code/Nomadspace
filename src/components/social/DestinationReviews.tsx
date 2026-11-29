import { useEffect, useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { useAuth } from '../../context/AuthContext';
import { removeMedia, storeMedia } from '../../lib/localMedia';
import { normalizeMediaFile } from '../../lib/storyDrafts';
import type { DestinationHub, DestinationReview } from '../../types';
import { MediaPicker } from '../common/MediaPicker';
import { Modal, TravelImage } from './Primitives';
import { ReportContent } from './ReportContent';

export function DestinationReviews({ place }: { place: DestinationHub }) {
  const { profile, openAuthModal } = useAuth();
  const { getReviewsForDestination, addDestinationReview, deleteDestinationReview, toggleReviewHelpful } = useApp();
  const reviews = getReviewsForDestination(place.id);
  const ownReview = reviews.find(item => item.author.id === profile?.id);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');

  return <section className="sn-secondary-stack" aria-label="Destination reviews">
    {profile ? (ownReview
      ? <div className="sn-secondary-actions">
        <button type="button" className="sn-button secondary" onClick={() => setEditing(true)}>Edit your review</button>
        <button type="button" className="sn-community-link" onClick={() => { setError(''); setDeleting(true); }}>Delete review</button>
      </div>
      : <button type="button" className="sn-button secondary" onClick={() => setEditing(true)}>Write a review</button>)
      : <button type="button" className="sn-button secondary" onClick={() => openAuthModal()}>Sign in to review</button>}
    {status && <p className="sn-secondary-body" role="status">{status}</p>}
    {reviews.map(item => <article className="sn-review" key={item.id}>
      <strong>{item.author.fullName}<span aria-label={item.rating + ' out of 5 stars'}>{'★'.repeat(item.rating)}</span></strong>
      <p>{item.reviewText}</p>
      {!!item.photos?.length && <div className="sn-review-photos">{item.photos.map((photo, index) => <TravelImage key={photo + index} src={photo} alt={place.name + ' traveler photo'} />)}</div>}
      {item.author.id !== profile?.id && <div className="sn-secondary-actions">
        <button type="button" className="sn-community-link" aria-pressed={Boolean(item.isHelpful)} onClick={() => toggleReviewHelpful(item.id)}>Helpful{item.helpfulCount ? ` (${item.helpfulCount})` : ''}</button>
        <ReportContent kind="reviews" id={item.id} />
      </div>}
    </article>)}
    {editing && <ReviewEditor place={place} review={ownReview} onSave={async (fields, id) => {
      await addDestinationReview(fields, id); setStatus(id ? 'Review updated.' : 'Review published.'); setEditing(false);
    }} onClose={() => setEditing(false)} />}
    {deleting && ownReview && <Modal title="Delete your review?" onClose={() => { if (!busy) setDeleting(false); }}>
      <div className="sn-secondary-form sn-secondary-stack">
        <p>Your review and its photos will be removed from this destination.</p>
        {error && <p className="sn-form-feedback" role="alert">{error}</p>}
        <div className="sn-secondary-actions">
          <button type="button" className="sn-button secondary" disabled={busy} onClick={() => setDeleting(false)}>Cancel</button>
          <button type="button" className="sn-button" disabled={busy} onClick={async () => {
            setBusy(true); setError('');
            try { await deleteDestinationReview(ownReview.id); setDeleting(false); setStatus('Review deleted.'); }
            catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not remove your review.'); }
            finally { setBusy(false); }
          }}>{busy ? 'Deleting…' : 'Delete review'}</button>
        </div>
      </div>
    </Modal>}
  </section>;
}

type ReviewFields = Pick<DestinationReview, 'destinationId' | 'destinationName' | 'rating' | 'title' | 'reviewText' | 'photos' | 'visitMonth' | 'travelType' | 'travelTips'>;

function ReviewEditor({ place, review, onSave, onClose }: {
  place: DestinationHub; review?: DestinationReview; onSave: (fields: ReviewFields, id?: string) => Promise<void>; onClose: () => void;
}) {
  const [rating, setRating] = useState(review?.rating ?? 5);
  const [body, setBody] = useState(review?.reviewText ?? '');
  const [existing, setExisting] = useState(review?.photos ?? []);
  const [files, setFiles] = useState<File[]>([]);
  const [previews, setPreviews] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const urls = files.map(file => URL.createObjectURL(file));
    setPreviews(urls);
    return () => urls.forEach(url => URL.revokeObjectURL(url));
  }, [files]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !body.trim()) return;
    setBusy(true); setError('');
    const uploaded: string[] = [];
    try {
      for (const file of files) uploaded.push(await storeMedia(file));
      await onSave({ destinationId: place.id, destinationName: place.name, title: review?.title ?? 'My experience', rating,
        reviewText: body.trim(), photos: [...existing, ...uploaded], visitMonth: review?.visitMonth,
        travelType: review?.travelType, travelTips: review?.travelTips }, review?.id);
    } catch (failure) {
      await Promise.allSettled(uploaded.map(removeMedia));
      setError(failure instanceof Error ? failure.message : 'Could not save your review.');
    } finally { setBusy(false); }
  }

  function selectPhotos(list: FileList | null) {
    if (!list?.length) return;
    if (files.length + existing.length + list.length > 6) { setError('Choose up to six photos.'); return; }
    try { setFiles(previous => [...previous, ...Array.from(list, file => normalizeMediaFile(file))]); setError(''); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not add the photos.'); }
  }

  return <Modal title={review ? 'Edit your review' : 'Write a review'} onClose={() => { if (!busy) onClose(); }}>
    <form className="sn-secondary-form sn-secondary-stack" onSubmit={submit}>
      <label className="sn-secondary-label">Rating<select className="sn-field" value={rating} disabled={busy} onChange={event => setRating(Number(event.target.value))}>
        {[5, 4, 3, 2, 1].map(value => <option value={value} key={value}>{value} {value === 1 ? 'star' : 'stars'}</option>)}
      </select></label>
      <label className="sn-secondary-label">Your experience<textarea className="sn-field" required maxLength={1500} rows={4} value={body} disabled={busy} onChange={event => setBody(event.target.value)} /></label>
      <MediaPicker variant="compact" accept="image/jpeg,image/png,image/webp,image/gif,.jpg,.jpeg,.png,.webp,.gif"
        captureKind="image" multiple disabled={busy || files.length + existing.length >= 6} fileLabel="Add review photos" onSelect={selectPhotos} />
      {[existing, previews].some(list => list.length > 0) && <div className="sn-review-photo-strip">
        {existing.map((url, index) => <div className="sn-review-thumb" key={url + index}>
          <TravelImage src={url} alt={'Review photo ' + (index + 1)} />
          <button type="button" aria-label="Remove review photo" disabled={busy} onClick={() => setExisting(previous => previous.filter((_, item) => item !== index))}><X size={14} /></button>
        </div>)}
        {previews.map((url, index) => <div className="sn-review-thumb" key={url}>
          <img src={url} alt={'Selected photo ' + (index + 1)} />
          <button type="button" aria-label="Remove selected photo" disabled={busy} onClick={() => setFiles(previous => previous.filter((_, item) => item !== index))}><X size={14} /></button>
        </div>)}
      </div>}
      {error && <p className="sn-form-feedback" role="alert">{error}</p>}
      <button className="sn-button" disabled={busy || !body.trim()}>{busy ? 'Saving…' : review ? 'Save changes' : 'Publish review'}</button>
    </form>
  </Modal>;
}
