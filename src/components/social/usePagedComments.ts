import { useEffect, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useServerData, type TravelComment } from '../../context/ServerDataContext';
import { requestStorage, StorageError } from '../../lib/serverStorage';

interface Page { items: TravelComment[]; next: number | null }

export function usePagedComments(postId: string, local: TravelComment[]) {
  const { user } = useAuth();
  const { snapshot } = useServerData();
  const paged = snapshot?.feedNext !== undefined;
  const [page, setPage] = useState<Page>();
  const [error, setError] = useState('');
  const [loadingMore, setLoadingMore] = useState(false);
  const [retry, setRetry] = useState(0);
  const getPage = (signal?: AbortSignal, before?: number) => requestStorage<Page>(
    `stories/${postId}/comments${before == null ? '' : `?before=${before}`}`, { signal }, false, user?.id ?? null
  );
  useEffect(() => {
    if (!paged) return;
    const controller = new AbortController();
    void getPage(controller.signal).then(result => {
      if (!controller.signal.aborted) { setPage(result); setError(''); }
    }, failure => {
      if (!controller.signal.aborted) {
        if (failure instanceof StorageError && failure.status === 404) setPage({ items: [], next: null });
        setError(failure instanceof Error ? failure.message : 'Could not load comments.');
      }
    });
    return () => controller.abort();
  }, [paged, postId, snapshot?.revision, user?.id, retry]);
  async function more() {
    if (!page?.next || loadingMore) return;
    setLoadingMore(true);
    try {
      const next = await getPage(undefined, page.next);
      setPage(previous => previous === page ? { items: [...page.items, ...next.items], next: next.next } : previous);
      setError('');
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not load more comments.'); }
    finally { setLoadingMore(false); }
  }
  return { comments: paged ? page?.items ?? [] : local, loading: paged && !page && !error,
    error, hasMore: !!page?.next, loadingMore, more, retry: () => setRetry(value => value + 1) };
}
