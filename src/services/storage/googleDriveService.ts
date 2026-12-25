import { Capacitor } from '@capacitor/core';
import { FirebaseAuthentication } from '@capacitor-firebase/authentication';
import {
  GoogleAuthProvider,
  linkWithPopup,
  reauthenticateWithPopup,
  signInWithPopup,
} from 'firebase/auth';
import { getFirebaseAuth } from '@/services/firebase/config';
import { WithoutDrive } from './nativeDrivePlugin';

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const GDRIVE_PREFIX = 'gdrive:';
const DRIVE_FOLDER_NAME = 'WITHOUT Music';
const TOKEN_STORAGE_KEY = 'without_gdrive_token_v2';
const PROFILE_STORAGE_PREFIX = 'without_gdrive_profile_v2:';
const PENDING_DELETES_PREFIX = 'without_gdrive_pending_deletes_v1:';
const ACTIVE_UID_KEY = 'without_gdrive_active_uid';
const TOKEN_SAFETY_MARGIN_MS = 120_000;
const MULTIPART_DIRECT_LIMIT_BYTES = 5 * 1024 * 1024; // 5 MB: single-request upload (2x faster!)
const DRIVE_STATE_EVENT = 'without:drive-state';

interface StoredDriveToken {
  accessToken: string;
  expiresAt: number;
  email: string | null;
  uid: string | null;
}

export interface StoredDriveProfile {
  connected: boolean;
  email: string | null;
  folderId: string | null;
  connectedAt: number;
}

export interface DriveQuotaInfo {
  usageBytes: number;
  limitBytes: number;
  remainingBytes: number;
  usagePercent: number;
}

export class DriveAuthNeededError extends Error {
  constructor(message = 'Tap Connect Google Drive once to authorize access.') {
    super(message);
    this.name = 'DriveAuthNeededError';
  }
}

let memoryToken: StoredDriveToken | null = null;
let cachedFolderId: string | null = null;
let inflightTokenPromise: Promise<string | null> | null = null;
let inflightFolderPromise: Promise<string> | null = null;
let flushingPendingDeletes = false;
const blobAudioCache = new Map<string, string>();
const blobArtworkCache = new Map<string, string>();

function emitDriveStateChange(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(DRIVE_STATE_EVENT));
  }
}

export function onDriveStateChange(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  window.addEventListener(DRIVE_STATE_EVENT, listener);
  return () => window.removeEventListener(DRIVE_STATE_EVENT, listener);
}

function resolveActiveUid(explicitUid?: string | null): string | null {
  if (explicitUid) return explicitUid;
  try {
    const authUser = getFirebaseAuth().currentUser;
    if (authUser?.uid) return authUser.uid;
  } catch {
    // Firebase may not be initialized yet
  }
  try {
    return localStorage.getItem(ACTIVE_UID_KEY);
  } catch {
    return null;
  }
}

export function isGdriveKey(objectKeyOrId: string | null | undefined): boolean {
  return typeof objectKeyOrId === 'string' && objectKeyOrId.startsWith(GDRIVE_PREFIX);
}

export function extractGdriveFileId(objectKey: string): string {
  return objectKey.startsWith(GDRIVE_PREFIX)
    ? objectKey.slice(GDRIVE_PREFIX.length)
    : objectKey;
}

export function getStoredDriveProfile(uid?: string | null): StoredDriveProfile | null {
  const targetUid = resolveActiveUid(uid);
  if (!targetUid) return null;
  try {
    const raw = localStorage.getItem(`${PROFILE_STORAGE_PREFIX}${targetUid}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredDriveProfile;
    if (parsed && typeof parsed.connected === 'boolean') return parsed;
  } catch {
    // Ignore malformed JSON
  }
  return null;
}

function saveDriveProfile(uid: string | null, patch: Partial<StoredDriveProfile>): void {
  if (!uid) return;
  try {
    localStorage.setItem(ACTIVE_UID_KEY, uid);
    const existing = getStoredDriveProfile(uid);
    const next: StoredDriveProfile = {
      connected: patch.connected ?? existing?.connected ?? true,
      email: patch.email !== undefined ? patch.email : existing?.email ?? null,
      folderId: patch.folderId !== undefined ? patch.folderId : existing?.folderId ?? null,
      connectedAt: patch.connectedAt ?? existing?.connectedAt ?? Date.now(),
    };
    localStorage.setItem(`${PROFILE_STORAGE_PREFIX}${uid}`, JSON.stringify(next));
    if (next.folderId) cachedFolderId = next.folderId;
    emitDriveStateChange();
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Hydrates persisted Google Drive connection metadata from Firestore user preferences
 * so once a user connects Google Drive, it stays remembered across devices & restarts.
 */
export function hydrateDriveConnectionFromProfile(
  uid: string,
  prefs?: { driveConnected?: boolean; driveEmail?: string | null; driveFolderId?: string | null }
): void {
  try {
    localStorage.setItem(ACTIVE_UID_KEY, uid);
  } catch {
    // Ignore
  }
  if (!prefs) return;
  const local = getStoredDriveProfile(uid);
  if (prefs.driveConnected && !local?.connected) {
    saveDriveProfile(uid, {
      connected: true,
      email: prefs.driveEmail ?? null,
      folderId: prefs.driveFolderId ?? null,
      connectedAt: Date.now(),
    });
  } else if (prefs.driveFolderId && !local?.folderId) {
    saveDriveProfile(uid, { folderId: prefs.driveFolderId });
  }
}

function saveToken(accessToken: string, expiresInSec = 3500, email?: string | null): void {
  const uid = resolveActiveUid();
  const entry: StoredDriveToken = {
    accessToken,
    expiresAt: Date.now() + expiresInSec * 1000,
    email: email ?? getStoredDriveProfile(uid)?.email ?? null,
    uid,
  };
  memoryToken = entry;
  try {
    localStorage.setItem(TOKEN_STORAGE_KEY, JSON.stringify(entry));
  } catch {
    // Ignore storage quota errors
  }
  if (uid) {
    saveDriveProfile(uid, {
      connected: true,
      email: entry.email,
      connectedAt: getStoredDriveProfile(uid)?.connectedAt ?? Date.now(),
    });
  } else {
    emitDriveStateChange();
  }
  void flushPendingDriveDeletes(uid);
}

export function getDriveAccessToken(): string | null {
  const uid = resolveActiveUid();
  if (
    memoryToken &&
    memoryToken.expiresAt - TOKEN_SAFETY_MARGIN_MS > Date.now() &&
    (!uid || !memoryToken.uid || memoryToken.uid === uid)
  ) {
    return memoryToken.accessToken;
  }
  try {
    const raw = localStorage.getItem(TOKEN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredDriveToken;
    if (
      parsed?.accessToken &&
      parsed.expiresAt - TOKEN_SAFETY_MARGIN_MS > Date.now() &&
      (!uid || !parsed.uid || parsed.uid === uid)
    ) {
      memoryToken = parsed;
      return parsed.accessToken;
    }
  } catch {
    // Ignore malformed token
  }
  return null;
}

/**
 * Returns true if the user has connected Google Drive (persisted across app restarts
 * and token expirations — only false before first connect or after explicit Disconnect).
 */
export function isDriveConnected(uid?: string | null): boolean {
  if (getDriveAccessToken()) return true;
  return Boolean(getStoredDriveProfile(uid)?.connected);
}

export function getConnectedDriveEmail(uid?: string | null): string | null {
  return getStoredDriveProfile(uid)?.email ?? memoryToken?.email ?? null;
}

/**
 * Clears ONLY the active in-memory/localStorage OAuth token (used on app Logout or 401),
 * while preserving the user's remembered Drive connection metadata and pending deletes.
 */
export function clearDriveActiveToken(): void {
  memoryToken = null;
  try {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // Ignore
  }
  blobAudioCache.forEach((url) => URL.revokeObjectURL(url));
  blobAudioCache.clear();
  blobArtworkCache.forEach((url) => URL.revokeObjectURL(url));
  blobArtworkCache.clear();
}

/**
 * Explicitly disconnects Google Drive (only called when the user clicks "Disconnect").
 */
export function clearDriveSession(): void {
  const uid = resolveActiveUid();
  clearDriveActiveToken();
  cachedFolderId = null;
  if (uid) {
    try {
      localStorage.removeItem(`${PROFILE_STORAGE_PREFIX}${uid}`);
    } catch {
      // Ignore
    }
  }
  if (Capacitor.isNativePlatform()) {
    void WithoutDrive.disconnect().catch(() => undefined);
  }
  emitDriveStateChange();
}

// ============================================================
// Pending Background Delete Queue (Zero-Login Deletion!)
// ============================================================
function readPendingDeletes(uid: string): string[] {
  try {
    const raw = localStorage.getItem(`${PENDING_DELETES_PREFIX}${uid}`);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string' && x.length > 0) : [];
  } catch {
    return [];
  }
}

function writePendingDeletes(uid: string, ids: string[]): void {
  try {
    const unique = Array.from(new Set(ids));
    if (unique.length === 0) {
      localStorage.removeItem(`${PENDING_DELETES_PREFIX}${uid}`);
    } else {
      localStorage.setItem(`${PENDING_DELETES_PREFIX}${uid}`, JSON.stringify(unique));
    }
  } catch {
    // Ignore storage quota errors
  }
}

function queuePendingDriveDelete(fileId: string, uid?: string | null): void {
  const targetUid = resolveActiveUid(uid);
  if (!targetUid || !fileId) return;
  const list = readPendingDeletes(targetUid);
  if (!list.includes(fileId)) {
    list.push(fileId);
    writePendingDeletes(targetUid, list);
  }
}

export async function flushPendingDriveDeletes(uid?: string | null): Promise<void> {
  const targetUid = resolveActiveUid(uid);
  if (!targetUid || flushingPendingDeletes) return;
  const pending = readPendingDeletes(targetUid);
  if (pending.length === 0) return;
  const token = getDriveAccessToken();
  if (!token) return;

  flushingPendingDeletes = true;
  try {
    const remaining: string[] = [];
    for (const fileId of pending) {
      try {
        const res = await fetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`,
          { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } }
        );
        if (!res.ok && res.status !== 404 && res.status !== 410) {
          remaining.push(fileId);
        }
      } catch {
        remaining.push(fileId);
      }
    }
    writePendingDeletes(targetUid, remaining);
  } finally {
    flushingPendingDeletes = false;
  }
}

// ============================================================
// Silent Token Refresh + Interactive Connect (Deduplicated!)
// ============================================================
export async function tryGetDriveTokenSilently(forceRefresh = false): Promise<string | null> {
  if (!forceRefresh) {
    const existing = getDriveAccessToken();
    if (existing) return existing;
  } else {
    clearDriveActiveToken();
  }

  if (inflightTokenPromise) {
    return inflightTokenPromise;
  }

  const run = async (): Promise<string | null> => {
    const uid = resolveActiveUid();
    const profile = getStoredDriveProfile(uid);

    // NEVER silently auto-connect before the user has explicitly picked & linked a Drive account!
    if (!profile?.connected) {
      return null;
    }

    if (Capacitor.isNativePlatform()) {
      try {
        const res = await WithoutDrive.getSilentAccessToken({
          scope: DRIVE_SCOPE,
          email: profile.email ?? null,
          clearToken: forceRefresh,
        });
        if (res.accessToken) {
          saveToken(res.accessToken, 3400, res.email ?? profile.email ?? null);
          return res.accessToken;
        }
        return null;
      } catch {
        return null;
      }
    }

    // On Web, browsers disallow silent OAuth popups without a user gesture,
    // so never force a popup during background operations.
    return null;
  };

  inflightTokenPromise = run().finally(() => {
    inflightTokenPromise = null;
  });
  return inflightTokenPromise;
}

/**
 * Connects the signed-in user's Google Drive using the minimal `drive.file` scope
 * (WITHOUT can only access files it uploads itself, never personal Drive files).
 * Once connected, future refreshes happen silently without asking to log in again.
 */
export async function connectGoogleDrive(options?: {
  forceAccountPicker?: boolean;
}): Promise<{ accessToken: string; email: string | null }> {
  const uid = resolveActiveUid();
  const profile = getStoredDriveProfile(uid);
  const isFirstTimeConnect = !profile?.connected;
  const shouldShowAccountPicker = Boolean(options?.forceAccountPicker) || isFirstTimeConnect;

  // Already-connected users: try silent refresh FIRST so they never have to log in again!
  // First-time users (or Switch Account): ALWAYS let the user authenticate & choose which Drive account to connect.
  if (!shouldShowAccountPicker) {
    const silent = await tryGetDriveTokenSilently(false);
    if (silent) {
      return { accessToken: silent, email: getConnectedDriveEmail(uid) };
    }
  }

  if (Capacitor.isNativePlatform()) {
    if (shouldShowAccountPicker) {
      // Clear cached GoogleSignIn selection so Android ALWAYS shows the account picker on first connect / switch
      await WithoutDrive.disconnect().catch(() => undefined);
    }
    const result = await FirebaseAuthentication.signInWithGoogle({
      scopes: [DRIVE_SCOPE],
      useCredentialManager: false,
    });
    const accessToken = result.credential?.accessToken;
    const email = result.user?.email ?? (!isFirstTimeConnect ? profile?.email : null) ?? null;
    if (!accessToken) {
      throw new Error('Could not get Google Drive permission. Please try again and allow Drive access.');
    }
    saveToken(accessToken, 3400, email);
    return { accessToken, email };
  }

  const auth = getFirebaseAuth();
  const provider = new GoogleAuthProvider();
  provider.addScope(DRIVE_SCOPE);

  const hintEmail = !shouldShowAccountPicker ? profile?.email || null : null;
  if (shouldShowAccountPicker || !hintEmail) {
    provider.setCustomParameters({ prompt: 'select_account' });
  } else {
    provider.setCustomParameters({ login_hint: hintEmail });
  }

  let result;
  try {
    if (auth.currentUser) {
      const hasGoogle = auth.currentUser.providerData.some((p) => p.providerId === 'google.com');
      result = hasGoogle
        ? await reauthenticateWithPopup(auth.currentUser, provider)
        : await linkWithPopup(auth.currentUser, provider);
    } else {
      result = await signInWithPopup(auth, provider);
    }
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code === 'auth/user-mismatch') {
      throw new Error(
        `Please select your signed-in Google account (${auth.currentUser?.email || 'current account'}) on Web, or use the Android app to link a different Drive account.`
      );
    }
    throw err;
  }

  const credential = GoogleAuthProvider.credentialFromResult(result);
  const accessToken = credential?.accessToken;
  const email = result.user?.email ?? hintEmail ?? null;
  if (!accessToken) {
    throw new Error('Google Drive access token was not returned. Please allow Drive permission and try again.');
  }
  saveToken(accessToken, 3400, email);
  return { accessToken, email };
}

export async function ensureDriveToken(options?: {
  allowInteractive?: boolean;
}): Promise<string> {
  const allowInteractive = options?.allowInteractive ?? true;
  const silent = await tryGetDriveTokenSilently(false);
  if (silent) return silent;
  if (!allowInteractive) {
    throw new DriveAuthNeededError(
      'Google Drive session expired. Open Cloud Storage and tap Reconnect once.'
    );
  }
  const connected = await connectGoogleDrive({ forceAccountPicker: false });
  return connected.accessToken;
}

export async function fetchDriveStorageQuota(): Promise<DriveQuotaInfo> {
  let token = await ensureDriveToken({ allowInteractive: false });
  let res = await fetch('https://www.googleapis.com/drive/v3/about?fields=storageQuota', {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 401) {
    const refreshed = await tryGetDriveTokenSilently(true);
    if (!refreshed) {
      clearDriveActiveToken();
      throw new DriveAuthNeededError('Google Drive token expired. Tap Refresh/Reconnect to resume.');
    }
    token = refreshed;
    res = await fetch('https://www.googleapis.com/drive/v3/about?fields=storageQuota', {
      headers: { Authorization: `Bearer ${token}` },
    });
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
  const uid = resolveActiveUid();
  if (cachedFolderId) return cachedFolderId;
  const storedFolder = getStoredDriveProfile(uid)?.folderId;
  if (storedFolder) {
    cachedFolderId = storedFolder;
    return storedFolder;
  }

  // Deduplicate concurrent folder creation so batch uploads never create duplicate folders
  if (inflightFolderPromise) {
    return inflightFolderPromise;
  }

  const run = async (): Promise<string> => {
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
        const id = found.files[0].id;
        cachedFolderId = id;
        saveDriveProfile(uid, { folderId: id });
        return id;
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
    saveDriveProfile(uid, { folderId: created.id });
    return created.id;
  };

  inflightFolderPromise = run().finally(() => {
    inflightFolderPromise = null;
  });
  return inflightFolderPromise;
}

/**
 * Fast Google Drive upload:
 * - Files <= 5 MB use single-request multipart upload (2x faster, skips session init round trip!)
 * - Larger files use Google's resumable upload protocol with live throttled progress & abort.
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
    let token = await ensureDriveToken({ allowInteractive: true });
    const folderId = await ensureWithoutFolder(token);
    if (aborted) throw new DOMException('Aborted', 'AbortError');

    const contentType = params.file.type || 'application/octet-stream';
    const fileName = params.displayName || params.file.name;

    // Fast path: single-request multipart upload for files <= 5 MB (cover art & short tracks)
    if (params.file.size <= MULTIPART_DIRECT_LIMIT_BYTES) {
      const metadata = new Blob(
        [JSON.stringify({ name: fileName, parents: [folderId] })],
        { type: 'application/json; charset=UTF-8' }
      );
      const form = new FormData();
      form.append('metadata', metadata);
      form.append('file', params.file);

      return await new Promise<{ fileId: string; fileSize: number }>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        activeXhr = xhr;
        xhr.open(
          'POST',
          'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,size',
          true
        );
        xhr.setRequestHeader('Authorization', `Bearer ${token}`);

        let lastEmit = 0;
        xhr.upload.onprogress = (ev) => {
          if (ev.lengthComputable) {
            const now = Date.now();
            if (now - lastEmit >= 220 || ev.loaded >= ev.total) {
              lastEmit = now;
              params.onProgress?.(Math.min(ev.loaded, params.file.size), params.file.size);
            }
          }
        };

        xhr.onload = () => {
          activeXhr = null;
          if (xhr.status >= 200 && xhr.status < 300) {
            try {
              const body = JSON.parse(xhr.responseText) as { id: string; size?: string };
              resolve({ fileId: body.id, fileSize: Number(body.size || params.file.size) });
            } catch {
              reject(new Error('Invalid response received from Google Drive.'));
            }
          } else if (xhr.status === 401) {
            clearDriveActiveToken();
            reject(new DriveAuthNeededError('Google Drive session expired. Please reconnect once and retry.'));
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
        xhr.send(form);
      });
    }

    // Resumable upload for large files (> 5 MB)
    const initRequest = (bearer: string) =>
      fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,size', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${bearer}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': contentType,
          'X-Upload-Content-Length': String(params.file.size),
        },
        body: JSON.stringify({
          name: fileName,
          parents: [folderId],
        }),
      });

    let initRes = await initRequest(token);
    if (initRes.status === 401) {
      const refreshed = await tryGetDriveTokenSilently(true);
      if (refreshed) {
        token = refreshed;
        initRes = await initRequest(token);
      }
    }

    if (initRes.status === 401) {
      clearDriveActiveToken();
      throw new DriveAuthNeededError('Google Drive permission expired. Please reconnect Google Drive and retry.');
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
          if (now - lastEmit >= 220 || ev.loaded >= ev.total) {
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

/**
 * Deletes a file from Google Drive WITHOUT EVER forcing a login popup.
 * Uses cached token -> silent refresh on 401 -> queues for silent background cleanup if offline/expired.
 */
export async function deleteFileFromGoogleDrive(
  objectKeyOrId: string,
  uid?: string | null
): Promise<{ deleted: boolean; queued: boolean }> {
  const fileId = extractGdriveFileId(objectKeyOrId);
  let token = await tryGetDriveTokenSilently(false);

  if (!token) {
    queuePendingDriveDelete(fileId, uid);
    return { deleted: false, queued: true };
  }

  try {
    let res = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } }
    );

    if (res.status === 401) {
      const refreshed = await tryGetDriveTokenSilently(true);
      if (!refreshed) {
        queuePendingDriveDelete(fileId, uid);
        return { deleted: false, queued: true };
      }
      token = refreshed;
      res = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`,
        { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } }
      );
    }

    if (res.ok || res.status === 404 || res.status === 410) {
      return { deleted: true, queued: false };
    }

    queuePendingDriveDelete(fileId, uid);
    return { deleted: false, queued: true };
  } catch {
    queuePendingDriveDelete(fileId, uid);
    return { deleted: false, queued: true };
  }
}

export async function fetchDriveAudioBlobUrl(objectKeyOrId: string): Promise<string> {
  const fileId = extractGdriveFileId(objectKeyOrId);
  const cached = blobAudioCache.get(fileId);
  if (cached) return cached;

  let token = await ensureDriveToken({ allowInteractive: true });
  let res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (res.status === 401) {
    const refreshed = await tryGetDriveTokenSilently(true);
    if (!refreshed) {
      clearDriveActiveToken();
      throw new DriveAuthNeededError('Google Drive session expired. Reconnect Google Drive to play this track.');
    }
    token = refreshed;
    res = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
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

  // Never trigger an interactive login popup just to render cover art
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
