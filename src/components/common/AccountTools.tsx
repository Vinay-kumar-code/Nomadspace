import { useEffect, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useServerData } from '../../context/ServerDataContext';
import { isNative, nativeAction } from '../../lib/device';
import { hasServerStorage, requestStorage } from '../../lib/serverStorage';
import { Modal } from '../social/Primitives';

type Case = { kind: string; target: string; state?: string; reason?: string; title?: string; created?: string };
type Cases = { reports: Case[]; removed: Case[]; appeals: Case[] };
export function CommunityCases({ close, moderation = false }: { close: () => void; moderation?: boolean }) {
  const { user } = useAuth();
  const { write, snapshot } = useServerData();
  const [items, setItems] = useState<Cases>();
  const [appeal, setAppeal] = useState<Case>();
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void requestStorage<Cases>('me/community', { signal: controller.signal }, true, user?.id)
      .then(setItems, error => { if (!controller.signal.aborted) setFailure(error.message); });
    return () => controller.abort();
  }, [user?.id, snapshot?.revision]);
  async function put(item: Case, body: object) {
    setBusy(true); setFailure('');
    try { await write('public', 'appeals', item.target, { kind: item.kind, ...body }); setAppeal(undefined); }
    catch (error) { setFailure((error as Error).message); }
    finally { setBusy(false); }
  }
  return <Modal title={moderation ? 'Moderation appeals' : 'My reports and reviews'} onClose={close}>
    <div className="sn-secondary-form sn-secondary-stack">
      {!items && !failure && <p role="status">Loading…</p>}
      {failure && <p role="alert">{failure}</p>}
      {moderation ? (items?.appeals ?? []).map(item => <article className="sn-panel sn-panel-padding" key={item.kind + item.target}>
        <h3>{item.kind}</h3><p>{item.reason}</p>
        <div className="sn-secondary-actions"><button className="sn-button secondary" disabled={busy} onClick={() => void put(item, { action: 'restore' })}>Restore content</button>
          <button className="sn-button secondary" disabled={busy} onClick={() => void put(item, { action: 'uphold' })}>Keep removal</button></div>
      </article>) : <>
        <h3>Reports you submitted</h3>
        {items?.reports.length === 0 && <p>No reports yet.</p>}
        {items?.reports.map(item => <article className="sn-row-heading" key={item.kind + item.target}><span>{item.reason} · {item.kind}</span><strong>{item.state}</strong></article>)}
        <h3>Decisions on your content</h3>
        {items?.removed.length === 0 && <p>No current removals.</p>}
        {items?.removed.map(item => <article className="sn-row-heading" key={item.kind + item.target}>
          <span>{item.title}</span>{item.state ? <span>{item.state}</span> : <button className="sn-community-link" onClick={() => setAppeal(item)}>Request review</button>}
        </article>)}
        {appeal && <form className="sn-secondary-stack" onSubmit={event => {
          event.preventDefault(); void put(appeal, { reason: new FormData(event.currentTarget).get('reason') });
        }}><label>Reason for review<textarea className="sn-field" required maxLength={900} name="reason" /></label><button className="sn-button" disabled={busy}>Submit request</button></form>}
      </>}
      {moderation && items?.appeals.length === 0 && <p>No pending appeals.</p>}
    </div>
  </Modal>;
}

export function AccountTools() {
  const { user, signOut } = useAuth();
  const [dialog, setDialog] = useState<'cases' | 'close'>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (!hasServerStorage || !user) return null;
  async function exportAccount() {
    setBusy(true); setError('');
    try {
      const archive = await requestStorage<object>('me/accountData', {}, true, user?.id);
      const json = JSON.stringify(archive, null, 2);
      if (isNative) {
        if (json.length > 490_000) throw new Error('This archive is large. Sign in on the website to download it.');
        await nativeAction({ action: 'exportItinerary', filename: 'Nomadspace-account.json', itinerary: archive });
      } else {
        const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
        const link = document.createElement('a'); link.href = url; link.download = 'Nomadspace-account.json'; link.click();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
      }
    } catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  }
  return <details className="sn-secondary-stack"><summary>Account data and reports</summary>
    <div className="sn-secondary-actions">
      <button type="button" className="sn-community-link" onClick={() => { setError(''); setDialog('cases'); }}>My reports and reviews</button>
      <button type="button" className="sn-community-link" disabled={busy} onClick={() => void exportAccount()}>Export account data</button>
      <button type="button" className="sn-community-link" onClick={() => { setError(''); setDialog('close'); }}>Close account</button>
    </div>
    {error && !dialog && <p role="alert">{error}</p>}
    {dialog === 'cases' && <CommunityCases close={() => setDialog(undefined)} />}
    {dialog === 'close' && <Modal title="Close your Nomadspace account" onClose={() => { if (!busy) setDialog(undefined); }}>
      <form className="sn-secondary-form sn-secondary-stack" onSubmit={async event => {
        event.preventDefault(); if (busy) return;
        const fields = new FormData(event.currentTarget);
        setBusy(true); setError('');
        try {
          await requestStorage('me/closeAccount', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ choice: fields.get('choice'), confirmation: fields.get('confirmation') }) }, true, user.id);
          await signOut();
          setDialog(undefined);
        } catch (error) { setError((error as Error).message); }
        finally { setBusy(false); }
      }}>
        <p>This permanently removes your private journeys, passport, and saved items from Nomadspace and closes access. Export a copy first if you want one.</p>
        <label>Published stories and conversations<select className="sn-field" name="choice" required><option value="remove">Remove my public content</option><option value="keep">Keep it under Former traveler</option></select></label>
        <label>Type CLOSE to confirm<input className="sn-field" name="confirmation" autoComplete="off" required pattern="CLOSE" /></label>
        {error && <p role="alert">{error}</p>}
        <button className="sn-button" disabled={busy}>Permanently close account</button>
      </form>
    </Modal>}
  </details>;
}
