import {
  abortMultipartUpload,
  authorizeArtworkUpload,
  authorizeUpload,
  completeMultipartUpload,
  confirmUpload,
  requestBatchMultipartPartUrls,
  requestMultipartPartUrl,
} from './apiClient';
import { MULTIPART_CHUNK_BYTES } from '@/utils/constants';
import { resolveAudioMimeType } from '@/utils/audioValidation';

export interface UploadExecutionCallbacks {
  onStatus: (status: 'authorizing' | 'uploading' | 'verifying') => void;
  onProgress: (uploadedBytes: number, totalBytes: number, speedBps?: number) => void;
}

export interface UploadAbortHandle {
  abort: () => void;
}

const PART_MAX_RETRIES = 2;
const PROGRESS_THROTTLE_MS = 220;

export interface AdaptiveUploadProfile {
  label: string;
  songConcurrency: number;
  chunkConcurrency: number;
}

/**
 * Adapts parallel upload streams dynamically to the device's real network speed
 * (prevents timeouts on slow 2G/3G while saturating fast 4G/5G/Wi-Fi).
 */
export function getAdaptiveUploadProfile(): AdaptiveUploadProfile {
  const conn =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & { connection?: { effectiveType?: string; downlink?: number } }).connection
      : undefined;
  const type = conn?.effectiveType;
  const downlink = typeof conn?.downlink === 'number' ? conn.downlink : 0;

  if (type === 'slow-2g' || type === '2g') {
    return { label: 'Slow data (1x adaptive)', songConcurrency: 1, chunkConcurrency: 2 };
  }
  if (type === '3g' || (downlink > 0 && downlink < 2.5)) {
    return { label: '3G adaptive (2x)', songConcurrency: 2, chunkConcurrency: 3 };
  }
  if (downlink >= 15) {
    return { label: 'High-speed Wi-Fi (4x turbo)', songConcurrency: 4, chunkConcurrency: 6 };
  }
  return { label: '4G/Wi-Fi adaptive (3x)', songConcurrency: 3, chunkConcurrency: 5 };
}

function putBlobWithProgress(
  url: string,
  body: Blob,
  headers: Record<string, string>,
  onProgress: (loaded: number) => void,
  onRegister?: (xhr: XMLHttpRequest) => void,
  onUnregister?: (xhr: XMLHttpRequest) => void
): Promise<{ etag: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    onRegister?.(xhr);
    xhr.open('PUT', url, true);
    Object.entries(headers).forEach(([k, v]) => xhr.setRequestHeader(k, v));

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        onProgress(event.loaded);
      }
    };

    xhr.onload = () => {
      onUnregister?.(xhr);
      if (xhr.status >= 200 && xhr.status < 300) {
        const etag = xhr.getResponseHeader('ETag') || '';
        resolve({ etag: etag.replace(/"/g, '') });
      } else {
        reject(
          new Error(
            `Direct cloud upload failed (HTTP ${xhr.status}). Check bucket CORS and signing config.`
          )
        );
      }
    };

    xhr.onerror = () => {
      onUnregister?.(xhr);
      reject(
        new Error(
          'Network error during direct cloud upload. Check your connection and bucket CORS policy.'
        )
      );
    };

    xhr.onabort = () => {
      onUnregister?.(xhr);
      const err = new Error('Upload canceled');
      err.name = 'AbortError';
      reject(err);
    };

    xhr.send(body);
  });
}

export async function uploadArtworkBlob(
  file: File,
  getIdToken: (force?: boolean) => Promise<string>
): Promise<string> {
  const auth = await authorizeArtworkUpload(getIdToken, {
    mimeType: file.type || 'image/jpeg',
    size: file.size,
  });
  await putBlobWithProgress(auth.uploadUrl, file, { 'Content-Type': auth.contentType }, () => undefined);
  return auth.objectKey;
}

export function executeSongUpload(params: {
  file: File;
  artworkFile: File | null;
  title: string;
  artist: string;
  album: string;
  genre: string;
  duration: number;
  getIdToken: (force?: boolean) => Promise<string>;
  callbacks: UploadExecutionCallbacks;
}): {
  promise: Promise<{ songId: string; fileSize: number; artworkObjectKey: string | null }>;
  controller: UploadAbortHandle;
} {
  let canceled = false;
  const activeXhrs = new Set<XMLHttpRequest>();
  let activeMultipart: { objectKey: string; uploadId: string } | null = null;
  let lastProgressEmit = 0;
  let lastSampleTime = Date.now();
  let lastSampleBytes = 0;
  let smoothedSpeed = 0;

  const emitProgressThrottled = (loaded: number, total: number, force = false) => {
    const now = Date.now();
    if (force || now - lastProgressEmit >= PROGRESS_THROTTLE_MS || loaded >= total) {
      const dtSec = Math.max(0.05, (now - lastSampleTime) / 1000);
      const dBytes = Math.max(0, loaded - lastSampleBytes);
      if (dtSec >= 0.25 || force) {
        const instantSpeed = dBytes / dtSec;
        smoothedSpeed = smoothedSpeed > 0 ? smoothedSpeed * 0.65 + instantSpeed * 0.35 : instantSpeed;
        lastSampleTime = now;
        lastSampleBytes = loaded;
      }
      lastProgressEmit = now;
      params.callbacks.onProgress(loaded, total, smoothedSpeed);
    }
  };

  const registerXhr = (xhr: XMLHttpRequest) => activeXhrs.add(xhr);
  const unregisterXhr = (xhr: XMLHttpRequest) => activeXhrs.delete(xhr);

  const controller: UploadAbortHandle = {
    abort: () => {
      canceled = true;
      for (const xhr of activeXhrs) {
        xhr.abort();
      }
      activeXhrs.clear();
      if (activeMultipart) {
        const mp = activeMultipart;
        activeMultipart = null;
        void abortMultipartUpload(params.getIdToken, mp);
      }
    },
  };

  const throwIfCanceled = () => {
    if (canceled) {
      const err = new Error('Upload canceled');
      err.name = 'AbortError';
      throw err;
    }
  };

  const promise = (async () => {
    const mimeType = resolveAudioMimeType(params.file);
    params.callbacks.onStatus('authorizing');

    const auth = await authorizeUpload(params.getIdToken, {
      fileName: params.file.name,
      fileSize: params.file.size,
      mimeType,
      artworkMimeType: params.artworkFile ? params.artworkFile.type || 'image/jpeg' : null,
      artworkSize: params.artworkFile ? params.artworkFile.size : null,
    });

    throwIfCanceled();
    params.callbacks.onStatus('uploading');
    lastSampleTime = Date.now();
    lastSampleBytes = 0;

    // Upload artwork in PARALLEL with audio so large files start instantly
    const artworkPromise: Promise<string | null> =
      params.artworkFile && auth.artwork
        ? putBlobWithProgress(
            auth.artwork.uploadUrl,
            params.artworkFile,
            { 'Content-Type': auth.artwork.contentType },
            () => undefined,
            registerXhr,
            unregisterXhr
          )
            .then(() => auth.artwork!.objectKey)
            .catch(() => null)
        : Promise.resolve(null);

    if (auth.mode === 'single' && auth.uploadUrl) {
      await putBlobWithProgress(
        auth.uploadUrl,
        params.file,
        auth.requiredHeaders,
        (loaded) => emitProgressThrottled(loaded, params.file.size),
        registerXhr,
        unregisterXhr
      );
    } else if (auth.mode === 'multipart' && auth.uploadId) {
      const partSize = auth.partSize || MULTIPART_CHUNK_BYTES;
      const totalParts = auth.totalParts || Math.ceil(params.file.size / partSize);
      activeMultipart = { objectKey: auth.objectKey, uploadId: auth.uploadId };

      // Pre-sign ALL part URLs in 1 batch request (eliminates sequential round trips per chunk!)
      const partNumbers = Array.from({ length: totalParts }, (_, i) => i + 1);
      const batchUrls: Record<number, string> = {};
      try {
        for (let i = 0; i < partNumbers.length; i += 100) {
          const slice = partNumbers.slice(i, i + 100);
          const signed = await requestBatchMultipartPartUrls(params.getIdToken, {
            objectKey: auth.objectKey,
            uploadId: auth.uploadId,
            partNumbers: slice,
          });
          Object.assign(batchUrls, signed);
        }
      } catch {
        // Fallback gracefully to per-part URL signing if older Worker is deployed
      }

      const partLoaded = new Array<number>(totalParts).fill(0);
      const completedParts: Array<{ partNumber: number; etag: string }> = [];
      let nextPartIndex = 1;

      const reportTotal = () => {
        const sum = partLoaded.reduce((acc, n) => acc + n, 0);
        emitProgressThrottled(Math.min(sum, params.file.size), params.file.size);
      };

      const uploadOnePart = async (partNumber: number): Promise<void> => {
        const start = (partNumber - 1) * partSize;
        const end = Math.min(start + partSize, params.file.size);
        const chunk = params.file.slice(start, end);

        let lastErr: unknown = null;
        for (let attempt = 0; attempt <= PART_MAX_RETRIES; attempt += 1) {
          throwIfCanceled();
          try {
            let partUrl = attempt === 0 ? batchUrls[partNumber] : undefined;
            if (!partUrl) {
              const partAuth = await requestMultipartPartUrl(params.getIdToken, {
                objectKey: auth.objectKey,
                uploadId: auth.uploadId!,
                partNumber,
              });
              partUrl = partAuth.uploadUrl;
            }

            const { etag } = await putBlobWithProgress(
              partUrl,
              chunk,
              {},
              (loaded) => {
                partLoaded[partNumber - 1] = loaded;
                reportTotal();
              },
              registerXhr,
              unregisterXhr
            );

            if (!etag) {
              throw new Error(
                `Missing ETag header on multipart part ${partNumber}. Ensure ETag is exposed in your bucket CORS policy.`
              );
            }

            partLoaded[partNumber - 1] = chunk.size;
            reportTotal();
            completedParts.push({ partNumber, etag });
            return;
          } catch (err) {
            if (err instanceof Error && err.name === 'AbortError') throw err;
            lastErr = err;
            partLoaded[partNumber - 1] = 0;
            if (attempt < PART_MAX_RETRIES) {
              await new Promise((r) => setTimeout(r, 450 * (attempt + 1)));
            }
          }
        }
        throw lastErr instanceof Error ? lastErr : new Error(`Part ${partNumber} upload failed.`);
      };

      try {
        const adaptive = getAdaptiveUploadProfile();
        const workerCount = Math.min(adaptive.chunkConcurrency, totalParts);
        const workers = Array.from({ length: workerCount }, async () => {
          while (true) {
            throwIfCanceled();
            const current = nextPartIndex;
            nextPartIndex += 1;
            if (current > totalParts) return;
            await uploadOnePart(current);
          }
        });
        await Promise.all(workers);

        completedParts.sort((a, b) => a.partNumber - b.partNumber);
        await completeMultipartUpload(params.getIdToken, {
          objectKey: auth.objectKey,
          uploadId: auth.uploadId,
          parts: completedParts,
        });
        activeMultipart = null;
      } catch (err) {
        if (activeMultipart) {
          const mp = activeMultipart;
          activeMultipart = null;
          await abortMultipartUpload(params.getIdToken, mp);
        }
        throw err;
      }
    } else {
      throw new Error('Server returned an invalid upload authorization response.');
    }

    const artworkObjectKey = await artworkPromise;
    throwIfCanceled();
    params.callbacks.onStatus('verifying');
    emitProgressThrottled(params.file.size, params.file.size, true);

    const confirmed = await confirmUpload(params.getIdToken, {
      songId: auth.songId,
      objectKey: auth.objectKey,
      artworkObjectKey,
      title: params.title,
      artist: params.artist,
      album: params.album,
      genre: params.genre,
      duration: params.duration,
      mimeType,
    });

    return {
      songId: confirmed.songId,
      fileSize: confirmed.fileSize,
      artworkObjectKey: confirmed.artworkObjectKey,
    };
  })();

  return { promise, controller };
}
