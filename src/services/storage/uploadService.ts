import {
  abortMultipartUpload,
  authorizeArtworkUpload,
  authorizeUpload,
  completeMultipartUpload,
  confirmUpload,
  requestMultipartPartUrl,
} from './apiClient';
import { MULTIPART_CHUNK_BYTES } from '@/utils/constants';
import { resolveAudioMimeType } from '@/utils/audioValidation';

export interface UploadExecutionCallbacks {
  onStatus: (status: 'authorizing' | 'uploading' | 'verifying') => void;
  onProgress: (uploadedBytes: number, totalBytes: number) => void;
}

export interface UploadAbortHandle {
  abort: () => void;
}

function putBlobWithProgress(
  url: string,
  body: Blob,
  headers: Record<string, string>,
  onProgress: (loaded: number) => void,
  registerXhr: (xhr: XMLHttpRequest | null) => void
): Promise<{ etag: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    registerXhr(xhr);
    xhr.open('PUT', url, true);
    Object.entries(headers).forEach(([k, v]) => xhr.setRequestHeader(k, v));

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        onProgress(event.loaded);
      }
    };

    xhr.onload = () => {
      registerXhr(null);
      if (xhr.status >= 200 && xhr.status < 300) {
        const etag = xhr.getResponseHeader('ETag') || '';
        resolve({ etag: etag.replace(/"/g, '') });
      } else {
        reject(new Error(`Direct cloud upload failed (HTTP ${xhr.status}). Check bucket CORS and signing config.`));
      }
    };

    xhr.onerror = () => {
      registerXhr(null);
      reject(new Error('Network error during direct cloud upload. Check your connection and bucket CORS policy.'));
    };

    xhr.onabort = () => {
      registerXhr(null);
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
  await putBlobWithProgress(
    auth.uploadUrl,
    file,
    { 'Content-Type': auth.contentType },
    () => undefined,
    () => undefined
  );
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
}): { promise: Promise<{ songId: string; fileSize: number; artworkObjectKey: string | null }>; controller: UploadAbortHandle } {
  let canceled = false;
  let activeXhr: XMLHttpRequest | null = null;
  let activeMultipart: { objectKey: string; uploadId: string } | null = null;

  const controller: UploadAbortHandle = {
    abort: () => {
      canceled = true;
      if (activeXhr) {
        activeXhr.abort();
        activeXhr = null;
      }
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

    // Optional artwork upload directly to R2
    let artworkObjectKey: string | null = null;
    if (params.artworkFile && auth.artwork) {
      await putBlobWithProgress(
        auth.artwork.uploadUrl,
        params.artworkFile,
        { 'Content-Type': auth.artwork.contentType },
        () => undefined,
        (xhr) => {
          activeXhr = xhr;
        }
      );
      artworkObjectKey = auth.artwork.objectKey;
      throwIfCanceled();
    }

    if (auth.mode === 'single' && auth.uploadUrl) {
      await putBlobWithProgress(
        auth.uploadUrl,
        params.file,
        auth.requiredHeaders,
        (loaded) => params.callbacks.onProgress(loaded, params.file.size),
        (xhr) => {
          activeXhr = xhr;
        }
      );
    } else if (auth.mode === 'multipart' && auth.uploadId) {
      const partSize = auth.partSize || MULTIPART_CHUNK_BYTES;
      const totalParts = auth.totalParts || Math.ceil(params.file.size / partSize);
      activeMultipart = { objectKey: auth.objectKey, uploadId: auth.uploadId };

      const completedParts: Array<{ partNumber: number; etag: string }> = [];
      let uploadedBeforePart = 0;

      try {
        for (let partNumber = 1; partNumber <= totalParts; partNumber += 1) {
          throwIfCanceled();
          const start = (partNumber - 1) * partSize;
          const end = Math.min(start + partSize, params.file.size);
          const chunk = params.file.slice(start, end);

          const partAuth = await requestMultipartPartUrl(params.getIdToken, {
            objectKey: auth.objectKey,
            uploadId: auth.uploadId,
            partNumber,
          });

          const { etag } = await putBlobWithProgress(
            partAuth.uploadUrl,
            chunk,
            {},
            (loaded) => params.callbacks.onProgress(uploadedBeforePart + loaded, params.file.size),
            (xhr) => {
              activeXhr = xhr;
            }
          );

          if (!etag) {
            throw new Error(
              `Missing ETag header on multipart part ${partNumber}. Ensure ETag is exposed in your bucket CORS policy.`
            );
          }

          uploadedBeforePart += chunk.size;
          completedParts.push({ partNumber, etag });
        }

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

    throwIfCanceled();
    params.callbacks.onStatus('verifying');
    params.callbacks.onProgress(params.file.size, params.file.size);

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
