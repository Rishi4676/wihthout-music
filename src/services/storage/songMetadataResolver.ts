import {
  extractGdriveFileId,
  fetchDriveRangeBytes,
  getDriveAccessToken,
  isGdriveKey,
} from './googleDriveService';
import {
  cleanMusicTag,
  cleanTrackTitleForSearch,
  extractMovieFromParens,
  getId3v2HeaderSize,
  isJunkTag,
  normalizeAlbumName,
  parseId3v2Metadata,
} from '@/utils/id3Metadata';
import type { Song } from '@/types';

const CACHE_KEY = 'without_resolved_meta_v2';
const MAX_CACHE_ENTRIES = 2000;
const MISS_TTL_MS = 60 * 60 * 1000; // 1 hour
const INITIAL_ID3_BYTES = 131_072; // 128 KB
const MAX_ID3_BYTES = 2 * 1024 * 1024; // 2 MB cap
const MAX_CONCURRENT = 2;
const GAP_MS = 200;

const COMPILATION_RE =
  /\b(?:playlist|hits|best\s+of|top\s*\d+|love\s+songs|sad\s+songs|melody|melodies|collection|jukebox|non\s*stop|essential|rewind|evergreen|specials?|galatta|chill\s+beats|mood\s+mix|road\s+trip|party\s+mix|weekend)\b/i;

export interface ResolvedSongMeta {
  title?: string;
  album?: string;
  artist?: string;
  at: number;
}

const listeners = new Set<() => void>();
const memoryCache = new Map<string, ResolvedSongMeta>();
const inflightIds = new Set<string>();
const pendingQueue: Song[] = [];
let loaded = false;
let activeWorkers = 0;
let lastStartAt = 0;
let persistTimer: number | null = null;
let notifyTimer: number | null = null;

function ensureLoaded(): void {
  if (loaded) return;
  loaded = true;
  if (typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, ResolvedSongMeta>;
    const now = Date.now();
    for (const [songId, entry] of Object.entries(parsed)) {
      if (!entry || typeof entry.at !== 'number') continue;
      if (!entry.album && !entry.artist && !entry.title && now - entry.at > MISS_TTL_MS) continue;
      memoryCache.set(songId, entry);
    }
  } catch {
    // Ignore malformed cache
  }
}

function schedulePersist(): void {
  if (typeof window === 'undefined' || persistTimer !== null) return;
  persistTimer = window.setTimeout(() => {
    persistTimer = null;
    try {
      const obj: Record<string, ResolvedSongMeta> = {};
      for (const [k, v] of memoryCache.entries()) {
        obj[k] = v;
      }
      localStorage.setItem(CACHE_KEY, JSON.stringify(obj));
    } catch {
      // Ignore storage quota errors
    }
  }, 1000);
}

function scheduleNotify(): void {
  if (typeof window === 'undefined' || notifyTimer !== null) return;
  notifyTimer = window.setTimeout(() => {
    notifyTimer = null;
    listeners.forEach((fn) => fn());
  }, 350);
}

function setEntry(songId: string, entry: ResolvedSongMeta): void {
  ensureLoaded();
  if (memoryCache.has(songId)) memoryCache.delete(songId);
  memoryCache.set(songId, entry);
  while (memoryCache.size > MAX_CACHE_ENTRIES) {
    const oldest = memoryCache.keys().next().value;
    if (!oldest) break;
    memoryCache.delete(oldest);
  }
  schedulePersist();
  if (entry.album || entry.artist || entry.title) {
    scheduleNotify();
  }
}

export function subscribeResolvedMeta(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Returns whether a song is missing a real Movie/Album or Music Artist name.
 */
export function songNeedsMetaResolution(song: Pick<Song, 'title' | 'album' | 'artist'>): boolean {
  const normAlbum = normalizeAlbumName(song.album);
  const badAlbum = !song.album || song.album === 'Single' || isJunkTag(song.album) || normAlbum === 'Single';
  const badArtist = !song.artist || song.artist === 'Unknown Artist' || isJunkTag(song.artist);
  return badAlbum || badArtist || isJunkTag(song.title);
}

/**
 * Synchronously merges any locally resolved Movie/Album & Music Artist metadata onto a song
 * (ZERO Firestore reads/writes — works immediately even when Firestore daily quota is exhausted).
 */
export function getResolvedSongMeta(song: Song): { title: string; album: string; artist: string } {
  ensureLoaded();
  const cached = memoryCache.get(song.songId);
  const baseAlbum = normalizeAlbumName(song.album);
  const baseArtist = isJunkTag(song.artist) ? 'Unknown Artist' : cleanMusicTag(song.artist, 200) || 'Unknown Artist';
  const baseTitle = song.title;

  const title = cached?.title && isJunkTag(baseTitle) ? cached.title : baseTitle;
  const album =
    baseAlbum !== 'Single'
      ? baseAlbum
      : cached?.album && cached.album !== 'Single'
        ? normalizeAlbumName(cached.album)
        : 'Single';
  const artist =
    baseArtist !== 'Unknown Artist'
      ? baseArtist
      : cached?.artist && !isJunkTag(cached.artist)
        ? cached.artist
        : 'Unknown Artist';

  return { title, album, artist };
}

function normalizeCmp(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function concatBuffers(a: ArrayBuffer, b: ArrayBuffer): ArrayBuffer {
  const out = new Uint8Array(a.byteLength + b.byteLength);
  out.set(new Uint8Array(a), 0);
  out.set(new Uint8Array(b), a.byteLength);
  return out.buffer;
}

interface ItunesTrack {
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  trackTimeMillis?: number;
}

async function resolveOnline(song: Song, seedTitle: string, seedAlbum: string | null, seedArtist: string | null): Promise<{ album?: string; artist?: string } | null> {
  const cleanTitle = cleanTrackTitleForSearch(seedTitle);
  if (!cleanTitle || cleanTitle.length < 2) return null;

  const query = [cleanTitle, seedAlbum && seedAlbum !== 'Single' ? seedAlbum : seedArtist]
    .filter(Boolean)
    .join(' ');
  const normTitle = normalizeCmp(cleanTitle);
  const titleTokens = normTitle.split(' ').filter((t) => t.length >= 2);
  const normAlbum = normalizeCmp(seedAlbum);
  const normArtist = normalizeCmp(seedArtist);

  try {
    const res = await fetch(
      `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&entity=song&limit=10`
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { results?: ItunesTrack[] };
    const list = Array.isArray(data?.results) ? data.results : [];

    let bestScore = 0;
    let best: { album?: string; artist?: string } | null = null;

    for (const item of list) {
      const rTrack = normalizeCmp(item.trackName);
      if (!rTrack) continue;

      let score = 0;
      if (rTrack === normTitle) score += 10;
      else if (normTitle.length >= 3 && (rTrack.includes(normTitle) || normTitle.includes(rTrack))) {
        score += 7;
      } else if (titleTokens.length > 0) {
        const set = new Set(rTrack.split(' '));
        const hits = titleTokens.filter((t) => set.has(t) || rTrack.includes(t)).length;
        const ratio = hits / titleTokens.length;
        if (ratio < 0.6) continue;
        score += Math.round(ratio * 6);
      } else {
        continue;
      }

      const rawCol = item.collectionName || '';
      const fromMovie =
        extractMovieFromParens(item.collectionName) ||
        extractMovieFromParens(item.trackName);
      const rAlbum = normalizeCmp(fromMovie || rawCol);
      const rArtist = normalizeCmp(item.artistName);
      if (normAlbum && rAlbum && (rAlbum === normAlbum || rAlbum.includes(normAlbum) || normAlbum.includes(rAlbum))) {
        score += 6;
      }
      if (normArtist && rArtist && (rArtist === normArtist || rArtist.includes(normArtist) || normArtist.includes(rArtist))) {
        score += 5;
      }
      if (song.duration > 0 && typeof item.trackTimeMillis === 'number') {
        const diff = Math.abs(item.trackTimeMillis / 1000 - song.duration);
        if (diff <= 5) score += 5;
        else if (diff <= 15) score += 2;
      }
      // Strongly prefer the REAL movie soundtrack over random compilation playlists!
      if (/original motion picture soundtrack|soundtrack|\bost\b/i.test(rawCol)) {
        score += 6;
      } else if (fromMovie) {
        score += 5;
      } else if (COMPILATION_RE.test(rawCol)) {
        score -= 6;
      }

      if (score > bestScore) {
        bestScore = score;
        const rawAlb = fromMovie || (rawCol ? normalizeAlbumName(rawCol) : 'Single');
        const isSelfSingle =
          !fromMovie &&
          normalizeCmp(rawAlb).startsWith(normTitle) &&
          /single|mix|remix|version/i.test(rawCol);
        const isCompilation = !fromMovie && COMPILATION_RE.test(rawCol);
        const album = !isSelfSingle && !isCompilation && rawAlb !== 'Single' ? rawAlb : undefined;
        const artist = cleanMusicTag(item.artistName, 200) || undefined;
        if (album || artist) {
          best = { album, artist };
        }
      }
    }

    return bestScore >= 6 ? best : null;
  } catch {
    return null;
  }
}

async function resolveOneSong(song: Song): Promise<void> {
  const isDrive = song.storageProvider === 'gdrive' || isGdriveKey(song.r2ObjectKey);
  const isMp3 =
    song.mimeType === 'audio/mpeg' ||
    song.mimeType === 'audio/mp3' ||
    song.title.toLowerCase().endsWith('.mp3');

  let foundTitle: string | undefined;
  let foundAlbum: string | undefined;
  let foundArtist: string | undefined;

  // 1) Read embedded ID3v2 header directly from Drive MP3 (only if Drive token is active)
  if (isDrive && isMp3 && getDriveAccessToken()) {
    const fileId = extractGdriveFileId(song.r2ObjectKey);
    const first = await fetchDriveRangeBytes(fileId, 0, INITIAL_ID3_BYTES - 1, MAX_ID3_BYTES);
    if (first && first.byteLength >= 10) {
      let parsed = parseId3v2Metadata(first);
      const headerSize = getId3v2HeaderSize(first);
      if (
        headerSize &&
        headerSize > first.byteLength &&
        headerSize <= MAX_ID3_BYTES &&
        (!parsed?.album || !parsed?.artist)
      ) {
        const rest = await fetchDriveRangeBytes(fileId, first.byteLength, headerSize - 1, MAX_ID3_BYTES);
        if (rest && rest.byteLength > 0) {
          const full = parseId3v2Metadata(concatBuffers(first, rest));
          if (full) {
            parsed = {
              title: parsed?.title || full.title,
              album: parsed?.album || full.album,
              artist: parsed?.artist || full.artist,
              genre: parsed?.genre || full.genre,
              year: parsed?.year || full.year,
            };
          }
        }
      }
      if (parsed?.title) foundTitle = parsed.title;
      if (parsed?.album && parsed.album !== 'Single') foundAlbum = parsed.album;
      if (parsed?.artist) foundArtist = parsed.artist;
    }
  }

  // 2) Online fallback if movie/album or artist is still missing
  const curAlbum = normalizeAlbumName(foundAlbum || song.album);
  const curArtist =
    foundArtist || (isJunkTag(song.artist) ? null : cleanMusicTag(song.artist, 200));

  if (curAlbum === 'Single' || !curArtist) {
    const online = await resolveOnline(
      song,
      foundTitle || song.title,
      curAlbum !== 'Single' ? curAlbum : null,
      curArtist
    );
    if (online) {
      if (curAlbum === 'Single' && online.album) foundAlbum = online.album;
      if (!curArtist && online.artist) foundArtist = online.artist;
    }
  }

  setEntry(song.songId, {
    ...(foundTitle ? { title: foundTitle } : {}),
    ...(foundAlbum ? { album: foundAlbum } : {}),
    ...(foundArtist ? { artist: foundArtist } : {}),
    at: Date.now(),
  });
}

function pumpQueue(): void {
  while (activeWorkers < MAX_CONCURRENT && pendingQueue.length > 0) {
    const song = pendingQueue.shift();
    if (!song) break;
    activeWorkers += 1;
    const wait = Math.max(0, lastStartAt + GAP_MS - Date.now());
    window.setTimeout(() => {
      lastStartAt = Date.now();
      void resolveOneSong(song)
        .catch(() => undefined)
        .finally(() => {
          inflightIds.delete(song.songId);
          activeWorkers -= 1;
          pumpQueue();
        });
    }, wait);
  }
}

/**
 * Queues songs missing movie/album or music artist tags for quiet background resolution
 * (deduplicated, rate-limited, cached in localStorage — ZERO Firestore usage!).
 */
export function queueSongMetadataResolution(songs: Song[], maxPerBatch = 120): void {
  ensureLoaded();
  const now = Date.now();
  let queued = 0;
  for (const song of songs) {
    if (queued >= maxPerBatch) break;
    if (!songNeedsMetaResolution(song)) continue;
    if (inflightIds.has(song.songId)) continue;
    const existing = memoryCache.get(song.songId);
    if (existing) {
      if (existing.album && existing.artist) continue;
      if (now - existing.at < MISS_TTL_MS) continue;
    }
    inflightIds.add(song.songId);
    pendingQueue.push(song);
    queued += 1;
  }
  pumpQueue();
}
