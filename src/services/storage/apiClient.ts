import { API_BASE_URL } from '@/utils/constants';
import type {
  MultipartPartUrlResponse,
  SignedUrlResponse,
  StorageSummary,
  UploadAuthorizeResponse,
} from '@/types';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string
  ) {
    super(message);
  }
}

async function apiRequest<T>(
  path: string,
  getIdToken: (forceRefresh?: boolean) => Promise<string>,
  options: RequestInit = {}
): Promise<T> {
  const token = await getIdToken(false);

  const execute = async (bearer: string) => {
    try {
      return await fetch(`${API_BASE_URL}${path}`, {
        ...options,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${bearer}`,
          ...(options.headers || {}),
        },
      });
    } catch {
      throw new ApiError(
        0,
        `Cannot reach API server (${API_BASE_URL}). Check your internet connection, browser extensions, or verify this page URL (${window.location.origin}) is allowed by Worker CORS.`,
        'NETWORK_ERROR'
      );
    }
  };

  let res = await execute(token);

  // Retry once with a refreshed Firebase token if 401 (expired token)
  if (res.status === 401) {
    const refreshedToken = await getIdToken(true);
    res = await execute(refreshedToken);
  }

  let data: unknown = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }

  if (!res.ok) {
    const errObj = (data || {}) as { error?: string; code?: string };
    throw new ApiError(
      res.status,
      errObj.error || `Request failed with HTTP ${res.status}`,
      errObj.code
    );
  }

  return data as T;
}

export async function authorizeUpload(
  getIdToken: (force?: boolean) => Promise<string>,
  payload: {
    fileName: string;
    fileSize: number;
    mimeType: string;
    artworkMimeType?: string | null;
    artworkSize?: number | null;
  }
): Promise<UploadAuthorizeResponse> {
  return apiRequest<UploadAuthorizeResponse>('/v1/uploads/authorize', getIdToken, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function requestMultipartPartUrl(
  getIdToken: (force?: boolean) => Promise<string>,
  payload: { objectKey: string; uploadId: string; partNumber: number }
): Promise<MultipartPartUrlResponse> {
  return apiRequest<MultipartPartUrlResponse>('/v1/uploads/multipart/part-url', getIdToken, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function requestBatchMultipartPartUrls(
  getIdToken: (force?: boolean) => Promise<string>,
  payload: { objectKey: string; uploadId: string; partNumbers: number[] }
): Promise<Record<number, string>> {
  const res = await apiRequest<{ urls: Record<string, string> }>(
    '/v1/uploads/multipart/batch-part-urls',
    getIdToken,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
  const map: Record<number, string> = {};
  if (res?.urls) {
    for (const [k, v] of Object.entries(res.urls)) {
      map[Number(k)] = v;
    }
  }
  return map;
}

export async function completeMultipartUpload(
  getIdToken: (force?: boolean) => Promise<string>,
  payload: {
    objectKey: string;
    uploadId: string;
    parts: Array<{ partNumber: number; etag: string }>;
  }
): Promise<{ ok: boolean; objectKey: string }> {
  return apiRequest('/v1/uploads/multipart/complete', getIdToken, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function abortMultipartUpload(
  getIdToken: (force?: boolean) => Promise<string>,
  payload: { objectKey: string; uploadId: string }
): Promise<void> {
  await apiRequest('/v1/uploads/multipart/abort', getIdToken, {
    method: 'POST',
    body: JSON.stringify(payload),
  }).catch(() => undefined);
}

export async function confirmUpload(
  getIdToken: (force?: boolean) => Promise<string>,
  payload: {
    songId: string;
    objectKey: string;
    artworkObjectKey?: string | null;
    title: string;
    artist: string;
    album: string;
    genre: string;
    duration: number;
    mimeType: string;
  }
): Promise<{ ok: boolean; songId: string; fileSize: number; storageUsed: number; artworkObjectKey: string | null }> {
  return apiRequest('/v1/uploads/confirm', getIdToken, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function authorizeArtworkUpload(
  getIdToken: (force?: boolean) => Promise<string>,
  payload: { mimeType: string; size: number }
): Promise<{ objectKey: string; uploadUrl: string; contentType: string; expiresAt: number }> {
  return apiRequest('/v1/artwork/authorize', getIdToken, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function getSignedStreamUrl(
  getIdToken: (force?: boolean) => Promise<string>,
  songId: string
): Promise<SignedUrlResponse> {
  return apiRequest<SignedUrlResponse>(`/v1/songs/${encodeURIComponent(songId)}/stream-url`, getIdToken, {
    method: 'GET',
  });
}

export async function getBatchSignedStreamUrls(
  getIdToken: (force?: boolean) => Promise<string>,
  songIds: string[]
): Promise<Record<string, SignedUrlResponse>> {
  if (songIds.length === 0) return {};
  const res = await apiRequest<{ urls: Record<string, SignedUrlResponse> }>(
    '/v1/songs/batch-stream-urls',
    getIdToken,
    {
      method: 'POST',
      body: JSON.stringify({ songIds: songIds.slice(0, 20) }),
    }
  );
  return res.urls || {};
}

export async function getSignedArtworkUrl(
  getIdToken: (force?: boolean) => Promise<string>,
  objectKey: string
): Promise<SignedUrlResponse> {
  return apiRequest<SignedUrlResponse>('/v1/artwork/url', getIdToken, {
    method: 'POST',
    body: JSON.stringify({ objectKey }),
  });
}

export async function attachSongArtwork(
  getIdToken: (force?: boolean) => Promise<string>,
  songId: string,
  artworkObjectKey: string
): Promise<{ ok: boolean; songId: string; artworkObjectKey: string; storageUsed: number }> {
  return apiRequest(`/v1/songs/${encodeURIComponent(songId)}/artwork`, getIdToken, {
    method: 'POST',
    body: JSON.stringify({ artworkObjectKey }),
  });
}

export async function deleteSongRemote(
  getIdToken: (force?: boolean) => Promise<string>,
  songId: string
): Promise<{ ok: boolean; songId: string; storageUsed: number }> {
  return apiRequest(`/v1/songs/${encodeURIComponent(songId)}`, getIdToken, {
    method: 'DELETE',
  });
}

export async function fetchStorageSummary(
  getIdToken: (force?: boolean) => Promise<string>
): Promise<StorageSummary> {
  return apiRequest<StorageSummary>('/v1/storage/summary', getIdToken, {
    method: 'GET',
  });
}

export async function cleanupOrphanFiles(
  getIdToken: (force?: boolean) => Promise<string>
): Promise<{ ok: boolean; deletedCount: number; reclaimedBytes: number; storageUsed: number }> {
  return apiRequest('/v1/storage/cleanup-orphans', getIdToken, {
    method: 'POST',
  });
}

export async function checkWorkerHealth(): Promise<{
  ok: boolean;
  provider?: string;
  storageConfigured?: boolean;
  r2Configured?: boolean;
  firebaseConfigured?: boolean;
}> {
  const res = await fetch(`${API_BASE_URL}/health`, { method: 'GET' });
  if (!res.ok) throw new Error(`Worker health check returned HTTP ${res.status}`);
  return res.json();
}
