import { doc, writeBatch } from 'firebase/firestore';
import { getFirebaseDb } from '@/services/firebase/config';
import { ensureDriveToken, extractGdriveFileId, isGdriveKey } from './googleDriveService';
import { sanitizeSongField } from '@/services/firestore/db';
import { cleanMusicTag, parseId3v2Metadata } from '@/utils/id3Metadata';
import type { Song } from '@/types';

export interface MetadataFixProgress {
  scanned: number;
  total: number;
  updated: number;
}

/**
 * Reads embedded ID3v2 movie/album & composer/artist tags directly from the first 128 KB
 * of each Google Drive MP3 file (using HTTP Range — zero full downloads!) and batch-updates
 * ONLY songs whose metadata improves.
 */
export async function analyzeAndFixDriveMetadata(params: {
  uid: string;
  songs: Song[];
  onProgress?: (p: MetadataFixProgress) => void;
}): Promise<{ scanned: number; updated: number }> {
  const candidates = params.songs.filter((s) => {
    const isDrive = s.storageProvider === 'gdrive' || isGdriveKey(s.r2ObjectKey);
    const isMp3 =
      s.mimeType === 'audio/mpeg' ||
      s.mimeType === 'audio/mp3' ||
      s.title.toLowerCase().endsWith('.mp3');
    const needsMeta =
      !s.album ||
      s.album === 'Single' ||
      !s.artist ||
      s.artist === 'Unknown Artist' ||
      /masstamilan|paglasongs|starmusiq|isaimini|128k|320k/i.test(s.title);
    return isDrive && isMp3 && needsMeta;
  });

  if (candidates.length === 0) {
    return { scanned: 0, updated: 0 };
  }

  const token = await ensureDriveToken({ allowInteractive: true });
  const headers = { Authorization: `Bearer ${token}`, Range: 'bytes=0-131071' };

  const updates: Array<{
    songId: string;
    patch: { title?: string; album?: string; artist?: string; genre?: string; updatedAt: number };
  }> = [];

  let cursor = 0;
  let scanned = 0;
  const now = Date.now();
  const CONCURRENCY = 6;

  const worker = async () => {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= candidates.length) return;
      const song = candidates[idx];
      const fileId = extractGdriveFileId(song.r2ObjectKey);

      try {
        const res = await fetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
          { headers }
        );
        if (res.ok || res.status === 206) {
          const buf = await res.arrayBuffer();
          const parsed = parseId3v2Metadata(buf);
          const patch: {
            title?: string;
            album?: string;
            artist?: string;
            genre?: string;
            updatedAt: number;
          } = { updatedAt: now };
          let changed = false;

          const cleanedFallbackTitle = cleanMusicTag(song.title, 200);
          const nextTitle = parsed?.title || cleanedFallbackTitle;
          if (nextTitle && nextTitle !== song.title) {
            patch.title = sanitizeSongField(nextTitle, song.title, 200);
            changed = true;
          }
          if (parsed?.album && (song.album === 'Single' || !song.album)) {
            patch.album = sanitizeSongField(parsed.album, 'Single', 200);
            changed = true;
          }
          if (parsed?.artist && (song.artist === 'Unknown Artist' || !song.artist)) {
            patch.artist = sanitizeSongField(parsed.artist, 'Unknown Artist', 200);
            changed = true;
          }
          if (parsed?.genre && (song.genre === 'Other' || !song.genre)) {
            patch.genre = sanitizeSongField(parsed.genre, 'Other', 80);
            changed = true;
          }

          if (changed) {
            updates.push({ songId: song.songId, patch });
          }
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
