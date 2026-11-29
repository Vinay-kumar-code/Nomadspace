import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { hasServerStorage, requestStorage, StorageError } from '../lib/serverStorage';
import type { DestinationHub, DestinationListing, DestinationReview, DestinationUpdate, Post, Profile, QAThread, SavedCollection, Trip } from '../types';
import type { PassportVisit } from '../lib/passport';
import type { ActivityItem, ActivityKind, ContentReport, EditorialRequest, ProfileMention } from '../types';
import { useAuth } from './AuthContext';

export interface TravelComment {
  id: string; postId: string; author: Profile; text: string; createdAt: string;
  replyTo?: string; editedAt?: string; deleted?: boolean; likesCount?: number; isLiked?: boolean;
  mentions?: ProfileMention[];
}
export interface JourneyRecord { trip: Trip; version: number; recordId: string }

interface Snapshot {
  scheduledPosts?: Post[];
  guidePermissions?: string[];
  revision: number;
  catalogueRevision?: number;
  feedNext?: number | null;
  feedIds?: string[];
  places: { place: DestinationHub; ownerId?: string }[];
  updates: DestinationUpdate[];
  listings: DestinationListing[];
  posts: Post[];
  questions: QAThread[];
  reviews: DestinationReview[];
  comments: TravelComment[];
  profiles?: Profile[];
  activity?: ActivityItem[];
  activityPreferences?: ActivityKind[];
  reports?: ContentReport[];
  guideApplications?: EditorialRequest[];
  managerClaims?: EditorialRequest[];
  blockedAuthors?: { id: string; name: string }[];
  account: {
    passport: PassportVisit[];
    collections?: SavedCollection[];
    following: string[];
    followedPlaces?: string[];
    savedPlaces: string[];
    likes: string[];
    saves: string[];
    hiddenPosts?: string[];
    mutedAuthors?: string[];
    blockedAuthors?: string[];
    trip: Trip | null;
    tripVersion: number;
    trips?: JourneyRecord[];
  };
}

interface ServerData {
  syncedAt?: string;
  snapshot?: Snapshot;
  error: string;
  loading: boolean;
  refresh: () => Promise<void>;
  loadMore: () => Promise<void>;
  loadingMore: boolean;
  write: (scope: 'public' | 'me', kind: string, id: string, payload?: object) => Promise<Snapshot>;
}
const ServerDataContext = createContext<ServerData | null>(null);

export function ServerDataProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const accountId = user?.id;
  const activeId = useRef(accountId);
  const pendingRefresh = useRef<AbortController | null>(null);
  const catalogue = useRef<{ revision: number; places: Snapshot['places'] }>(undefined);
  const lastApplied = useRef<{ id?: string; revision: number }>(undefined);
  const [data, setData] = useState<{ id?: string; snapshot: Snapshot }>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(hasServerStorage);
  const [syncedAt, setSyncedAt] = useState<string>();
  const [loadingMore, setLoadingMore] = useState(false);

  const addCatalogue = useCallback(async (snapshot: Snapshot, signal?: AbortSignal) => {
    if (snapshot.places) return snapshot;
    if (!catalogue.current || catalogue.current.revision !== snapshot.catalogueRevision) {
      const result = await requestStorage<{ revision: number; places: Snapshot['places'] }>('catalogue', { signal }, false, null);
      if (!catalogue.current || result.revision >= catalogue.current.revision) catalogue.current = result;
    }
    return { ...snapshot, places: catalogue.current.places };
  }, []);

  const apply = useCallback((id: string | undefined, snapshot: Snapshot) => {
    if (id !== activeId.current) return;
    if (lastApplied.current?.id === id && (lastApplied.current?.revision ?? -1) > snapshot.revision) return;
    lastApplied.current = { id, revision: snapshot.revision };
    setData(previous => previous && previous.id === id && previous.snapshot.revision >= snapshot.revision ? previous : { id, snapshot });
  }, []);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    if (!hasServerStorage || signal?.aborted) return;
    pendingRefresh.current?.abort();
    const request = new AbortController();
    pendingRefresh.current = request;
    const stillCurrent = () => pendingRefresh.current === request && accountId === activeId.current;
    const cancel = () => request.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    const timer = window.setTimeout(() => {
      if (stillCurrent()) {
        pendingRefresh.current = null;
        setError('The server took too long to respond.');
        setLoading(false);
      }
      cancel();
    }, 12000);
    setLoading(true);
    try {
      const known = lastApplied.current?.id === accountId ? lastApplied.current?.revision : undefined;
      let result: Snapshot | { unchanged: true };
      try {
        result = await requestStorage<Snapshot | { unchanged: true }>(`dashboard${known == null ? '' : `?known=${known}`}`,
          { signal: request.signal }, false, accountId ?? null);
      } catch (error) {
        if (!(error instanceof StorageError) || error.status !== 404) throw error;
        result = await requestStorage<Snapshot>('bootstrap', { signal: request.signal }, false, accountId ?? null);
      }
      if (!('unchanged' in result)) result = await addCatalogue(result, request.signal);
      if (request.signal.aborted || !stillCurrent()) return;
      if (!('unchanged' in result)) apply(accountId, result);
      setSyncedAt(new Date().toISOString());
      setError('');
    } catch (failure) {
      if (!stillCurrent() || request.signal.aborted) return;
      setError(failure instanceof Error ? failure.message : 'Could not load the server data.');
    } finally {
      window.clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      if (stillCurrent()) { pendingRefresh.current = null; setLoading(false); }
    }
  }, [accountId, addCatalogue, apply]);

  useEffect(() => {
    activeId.current = accountId;
    if (!hasServerStorage) return;
    const controller = new AbortController();
    const reload = () => { void refresh(controller.signal); };
    const visible = () => { if (!document.hidden) reload(); };
    reload();
    window.addEventListener('online', reload);
    document.addEventListener('visibilitychange', visible);
    const interval = window.setInterval(visible, 60_000);
    return () => {
      controller.abort();
      pendingRefresh.current?.abort();
      pendingRefresh.current = null;
      window.clearInterval(interval);
      window.removeEventListener('online', reload);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [accountId, refresh]);

  async function write(scope: 'public' | 'me', kind: string, id: string, payload?: object) {
    try {
      if (!accountId) throw new StorageError('Sign in to continue.', 401);
      const result = await requestStorage<Snapshot>(`${scope}/${kind}/${encodeURIComponent(id)}?compact=1`, payload
        ? { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }
        : { method: 'DELETE' }, true, accountId);
      const fullResult = await addCatalogue(result);
      apply(accountId, fullResult);
      if (accountId === activeId.current) setError('');
      return fullResult;
    } catch (failure) {
      if (failure instanceof StorageError && failure.status === 409) await refresh();
      throw failure;
    }
  }

  const current = data?.id === accountId ? data?.snapshot : undefined;
  async function loadMore() {
    if (!current?.feedNext || loadingMore) return;
    const cursor = current.feedNext;
    const revision = current.revision;
    setLoadingMore(true);
    try {
      const page = await requestStorage<{ items: Post[]; next: number | null }>(`feed?before=${cursor}`, {}, false, accountId ?? null);
      setData(previous => {
        if (!previous || previous.id !== accountId || previous.snapshot.revision !== revision || previous.snapshot.feedNext !== cursor) return previous;
        const previousPosts = new Map(previous.snapshot.posts.map(post => [post.id, post]));
        for (const post of page.items) previousPosts.set(post.id, post);
        const nextIds = [...new Set([...(previous.snapshot.feedIds ?? []), ...page.items.map(post => post.id)])];
        return { ...previous, snapshot: { ...previous.snapshot, posts: [...previousPosts.values()],
          feedNext: page.next, feedIds: nextIds } };
      });
    } catch (error) { reportStorageError(error); }
    finally { setLoadingMore(false); }
  }

  return <ServerDataContext.Provider value={{ snapshot: current, error, loading, refresh, write, loadMore, loadingMore, syncedAt }}>
    {children}
  </ServerDataContext.Provider>;
}

export function useServerData() {
  const context = useContext(ServerDataContext);
  if (!context) throw new Error('ServerDataProvider is required');
  return context;
}

export function reportStorageError(error: unknown) {
  window.dispatchEvent(new CustomEvent('nomadspace:notice', {
    detail: error instanceof Error ? error.message : 'Could not save your changes.',
  }));
}
