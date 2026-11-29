import { useEffect, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useCommunity } from '../../context/CommunityContext';
import { useServerData } from '../../context/ServerDataContext';
import { useSocial } from '../../context/SocialContext';
import { requestStorage } from '../../lib/serverStorage';
import { Modal } from '../social/Primitives';

type GuideTools = { history: { id: string; edited: string; name: string; overview: string }[]; editors: { id: string; name: string }[] };
export function GuideHistory({ id, close }: { id: string; close: () => void }) {
  const { user } = useAuth();
  const { canManage, findManager } = useCommunity();
  const { profiles } = useSocial();
  const { write, snapshot } = useServerData();
  const [info, setInfo] = useState<GuideTools>();
  const [selected, setSelected] = useState('');
  const [confirmVersion, setConfirmVersion] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const request = new AbortController();
    void requestStorage<GuideTools>(`destinations/${id}/tools`, { signal: request.signal }, false, user?.id ?? null)
      .then(setInfo, failure => { if (!request.signal.aborted) setError(failure.message); });
    return () => request.abort();
  }, [id, user?.id, snapshot?.revision]);
  async function save(payload: object) {
    setBusy(true); setError('');
    try { await write('public', 'guideTools', id, payload); setConfirmVersion(''); setSelected(''); }
    catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  }
  return <Modal title="Guide history" onClose={close}><div className="sn-secondary-form sn-secondary-stack">
    {error && <p role="alert">{error}</p>}
    {!info && !error && <p role="status">Loading history…</p>}
    {info?.history.length === 0 && <p>There are no saved revisions for this guide yet.</p>}
    {info?.history.map(version => <details key={version.id}><summary>{version.name} · {new Date(version.edited).toLocaleString('en-IN')}</summary>
      <p>{version.overview}</p>
      {canManage(id) && <button className="sn-button secondary" disabled={busy} onClick={() => confirmVersion === version.id ? void save({ version: version.id }) : setConfirmVersion(version.id)}>
        {confirmVersion === version.id ? 'Confirm restore' : 'Restore this version'}</button>}
    </details>)}
    {info && user && findManager(id) === user.id && <section className="sn-secondary-stack"><h3>Guide editors</h3>
      <p>Editors can update visitor facts and guide text. The manager controls the pin, cover, updates, and ownership.</p>
      {info.editors.map(editor => <div className="sn-row-heading" key={editor.id}>{editor.name}
        <button className="sn-community-link" disabled={busy} onClick={() => void save({ editorId: editor.id, revoke: true })}>Revoke access</button></div>)}
      <label>Give editing access<select className="sn-field" value={selected} onChange={event => setSelected(event.target.value)}>
        <option value="">Choose a traveler</option>
        {profiles.filter(profile => profile.id !== user.id && !info.editors.some(editor => editor.id === profile.id)).map(profile => <option key={profile.id} value={profile.id}>{profile.fullName} (@{profile.username})</option>)}
      </select></label>
      <button className="sn-button secondary" disabled={busy || !selected} onClick={() => void save({ editorId: selected })}>Invite guide editor</button>
    </section>}
  </div></Modal>;
}
