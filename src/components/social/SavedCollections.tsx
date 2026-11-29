import { useState } from 'react';
import { ArrowUpRight, Folder, Pencil, Plus, Trash2 } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { useAuth } from '../../context/AuthContext';
import { useServerData } from '../../context/ServerDataContext';
import { useSocial } from '../../context/SocialContext';
import { hasServerStorage } from '../../lib/serverStorage';
import { getStoredData } from '../../lib/utils';
import type { DestinationHub, Post, SavedCollection } from '../../types';
import { Modal } from './Primitives';

export function SavedCollections({ places, stories }: { places: DestinationHub[]; stories: Post[] }) {
  const { profile } = useAuth();
  const { snapshot, write } = useServerData();
  const { setActiveDestination } = useApp();
  const { notify } = useSocial();
  const localKey = `saved_collections_${profile?.id ?? 'guest'}`;
  const [local, setLocal] = useState(() => getStoredData<SavedCollection[]>(localKey, []));
  const [viewing, setViewing] = useState('');
  const [draft, setDraft] = useState<SavedCollection>();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const collections = hasServerStorage ? snapshot?.account.collections ?? [] : local;
  const current = collections.find(collection => collection.id === viewing);
  const savedPlaces = new Set(places.map(place => place.id));
  const savedStories = new Set(stories.map(story => story.id));

  function edit(collection?: SavedCollection) {
    setViewing('');
    setError('');
    setConfirmDelete(false);
    setDraft(collection ? {
      ...collection,
      places: collection.places.filter(id => savedPlaces.has(id)),
      stories: collection.stories.filter(id => savedStories.has(id)),
    } : { id: crypto.randomUUID(), name: '', places: [], stories: [] });
  }

  async function save() {
    if (!draft || busy || !draft.name.trim()) return;
    setBusy(true);
    setError('');
    const collection = { ...draft, name: draft.name.trim() };
    try {
      if (hasServerStorage) await write('me', 'collections', draft.id, confirmDelete ? undefined : collection);
      else {
        const others = local.filter(item => item.id !== draft.id);
        const next = confirmDelete ? others : [collection, ...others];
        localStorage.setItem(`safarnama_${localKey}`, JSON.stringify(next));
        setLocal(next);
      }
      setDraft(undefined);
      notify(confirmDelete ? 'Collection deleted.' : 'Collection saved.');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not update the collection.');
    } finally {
      setBusy(false);
    }
  }

  function toggle(kind: 'places' | 'stories', id: string) {
    if (!draft) return;
    const values = draft[kind];
    if (values.length >= 100 && !values.includes(id)) {
      setError('Each collection can hold up to 100 places and 100 stories.');
      return;
    }
    setError('');
    setDraft({ ...draft, [kind]: values.includes(id) ? values.filter(value => value !== id) : [...values, id] });
  }

  return <section className="sn-panel sn-panel-padding sn-secondary-stack" aria-label="Saved collections">
    <div className="sn-row-heading"><h2>Collections</h2>
      <button className="sn-button secondary" disabled={collections.length >= 40 || (hasServerStorage && !snapshot)} onClick={() => edit()}><Plus size={15} /> New collection</button>
    </div>
    {collections.length > 0 && <div className="sn-secondary-actions">
      {collections.map(collection => <button key={collection.id} className="sn-button secondary" onClick={() => setViewing(collection.id)}><Folder size={15} /> {collection.name}</button>)}
    </div>}
    {current && <Modal title={current.name} onClose={() => setViewing('')}>
      <div className="sn-secondary-form">
        {places.filter(place => current.places.includes(place.id)).map(place => <button key={place.id} className="sn-button secondary" onClick={() => {
          setViewing('');
          setActiveDestination(place);
        }}>{place.name}<ArrowUpRight size={14} /></button>)}
        {stories.filter(story => current.stories.includes(story.id)).map(story => <a className="sn-button secondary" key={story.id}
          href={`#${new URLSearchParams({ post: story.id })}`} onClick={() => setViewing('')}>{story.caption.slice(0, 65) || story.spotName}<ArrowUpRight size={14} /></a>)}
        {!current.places.some(id => savedPlaces.has(id)) && !current.stories.some(id => savedStories.has(id)) && <p className="sn-secondary-body">Add saved places or stories to this collection.</p>}
        <button className="sn-button" onClick={() => edit(current)}><Pencil size={15} /> Edit collection</button>
      </div>
    </Modal>}
    {draft && <Modal title={confirmDelete ? 'Delete collection?' : 'Edit collection'} onClose={() => { if (!busy) setDraft(undefined); }}>
      <form className="sn-secondary-form" onSubmit={event => { event.preventDefault(); void save(); }}>
        {confirmDelete ? <p>Delete {draft.name}? Its places and stories will still be saved.</p> : <>
          <label className="sn-secondary-label">Name<input className="sn-field" required maxLength={70} value={draft.name}
            onChange={event => setDraft({ ...draft, name: event.target.value })} autoFocus /></label>
          {places.length > 0 && <fieldset className="sn-secondary-stack">
            <legend>Saved places</legend>
            {places.map(place => <label key={place.id}>
              <input type="checkbox" checked={draft.places.includes(place.id)} onChange={() => toggle('places', place.id)} /> {place.name}
            </label>)}
          </fieldset>}
          {stories.length > 0 && <fieldset className="sn-secondary-stack">
            <legend>Saved stories</legend>
            {stories.map(story => <label key={story.id}>
              <input type="checkbox" checked={draft.stories.includes(story.id)} onChange={() => toggle('stories', story.id)} /> {story.caption.slice(0, 65) || story.spotName}
            </label>)}
          </fieldset>}
        </>}
        {error && <p className="sn-form-feedback" role="alert">{error}</p>}
        <div className="sn-secondary-actions">
          {collections.some(collection => collection.id === draft.id) && <button type="button" className="sn-button secondary" disabled={busy}
            onClick={() => setConfirmDelete(!confirmDelete)}>{confirmDelete ? 'Keep collection' : <><Trash2 size={14} /> Delete</>}</button>}
          <button className="sn-button" disabled={busy || !draft.name.trim()}>{busy ? 'Saving…' : confirmDelete ? 'Delete collection' : 'Save collection'}</button>
        </div>
      </form>
    </Modal>}
  </section>;
}
