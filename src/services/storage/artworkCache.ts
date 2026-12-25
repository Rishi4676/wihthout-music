import { getSignedArtworkUrl } from './apiClient';
import { fetchDriveArtworkBlobUrl, isGdriveKey } from './googleDriveService';

// In-memory-only short-lived URL cache for album/playlist artwork (NOT audio).
// Cleared on logout or page reload.
interface CacheEntry {
  url: string;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<string | null>>();

export async function resolveArtworkUrl(
  objectKey: string | null | undefined,
  getIdToken: (force?: boolean) => Promise<string>
): Promise<string | null> {
  if (!objectKey) return null;

  if (isGdriveKey(objectKey)) {
    return fetchDriveArtworkBlobUrl(objectKey);
  }

  const existing = cache.get(objectKey);
  if (existing && existing.expiresAt - 60_000 > Date.now()) {
    return existing.url;
  }

  const pending = inflight.get(objectKey);
  if (pending) return pending;

  const promise = getSignedArtworkUrl(getIdToken, objectKey)
    .then((res) => {
      cache.set(objectKey, { url: res.url, expiresAt: res.expiresAt });
      return res.url;
    })
    .catch(() => null)
    .finally(() => {
      inflight.delete(objectKey);
    });

  inflight.set(objectKey, promise);
  return promise;
}

export function clearArtworkUrlCache(): void {
  cache.clear();
  inflight.clear();
}
