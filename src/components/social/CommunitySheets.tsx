import { useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { useSocial } from '../../context/SocialContext';
import { useAuth } from '../../context/AuthContext';
import { useServerData } from '../../context/ServerDataContext';
import { matchesSearch, normalizeSearch } from '../../lib/utils';
import { hasServerStorage, profileShareUrl } from '../../lib/serverStorage';
import { shareLink } from '../../lib/share';
import type { Post, Profile } from '../../types';
import { FollowAccount } from '../destinations/CommunityCards';
import { EmptyState, Modal, ProfileAvatar, TravelImage } from './Primitives';
import { listTags } from './SocialText';

export function openStory(postId: string) {
  window.location.hash = new URLSearchParams({ post: postId }).toString();
}

export function StoryResults({ posts, onOpen = openStory }: { posts: Post[]; onOpen?: (id: string) => void }) {
  return <ul className="sn-panel sn-story-results">{posts.map(post => <li key={post.id} className="sn-list-row">
    <button type="button" className="sn-followed-place-guide" onClick={() => onOpen(post.id)}>
      <TravelImage src={post.thumbnailUrl} alt="" />
      <span><strong>{post.spotName}</strong><small>{post.author.fullName}</small><small>{post.caption}</small></span><ArrowUpRight size={15} />
    </button>
  </li>)}</ul>;
}

export function filterPeople(profiles: Profile[], query: string) {
  const terms = normalizeSearch(query.replace(/^@/, '')).split(' ').filter(Boolean);
  return terms.length ? profiles.filter(person => matchesSearch(terms, person.username, person.fullName, person.homeCity)) : profiles;
}

export function PeopleResults({ query }: { query: string }) {
  const { profiles, openProfile } = useSocial();
  const matches = filterPeople(profiles, query);
  if (!matches.length) return <EmptyState title="No matching people" description="Try a display name or username." />;
  return <ul className="sn-panel sn-story-results">{matches.slice(0, 40).map(person => <li key={person.id} className="sn-list-row">
    <button type="button" className="sn-followed-place-guide" onClick={() => openProfile(person.id)}>
      <ProfileAvatar className="sn-avatar" profile={person} />
      <span><strong>{person.fullName}</strong><small>@{person.username}</small></span><ArrowUpRight size={15} />
    </button>
  </li>)}</ul>;
}

export function CommunitySheets() {
  const { posts } = useApp();
  const { profile, openAuthModal } = useAuth();
  const { activeProfile, activeTopic, profileId, profileLoading, openProfile, openTopic, isVisible, notify, setFeedPreference } = useSocial();
  const [confirmBlock, setConfirmBlock] = useState(false);
  const [working, setWorking] = useState(false);
  function closeProfile() {
    openProfile();
    setConfirmBlock(false);
    if (window.location.pathname.startsWith('/people/')) window.history.replaceState(window.history.state, '', '/');
  }
  function read(id: string) { closeProfile(); openTopic(); openStory(id); }
  if (activeProfile) {
    const authored = posts.filter(post => post.author.id === activeProfile.id && isVisible(post)).slice(0, 20);
    return <Modal title={activeProfile.fullName} onClose={() => { if (!working) closeProfile(); }}>
      <div className="sn-secondary-form">
        <div className="sn-row-heading sn-mini-profile"><ProfileAvatar className="sn-avatar" profile={activeProfile} />
          <span><strong>@{activeProfile.username}</strong>{activeProfile.isVerifiedGuide && <small>Verified guide</small>}</span>
          <FollowAccount id={activeProfile.id} />
        </div>
        {activeProfile.bio && <p className="sn-secondary-body">{activeProfile.bio}</p>}
        {activeProfile.homeCity && <p className="sn-secondary-body">{activeProfile.homeCity}</p>}
        {activeProfile.languagesSpoken.length > 0 && <p className="sn-secondary-body">{activeProfile.languagesSpoken.join(', ')}</p>}
        {authored.length > 0 ? <StoryResults posts={authored} onOpen={read} /> : <p className="sn-secondary-body">No stories to show here yet.</p>}
        <div className="sn-secondary-actions">
          <button type="button" className="sn-community-link" onClick={async () => {
            try {
              if (await shareLink(activeProfile.fullName, profileShareUrl(activeProfile.id)) === 'copied') notify('Profile link copied.');
            } catch (error) { if (!(error instanceof DOMException && error.name === 'AbortError')) notify('Could not share the profile.'); }
          }}>Share profile</button>
          {activeProfile.id !== profile?.id && <button type="button" className="sn-community-link" onClick={() => {
            if (!profile) openAuthModal(); else setConfirmBlock(!confirmBlock);
          }}>Block account</button>}
        </div>
        {confirmBlock && <div className="sn-secondary-stack">
          <p className="sn-secondary-body">Block @{activeProfile.username}? You can undo this in Journal.</p>
          <div className="sn-secondary-actions">
            <button type="button" className="sn-button secondary" disabled={working} onClick={() => setConfirmBlock(false)}>Cancel</button>
            <button type="button" className="sn-button" disabled={working} onClick={async () => {
              setWorking(true);
              try { await setFeedPreference('blockedAuthors', activeProfile.id, true); closeProfile(); notify('Account blocked.'); }
              catch (error) { notify(error instanceof Error ? error.message : 'Could not block this account.'); }
              finally { setWorking(false); }
            }}>Block</button>
          </div>
        </div>}
      </div>
    </Modal>;
  }
  if (profileId) return <Modal title="Traveler profile" onClose={closeProfile}>
    <div className="sn-secondary-form"><p role="status">{profileLoading ? 'Loading profile…' : 'This profile is unavailable.'}</p></div>
  </Modal>;
  if (activeTopic) {
    const matching = posts.filter(post => isVisible(post) && listTags(post.caption).includes(activeTopic));
    return <Modal title={'#' + activeTopic} onClose={() => openTopic()}>
      <div className="sn-secondary-form">{matching.length ? <StoryResults posts={matching} onOpen={read} />
        : <EmptyState title="No stories for this topic" description="Add the hashtag to a story to join the topic." />}</div>
    </Modal>;
  }
  return null;
}

export function FeedPreferences({ onClose }: { onClose: () => void }) {
  const { posts } = useApp();
  const { snapshot } = useServerData();
  const { state, profiles, setFeedPreference } = useSocial();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  async function restore(kind: 'hiddenPosts' | 'mutedAuthors' | 'blockedAuthors', id: string) {
    setSaving(true);
    setError('');
    try { await setFeedPreference(kind, id, false); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not update your feed.'); }
    finally { setSaving(false); }
  }
  return <Modal title="Feed preferences" onClose={() => { if (!saving) onClose(); }}>
    <div className="sn-secondary-form">
      <section aria-label="Hidden stories" className="sn-secondary-stack"><h3>Hidden stories</h3>
        {state.hiddenPosts.length ? <ul className="sn-panel">{state.hiddenPosts.map(id => <li key={id} className="sn-list-row sn-row-heading">
          <span className="sn-list-text">{posts.find(post => post.id === id)?.spotName ?? 'Story outside the recent feed'}</span>
          <button type="button" className="sn-button secondary" disabled={saving} onClick={() => void restore('hiddenPosts', id)}>Unhide</button>
        </li>)}</ul> : <p className="sn-secondary-body">No stories hidden.</p>}
      </section>
      <section aria-label="Blocked accounts" className="sn-secondary-stack"><h3>Blocked accounts</h3>
        {state.blockedAuthors.length ? <ul className="sn-panel">{state.blockedAuthors.map(id => <li key={id} className="sn-list-row sn-row-heading">
          <span className="sn-list-text">{snapshot?.blockedAuthors?.find(person => person.id === id)?.name ?? 'Traveler'}</span>
          <button type="button" className="sn-button secondary" disabled={saving} onClick={() => void restore('blockedAuthors', id)}>Unblock</button>
        </li>)}</ul> : <p className="sn-secondary-body">{hasServerStorage ? 'No accounts blocked.' : 'No accounts blocked on this device.'}</p>}
      </section>
      <section aria-label="Muted authors" className="sn-secondary-stack"><h3>Muted authors</h3>
        {state.mutedAuthors.length ? <ul className="sn-panel">{state.mutedAuthors.map(id => <li key={id} className="sn-list-row sn-row-heading">
          <span className="sn-list-text">{profiles.find(person => person.id === id)?.fullName ?? 'Unavailable profile'}</span>
          <button type="button" className="sn-button secondary" disabled={saving} onClick={() => void restore('mutedAuthors', id)}>Unmute</button>
        </li>)}</ul> : <p className="sn-secondary-body">No authors muted.</p>}
      </section>
      {error && <p role="alert" className="sn-form-feedback">{error}</p>}
    </div>
  </Modal>;
}
