import {
  GDRIVE_PREFIX,
  extractDriveDisplayName,
  extractGdriveFileId,
  isGdriveKey,
  listDriveMusicFiles,
} from './googleDriveService';
import { createGdriveSongsBatch, sanitizeSongField } from '@/services/firestore/db';
import { parseFilenameMetadata } from '@/utils/format';
import type { Song } from '@/types';

export interface DriveSyncResult {
  folderId: string;
  scanned: number;
  imported: number;
  alreadySynced: number;
}

/**
 * Scans the user's connected Google Drive "WITHOUT Music" folder and imports any
 * audio files that are missing from Firestore without creating duplicates.
 */
export async function syncDriveSongsToLibrary(params: {
  uid: string;
  existingSongs: Song[];
  allowInteractive?: boolean;
}): Promise<DriveSyncResult> {
  const { folderId, files } = await listDriveMusicFiles({
    allowInteractive: params.allowInteractive ?? true,
  });

  const existingDriveIds = new Set<string>();
  for (const s of params.existingSongs) {
    if (s.storageProvider === 'gdrive' || isGdriveKey(s.r2ObjectKey)) {
      existingDriveIds.add(extractGdriveFileId(s.r2ObjectKey));
    }
  }

  const missing: Song[] = [];
  let alreadySynced = 0;

  for (const file of files) {
    if (existingDriveIds.has(file.id)) {
      alreadySynced += 1;
      continue;
    }

    const cleanName = extractDriveDisplayName(file.name);
    const parsed = parseFilenameMetadata(cleanName);
    const now = file.createdTimeMs || Date.now();
    // Deterministic songId derived from Drive fileId prevents duplicate docs across retries/devices
    const safeSuffix = file.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
    const songId = `gd_sync_${safeSuffix}`;

    missing.push({
      songId,
      title: sanitizeSongField(parsed.title || cleanName, 'Untitled Track', 200),
      artist: sanitizeSongField(parsed.artist, 'Unknown Artist', 200),
      album: 'Single',
      genre: 'Other',
      duration: 0,
      fileSize: Math.max(1, Math.round(file.size)),
      mimeType: file.mimeType || 'audio/mpeg',
      r2ObjectKey: `${GDRIVE_PREFIX}${file.id}`,
      artworkObjectKey: null,
      storageProvider: 'gdrive',
      uploadedAt: now,
      updatedAt: Date.now(),
      isFavorite: false,
    });
  }

  const imported = missing.length > 0 ? await createGdriveSongsBatch(params.uid, missing) : 0;
  return {
    folderId,
    scanned: files.length,
    imported,
    alreadySynced,
  };
}
