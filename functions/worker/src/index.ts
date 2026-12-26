import { verifyFirebaseToken } from './auth/verifyFirebaseToken';
import {
  createSongDocument,
  deleteSongDocument,
  getSongDocument,
  getUserDocument,
  invalidateUserFirestoreCache,
  listUserCollectionDocs,
  listUserSongsFromFirestore,
  updateSongArtworkKey,
  updateUserStorageUsed,
} from './firebase/firestoreRest';
import { enforceRateLimit, jsonResponse, resolveCorsHeaders } from './middleware/security';
import {
  abortMultipartUpload,
  ALLOWED_ARTWORK_MIME_TO_EXT,
  ALLOWED_AUDIO_MIME_TO_EXT,
  assertObjectKeyOwnership,
  buildArtworkObjectKey,
  buildAudioObjectKey,
  completeMultipartUpload,
  computeUserStorageUsage,
  createMultipartUpload,
  createPresignedGetUrl,
  createPresignedPartUploadUrl,
  createPresignedPutUrl,
  deleteObject,
  ensureS3BucketCors,
  headObject,
  isStorageConfigured,
  listUserStorageObjects,
} from './r2/signing';
import { type Env, getConfigNumber, HttpError } from './types';

const MULTIPART_THRESHOLD_BYTES = 25 * 1024 * 1024; // 25 MB
const MULTIPART_PART_SIZE_BYTES = 8 * 1024 * 1024; // 8 MB
const SONG_KEY_CACHE_TTL_MS = 5 * 60_000; // 5 min isolate cache for uid:songId -> objectKey

const songKeyCache = new Map<string, { objectKey: string; expiresAt: number }>();

async function resolveVerifiedSongKey(
  env: Env,
  uid: string,
  songId: string
): Promise<string | null> {
  const cacheKey = `${uid}:${songId}`;
  const cached = songKeyCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.objectKey;
  }

  const song = await getSongDocument(env, uid, songId);
  if (!song || typeof song.r2ObjectKey !== 'string') {
    return null;
  }
  assertObjectKeyOwnership(uid, song.r2ObjectKey);

  songKeyCache.set(cacheKey, {
    objectKey: song.r2ObjectKey,
    expiresAt: Date.now() + SONG_KEY_CACHE_TTL_MS,
  });

  if (songKeyCache.size > 4000) {
    const now = Date.now();
    for (const [k, v] of songKeyCache.entries()) {
      if (v.expiresAt <= now) songKeyCache.delete(k);
    }
  }
  return song.r2ObjectKey;
}

async function parseJson<T>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T;
  } catch {
    throw new HttpError(400, 'Invalid JSON request body.', 'BAD_JSON');
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const cors = resolveCorsHeaders(request, env);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    try {
      // Automatic monthly 1-day maintenance window (1st of every month, IST)
      // plus manual override via MAINTENANCE_MODE=true.
      const istOffsetMs = 5.5 * 60 * 60 * 1000;
      const nowIst = new Date(Date.now() + istOffsetMs);
      const isMonthlyMaintenanceDay = nowIst.getUTCDate() === 1;
      const nextAvailableAt = isMonthlyMaintenanceDay
        ? Date.UTC(nowIst.getUTCFullYear(), nowIst.getUTCMonth(), 2, 0, 0, 0) - istOffsetMs
        : null;

      const isManualMaintenance = env.MAINTENANCE_MODE?.toLowerCase() === 'true';
      const isMaintenance = isManualMaintenance || isMonthlyMaintenanceDay;
      const maintenanceMessage = isManualMaintenance
        ? env.MAINTENANCE_MESSAGE ||
          'WITHOUT is currently updating. Music playback is paused briefly — please check back in a moment.'
        : 'WITHOUT is performing its automatic monthly maintenance day to optimize speed, efficiency, and reliability. Normal playback resumes automatically tomorrow (IST).';

      // Public health check (also exposes live maintenance flag for installed Web & Android apps)
      if (request.method === 'GET' && path === '/health') {
        const provider = env.STORAGE_PROVIDER?.toLowerCase() === 'r2' ? 'r2' : 'b2';
        return jsonResponse(
          {
            ok: !isMaintenance,
            maintenance: isMaintenance,
            maintenanceType: isManualMaintenance ? 'manual' : isMonthlyMaintenanceDay ? 'monthly' : null,
            nextAvailableAt,
            maintenanceMessage: isMaintenance ? maintenanceMessage : null,
            service: 'without-api',
            provider,
            timestamp: Date.now(),
            r2Configured: isStorageConfigured(env),
            storageConfigured: isStorageConfigured(env),
            firebaseConfigured: Boolean(
              env.FIREBASE_PROJECT_ID && env.FIREBASE_PROJECT_ID !== 'your-firebase-project-id'
            ),
          },
          200,
          cors
        );
      }

      if (!path.startsWith('/v1/')) {
        throw new HttpError(404, 'Endpoint not found.', 'NOT_FOUND');
      }

      if (isMaintenance) {
        throw new HttpError(503, maintenanceMessage, 'MAINTENANCE');
      }

      const user = await verifyFirebaseToken(request, env);
      enforceRateLimit(`uid:${user.uid}`, 180, 60_000);

      const maxFileSize = getConfigNumber(env.MAX_FILE_SIZE_BYTES, 9_000_000_000);
      const softThreshold = getConfigNumber(env.SOFT_STORAGE_THRESHOLD_BYTES, 9_000_000_000);
      const afterThresholdMax = getConfigNumber(env.AFTER_THRESHOLD_MAX_FILE_SIZE_BYTES, 10 * 1024 * 1024);
      const maxArtworkSize = getConfigNumber(env.MAX_ARTWORK_SIZE_BYTES, 5 * 1024 * 1024);
      const defaultQuota = getConfigNumber(env.DEFAULT_STORAGE_QUOTA_BYTES, 10_000_000_000);
      const uploadTtl = getConfigNumber(env.UPLOAD_URL_TTL_SECONDS, 900);
      const playbackTtl = getConfigNumber(env.PLAYBACK_URL_TTL_SECONDS, 1800);
      const providerLabel =
        env.STORAGE_PROVIDER?.toLowerCase() === 'r2' ? 'Cloudflare R2' : 'Backblaze B2 (S3-compatible)';

      // 1. POST /v1/uploads/authorize
      if (request.method === 'POST' && path === '/v1/uploads/authorize') {
        enforceRateLimit(`upload:${user.uid}`, 30, 60_000);

        const body = await parseJson<{
          fileName: string;
          fileSize: number;
          mimeType: string;
          artworkMimeType?: string | null;
          artworkSize?: number | null;
        }>(request);

        const mimeType = (body.mimeType || '').toLowerCase().trim();
        const ext = ALLOWED_AUDIO_MIME_TO_EXT[mimeType];
        if (!ext) {
          throw new HttpError(400, `Unsupported audio MIME type: ${mimeType || 'unknown'}`, 'UNSUPPORTED_FORMAT');
        }

        const fileSize = Number(body.fileSize);
        if (!Number.isFinite(fileSize) || fileSize <= 0 || fileSize > maxFileSize) {
          throw new HttpError(
            400,
            'File size must be greater than 0 bytes and within available cloud space.',
            'INVALID_FILE_SIZE'
          );
        }

        let artworkBytes = 0;
        let artworkExt: string | null = null;
        let artworkMime: string | null = null;
        if (body.artworkMimeType && body.artworkSize) {
          artworkMime = body.artworkMimeType.toLowerCase().trim();
          artworkExt = ALLOWED_ARTWORK_MIME_TO_EXT[artworkMime] || null;
          artworkBytes = Number(body.artworkSize);
          if (!artworkExt || !Number.isFinite(artworkBytes) || artworkBytes <= 0 || artworkBytes > maxArtworkSize) {
            throw new HttpError(400, 'Invalid artwork image format or size (max 5 MB JPEG/PNG/WebP).', 'INVALID_ARTWORK');
          }
        }

        const [profile, usage, corsResult] = await Promise.all([
          getUserDocument(env, user.uid),
          computeUserStorageUsage(env, user.uid),
          ensureS3BucketCors(env),
        ]);
        const quota =
          typeof profile?.storageQuota === 'number' && profile.storageQuota > 0
            ? profile.storageQuota
            : defaultQuota;

        // Dynamic per-file limit: unlimited (< 9 GB used), then max 10 MB per file (>= 9 GB used).
        if (usage.totalBytes >= softThreshold && fileSize > afterThresholdMax) {
          throw new HttpError(
            413,
            `Storage has passed 9 GB — uploads are now limited to ${Math.round(afterThresholdMax / (1024 * 1024))} MB per file.`,
            'FILE_SIZE_LIMIT_AFTER_THRESHOLD'
          );
        }

        if (usage.totalBytes + fileSize + artworkBytes > quota) {
          throw new HttpError(
            413,
            'Cloud storage quota exceeded. Delete unused tracks before uploading more.',
            'QUOTA_EXCEEDED'
          );
        }

        // Ensure Backblaze B2 allows direct browser presigned PUT/GET/HEAD for ALLOWED_ORIGINS
        if (!corsResult.applied && env.STORAGE_PROVIDER?.toLowerCase() !== 'r2') {
          throw new HttpError(
            502,
            `Failed to configure Backblaze B2 CORS (${corsResult.status}): ${corsResult.detail || 'Unknown error'}`,
            'B2_CORS_FAILED'
          );
        }

        const songId = crypto.randomUUID();
        const objectKey = buildAudioObjectKey(user.uid, songId, ext);

        let artworkPayload: { objectKey: string; uploadUrl: string; contentType: string } | undefined;
        if (artworkExt && artworkMime) {
          const artKey = buildArtworkObjectKey(user.uid, artworkExt);
          const signedArt = await createPresignedPutUrl(env, artKey, artworkMime, uploadTtl);
          artworkPayload = {
            objectKey: artKey,
            uploadUrl: signedArt.url,
            contentType: artworkMime,
          };
        }

        if (fileSize >= MULTIPART_THRESHOLD_BYTES) {
          const mp = await createMultipartUpload(env, objectKey, mimeType);
          const totalParts = Math.ceil(fileSize / MULTIPART_PART_SIZE_BYTES);
          return jsonResponse(
            {
              songId,
              mode: 'multipart',
              objectKey,
              uploadId: mp.uploadId,
              partSize: MULTIPART_PART_SIZE_BYTES,
              totalParts,
              requiredHeaders: { 'Content-Type': mimeType },
              expiresAt: Date.now() + uploadTtl * 1000,
              artwork: artworkPayload,
            },
            200,
            cors
          );
        }

        const signed = await createPresignedPutUrl(env, objectKey, mimeType, uploadTtl);
        return jsonResponse(
          {
            songId,
            mode: 'single',
            objectKey,
            uploadUrl: signed.url,
            requiredHeaders: { 'Content-Type': mimeType },
            expiresAt: signed.expiresAt,
            artwork: artworkPayload,
          },
          200,
          cors
        );
      }

      // 2. POST /v1/uploads/multipart/part-url
      if (request.method === 'POST' && path === '/v1/uploads/multipart/part-url') {
        const body = await parseJson<{
          objectKey: string;
          uploadId: string;
          partNumber: number;
        }>(request);

        assertObjectKeyOwnership(user.uid, body.objectKey);
        const partNumber = Number(body.partNumber);
        if (!body.uploadId || !Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10000) {
          throw new HttpError(400, 'Invalid multipart uploadId or partNumber.', 'INVALID_PART');
        }

        const signed = await createPresignedPartUploadUrl(
          env,
          body.objectKey,
          body.uploadId,
          partNumber,
          uploadTtl
        );
        return jsonResponse({ partNumber, uploadUrl: signed.url, expiresAt: signed.expiresAt }, 200, cors);
      }

      // 2b. POST /v1/uploads/multipart/batch-part-urls
      // Signs multiple part upload URLs in a single request for maximum parallel upload speed.
      if (request.method === 'POST' && path === '/v1/uploads/multipart/batch-part-urls') {
        const body = await parseJson<{
          objectKey: string;
          uploadId: string;
          partNumbers: number[];
        }>(request);

        assertObjectKeyOwnership(user.uid, body.objectKey);
        if (!body.uploadId || !Array.isArray(body.partNumbers) || body.partNumbers.length === 0) {
          throw new HttpError(400, 'Invalid batch multipart request.', 'INVALID_PART');
        }
        const validParts = body.partNumbers
          .map((n) => Number(n))
          .filter((n) => Number.isInteger(n) && n >= 1 && n <= 10000)
          .slice(0, 100);

        const urls: Record<number, string> = {};
        await Promise.all(
          validParts.map(async (partNumber) => {
            const signed = await createPresignedPartUploadUrl(
              env,
              body.objectKey,
              body.uploadId,
              partNumber,
              uploadTtl
            );
            urls[partNumber] = signed.url;
          })
        );

        return jsonResponse({ urls, expiresAt: Date.now() + uploadTtl * 1000 }, 200, cors);
      }

      // 3. POST /v1/uploads/multipart/complete
      if (request.method === 'POST' && path === '/v1/uploads/multipart/complete') {
        const body = await parseJson<{
          objectKey: string;
          uploadId: string;
          parts: Array<{ partNumber: number; etag: string }>;
        }>(request);

        assertObjectKeyOwnership(user.uid, body.objectKey);
        if (!body.uploadId || !Array.isArray(body.parts) || body.parts.length === 0) {
          throw new HttpError(400, 'Invalid multipart completion payload.', 'INVALID_MULTIPART');
        }

        await completeMultipartUpload(env, body.objectKey, body.uploadId, body.parts);
        return jsonResponse({ ok: true, objectKey: body.objectKey }, 200, cors);
      }

      // 4. POST /v1/uploads/multipart/abort
      if (request.method === 'POST' && path === '/v1/uploads/multipart/abort') {
        const body = await parseJson<{ objectKey: string; uploadId: string }>(request);
        assertObjectKeyOwnership(user.uid, body.objectKey);
        if (body.uploadId) {
          await abortMultipartUpload(env, body.objectKey, body.uploadId);
        }
        return jsonResponse({ ok: true }, 200, cors);
      }

      // 5. POST /v1/uploads/confirm
      if (request.method === 'POST' && path === '/v1/uploads/confirm') {
        const body = await parseJson<{
          songId: string;
          objectKey: string;
          artworkObjectKey?: string | null;
          title: string;
          artist: string;
          album: string;
          genre: string;
          duration: number;
          mimeType: string;
        }>(request);

        assertObjectKeyOwnership(user.uid, body.objectKey);
        if (body.artworkObjectKey) {
          assertObjectKeyOwnership(user.uid, body.artworkObjectKey);
        }

        // Verify audio & artwork in parallel for faster upload confirmation
        const [headObj, artHead] = await Promise.all([
          headObject(env, body.objectKey),
          body.artworkObjectKey ? headObject(env, body.artworkObjectKey) : Promise.resolve(null),
        ]);
        if (!headObj) {
          throw new HttpError(400, 'Uploaded audio object was not found in private storage.', 'OBJECT_NOT_FOUND');
        }

        if (headObj.size <= 0 || headObj.size > maxFileSize) {
          await deleteObject(env, body.objectKey);
          throw new HttpError(400, 'Uploaded file size failed server validation and was removed.', 'INVALID_UPLOADED_SIZE');
        }

        let verifiedArtworkKey: string | null = null;
        if (body.artworkObjectKey && artHead && artHead.size > 0 && artHead.size <= maxArtworkSize) {
          verifiedArtworkKey = body.artworkObjectKey;
        }

        const cleanMime = (headObj.contentType || body.mimeType || 'audio/mpeg').toLowerCase();
        const safeTitle = (body.title || 'Untitled Track').trim().slice(0, 200);
        const safeArtist = (body.artist || 'Unknown Artist').trim().slice(0, 200);
        const safeAlbum = (body.album || 'Single').trim().slice(0, 200);
        const safeGenre = (body.genre || 'Other').trim().slice(0, 80);
        const safeDuration = Math.max(0, Math.min(86_400, Math.round(Number(body.duration) || 0)));
        const now = Date.now();

        await createSongDocument(env, user.uid, body.songId, {
          title: safeTitle,
          artist: safeArtist,
          album: safeAlbum,
          genre: safeGenre,
          duration: safeDuration,
          fileSize: headObj.size,
          mimeType: cleanMime,
          r2ObjectKey: body.objectKey,
          artworkObjectKey: verifiedArtworkKey,
          uploadedAt: now,
          updatedAt: now,
          isFavorite: false,
        });

        const usage = await computeUserStorageUsage(env, user.uid);
        invalidateUserFirestoreCache(user.uid);
        await updateUserStorageUsed(env, user.uid, usage.totalBytes).catch(() => undefined);

        return jsonResponse(
          {
            ok: true,
            songId: body.songId,
            fileSize: headObj.size,
            storageUsed: usage.totalBytes,
            artworkObjectKey: verifiedArtworkKey,
          },
          201,
          cors
        );
      }

      // 6. POST /v1/artwork/authorize
      if (request.method === 'POST' && path === '/v1/artwork/authorize') {
        const body = await parseJson<{ mimeType: string; size: number }>(request);
        const mimeType = (body.mimeType || '').toLowerCase().trim();
        const ext = ALLOWED_ARTWORK_MIME_TO_EXT[mimeType];
        const size = Number(body.size);
        if (!ext || !Number.isFinite(size) || size <= 0 || size > maxArtworkSize) {
          throw new HttpError(400, 'Artwork must be JPEG, PNG, or WebP and at most 5 MB.', 'INVALID_ARTWORK');
        }
        const objectKey = buildArtworkObjectKey(user.uid, ext);
        const signed = await createPresignedPutUrl(env, objectKey, mimeType, uploadTtl);
        return jsonResponse(
          { objectKey, uploadUrl: signed.url, contentType: mimeType, expiresAt: signed.expiresAt },
          200,
          cors
        );
      }

      // 7. GET /v1/songs/:songId/stream-url (fast isolate cache + short-lived presigned GET)
      const streamMatch = path.match(/^\/v1\/songs\/([a-zA-Z0-9_-]{4,128})\/stream-url$/);
      if (request.method === 'GET' && streamMatch) {
        const songId = streamMatch[1];
        const objectKey = await resolveVerifiedSongKey(env, user.uid, songId);
        if (!objectKey) {
          throw new HttpError(404, 'Song not found in your library.', 'SONG_NOT_FOUND');
        }

        const signed = await createPresignedGetUrl(env, objectKey, playbackTtl);
        return jsonResponse(
          { url: signed.url, expiresAt: signed.expiresAt, objectKey },
          200,
          cors
        );
      }

      // 7b. POST /v1/songs/batch-stream-urls
      // Signs up to 20 song URLs in a single request for instant play & zero-gap queue transitions.
      if (request.method === 'POST' && path === '/v1/songs/batch-stream-urls') {
        const body = await parseJson<{ songIds: string[] }>(request);
        if (!Array.isArray(body.songIds) || body.songIds.length === 0) {
          return jsonResponse({ urls: {} }, 200, cors);
        }
        const uniqueIds = Array.from(
          new Set(
            body.songIds
              .filter((id): id is string => typeof id === 'string' && /^[a-zA-Z0-9_-]{4,128}$/.test(id))
              .slice(0, 20)
          )
        );

        const urls: Record<string, { url: string; expiresAt: number; objectKey: string }> = {};
        await Promise.all(
          uniqueIds.map(async (songId) => {
            const objectKey = await resolveVerifiedSongKey(env, user.uid, songId).catch(() => null);
            if (!objectKey) return;
            const signed = await createPresignedGetUrl(env, objectKey, playbackTtl);
            urls[songId] = { url: signed.url, expiresAt: signed.expiresAt, objectKey };
          })
        );

        return jsonResponse({ urls }, 200, cors);
      }

      // 8. POST /v1/artwork/url
      if (request.method === 'POST' && path === '/v1/artwork/url') {
        const body = await parseJson<{ objectKey: string }>(request);
        assertObjectKeyOwnership(user.uid, body.objectKey);
        const signed = await createPresignedGetUrl(env, body.objectKey, Math.max(playbackTtl, 1800));
        return jsonResponse(
          { url: signed.url, expiresAt: signed.expiresAt, objectKey: body.objectKey },
          200,
          cors
        );
      }

      // 8b. POST /v1/songs/:songId/artwork
      // Attaches or replaces cover art for an existing song (verifies object, cleans old cover, updates storageUsed).
      const songArtworkMatch = path.match(/^\/v1\/songs\/([a-zA-Z0-9_-]{4,128})\/artwork$/);
      if (request.method === 'POST' && songArtworkMatch) {
        const songId = songArtworkMatch[1];
        const body = await parseJson<{ artworkObjectKey: string }>(request);
        assertObjectKeyOwnership(user.uid, body.artworkObjectKey);

        const song = await getSongDocument(env, user.uid, songId);
        if (!song) {
          throw new HttpError(404, 'Song not found in your library.', 'SONG_NOT_FOUND');
        }

        const artHead = await headObject(env, body.artworkObjectKey);
        if (!artHead || artHead.size <= 0 || artHead.size > maxArtworkSize) {
          throw new HttpError(400, 'Uploaded artwork object was not found or exceeds 5 MB.', 'INVALID_ARTWORK');
        }

        const previousKey =
          typeof song.artworkObjectKey === 'string' && song.artworkObjectKey
            ? song.artworkObjectKey
            : null;

        await updateSongArtworkKey(env, user.uid, songId, body.artworkObjectKey);

        if (previousKey && previousKey !== body.artworkObjectKey) {
          assertObjectKeyOwnership(user.uid, previousKey);
          await deleteObject(env, previousKey).catch(() => undefined);
        }

        const usage = await computeUserStorageUsage(env, user.uid);
        await updateUserStorageUsed(env, user.uid, usage.totalBytes).catch(() => undefined);

        return jsonResponse(
          { ok: true, songId, artworkObjectKey: body.artworkObjectKey, storageUsed: usage.totalBytes },
          200,
          cors
        );
      }

      // 9. DELETE /v1/songs/:songId
      const deleteMatch = path.match(/^\/v1\/songs\/([a-zA-Z0-9_-]{4,128})$/);
      if (request.method === 'DELETE' && deleteMatch) {
        const songId = deleteMatch[1];
        const song = await getSongDocument(env, user.uid, songId);
        if (!song) {
          throw new HttpError(404, 'Song not found in your library.', 'SONG_NOT_FOUND');
        }

        // Parallelize deletes for fast response (no full-bucket scan blocking every delete)
        const deleteTasks: Array<Promise<unknown>> = [];
        const removedSize =
          typeof song.fileSize === 'number' && song.fileSize > 0 ? song.fileSize : 0;

        if (typeof song.r2ObjectKey === 'string') {
          assertObjectKeyOwnership(user.uid, song.r2ObjectKey);
          deleteTasks.push(deleteObject(env, song.r2ObjectKey));
        }
        if (typeof song.artworkObjectKey === 'string' && song.artworkObjectKey) {
          assertObjectKeyOwnership(user.uid, song.artworkObjectKey);
          deleteTasks.push(deleteObject(env, song.artworkObjectKey).catch(() => undefined));
        }
        deleteTasks.push(deleteSongDocument(env, user.uid, songId));

        await Promise.allSettled(deleteTasks);
        songKeyCache.delete(`${user.uid}:${songId}`);
        invalidateUserFirestoreCache(user.uid);

        const profile = await getUserDocument(env, user.uid).catch(() => null);
        const currentUsed =
          typeof profile?.storageUsed === 'number' && profile.storageUsed > 0
            ? profile.storageUsed
            : 0;
        const nextUsed = Math.max(0, currentUsed - removedSize);
        await updateUserStorageUsed(env, user.uid, nextUsed).catch(() => undefined);

        return jsonResponse({ ok: true, songId, storageUsed: nextUsed }, 200, cors);
      }

      // 10. GET /v1/storage/summary (resilient: never fails if Firestore daily read quota is hit!)
      if (request.method === 'GET' && path === '/v1/storage/summary') {
        const usage = await computeUserStorageUsage(env, user.uid);
        let quotaLimited = false;
        let profile: Record<string, unknown> | null = null;
        let songs: Array<Record<string, unknown>> = [];

        try {
          profile = await getUserDocument(env, user.uid, true);
        } catch (err) {
          if (err instanceof HttpError && err.code === 'FIRESTORE_QUOTA_EXCEEDED') {
            quotaLimited = true;
          }
        }

        if (!quotaLimited) {
          try {
            songs = await listUserSongsFromFirestore(env, user.uid, true);
          } catch {
            quotaLimited = true;
          }
        }

        const quota =
          typeof profile?.storageQuota === 'number' && profile.storageQuota > 0
            ? profile.storageQuota
            : defaultQuota;

        if (!quotaLimited) {
          await updateUserStorageUsed(env, user.uid, usage.totalBytes, quota).catch(() => undefined);
        }

        const recentUploads = songs
          .map((s) => ({
            songId: String(s.songId || ''),
            title: String(s.title || 'Untitled'),
            artist: String(s.artist || 'Unknown Artist'),
            fileSize: Number(s.fileSize || 0),
            mimeType: String(s.mimeType || 'audio/mpeg'),
            uploadedAt: Number(s.uploadedAt || 0),
          }))
          .sort((a, b) => b.uploadedAt - a.uploadedAt)
          .slice(0, 10);

        const remainingBytes = Math.max(0, quota - usage.totalBytes);
        const usagePercent = quota > 0 ? Math.min(100, (usage.totalBytes / quota) * 100) : 0;

        return jsonResponse(
          {
            storageUsed: usage.totalBytes,
            storageQuota: quota,
            totalSongs: songs.length > 0 ? songs.length : usage.audioCount,
            totalAudioFiles: usage.audioCount,
            freeTierTargetBytes: defaultQuota,
            remainingBytes,
            usagePercent,
            recentUploads,
            reconciledAt: Date.now(),
            quotaLimited,
            bucketNote: quotaLimited
              ? `Live ${providerLabel} usage verified. Daily Firestore free read limit (50,000/day) is temporarily reached and resets at midnight PT (~1:30 PM IST).`
              : `Calculated directly from private ${providerLabel} objects under your user prefix. Free tier (10 GB) applies account-wide.`,
          },
          200,
          cors
        );
      }

      // 11. POST /v1/storage/cleanup-orphans
      // Finds and deletes files under users/{uid}/ that are no longer referenced by any Firestore
      // song, album, or playlist (e.g. leftover objects from failed/interrupted uploads).
      if (request.method === 'POST' && path === '/v1/storage/cleanup-orphans') {
        const [objects, songs, albums, playlists] = await Promise.all([
          listUserStorageObjects(env, user.uid),
          listUserSongsFromFirestore(env, user.uid),
          listUserCollectionDocs(env, user.uid, 'albums'),
          listUserCollectionDocs(env, user.uid, 'playlists'),
        ]);

        const referenced = new Set<string>();
        for (const s of songs) {
          if (typeof s.r2ObjectKey === 'string' && s.r2ObjectKey) referenced.add(s.r2ObjectKey);
          if (typeof s.artworkObjectKey === 'string' && s.artworkObjectKey) referenced.add(s.artworkObjectKey);
        }
        for (const a of albums) {
          if (typeof a.artworkObjectKey === 'string' && a.artworkObjectKey) referenced.add(a.artworkObjectKey);
        }
        for (const p of playlists) {
          if (typeof p.artworkObjectKey === 'string' && p.artworkObjectKey) referenced.add(p.artworkObjectKey);
        }

        const orphans = objects.filter((obj) => !referenced.has(obj.key));
        let deletedCount = 0;
        let reclaimedBytes = 0;

        for (const orphan of orphans) {
          assertObjectKeyOwnership(user.uid, orphan.key);
          await deleteObject(env, orphan.key).catch(() => undefined);
          deletedCount += 1;
          reclaimedBytes += orphan.size;
        }

        const usage = await computeUserStorageUsage(env, user.uid);
        await updateUserStorageUsed(env, user.uid, usage.totalBytes).catch(() => undefined);

        return jsonResponse(
          {
            ok: true,
            deletedCount,
            reclaimedBytes,
            storageUsed: usage.totalBytes,
          },
          200,
          cors
        );
      }

      throw new HttpError(404, 'Endpoint not found.', 'NOT_FOUND');
    } catch (err) {
      if (err instanceof HttpError) {
        return jsonResponse({ error: err.message, code: err.code || 'ERROR' }, err.status, cors);
      }
      console.error('Unhandled Worker error:', err);
      return jsonResponse({ error: 'Internal server error.', code: 'INTERNAL_ERROR' }, 500, cors);
    }
  },
};
