import { cleanMusicTag } from '@/utils/id3Metadata';
import type { Song } from '@/types';

export interface LyricLine {
  timeSec: number;
  text: string;
}

export interface SongLyrics {
  source: 'lrclib';
  synced: boolean;
  lines: LyricLine[];
  plainText: string | null;
  trackName?: string;
  artistName?: string;
  fetchedAt: number;
}

interface LrclibRecord {
  id?: number;
  trackName?: string;
  artistName?: string;
  albumName?: string;
  duration?: number;
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
}

const LYRICS_CACHE_KEY = 'without_lyrics_cache_v2';
const MAX_CACHE_ENTRIES = 160;
const MISS_TTL_MS = 15 * 60 * 1000; // 15 min so retries/fixes never stay stuck on "not found"

const memoryCache = new Map<string, SongLyrics | null>();
const cacheTimestamps = new Map<string, number>();
const inflight = new Map<string, Promise<SongLyrics | null>>();
let storageLoaded = false;

function loadCacheFromStorage(): void {
  if (storageLoaded) return;
  storageLoaded = true;
  if (typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem(LYRICS_CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, { data: SongLyrics | null; at: number }>;
    const now = Date.now();
    for (const [key, entry] of Object.entries(parsed)) {
      if (!entry || typeof entry.at !== 'number') continue;
      if (entry.data === null && now - entry.at > MISS_TTL_MS) continue;
      memoryCache.set(key, entry.data);
      cacheTimestamps.set(key, entry.at);
    }
  } catch {
    // Ignore malformed cache
  }
}

function saveCacheToStorage(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const obj: Record<string, { data: SongLyrics | null; at: number }> = {};
    for (const [k, v] of memoryCache.entries()) {
      obj[k] = { data: v, at: cacheTimestamps.get(k) || Date.now() };
    }
    localStorage.setItem(LYRICS_CACHE_KEY, JSON.stringify(obj));
  } catch {
    // Ignore storage quota errors
  }
}

function setCached(key: string, data: SongLyrics | null): void {
  if (memoryCache.has(key)) memoryCache.delete(key);
  memoryCache.set(key, data);
  cacheTimestamps.set(key, Date.now());
  while (memoryCache.size > MAX_CACHE_ENTRIES) {
    const oldest = memoryCache.keys().next().value;
    if (!oldest) break;
    memoryCache.delete(oldest);
    cacheTimestamps.delete(oldest);
  }
  saveCacheToStorage();
}

export function parseLrcLyrics(lrc: string): LyricLine[] {
  const lines: LyricLine[] = [];
  const rawLines = lrc.split(/\r?\n/);
  const tagRe = /\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

  for (const raw of rawLines) {
    const matches = Array.from(raw.matchAll(tagRe));
    if (matches.length === 0) continue;
    const text = raw.replace(tagRe, '').trim();
    if (!text) continue;
    for (const m of matches) {
      const mins = Number(m[1] || 0);
      const secs = Number(m[2] || 0);
      const fracRaw = m[3] || '0';
      const frac =
        fracRaw.length === 3
          ? Number(fracRaw) / 1000
          : fracRaw.length === 2
            ? Number(fracRaw) / 100
            : Number(fracRaw) / 10;
      lines.push({ timeSec: mins * 60 + secs + frac, text });
    }
  }

  lines.sort((a, b) => a.timeSec - b.timeSec);
  return lines;
}

function cleanField(raw: string | null | undefined): string {
  if (!raw) return '';
  const stripped = raw
    .replace(/\.(mp3|wav|flac|m4a|aac|ogg|opus)$/i, '')
    .replace(/__\d{10,14}$/, '')
    .replace(/^\d{1,3}\s*[.\-–_]\s*/, '')
    // Remove download duplicate markers like "(1)", "(2)", "[1]", "- copy"
    .replace(/\s*[\[(]\s*\d{1,2}\s*[\])]\s*$/g, '')
    .replace(/\s*[-–—]\s*copy\s*$/gi, '')
    .replace(/\(from\s+["'“”]?([^"'“”)]+)["'“”]?\)/gi, ' ')
    .replace(/[\[(](?:original motion picture soundtrack|ost|remix|audio|lyric\s*video|official\s*(?:music\s*)?video|full\s*video\s*song|hq|hd|320\s*k(?:bps)?|128\s*k(?:bps)?|tamil|hindi|telugu|malayalam|kannada|masstamilan|starmusiq|isaimini)[^)\]]*[\])]/gi, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    // Turn hyphenated/underscored filenames like "Engadi-Porandha (1)" -> "Engadi Porandha"
    .replace(/[_-]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  const cleaned = cleanMusicTag(stripped, 120) || '';
  if (/^(untitled|unknown|unknown artist|single|various artists|<unknown>)$/i.test(cleaned)) {
    return '';
  }
  return cleaned;
}

function buildLyricsFromRecord(rec: LrclibRecord): SongLyrics | null {
  if (rec.syncedLyrics && rec.syncedLyrics.trim()) {
    const parsed = parseLrcLyrics(rec.syncedLyrics);
    if (parsed.length > 0) {
      return {
        source: 'lrclib',
        synced: true,
        lines: parsed,
        plainText: rec.plainLyrics || null,
        trackName: rec.trackName,
        artistName: rec.artistName,
        fetchedAt: Date.now(),
      };
    }
  }
  if (rec.plainLyrics && rec.plainLyrics.trim()) {
    const lines = rec.plainLyrics
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((text) => ({ timeSec: -1, text }));
    if (lines.length > 0) {
      return {
        source: 'lrclib',
        synced: false,
        lines,
        plainText: rec.plainLyrics.trim(),
        trackName: rec.trackName,
        artistName: rec.artistName,
        fetchedAt: Date.now(),
      };
    }
  }
  return null;
}

function pickBestRecord(records: LrclibRecord[], normTitle: string, durationSec: number): LrclibRecord | null {
  let best: LrclibRecord | null = null;
  let bestScore = -1;
  for (const r of records) {
    if (!r.syncedLyrics && !r.plainLyrics) continue;
    const rTitle = (r.trackName || '').toLowerCase();
    let score = 0;
    if (r.syncedLyrics) score += 8;
    if (rTitle === normTitle) score += 10;
    else if (normTitle && (rTitle.includes(normTitle) || normTitle.includes(rTitle))) score += 5;
    if (durationSec > 0 && typeof r.duration === 'number') {
      const diff = Math.abs(r.duration - durationSec);
      if (diff <= 5) score += 5;
      else if (diff <= 15) score += 2;
    }
    if (score > bestScore) {
      bestScore = score;
      best = r;
    }
  }
  return best;
}

export async function fetchSongLyrics(
  song: Pick<Song, 'songId' | 'title' | 'artist' | 'album' | 'duration'>,
  forceRefresh = false
): Promise<SongLyrics | null> {
  loadCacheFromStorage();
  const title = cleanField(song.title);
  if (!title) return null;
  const artist = cleanField(song.artist);
  const album = cleanField(song.album);
  const normTitle = title.toLowerCase();
  const cacheKey = `${normTitle}|${artist.toLowerCase()}|${album.toLowerCase()}`;

  if (!forceRefresh && memoryCache.has(cacheKey)) {
    const cached = memoryCache.get(cacheKey) ?? null;
    const at = cacheTimestamps.get(cacheKey) || 0;
    if (cached || Date.now() - at < MISS_TTL_MS) {
      return cached;
    }
  }

  const pending = inflight.get(cacheKey);
  if (pending) return pending;

  const promise = (async (): Promise<SongLyrics | null> => {
    // 1) Exact match via LRCLIB /api/get when artist is known
    if (artist) {
      const params = new URLSearchParams({
        track_name: title,
        artist_name: artist,
      });
      if (album) params.set('album_name', album);
      if (song.duration > 0) params.set('duration', String(Math.round(song.duration)));
      try {
        const res = await fetch(`https://lrclib.net/api/get?${params.toString()}`, {
          method: 'GET',
        });
        if (res.ok) {
          const rec = (await res.json()) as LrclibRecord;
          const built = buildLyricsFromRecord(rec);
          if (built) {
            setCached(cacheKey, built);
            return built;
          }
        }
      } catch {
        // Fall through to search
      }
    }

    // 2) Flexible multi-step search fallback (works for Tamil/film/hyphenated/remix songs!)
    const titleWords = title.split(/\s+/).filter((w) => w.length >= 2);
    const shortTitle = titleWords.length > 3 ? titleWords.slice(0, 3).join(' ') : '';
    const veryShortTitle = titleWords.length > 2 ? titleWords.slice(0, 2).join(' ') : '';
    const queries = [
      [title, album || artist].filter(Boolean).join(' '),
      artist && album ? [title, artist].join(' ') : '',
      title,
      shortTitle,
      veryShortTitle,
    ].filter((q, idx, arr) => q && q.length >= 2 && arr.indexOf(q) === idx);

    for (const q of queries) {
      try {
        const res = await fetch(
          `https://lrclib.net/api/search?q=${encodeURIComponent(q)}`,
          { method: 'GET' }
        );
        if (!res.ok) continue;
        const list = (await res.json()) as LrclibRecord[];
        if (!Array.isArray(list) || list.length === 0) continue;
        const best = pickBestRecord(list, normTitle, song.duration || 0);
        if (best) {
          const built = buildLyricsFromRecord(best);
          if (built) {
            setCached(cacheKey, built);
            return built;
          }
        }
      } catch {
        // Try next query
      }
    }

    setCached(cacheKey, null);
    return null;
  })().finally(() => {
    inflight.delete(cacheKey);
  });

  inflight.set(cacheKey, promise);
  return promise;
}
