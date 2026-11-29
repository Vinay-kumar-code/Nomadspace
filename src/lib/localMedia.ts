import { hasServerStorage, requestStorage, StorageError } from './serverStorage';
import { normalizeMediaFile } from './storyDrafts';

// Local previews keep binary uploads in IndexedDB.
function openMediaDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('safarnama-media', 2);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains('files')) request.result.createObjectStore('files');
      if (!request.result.objectStoreNames.contains('drafts')) request.result.createObjectStore('drafts');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export type DraftAttachments = { files: File[]; uploaded: { url: string; savedAt: number }[]; cover?: File };

export async function readDraftAttachments(account: string, format: string): Promise<DraftAttachments | undefined> {
  const db = await openMediaDB();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction('drafts').objectStore('drafts').get(account + ':' + format);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}

export async function writeDraftAttachments(account: string, format: string, draft?: DraftAttachments) {
  const db = await openMediaDB();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction('drafts', 'readwrite');
      const key = account + ':' + format;
      if (draft?.files.length) transaction.objectStore('drafts').put(draft, key);
      else transaction.objectStore('drafts').delete(key);
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
    });
  } finally { db.close(); }
}
export async function storeMedia(file: File): Promise<string> {
  const prepared = normalizeMediaFile(file, true);
  if (hasServerStorage) {
    const body = new FormData();
    body.append('file', prepared, prepared.name || 'upload');
    try {
      const result = await requestStorage<{ url: string }>('upload', {
        method: 'POST', body,
      }, true);
      return result.url;
    } catch (error) {
      if (error instanceof StorageError && error.status === 404) {
        const fallback = await requestStorage<{ url: string }>('media', {
          method: 'POST', headers: { 'Content-Type': prepared.type }, body: prepared,
        }, true);
        return fallback.url;
      }
      throw error;
    }
  }
  const db = await openMediaDB();
  const id = crypto.randomUUID();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction('files', 'readwrite');
      transaction.objectStore('files').put(file, id);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
    return `local-media:${id}`;
  } finally { db.close(); }
}
export async function loadMedia(source: string): Promise<Blob | undefined> {
  const db = await openMediaDB();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction('files').objectStore('files').get(source.slice('local-media:'.length));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}
export async function removeMedia(source: string): Promise<void> {
  const upload = /^\/media\/uploads\/([a-f\d-]{36})$/i.exec(source);
  if (upload && hasServerStorage) {
    await requestStorage(`media/${upload[1]}`, { method: 'DELETE' }, true);
    return;
  }
  if (!source.startsWith('local-media:')) return;
  const db = await openMediaDB();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction('files', 'readwrite');
      transaction.objectStore('files').delete(source.slice('local-media:'.length));
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
    });
  } finally { db.close(); }
}
