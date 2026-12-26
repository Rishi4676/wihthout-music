import { getSignedArtworkUrl } from './apiClient';
import {
  fetchDriveArtworkBlobUrl,
  fetchDriveRangeBytes,
  getDriveAccessToken,
  isGdriveKey,
  tryGetDriveTokenSilently,
} from './googleDriveService';
import { getCachedStreamUrl } from '@/services/music/streamUrlCache';
import {
  extractRawEmbeddedArtwork,
  getRequiredId3HeaderBytes,
} from '@/utils/extractArtwork';
import { cleanMusicTag } from '@/utils/id3Metadata';
import type { Song } from '@/types';

// In-memory-only short-lived URL cache for album/playlist artwork (NOT audio).
// Cleared on logout or page reload.
interface CacheEntry {
  url: string;
  expiresAt: number;
}

export type SongArtworkTarget = Pick<
  Song,
  'songId' | 'title' | 'artist' | 'album' | 'r2ObjectKey' | 'artworkObjectKey' | 'storageProvider'
>;

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<string | null>>();

// Bounded LRU cache for embedded cover art extracted from audio file headers (blob URLs)
const MAX_EMBEDDED_CACHE = 150;
const INITIAL_HEADER_BYTES = 262_144; // 256 KB
const MAX_ID3_HEADER_BYTES = 2 * 1024 * 1024; // 2 MB cap
const embeddedCache = new Map<string, string>();
const embeddedMisses = new Set<string>();
const embeddedInflight = new Map<string, Promise<string | null>>();

// Lightweight cache for public online cover URLs (stores ONLY https URL strings, never blobs/audio)
const ONLINE_CACHE_KEY = 'without_online_artwork_v1';
const MAX_ONLINE_CACHE = 500;
const ONLINE_MISS_TTL_MS = 24 * 60 * 60 * 1000; // 24h
const ONLINE_CONCURRENCY = 2;
const ONLINE_GAP_MS = 180;

interface OnlineCacheRecord {
  url: string | null;
  at: number;
}

let onlineCacheLoaded = false;
const onlineCache = new Map<string, OnlineCacheRecord>();
const onlineInflight = new Map<string, Promise<string | null>>();
let activeOnlineRequests = 0;
let lastOnlineStart = 0;
const onlineWaitQueue: Array<() => void> = [];
let onlinePersistTimer: number | null = null;

function loadOnlineCache(): void {
  if (onlineCacheLoaded) return;
  onlineCacheLoaded = true;
  if (typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem(ONLINE_CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, OnlineCacheRecord>;
    const now = Date.now();
    for (const [key, entry] of Object.entries(parsed)) {
      if (!entry || typeof entry.at !== 'number') continue;
      if (entry.url === null && now - entry.at > ONLINE_MISS_TTL_MS) continue;
      if (entry.url && !entry.url.startsWith('https://')) continue;
      onlineCache.set(key, entry);
    }
  } catch {
    // Ignore malformed local cache
  }
}

function scheduleOnlineCachePersist(): void {
  if (typeof window === 'undefined' || onlinePersistTimer !== null) return;
  onlinePersistTimer = window.setTimeout(() => {
    onlinePersistTimer = null;
    try {
      const obj: Record<string, OnlineCacheRecord> = {};
      for (const [k, v] of onlineCache.entries()) {
        obj[k] = v;
      }
      localStorage.setItem(ONLINE_CACHE_KEY, JSON.stringify(obj));
    } catch {
      // Ignore storage quota errors
    }
  }, 800);
}

function setOnlineCacheEntry(key: string, url: string | null): void {
  loadOnlineCache();
  if (onlineCache.has(key)) onlineCache.delete(key);
  onlineCache.set(key, { url, at: Date.now() });
  while (onlineCache.size > MAX_ONLINE_CACHE) {
    const oldest = onlineCache.keys().next().value;
    if (!oldest) break;
    onlineCache.delete(oldest);
  }
  scheduleOnlineCachePersist();
}

function runWithOnlineSlot<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const launch = () => {
      const wait = Math.max(0, lastOnlineStart + ONLINE_GAP_MS - Date.now());
      activeOnlineRequests += 1;
      window.setTimeout(() => {
        lastOnlineStart = Date.now();
        task()
          .then(resolve, reject)
          .finally(() => {
            activeOnlineRequests -= 1;
            const next = onlineWaitQueue.shift();
            if (next) next();
          });
      }, wait);
    };
    if (activeOnlineRequests < ONLINE_CONCURRENCY) launch();
    else onlineWaitQueue.push(launch);
  });
}

function setEmbeddedCacheEntry(key: string, url: string): void {
  if (embeddedCache.has(key)) embeddedCache.delete(key);
  embeddedCache.set(key, url);
  while (embeddedCache.size > MAX_EMBEDDED_CACHE) {
    const oldest = embeddedCache.keys().next().value;
    if (!oldest) break;
    const oldUrl = embeddedCache.get(oldest);
    if (oldUrl) URL.revokeObjectURL(oldUrl);
    embeddedCache.delete(oldest);
  }
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.byteLength + b.byteLength);
  out.set(a, 0);
  out.set(b, a.byteLength);
  return out;
}

async function fetchHttpRangeBytes(
  url: string,
  start: number,
  end: number,
  maxBytes = MAX_ID3_HEADER_BYTES
): Promise<ArrayBuffer | null> {
  if (start < 0 || end < start || end - start + 1 > maxBytes) return null;
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Range: `bytes=${start}-${end}` },
    });
    if (res.status === 206) {
      return await res.arrayBuffer();
    }
    if (res.ok) {
      const len = Number(res.headers.get('content-length') || 0);
      if (len > 0 && len <= maxBytes) {
        return await res.arrayBuffer();
      }
      void res.body?.cancel().catch(() => undefined);
      return null;
    }
    return null;
  } catch {
    return null;
  }
}

async function extractEmbeddedFromRange(
  cacheKey: string,
  fetchRange: (start: number, end: number) => Promise<ArrayBuffer | null>,
  canRecordMiss: boolean
): Promise<string | null> {
  const cached = embeddedCache.get(cacheKey);
  if (cached) return cached;
  if (embeddedMisses.has(cacheKey)) return null;

  const pending = embeddedInflight.get(cacheKey);
  if (pending) return pending;

  const promise = (async (): Promise<string | null> => {
    const firstBuf = await fetchRange(0, INITIAL_HEADER_BYTES - 1);
    if (!firstBuf || firstBuf.byteLength < 10) {
      return null;
    }

    const firstBytes = new Uint8Array(firstBuf);
    let artFile = extractRawEmbeddedArtwork(firstBytes);

    if (!artFile) {
      const needed = getRequiredId3HeaderBytes(firstBytes);
      if (needed && needed > firstBytes.byteLength && needed <= MAX_ID3_HEADER_BYTES) {
        const restBuf = await fetchRange(firstBytes.byteLength, needed - 1);
        if (restBuf && restBuf.byteLength > 0) {
          const combined = concatBytes(firstBytes, new Uint8Array(restBuf));
          artFile = extractRawEmbeddedArtwork(combined);
        }
      }
    }

    if (artFile) {
      const blobUrl = URL.createObjectURL(artFile);
      setEmbeddedCacheEntry(cacheKey, blobUrl);
      return blobUrl;
    }

    if (canRecordMiss) {
      embeddedMisses.add(cacheKey);
    }
    return null;
  })()
    .catch(() => null)
    .finally(() => {
      embeddedInflight.delete(cacheKey);
    });

  embeddedInflight.set(cacheKey, promise);
  return promise;
}

function normalizeMatchText(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanSearchPart(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const stripped = raw
    .replace(/\.(mp3|wav|flac|m4a|aac|ogg|opus)$/i, '')
    .replace(/__\d{10,14}$/, '')
    .replace(/\(from\s+["']?([^"')]+)["']?\)/gi, '$1')
    .replace(/\((?:original motion picture soundtrack|ost|tamil|hindi|telugu|malayalam|kannada|audio|video)\)/gi, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .trim();
  const cleaned = cleanMusicTag(stripped, 120);
  if (!cleaned) return null;
  if (/^(untitled|untitled track|track\s*\d+|audio\s*\d+|single|unknown|unknown artist|various artists)$/i.test(cleaned)) {
    return null;
  }
  return cleaned;
}

interface ItunesResult {
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  artworkUrl100?: string;
  artworkUrl60?: string;
}

function upgradeArtworkUrl(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  const secure = rawUrl.replace(/^http:\/\//i, 'https://');
  if (!secure.startsWith('https://')) return null;
  return secure.replace(/\/\d+x\d+bb(?=[./?]|$)/, '/600x600bb');
}

function scoreItunesResult(
  item: ItunesResult,
  normTitle: string,
  titleTokens: string[],
  normAlbum: string,
  normArtist: string
): number {
  const rTrack = normalizeMatchText(item.trackName);
  const rAlbum = normalizeMatchText(item.collectionName);
  const rArtist = normalizeMatchText(item.artistName);
  if (!rTrack) return -1;

  let score = 0;
  if (rTrack === normTitle) {
    score += 10;
  } else if (normTitle.length >= 3 && (rTrack.includes(normTitle) || normTitle.includes(rTrack))) {
    score += 7;
  } else if (titleTokens.length > 0) {
    const trackTokens = new Set(rTrack.split(' '));
    let matched = 0;
    for (const tok of titleTokens) {
      if (trackTokens.has(tok) || rTrack.includes(tok)) matched += 1;
    }
    const ratio = matched / titleTokens.length;
    if (ratio < 0.5) return -1;
    score += Math.round(ratio * 6);
  } else {
    return -1;
  }

  if (normAlbum) {
    if (rAlbum === normAlbum) score += 6;
    else if (rAlbum.includes(normAlbum) || normAlbum.includes(rAlbum)) score += 4;
  }
  if (normArtist) {
    if (rArtist === normArtist) score += 5;
    else if (rArtist.includes(normArtist) || normArtist.includes(rArtist)) score += 3;
  }

  return score;
}

async function queryItunesCover(
  term: string,
  normTitle: string,
  titleTokens: string[],
  normAlbum: string,
  normArtist: string
): Promise<string | null> {
  try {
    const url = `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=music&entity=song&limit=5`;
    const res = await fetch(url, { method: 'GET' });
    if (!res.ok) return null;
    const data = (await res.json()) as { results?: ItunesResult[] };
    const results = Array.isArray(data?.results) ? data.results : [];
    let bestScore = 0;
    let bestUrl: string | null = null;
    for (const item of results) {
      const candidate = upgradeArtworkUrl(item.artworkUrl100 || item.artworkUrl60);
      if (!candidate) continue;
      const score = scoreItunesResult(item, normTitle, titleTokens, normAlbum, normArtist);
      if (score > bestScore) {
        bestScore = score;
        bestUrl = candidate;
      }
    }
    return bestScore >= 4 ? bestUrl : null;
  } catch {
    return null;
  }
}

async function fetchOnlineSongArtwork(song: SongArtworkTarget): Promise<string | null> {
  loadOnlineCache();
  const title = cleanSearchPart(song.title);
  if (!title) return null;
  const album = cleanSearchPart(song.album);
  const artist = cleanSearchPart(song.artist);

  const normTitle = normalizeMatchText(title);
  if (!normTitle || normTitle.length < 2) return null;
  const normAlbum = normalizeMatchText(album);
  const normArtist = normalizeMatchText(artist);
  const cacheKey = `${normTitle}|${normAlbum}|${normArtist}`;

  const cached = onlineCache.get(cacheKey);
  if (cached) {
    if (cached.url) return cached.url;
    if (Date.now() - cached.at < ONLINE_MISS_TTL_MS) return null;
  }

  const pending = onlineInflight.get(cacheKey);
  if (pending) return pending;

  const titleTokens = normTitle.split(' ').filter((t) => t.length >= 2);
  const primaryQuery = [title, album || artist].filter(Boolean).join(' ');
  const fallbackQuery =
    album && artist ? [title, artist].join(' ') : album || artist ? title : null;

  const promise = runWithOnlineSlot(async () => {
    let found = await queryItunesCover(primaryQuery, normTitle, titleTokens, normAlbum, normArtist);
    if (!found && fallbackQuery && fallbackQuery !== primaryQuery) {
      found = await queryItunesCover(fallbackQuery, normTitle, titleTokens, normAlbum, normArtist);
    }
    setOnlineCacheEntry(cacheKey, found);
    return found;
  })
    .catch(() => null)
    .finally(() => {
      onlineInflight.delete(cacheKey);
    });

  onlineInflight.set(cacheKey, promise);
  return promise;
}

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

/**
 * Resolves a song's cover image safely without affecting playback or existing artwork:
 * 1) Existing uploaded artwork (`artworkObjectKey` on B2 or Google Drive)
 * 2) Embedded cover art extracted from the song's header bytes (ID3v2 / FLAC / MP4) via Range
 * 3) Free online album art lookup fallback (iTunes Search API HTTPS cover URL, cached)
 */
export async function resolveSongArtworkUrl(
  song: SongArtworkTarget,
  getIdToken: (force?: boolean) => Promise<string>
): Promise<string | null> {
  // 1) Existing uploaded cover art
  if (song.artworkObjectKey) {
    const existing = await resolveArtworkUrl(song.artworkObjectKey, getIdToken);
    if (existing) return existing;
  }

  // 2) Embedded cover art from the song file itself (header Range only — zero full downloads)
  const isDrive = song.storageProvider === 'gdrive' || isGdriveKey(song.r2ObjectKey);
  if (isDrive && song.r2ObjectKey) {
    const hasToken = Boolean(getDriveAccessToken() || (await tryGetDriveTokenSilently(false)));
    if (hasToken) {
      const embedded = await extractEmbeddedFromRange(
        `drv:${song.r2ObjectKey}`,
        (start, end) => fetchDriveRangeBytes(song.r2ObjectKey, start, end),
        true
      );
      if (embedded) return embedded;
    }
  } else if (song.songId) {
    const cachedStream = getCachedStreamUrl(song.songId);
    if (cachedStream?.url) {
      const embedded = await extractEmbeddedFromRange(
        `b2:${song.songId}`,
        (start, end) => fetchHttpRangeBytes(cachedStream.url, start, end),
        true
      );
      if (embedded) return embedded;
    }
  }

  // 3) Online cover art lookup fallback (cached HTTPS URL)
  return fetchOnlineSongArtwork(song);
}

export function clearArtworkUrlCache(): void {
  cache.clear();
  inflight.clear();
  embeddedCache.forEach((url) => URL.revokeObjectURL(url));
  embeddedCache.clear();
  embeddedMisses.clear();
  embeddedInflight.clear();
  onlineInflight.clear();
}
