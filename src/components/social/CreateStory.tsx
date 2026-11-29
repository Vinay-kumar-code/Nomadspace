import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ImagePlus, PenLine, Clapperboard, Check, X } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { useSocial } from '../../context/SocialContext';
import { useCommunity } from '../../context/CommunityContext';
import { storeMedia, removeMedia, readDraftAttachments, writeDraftAttachments, type DraftAttachments } from '../../lib/localMedia';
import { hasServerStorage } from '../../lib/serverStorage';
import { blankStory, prepareStoryMedia, readStoryDrafts, storyFormats, storyMediaRules, writeStoryDrafts, type StoryDraft } from '../../lib/storyDrafts';
import { DestinationPicker } from '../common/DestinationPicker';
import { MediaPicker } from '../common/MediaPicker';
import { Modal } from './Primitives';
import type { ContentFormat, Post } from '../../types';
import { SocialTextInput, StickerPicker } from './SocialText';
import { ReelCaptionTrack, ReelEditor } from './ReelEditor';

const formats = [
  { id: 'carousel_note', name: 'Photo story', Icon: ImagePlus },
  { id: 'quick_tip', name: 'Travel note', Icon: PenLine },
  { id: 'reel', name: 'Reel', Icon: Clapperboard },
] as const;
const noFiles: File[] = [];

export function CreateStory({ onPublished }: { onPublished: () => void }) {
  const { currentUser, createPost, setActiveTab } = useApp();
  const { setComposerOpen, composerFormat, composerDestinationId, notify } = useSocial();
  const { destinations } = useCommunity();
  const account = currentUser.id;
  const [drafts, setDrafts] = useState(() => {
    const saved = readStoryDrafts(account);
    const active = composerFormat ?? saved.active;
    const selected = saved.entries[active] ?? blankStory;
    if (composerDestinationId && !selected.destinationId) {
      saved.entries[active] = { ...selected, destinationId: composerDestinationId };
    }
    return { ...saved, active };
  });
  const { active: format } = drafts;
  const draft = drafts.entries[format] ?? blankStory;
  const [attachments, setAttachments] = useState<Partial<Record<ContentFormat, DraftAttachments>>>({});
  const [filesReady, setFilesReady] = useState(false);
  const [filesSaved, setFilesSaved] = useState(true);
  const [progress, setProgress] = useState('');
  const files = attachments[format]?.files ?? noFiles;
  const [previews, setPreviews] = useState<string[]>([]);
  const [coverPreview, setCoverPreview] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(true);
  const [busy, setBusy] = useState(false);
  const publishing = useRef(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [editingReel, setEditingReel] = useState(false);
  const isReel = format === 'reel';
  const isNote = format === 'quick_tip';
  const rules = storyMediaRules(format);
  const captionLimit = isNote ? 500 : 2200;
  const contextPlace = destinations.find(place => place.id === composerDestinationId);
  const hasDraft = !!(draft.caption || draft.destinationId || draft.spot || draft.budget || draft.tip || draft.sticker);

  useEffect(() => {
    let active = true;
    Promise.all(storyFormats.map(async id => [id, await readDraftAttachments(account, id)] as const))
      .then(items => { if (active) setAttachments(Object.fromEntries(items)); })
      .catch(() => { if (active) setFilesSaved(false); })
      .finally(() => { if (active) setFilesReady(true); });
    return () => { active = false; };
  }, [account]);

  useEffect(() => {
    try { writeStoryDrafts(account, drafts); setSaved(true); }
    catch { setSaved(false); }
  }, [account, drafts]);

  useEffect(() => {
    const urls = files.map(file => URL.createObjectURL(file));
    setPreviews(urls);
    return () => urls.forEach(url => URL.revokeObjectURL(url));
  }, [files]);
  useEffect(() => {
    const cover = attachments[format]?.cover;
    const preview = cover ? URL.createObjectURL(cover) : '';
    setCoverPreview(preview);
    return () => { if (preview) URL.revokeObjectURL(preview); };
  }, [attachments[format]?.cover]);

  function update<K extends keyof StoryDraft>(key: K, value: StoryDraft[K]) {
    setDrafts(previous => ({ ...previous, entries: { ...previous.entries,
      [format]: { ...(previous.entries[format] ?? blankStory), [key]: value },
    } }));
    setError('');
  }

  async function saveAttachments(next?: DraftAttachments) {
    setAttachments(previous => ({ ...previous, [format]: next }));
    try { await writeDraftAttachments(account, format, next); setFilesSaved(true); }
    catch { setFilesSaved(false); }
  }

  function selectFiles(selected: FileList | null) {
    if (!selected?.length) return;
    try {
      const prepared = prepareStoryMedia(selected, rules);
      const orphaned = attachments[format]?.uploaded ?? [];
      void saveAttachments({ files: prepared, uploaded: [] });
      void Promise.allSettled(orphaned.map(item => removeMedia(item.url)));
      update('photoDescriptions', []);
      setError('');
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not open the selected media.'); }
  }

  function discardFiles() {
    const orphaned = attachments[format]?.uploaded ?? [];
    void saveAttachments();
    void Promise.allSettled(orphaned.map(item => removeMedia(item.url)));
    update('photoDescriptions', []);
  }

  function discardDraft() {
    discardFiles();
    setDrafts(previous => {
      const entries = { ...previous.entries };
      delete entries[format];
      return { ...previous, entries };
    });
    setConfirmDiscard(false);
    setError('');
  }

  async function publish(event: FormEvent) {
    event.preventDefault();
    if (publishing.current || busy || confirmDiscard || !filesReady) return;
    const destination = draft.destinationId ? destinations.find(place => place.id === draft.destinationId) : undefined;
    if (!draft.caption.trim()) { setError('Write a few words about your journey.'); return; }
    if (draft.caption.length > captionLimit) { setError('This story type allows up to ' + captionLimit + ' characters.'); return; }
    if (!isNote && !files.length) { setError('Choose your photo or video before sharing.'); return; }
    const scheduleTime = draft.scheduledFor && hasServerStorage ? new Date(draft.scheduledFor).getTime() : undefined;
    if (scheduleTime !== undefined && (!Number.isFinite(scheduleTime) || scheduleTime <= Date.now() || scheduleTime > Date.now() + 90 * 86_400_000)) {
      setError('Choose a time in the next 90 days.'); return;
    }
    const budget = draft.budget ? Number(draft.budget) : undefined;
    if (budget !== undefined && (!Number.isFinite(budget) || budget < 0 || budget > 1_000_000)) {
      setError('Enter a daily budget from ₹0 to ₹10,00,000.'); return;
    }
    publishing.current = true;
    setBusy(true);
    setError('');
    const publishingId = draft.publishingId ?? crypto.randomUUID();
    const pendingDrafts = { ...drafts, entries: { ...drafts.entries, [format]: { ...draft, publishingId } } };
    setDrafts(pendingDrafts);
    try {
      try { writeStoryDrafts(account, pendingDrafts); } catch { setSaved(false); }
      const uploaded = [...(attachments[format]?.uploaded ?? [])];
      const media: string[] = [];
      for (const [index, file] of files.entries()) {
        let item = uploaded[index];
        if (!item || (hasServerStorage && Date.now() - item.savedAt >= 60 * 60_000)) {
          setProgress(`Uploading ${index + 1} of ${files.length}`);
          item = { url: await storeMedia(file), savedAt: Date.now() };
          uploaded[index] = item;
          await saveAttachments({ files, uploaded: [...uploaded], cover: attachments[format]?.cover });
        }
        media.push(item.url);
      }
      setProgress('Publishing your story…');
      const cover = isReel ? attachments[format]?.cover : undefined;
      const reelCover = cover ? await storeMedia(cover) : undefined;
      const post: Post = {
        id: publishingId,
        author: currentUser,
        destinationId: destination?.id,
        spotName: draft.spot.trim() || destination?.name || 'Across India',
        state: destination?.state ?? '',
        region: destination?.region ?? '',
        caption: draft.caption.trim(),
        replyPolicy: draft.replyPolicy,
        scheduledAt: scheduleTime === undefined ? undefined : new Date(scheduleTime).toISOString(),
        reelCaptions: isReel ? draft.reelCaptions : undefined, reelCover,
        sticker: draft.sticker || undefined,
        photoDescriptions: format === 'carousel_note' ? (draft.photoDescriptions ?? []).slice(0, media.length) : undefined,
        format,
        ...(isReel ? { videoUrl: media[0], thumbnailUrl: reelCover ?? destination?.coverImage ?? '' } : { thumbnailUrl: media[0], carouselImages: media }),
        costInInr: budget,
        howToReach: draft.tip.trim() || undefined,
        latitude: destination?.latitude,
        longitude: destination?.longitude,
        likesCount: 0, savesCount: 0, sharesCount: 0, viewsCount: 0, commentsCount: 0, createdAt: new Date().toISOString(),
      };
      await createPost(post);
    } catch (failure) {
      setError(failure instanceof Error ? `${failure.message} Your draft is ready to retry.` : 'Could not publish your story. You can retry.');
      publishing.current = false;
      setBusy(false);
      setProgress('');
      return;
    }

    const entries = { ...drafts.entries };
    delete entries[format];
    let message = scheduleTime !== undefined ? 'Story scheduled. Manage it in My journal.' : hasServerStorage ? 'Story published.' : 'Story saved on this device.';
    try {
      writeStoryDrafts(account, { ...drafts, entries });
      await writeDraftAttachments(account, format);
    } catch { message += ' Draft storage could not be cleared.'; }
    setActiveTab('feed');
    onPublished();
    setComposerOpen(false);
    notify(message);
  }

  return <Modal title="A story worth sharing" onClose={() => { if (!busy) setComposerOpen(false); }} className="sn-create-modal">
    <form onSubmit={publish} className="sn-create-form">
      <div className="sn-format-picker">{formats.map(({ id, name, Icon }) =>
        <button type="button" key={id} disabled={busy} aria-pressed={format === id} className={format === id ? 'active' : ''} onClick={() => {
          setDrafts(previous => ({ ...previous, active: id, entries: contextPlace && !previous.entries[id]?.destinationId
            ? { ...previous.entries, [id]: { ...(previous.entries[id] ?? blankStory), destinationId: contextPlace.id } } : previous.entries }));
          setConfirmDiscard(false);
          setError('');
        }}><Icon size={20} />{name}</button>,
      )}</div>
      {!isNote && <div className="sn-upload">
        <MediaPicker
          accept={rules.accept}
          captureKind={isReel ? 'video' : 'image'}
          multiple={!isReel}
          disabled={busy || !filesReady}
          fileLabel={files.length ? `${files.length} ${isReel ? 'video' : 'photo(s)'} selected · change` : isReel ? 'Choose video from gallery / files' : 'Choose photos from gallery / files'}
          cameraLabel={isReel ? 'Record video' : 'Take photo'}
          hint={rules.hint}
          onSelect={selectFiles}
        />
        {previews.length > 0 && <div className="sn-upload-previews">
          {previews.map((url, index) => isReel ? <video src={url} controls key={url} /> : <img src={url} key={url} alt={'Selected photograph ' + (index + 1)} />)}
          <button type="button" aria-label="Remove selected media" disabled={busy} onClick={discardFiles}><X size={16} /></button>
        </div>}
        {isReel && previews[0] && <button type="button" className="sn-button secondary" disabled={busy} onClick={() => setEditingReel(true)}>Trim video or choose cover{attachments[format]?.cover ? ' · Cover selected' : ''}</button>}
        {isReel && <label className="sn-secondary-label">WebVTT captions (optional)<input type="file" accept=".vtt,text/vtt" disabled={busy} onChange={async event => {
          const file = event.target.files?.[0];
          if (!file) return;
          try {
            if (file.size > 12_000) throw new Error('Choose a WebVTT file below 12 KB.');
            const contents = (await file.text()).replace(/^\uFEFF/, '');
            if (!/^WEBVTT(?:\r?\n|$)/.test(contents)) throw new Error('Choose a valid WebVTT captions file.');
            update('reelCaptions', contents);
          } catch (error) { setError((error as Error).message); }
        }} />{draft.reelCaptions && <span>Captions attached <button type="button" className="sn-community-link" onClick={() => update('reelCaptions', undefined)}>Remove captions</button></span>}</label>}
      </div>}
      <SocialTextInput label="Your story" value={draft.caption} limit={captionLimit} rows={4} autoFocus
        placeholder={isNote ? 'A useful tip or a moment from the road…' : 'What made this moment stay with you?'}
        change={value => update('caption', value)} disabled={busy} />
      <div className="sn-form-row">
        <DestinationPicker
          destinations={destinations}
          value={draft.destinationId}
          onChange={id => update('destinationId', id)}
          optional
          disabled={busy}
          placeholder="Search a destination (optional)…"
        />
        <label>A little more specific<input value={draft.spot} maxLength={100} disabled={busy}
          placeholder="A street, a café, a viewpoint…" onChange={event => update('spot', event.target.value)} /></label>
      </div>
      {contextPlace && draft.destinationId !== contextPlace.id && <button type="button" className="sn-button secondary" disabled={busy}
        onClick={() => update('destinationId', contextPlace.id)}>Use {contextPlace.name} as the destination</button>}
      <details className="sn-optional"><summary>Add helpful travel details <span>optional</span></summary>
        <StickerPicker value={draft.sticker} change={value => update('sticker', value)} disabled={busy} />
        <label>Daily budget in ₹<input type="number" min="0" max="1000000" step="0.01" disabled={busy}
          value={draft.budget} onChange={event => update('budget', event.target.value)} /></label>
        <label>Getting there / your tip<textarea rows={2} maxLength={500} value={draft.tip} disabled={busy}
          onChange={event => update('tip', event.target.value)} /></label>
        {format === 'carousel_note' && files.map((file, index) => <label key={index}>Description for photo {index + 1}
          <input value={draft.photoDescriptions?.[index] ?? ''} maxLength={160} disabled={busy} placeholder={file.name}
            onChange={event => update('photoDescriptions', Array.from({ length: files.length }, (_, item) => item === index ? event.target.value : draft.photoDescriptions?.[item] ?? ''))} />
        </label>)}
      </details>
      {error && <p role="alert" className="sn-error">{error}</p>}
      <details className="sn-secondary-stack"><summary>Publishing options</summary>
        <label>Who can reply<select className="sn-field" value={draft.replyPolicy ?? 'everyone'} disabled={busy} onChange={event => update('replyPolicy', event.target.value as Post['replyPolicy'])}>
          <option value="everyone">Everyone</option><option value="followers">Followers</option><option value="closed">Replies closed</option>
        </select></label>
        {hasServerStorage && <label>Publish later (device time)<input type="datetime-local" className="sn-field" value={draft.scheduledFor ?? ''} disabled={busy}
          onChange={event => update('scheduledFor', event.target.value)} /></label>}
      </details>
      {(!saved || !filesSaved) && <p role="alert" className="sn-error">Draft storage is unavailable. Keep this editor open to keep your changes.</p>}
      {progress && <p role="status" className="sn-secondary-body">{progress}</p>}
      {confirmDiscard && <div className="sn-panel sn-panel-padding sn-secondary-stack" role="group" aria-label="Discard this draft?">
        <p>Discard the text and selected files for this story type?</p>
        <div className="sn-secondary-actions">
          <button type="button" className="sn-button secondary" onClick={() => setConfirmDiscard(false)}>Keep editing</button>
          <button type="button" className="sn-button" onClick={discardDraft}>Discard draft</button>
        </div>
      </div>}
      <div className="sn-publish-footer">
        <div className="sn-secondary-stack">
          {saved && filesSaved && (hasDraft || files.length > 0) && <p><Check size={14} /> Draft saved on this device.</p>}
          {!confirmDiscard && (hasDraft || files.length > 0) && <button type="button" className="sn-community-link" disabled={busy}
            onClick={() => setConfirmDiscard(true)}>Discard draft</button>}
        </div>
        <button type="button" className="sn-button secondary" disabled={busy || !hasDraft} onClick={() => setPreviewing(true)}>Preview</button>
        <button type="submit" className="sn-button" disabled={!filesReady || busy || confirmDiscard}>{busy ? 'Saving your story…' : draft.scheduledFor && hasServerStorage ? 'Schedule story' : 'Share story'}</button>
      </div>
    </form>
    {editingReel && previews[0] && files[0] && <ReelEditor source={previews[0]} file={files[0]} close={() => setEditingReel(false)}
      saveClip={file => {
        const existing = attachments[format];
        void saveAttachments({ files: [file], uploaded: [], cover: existing?.cover });
        void Promise.allSettled((existing?.uploaded ?? []).map(item => removeMedia(item.url)));
      }}
      saveCover={file => void saveAttachments({ files, uploaded: attachments[format]?.uploaded ?? [], cover: file })} />}
    {previewing && <Modal title="Reader preview" onClose={() => setPreviewing(false)}><div className="sn-secondary-form sn-secondary-stack">
      <strong>{currentUser.fullName}</strong>
      <p>{draft.spot || destinations.find(place => place.id === draft.destinationId)?.name || 'Across India'}</p>
      {previews[0] && (isReel ? <video className="sn-reel-editor-video" controls src={previews[0]} poster={coverPreview || undefined}><ReelCaptionTrack captions={draft.reelCaptions} /></video>
        : <div className="sn-upload-previews">{previews.map((src, index) => <img key={src} src={src} alt={draft.photoDescriptions?.[index] ?? ''} />)}</div>)}
      <p>{draft.sticker}</p><p className="sn-caption">{draft.caption}</p>
    </div></Modal>}
  </Modal>;
}
