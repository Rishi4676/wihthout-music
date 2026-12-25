import { getBatchSignedStreamUrls, getSignedStreamUrl } from '@/services/storage/apiClient';
import type { SignedUrlResponse } from '@/types';

// Pure in-memory cache of short-lived signed playback URLs (NO audio bytes, NO localStorage/IndexedDB).
// Eliminates the Worker + Firestore round-trip delay when clicking Play, Prev, Next, or hovering.
const REFRESH_SAFETY_MARGIN_MS = 90_000; // Refresh if < 90s remaining

const cache = new Map<string, SignedUrlResponse>();
const inflight = new Map<string, Promise<SignedUrlResponse>>();

export function getCachedStreamUrl(songId: string): SignedUrlResponse | null {
  const entry = cache.get(songId);
  if (!entry) return null;
  if (entry.expiresAt - REFRESH_SAFETY_MARGIN_MS <= Date.now()) {
    cache.delete(songId);
    return null;
  }
  return entry;
}

export async function fetchStreamUrlCached(
  songId: string,
  getIdToken: (force?: boolean) => Promise<string>,
  forceRefresh = false
): Promise<SignedUrlResponse> {
  if (!forceRefresh) {
    const hit = getCachedStreamUrl(songId);
    if (hit) return hit;

    const pending = inflight.get(songId);
    if (pending) return pending;
  }

  const req = getSignedStreamUrl(getIdToken, songId)
    .then((res) => {
      cache.set(songId, res);
      return res;
    })
    .finally(() => {
      inflight.delete(songId);
    });

  inflight.set(songId, req);
  return req;
}

export async function prefetchStreamUrls(
  songIds: string[],
  getIdToken: (force?: boolean) => Promise<string>
): Promise<void> {
  const missing = Array.from(new Set(songIds)).filter(
    (id) => !getCachedStreamUrl(id) && !inflight.has(id)
  );
  if (missing.length === 0) return;

  try {
    const batch = await getBatchSignedStreamUrls(getIdToken, missing.slice(0, 20));
    for (const [songId, signed] of Object.entries(batch)) {
      if (signed?.url && signed?.expiresAt) {
        cache.set(songId, signed);
      }
    }
  } catch {
    // Silent background prefetch failure — actual play will retry cleanly
  }
}

export function invalidateStreamUrl(songId: string): void {
  cache.delete(songId);
  inflight.delete(songId);
}

export function clearStreamUrlCache(): void {
  cache.clear();
  inflight.clear();
}
