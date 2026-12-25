import { Capacitor } from '@capacitor/core';
import { FirebaseAuthentication } from '@capacitor-firebase/authentication';
import {
  GoogleAuthProvider,
  linkWithPopup,
  reauthenticateWithPopup,
  signInWithPopup,
} from 'firebase/auth';
import { getFirebaseAuth } from '@/services/firebase/config';

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const GDRIVE_PREFIX = 'gdrive:';
const DRIVE_FOLDER_NAME = 'WITHOUT Music';
const TOKEN_STORAGE_KEY = 'without_gdrive_token_v1';
const FOLDER_STORAGE_KEY = 'without_gdrive_folder_v1';
const TOKEN_SAFETY_MARGIN_MS = 120_000;

interface StoredDriveToken {
  accessToken: string;
  expiresAt: number;
}

let memoryToken: StoredDriveToken | null = null;
let cachedFolderId: string | null = null;
const blobAudioCache = new Map<string, string>();
const blobArtworkCache = new Map<string, string>();

export function isGdriveKey(objectKeyOrId: string | null | undefined): boolean {
  return typeof objectKeyOrId === 'string' && objectKeyOrId.startsWith(GDRIVE_PREFIX);
}

export function extractGdriveFileId(objectKey: string): string {
  return objectKey.startsWith(GDRIVE_PREFIX)
    ? objectKey.slice(GDRIVE_PREFIX.length)
    : objectKey;
}

function saveToken(accessToken: string, expiresInSec = 3500): void {
  const entry: StoredDriveToken = {
    accessToken,
    expiresAt: Date.now() + expiresInSec * 1000,
  };
  memoryToken = entry;
  try {
    sessionStorage.setItem(TOKEN_STORAGE_KEY, JSON.stringify(entry));
  } catch {
    // Ignore storage quota errors
  }
}

export function getDriveAccessToken(): string | null {
  if (memoryToken && memoryToken.expiresAt - TOKEN_SAFETY_MARGIN_MS > Date.now()) {
    return memoryToken.accessToken;
  }
  try {
    const raw = sessionStorage.getItem(TOKEN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredDriveToken;
    if (parsed?.accessToken && parsed.expiresAt - TOKEN_SAFETY_MARGIN_MS > Date.now()) {
      memoryToken = parsed;
      return parsed.accessToken;
    }
  } catch {
    // Ignore malformed token
  }
  return null;
}

export function isDriveConnected(): boolean {
  return Boolean(getDriveAccessToken());
}

export function clearDriveSession(): void {
  memoryToken = null;
  cachedFolderId = null;
  try {
    sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    sessionStorage.removeItem(FOLDER_STORAGE_KEY);
  } catch {
    // Ignore
  }
  blobAudioCache.forEach((url) => URL.revokeObjectURL(url));
  blobAudioCache.clear();
  blobArtworkCache.forEach((url) => URL.revokeObjectURL(url));
  blobArtworkCache.clear();
}

/**
 * Connects the signed-in user's own Google Drive using the minimal `drive.file` scope
 * (WITHOUT can only access files it uploads itself, never personal Drive files).
 */
export async function connectGoogleDrive(): Promise<string> {
  if (Capacitor.isNativePlatform()) {
    // Force Android account picker so the user always chooses which Google account to connect.
    await FirebaseAuthentication.signOut().catch(() => undefined);
    const result = await FirebaseAuthentication.signInWithGoogle({
      scopes: [DRIVE_SCOPE],
      useCredentialManager: false,
    });
    const accessToken = result.credential?.accessToken;
    if (!accessToken) {
      throw new Error('Could not get Google Drive permission. Please try again and allow Drive access.');
    }
    saveToken(accessToken, 3400);
    return accessToken;
  }

  const auth = getFirebaseAuth();
  const provider = new GoogleAuthProvider();
  provider.addScope(DRIVE_SCOPE);
  provider.setCustomParameters({ prompt: 'select_account' });

  let result;
  if (auth.currentUser) {
    const hasGoogle = auth.currentUser.providerData.some((p) => p.providerId === 'google.com');
    result = hasGoogle
      ? await reauthenticateWithPopup(auth.currentUser, provider)
      : await linkWithPopup(auth.currentUser, provider);
  } else {
    result = await signInWithPopup(auth, provider);
  }

  const credential = GoogleAuthProvider.credentialFromResult(result);
  const accessToken = credential?.accessToken;
  if (!accessToken) {
    throw new Error('Google Drive access token was not returned. Please allow Drive permission and try again.');
  }
  saveToken(accessToken, 3400);
  return accessToken;
}

export async function ensureDriveToken(): Promise<string> {
  const existing = getDriveAccessToken();
  if (existing) return existing;
  return connectGoogleDrive();
}

export interface DriveQuotaInfo {
  usageBytes: number;
  limitBytes: number;
  remainingBytes: number;
  usagePercent: number;
}

export async function fetchDriveStorageQuota(): Promise<DriveQuotaInfo> {
  const token = await ensureDriveToken();
  const res = await fetch('https://www.googleapis.com/drive/v3/about?fields=storageQuota', {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 401) {
    clearDriveSession();
    throw new Error('Google Drive session expired. Tap Connect Google Drive to reconnect.');
  }
  if (!res.ok) {
    throw new Error(`Google Drive quota check failed (HTTP ${res.status}).`);
  }
  const data = (await res.json()) as {
    storageQuota?: { usage?: string; limit?: string };
  };
  const usageBytes = Number(data.storageQuota?.usage || 0);
  const limitBytes = Number(data.storageQuota?.limit || 15_000_000_000);
  const remainingBytes = Math.max(0, limitBytes - usageBytes);
  const usagePercent = limitBytes > 0 ? Math.min(100, (usageBytes / limitBytes) * 100) : 0;
  return { usageBytes, limitBytes, remainingBytes, usagePercent };
}

async function ensureWithoutFolder(token: string): Promise<string> {
  if (cachedFolderId) return cachedFolderId;
  try {
    const stored = sessionStorage.getItem(FOLDER_STORAGE_KEY);
    if (stored) {
      cachedFolderId = stored;
      return stored;
    }
  } catch {
    // Ignore
  }

  const query = encodeURIComponent(
    `name = '${DRIVE_FOLDER_NAME}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`
  );
  const searchRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${query}&fields=files(id,name)&pageSize=5`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (searchRes.ok) {
    const found = (await searchRes.json()) as { files?: Array<{ id: string }> };
    if (found.files && found.files.length > 0) {
      cachedFolderId = found.files[0].id;
      try {
        sessionStorage.setItem(FOLDER_STORAGE_KEY, cachedFolderId);
      } catch {
        // Ignore
      }
      return cachedFolderId;
    }
  }

  const createRes = await fetch('https://www.googleapis.com/drive/v3/files?fields=id', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: DRIVE_FOLDER_NAME,
      mimeType: 'application/vnd.google-apps.folder',
    }),
  });
  if (!createRes.ok) {
    const detail = await createRes.text().catch(() => '');
    throw new Error(`Could not create "${DRIVE_FOLDER_NAME}" folder in Google Drive (${createRes.status}). ${detail}`);
  }
  const created = (await createRes.json()) as { id: string };
  cachedFolderId = created.id;
  try {
    sessionStorage.setItem(FOLDER_STORAGE_KEY, cachedFolderId);
  } catch {
    // Ignore
  }
  return created.id;
}

/**
 * Uploads any size audio or artwork file directly to the user's own Google Drive
 * using Google's resumable upload protocol (supports multi-GB files with live progress & abort).
 */
export function uploadFileToGoogleDrive(params: {
  file: File;
  displayName?: string;
  onProgress?: (loaded: number, total: number) => void;
}): { promise: Promise<{ fileId: string; fileSize: number }>; abort: () => void } {
  let aborted = false;
  let activeXhr: XMLHttpRequest | null = null;

  const abort = () => {
    aborted = true;
    activeXhr?.abort();
  };

  const promise = (async () => {
    const token = await ensureDriveToken();
    const folderId = await ensureWithoutFolder(token);
    if (aborted) throw new DOMException('Aborted', 'AbortError');

    const contentType = params.file.type || 'application/octet-stream';
    const initRes = await fetch(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,size',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': contentType,
          'X-Upload-Content-Length': String(params.file.size),
        },
        body: JSON.stringify({
          name: params.displayName || params.file.name,
          parents: [folderId],
        }),
      }
    );

    if (initRes.status === 401) {
      clearDriveSession();
      throw new Error('Google Drive permission expired. Please reconnect Google Drive and retry.');
    }
    if (!initRes.ok) {
      const txt = await initRes.text().catch(() => '');
      throw new Error(`Google Drive upload init failed (HTTP ${initRes.status}). ${txt}`);
    }

    const uploadUrl = initRes.headers.get('Location');
    if (!uploadUrl) {
      throw new Error('Google Drive did not return a resumable upload session URL.');
    }

    if (aborted) throw new DOMException('Aborted', 'AbortError');

    return await new Promise<{ fileId: string; fileSize: number }>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      activeXhr = xhr;
      xhr.open('PUT', uploadUrl, true);
      xhr.setRequestHeader('Content-Type', contentType);

      let lastEmit = 0;
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable) {
          const now = Date.now();
          if (now - lastEmit >= 150 || ev.loaded >= ev.total) {
            lastEmit = now;
            params.onProgress?.(ev.loaded, ev.total);
          }
        }
      };

      xhr.onload = () => {
        activeXhr = null;
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            const body = JSON.parse(xhr.responseText) as { id: string; size?: string };
            resolve({
              fileId: body.id,
              fileSize: Number(body.size || params.file.size),
            });
          } catch {
            reject(new Error('Invalid response received from Google Drive.'));
          }
        } else if (xhr.status === 403 && /storageQuotaExceeded/i.test(xhr.responseText)) {
          reject(new Error('Your Google Drive storage is full (15 GB free limit). Free space or upgrade Google One.'));
        } else {
          reject(new Error(`Google Drive upload failed (HTTP ${xhr.status}).`));
        }
      };

      xhr.onerror = () => {
        activeXhr = null;
        reject(new Error('Network error during Google Drive upload.'));
      };

      xhr.onabort = () => {
        activeXhr = null;
        reject(new DOMException('Upload canceled', 'AbortError'));
      };

      xhr.send(params.file);
    });
  })();

  return { promise, abort };
}

export async function deleteFileFromGoogleDrive(objectKeyOrId: string): Promise<void> {
  const token = await ensureDriveToken();
  const fileId = extractGdriveFileId(objectKeyOrId);
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 404) return;
  if (res.status === 401) {
    clearDriveSession();
    throw new Error('Google Drive session expired. Please reconnect Google Drive to delete this file.');
  }
  if (!res.ok) {
    throw new Error(`Could not delete file from Google Drive (HTTP ${res.status}).`);
  }
}

export async function fetchDriveAudioBlobUrl(objectKeyOrId: string): Promise<string> {
  const fileId = extractGdriveFileId(objectKeyOrId);
  const cached = blobAudioCache.get(fileId);
  if (cached) return cached;

  const token = await ensureDriveToken();
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (res.status === 401) {
    clearDriveSession();
    throw new Error('Google Drive session expired. Reconnect Google Drive to play this track.');
  }
  if (!res.ok) {
    throw new Error(`Unable to stream track from Google Drive (HTTP ${res.status}).`);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  // Keep only a small in-memory cache of the most recent 2 Drive tracks
  if (blobAudioCache.size >= 2) {
    const oldestKey = blobAudioCache.keys().next().value;
    if (oldestKey) {
      const oldestUrl = blobAudioCache.get(oldestKey);
      if (oldestUrl) URL.revokeObjectURL(oldestUrl);
      blobAudioCache.delete(oldestKey);
    }
  }
  blobAudioCache.set(fileId, url);
  return url;
}

export async function fetchDriveArtworkBlobUrl(objectKeyOrId: string): Promise<string | null> {
  const fileId = extractGdriveFileId(objectKeyOrId);
  const cached = blobArtworkCache.get(fileId);
  if (cached) return cached;

  const token = getDriveAccessToken();
  if (!token) return null;
  try {
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!res.ok) return null;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    blobArtworkCache.set(fileId, url);
    return url;
  } catch {
    return null;
  }
}

export function getDriveMediaUrl(objectKeyOrId: string): string {
  const fileId = extractGdriveFileId(objectKeyOrId);
  return `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;
}
