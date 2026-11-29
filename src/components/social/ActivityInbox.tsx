import { useState } from 'react';
import { useApp } from '../../context/AppContext';
import { useCommunity } from '../../context/CommunityContext';
import { useServerData } from '../../context/ServerDataContext';
import type { ActivityItem, ActivityKind } from '../../types';
import { timeAgo } from '../../lib/utils';
import { openStory } from './CommunitySheets';
import { EmptyState, Modal } from './Primitives';

const kinds: { id: ActivityKind; label: string }[] = [
  { id: 'replies', label: 'Replies' }, { id: 'mentions', label: 'Mentions' }, { id: 'updates', label: 'Followed place updates' },
];

export function ActivityInbox({ onClose }: { onClose: () => void }) {
  const { snapshot, write, loading } = useServerData();
  const { destinations } = useCommunity();
  const { setActiveDestination, setActiveTab } = useApp();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [unreadOnly, setUnreadOnly] = useState(true);
  const preferences = snapshot?.activityPreferences ?? [];
  const activities = (snapshot?.activity ?? []).filter(item => !unreadOnly || !item.read);

  async function run(task: () => Promise<unknown>) {
    setBusy(true); setError('');
    try { await task(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not update activity.'); }
    finally { setBusy(false); }
  }

  async function view(item: ActivityItem) {
    if (!item.read) await write('me', 'activityRead', item.id, {});
    onClose();
    if (item.postId) { openStory(item.postId); return; }
    if (item.destinationId) {
      const destination = destinations.find(place => place.id === item.destinationId);
      if (destination) setActiveDestination(destination);
      return;
    }
    setActiveTab('qa');
  }

  return <Modal title="Activity" onClose={() => { if (!busy) onClose(); }}>
    <div className="sn-secondary-form sn-secondary-stack">
      <details className="sn-secondary-stack" open={preferences.length === 0 ? true : undefined}><summary>What appears here</summary>
        <div className="sn-secondary-stack">{kinds.map(({ id, label }) => <label key={id}>
          <input type="checkbox" checked={preferences.includes(id)} disabled={busy || loading} onChange={event => {
            const types = event.target.checked ? [...preferences, id] : preferences.filter(kind => kind !== id);
            void run(() => write('me', 'activityPreferences', 'current', { types }));
          }} /> {label}
        </label>)}</div>
      </details>
      <label><input type="checkbox" checked={unreadOnly} onChange={event => setUnreadOnly(event.target.checked)} /> Unread only</label>
      {activities.length ? <ul className="sn-panel sn-story-results">{activities.map(item => <li className="sn-list-row sn-row-heading" key={item.id}>
        <button type="button" className="sn-list-text" disabled={busy} onClick={() => void run(() => view(item))}>
          <strong>{item.authorName} · {kinds.find(kind => kind.id === item.kind)?.label}</strong>
          <small>{item.title} · {timeAgo(item.createdAt)}</small>
        </button>
        {!item.read && <button type="button" className="sn-community-link" disabled={busy} onClick={() => void run(() => write('me', 'activityRead', item.id, {}))}>Mark read</button>}
      </li>)}</ul> : <EmptyState title={preferences.length ? 'You’re caught up' : 'Your inbox is quiet'} description={preferences.length ? 'New activity will appear here.' : 'Choose which updates you want to see.'} />}
      {error && <p className="sn-form-feedback" role="alert">{error}</p>}
    </div>
  </Modal>;
}
