import { doc, writeBatch } from 'firebase/firestore';
import { getFirebaseDb } from '@/services/firebase/config';
import {
  ensureDriveToken,
  extractGdriveFileId,
  isGdriveKey,
} from './googleDriveService';
import { sanitizeSongField } from '@/services/firestore/db';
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

export interface MetadataFixProgress {
  scanned: number;
  total: number;
  updated: number;
}

const INITIAL_ID3_BYTES = 131_072; // 128 KB
const MAX_ID3_BYTES = 2 * 1024 * 1024; // 2 MB cap (reads past large APIC cover frames!)
const ONLINE_GAP_MS = 220;

interface ItunesTrack {
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  primaryGenreName?: string;
  trackTimeMillis?: number;
}

function normalizeCmp(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function concatArrayBuffers(a: ArrayBuffer, b: ArrayBuffer): ArrayBuffer {
  const out = new Uint8Array(a.byteLength + b.byteLength);
  out.set(new Uint8Array(a), 0);
  out.set(new Uint8Array(b), a.byteLength);
  return out.buffer;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => window.setTimeout(r, ms));
}

async function lookupMovieAndArtistOnline(params: {
  title: string;
  album: string | null;
  artist: string | null;
  durationSec: number;
  cache: Map<string, { album: string | null; artist: string | null; genre: string | null } | null>;
}): Promise<{ album: string | null; artist: string | null; genre: string | null } | null> {
  const searchTitle = cleanTrackTitleForSearch(params.title);
  if (!searchTitle || searchTitle.length < 2) return null;

  const searchAlbum =
    params.album && params.album !== 'Single' && !isJunkTag(params.album)
      ? normalizeAlbumName(params.album)
      : null;
  const searchArtist =
    params.artist && !isJunkTag(params.artist) ? cleanMusicTag(params.artist, 100) : null;

  const term = [searchTitle, searchAlbum && searchAlbum !== 'Single' ? searchAlbum : searchArtist]
    .filter(Boolean)
    .join(' ');
  const cacheKey = normalizeCmp(term);
  if (!cacheKey) return null;
  if (params.cache.has(cacheKey)) return params.cache.get(cacheKey) ?? null;

  const normTitle = normalizeCmp(searchTitle);
  const titleTokens = normTitle.split(' ').filter((t) => t.length >= 2);
  const normAlbum = normalizeCmp(searchAlbum);
  const normArtist = normalizeCmp(searchArtist);

  try {
    await sleep(ONLINE_GAP_MS);
    const res = await fetch(
      `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=music&entity=song&limit=5`,
      { method: 'GET' }
    );
    if (!res.ok) {
      params.cache.set(cacheKey, null);
      return null;
    }
    const data = (await res.json()) as { results?: ItunesTrack[] };
    const results = Array.isArray(data?.results) ? data.results : [];

    let bestScore = 0;
    let best: { album: string | null; artist: string | null; genre: string | null } | null = null;

    for (const item of results) {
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

      const rAlbum = normalizeCmp(item.collectionName);
      const rArtist = normalizeCmp(item.artistName);
      if (normAlbum && rAlbum && (rAlbum === normAlbum || rAlbum.includes(normAlbum) || normAlbum.includes(rAlbum))) {
        score += 6;
      }
      if (normArtist && rArtist && (rArtist === normArtist || rArtist.includes(normArtist) || normArtist.includes(rArtist))) {
        score += 5;
      }
      if (params.durationSec > 0 && typeof item.trackTimeMillis === 'number') {
        const diff = Math.abs(item.trackTimeMillis / 1000 - params.durationSec);
        if (diff <= 5) score += 5;
        else if (diff <= 15) score += 2;
      }

      if (score > bestScore) {
        bestScore = score;
        const fromMovie =
          extractMovieFromParens(item.collectionName) ||
          extractMovieFromParens(item.trackName);
        const rawAlb = fromMovie || (item.collectionName ? normalizeAlbumName(item.collectionName) : 'Single');
        const isTrackSelfSingle =
          !fromMovie &&
          normalizeCmp(rawAlb).startsWith(normTitle) &&
          /single|mix|remix|version/i.test(item.collectionName || '');
        const cleanAlb = isTrackSelfSingle ? 'Single' : rawAlb;
        const cleanArt = cleanMusicTag(item.artistName, 200);
        const cleanGen = cleanMusicTag(item.primaryGenreName, 80);
        best = {
          album: cleanAlb !== 'Single' ? cleanAlb : null,
          artist: cleanArt,
          genre: cleanGen,
        };
      }
    }

    const result = bestScore >= 7 ? best : null;
    params.cache.set(cacheKey, result);
    return result;
  } catch {
    params.cache.set(cacheKey, null);
    return null;
  }
}

/**
 * Reads FULL embedded ID3v2 movie/album & composer/artist tags directly from Google Drive
 * audio files (via HTTP Range — reads past large cover art up to 2 MB, zero full downloads!),
 * normalizes junk names, and verifies missing movie/artist tags via online lookup.
 * Commits ONLY songs whose metadata genuinely improves.
 */
export async function analyzeAndFixDriveMetadata(params: {
  uid: string;
  songs: Song[];
  onProgress?: (p: MetadataFixProgress) => void;
}): Promise<{ scanned: number; updated: number }> {
  const candidates = params.songs.filter((s) => {
    const cleanAlb = normalizeAlbumName(s.album);
    const hasBadTitle = isJunkTag(s.title);
    const hasBadAlbum = !s.album || s.album === 'Single' || isJunkTag(s.album) || cleanAlb !== s.album;
    const hasBadArtist = !s.artist || s.artist === 'Unknown Artist' || isJunkTag(s.artist);
    return hasBadTitle || hasBadAlbum || hasBadArtist;
  });

  if (candidates.length === 0) {
    return { scanned: 0, updated: 0 };
  }

  const hasDriveSongs = candidates.some(
    (s) => s.storageProvider === 'gdrive' || isGdriveKey(s.r2ObjectKey)
  );
  const driveToken = hasDriveSongs
    ? await ensureDriveToken({ allowInteractive: true }).catch(() => null)
    : null;
  const onlineCache = new Map<
    string,
    { album: string | null; artist: string | null; genre: string | null } | null
  >();

  const updates: Array<{
    songId: string;
    patch: { title?: string; album?: string; artist?: string; genre?: string; updatedAt: number };
  }> = [];

  let cursor = 0;
  let scanned = 0;
  const now = Date.now();
  const CONCURRENCY = 4;

  const readDriveRange = async (fileId: string, start: number, end: number): Promise<ArrayBuffer | null> => {
    if (!driveToken) return null;
    try {
      const res = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
        { headers: { Authorization: `Bearer ${driveToken}`, Range: `bytes=${start}-${end}` } }
      );
      if (res.status === 206) return await res.arrayBuffer();
      if (res.ok) {
        const len = Number(res.headers.get('content-length') || 0);
        if (len > 0 && len <= MAX_ID3_BYTES) return await res.arrayBuffer();
        void res.body?.cancel().catch(() => undefined);
      }
      return null;
    } catch {
      return null;
    }
  };

  const worker = async () => {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= candidates.length) return;
      const song = candidates[idx];
      const isDrive = song.storageProvider === 'gdrive' || isGdriveKey(song.r2ObjectKey);
      const isMp3 =
        song.mimeType === 'audio/mpeg' ||
        song.mimeType === 'audio/mp3' ||
        song.title.toLowerCase().endsWith('.mp3');

      try {
        let parsed: ReturnType<typeof parseId3v2Metadata> = null;

        // 1) Read FULL ID3v2 header (past large cover art frames, up to 2 MB) on Google Drive MP3s
        if (isDrive && isMp3 && driveToken) {
          const fileId = extractGdriveFileId(song.r2ObjectKey);
          const firstBuf = await readDriveRange(fileId, 0, INITIAL_ID3_BYTES - 1);
          if (firstBuf && firstBuf.byteLength >= 10) {
            parsed = parseId3v2Metadata(firstBuf);
            const fullHeaderSize = getId3v2HeaderSize(firstBuf);
            if (
              fullHeaderSize &&
              fullHeaderSize > firstBuf.byteLength &&
              fullHeaderSize <= MAX_ID3_BYTES &&
              (!parsed?.album || !parsed?.artist)
            ) {
              const restBuf = await readDriveRange(fileId, firstBuf.byteLength, fullHeaderSize - 1);
              if (restBuf && restBuf.byteLength > 0) {
                const fullParsed = parseId3v2Metadata(concatArrayBuffers(firstBuf, restBuf));
                if (fullParsed) {
                  parsed = {
                    title: parsed?.title || fullParsed.title,
                    album: parsed?.album || fullParsed.album,
                    artist: parsed?.artist || fullParsed.artist,
                    genre: parsed?.genre || fullParsed.genre,
                    year: parsed?.year || fullParsed.year,
                  };
                }
              }
            }
          }
        }

        const cleanedFallbackTitle = cleanMusicTag(song.title, 200);
        const existingCleanAlbum = normalizeAlbumName(song.album);
        const existingCleanArtist = isJunkTag(song.artist) ? null : cleanMusicTag(song.artist, 200);

        let nextTitle = parsed?.title || cleanedFallbackTitle || song.title;
        let nextAlbum =
          parsed?.album || (existingCleanAlbum !== 'Single' ? existingCleanAlbum : null);
        let nextArtist = parsed?.artist || existingCleanArtist;
        let nextGenre = parsed?.genre || null;

        // 2) Online movie/album & composer verification if embedded tags are still missing
        if (!nextAlbum || !nextArtist) {
          const online = await lookupMovieAndArtistOnline({
            title: nextTitle,
            album: nextAlbum,
            artist: nextArtist,
            durationSec: song.duration || 0,
            cache: onlineCache,
          });
          if (online) {
            if (!nextAlbum && online.album) nextAlbum = online.album;
            if (!nextArtist && online.artist) nextArtist = online.artist;
            if (!nextGenre && online.genre && (!song.genre || song.genre === 'Other')) {
              nextGenre = online.genre;
            }
          }
        }

        const patch: {
          title?: string;
          album?: string;
          artist?: string;
          genre?: string;
          updatedAt: number;
        } = { updatedAt: now };
        let changed = false;

        if (nextTitle && nextTitle !== song.title && !isJunkTag(nextTitle)) {
          patch.title = sanitizeSongField(nextTitle, song.title, 200);
          changed = true;
        }
        if (nextAlbum && nextAlbum !== song.album) {
          patch.album = sanitizeSongField(nextAlbum, 'Single', 200);
          changed = true;
        } else if (existingCleanAlbum !== song.album && isJunkTag(song.album)) {
          patch.album = 'Single';
          changed = true;
        }
        if (nextArtist && nextArtist !== song.artist) {
          patch.artist = sanitizeSongField(nextArtist, 'Unknown Artist', 200);
          changed = true;
        } else if (!existingCleanArtist && isJunkTag(song.artist) && song.artist !== 'Unknown Artist') {
          patch.artist = 'Unknown Artist';
          changed = true;
        }
        if (nextGenre && (song.genre === 'Other' || !song.genre)) {
          patch.genre = sanitizeSongField(nextGenre, 'Other', 80);
          changed = true;
        }

        if (changed) {
          updates.push({ songId: song.songId, patch });
        }
      } catch {
        // Skip unreachable track without breaking the batch
      } finally {
        scanned += 1;
        if (scanned % 10 === 0 || scanned === candidates.length) {
          params.onProgress?.({
            scanned,
            total: candidates.length,
            updated: updates.length,
          });
        }
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, candidates.length) }, worker));

  // Commit in safe Firestore writeBatch chunks of 400
  const db = getFirebaseDb();
  let committed = 0;
  for (let i = 0; i < updates.length; i += 400) {
    const slice = updates.slice(i, i + 400);
    const batch = writeBatch(db);
    for (const u of slice) {
      batch.update(doc(db, 'users', params.uid, 'songs', u.songId), u.patch);
    }
    await batch.commit();
    committed += slice.length;
  }

  return { scanned: candidates.length, updated: committed };
}
