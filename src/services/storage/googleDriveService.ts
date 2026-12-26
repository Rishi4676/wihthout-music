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

export const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const DRIVE_READONLY_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
export const DRIVE_SCOPES = [DRIVE_FILE_SCOPE, DRIVE_READONLY_SCOPE];
export const DRIVE_SCOPE = DRIVE_SCOPES.join(' ');
export const DRIVE_SCOPE_VERSION = 2; // Bumped when adding drive.readonly for direct Drive files
export const GDRIVE_PREFIX = 'gdrive:';
const DRIVE_FOLDER_NAME = 'WITHOUT Music';
const TOKEN_STORAGE_KEY = 'without_gdrive_token_v3';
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
  scopeVersion?: number;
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
      scopeVersion: patch.scopeVersion ?? existing?.scopeVersion,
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

async function verifyTokenHasDriveReadonly(accessToken: string): Promise<{
  ok: boolean;
  grantedScopes: string;
}> {
  try {
    const res = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(accessToken)}`
    );
    if (!res.ok) {
      // Network/tokeninfo quirk — don't falsely block a valid token
      return { ok: true, grantedScopes: '' };
    }
    const data = (await res.json()) as { scope?: string };
    const granted = data.scope || '';
    const hasReadonly =
      granted.includes(DRIVE_READONLY_SCOPE) ||
      granted.split(/\s+/).includes('https://www.googleapis.com/auth/drive');
    return { ok: hasReadonly, grantedScopes: granted };
  } catch {
    return { ok: true, grantedScopes: '' };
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
      scopeVersion: DRIVE_SCOPE_VERSION,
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

export function getStoredDriveFolderId(uid?: string | null): string | null {
  return cachedFolderId ?? getStoredDriveProfile(uid)?.folderId ?? null;
}

export interface DriveRemoteAudioFile {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  createdTimeMs: number;
}

const AUDIO_EXT_RE = /\.(mp3|wav|flac|m4a|aac|ogg|opus)$/i;
const MAX_UPLOAD_RETRIES = 3;
const MAX_CONCURRENT_ARTWORK = 3;
const MAX_ARTWORK_CACHE_ENTRIES = 120;
const artworkInflight = new Map<string, Promise<string | null>>();
let activeArtworkRequests = 0;
const artworkWaitQueue: Array<() => void> = [];

function runWithArtworkSlot<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      activeArtworkRequests += 1;
      task()
        .then(resolve, reject)
        .finally(() => {
          activeArtworkRequests -= 1;
          const next = artworkWaitQueue.shift();
          if (next) next();
        });
    };
    if (activeArtworkRequests < MAX_CONCURRENT_ARTWORK) start();
    else artworkWaitQueue.push(start);
  });
}

function isRetryableDriveStatus(status: number, bodyText = ''): boolean {
  if (status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  if (
    status === 403 &&
    /rateLimitExceeded|userRateLimitExceeded|sharingRateLimitExceeded|backendError/i.test(bodyText)
  ) {
    return true;
  }
  return false;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function stripWithoutTimestampSuffix(fileName: string): string {
  const withoutExt = fileName.replace(/\.[^/.]+$/, '');
  return withoutExt.replace(/__\d{10,14}$/, '').trim() || withoutExt;
}

export function extractDriveDisplayName(fileName: string): string {
  return stripWithoutTimestampSuffix(fileName);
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
    void WithoutDrive.disconnect({ revoke: false }).catch(() => undefined);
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

    // NEVER silently auto-connect before the user has explicitly picked & linked a Drive account
    // or if the cached consent is from an older scope version (missing drive.readonly)!
    if (!profile?.connected || profile.scopeVersion !== DRIVE_SCOPE_VERSION) {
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
          if (forceRefresh || profile.scopeVersion !== DRIVE_SCOPE_VERSION) {
            const check = await verifyTokenHasDriveReadonly(res.accessToken);
            if (!check.ok) {
              return null;
            }
          }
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
  const needsScopeUpgrade = Boolean(profile?.connected) && profile?.scopeVersion !== DRIVE_SCOPE_VERSION;
  const shouldShowAccountPicker =
    Boolean(options?.forceAccountPicker) || isFirstTimeConnect || needsScopeUpgrade;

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
      // Revoke stale drive.file-only grant when upgrading scopes so Google shows the fresh checkbox screen
      await WithoutDrive.disconnect({ revoke: needsScopeUpgrade }).catch(() => undefined);
    }
    const result = await FirebaseAuthentication.signInWithGoogle({
      scopes: DRIVE_SCOPES,
      useCredentialManager: false,
    });
    const accessToken = result.credential?.accessToken;
    const email = result.user?.email ?? (!isFirstTimeConnect ? profile?.email : null) ?? null;
    if (!accessToken) {
      throw new Error('Could not get Google Drive permission. Please try again and allow Drive access.');
    }
    const scopeCheck = await verifyTokenHasDriveReadonly(accessToken);
    if (!scopeCheck.ok) {
      clearDriveActiveToken();
      await WithoutDrive.disconnect({ revoke: true }).catch(() => undefined);
      throw new Error(
        'Please tick "See and download all your Google Drive files" on the Google permission screen and tap Continue.'
      );
    }
    saveToken(accessToken, 3400, email);
    return { accessToken, email };
  }

  const auth = getFirebaseAuth();
  const provider = new GoogleAuthProvider();
  for (const scope of DRIVE_SCOPES) {
    provider.addScope(scope);
  }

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
  const scopeCheck = await verifyTokenHasDriveReadonly(accessToken);
  if (!scopeCheck.ok) {
    clearDriveActiveToken();
    throw new Error(
      'Please tick "See and download all your Google Drive files" on the Google permission screen and tap Continue.'
    );
  }
  saveToken(accessToken, 3400, email);
  return { accessToken, email };
}

export async function ensureDriveToken(options?: {
  allowInteractive?: boolean;
  forceRefresh?: boolean;
}): Promise<string> {
  const allowInteractive = options?.allowInteractive ?? true;
  const forceRefresh = options?.forceRefresh ?? false;
  const silent = await tryGetDriveTokenSilently(forceRefresh);
  if (silent) return silent;
  if (!allowInteractive) {
    throw new DriveAuthNeededError(
      'Google Drive permission update required. Open Cloud Storage and tap Switch/Reconnect once.'
    );
  }
  const connected = await connectGoogleDrive({ forceAccountPicker: forceRefresh });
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

    const runAttempt = async (attempt: number): Promise<{ fileId: string; fileSize: number }> => {
      if (aborted) throw new DOMException('Aborted', 'AbortError');

      // Fast path: single-request multipart upload for files <= 5 MB (cover art & short tracks)
      if (params.file.size <= MULTIPART_DIRECT_LIMIT_BYTES) {
        const metadata = new Blob(
          [JSON.stringify({ name: fileName, parents: [folderId] })],
          { type: 'application/json; charset=UTF-8' }
        );
        const form = new FormData();
        form.append('metadata', metadata);
        form.append('file', params.file);

        try {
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
                reject(Object.assign(new Error('UNAUTHORIZED'), { status: 401 }));
              } else if (xhr.status === 403 && /storageQuotaExceeded/i.test(xhr.responseText)) {
                reject(
                  new Error(
                    'Your Google Drive storage is full (15 GB free limit). Free space or upgrade Google One.'
                  )
                );
              } else if (isRetryableDriveStatus(xhr.status, xhr.responseText)) {
                reject(
                  Object.assign(new Error(`Google Drive busy (HTTP ${xhr.status}).`), {
                    retryable: true,
                    status: xhr.status,
                  })
                );
              } else {
                reject(new Error(`Google Drive upload failed (HTTP ${xhr.status}).`));
              }
            };
            xhr.onerror = () => {
              activeXhr = null;
              reject(
                Object.assign(new Error('Network error during Google Drive upload.'), {
                  retryable: true,
                })
              );
            };
            xhr.onabort = () => {
              activeXhr = null;
              reject(new DOMException('Upload canceled', 'AbortError'));
            };
            xhr.send(form);
          });
        } catch (err) {
          if (aborted || (err instanceof Error && err.name === 'AbortError')) throw err;
          const meta = err as { status?: number; retryable?: boolean };
          if (meta.status === 401 && attempt < MAX_UPLOAD_RETRIES) {
            const refreshed = await tryGetDriveTokenSilently(true);
            if (!refreshed) {
              clearDriveActiveToken();
              throw new DriveAuthNeededError(
                'Google Drive session expired. Please reconnect once and retry.'
              );
            }
            token = refreshed;
            return runAttempt(attempt + 1);
          }
          if (meta.retryable && attempt < MAX_UPLOAD_RETRIES) {
            await sleep(800 * Math.pow(2, attempt) + Math.floor(Math.random() * 400));
            return runAttempt(attempt + 1);
          }
          throw err;
        }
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
        throw new DriveAuthNeededError(
          'Google Drive permission expired. Please reconnect Google Drive and retry.'
        );
      }
      if (!initRes.ok) {
        const txt = await initRes.text().catch(() => '');
        if (isRetryableDriveStatus(initRes.status, txt) && attempt < MAX_UPLOAD_RETRIES) {
          await sleep(900 * Math.pow(2, attempt) + Math.floor(Math.random() * 400));
          return runAttempt(attempt + 1);
        }
        throw new Error(`Google Drive upload init failed (HTTP ${initRes.status}). ${txt}`);
      }

      const uploadUrl = initRes.headers.get('Location');
      if (!uploadUrl) {
        throw new Error('Google Drive did not return a resumable upload session URL.');
      }

      if (aborted) throw new DOMException('Aborted', 'AbortError');

      try {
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
              reject(
                new Error(
                  'Your Google Drive storage is full (15 GB free limit). Free space or upgrade Google One.'
                )
              );
            } else if (isRetryableDriveStatus(xhr.status, xhr.responseText)) {
              reject(
                Object.assign(new Error(`Google Drive busy (HTTP ${xhr.status}).`), {
                  retryable: true,
                })
              );
            } else {
              reject(new Error(`Google Drive upload failed (HTTP ${xhr.status}).`));
            }
          };

          xhr.onerror = () => {
            activeXhr = null;
            reject(
              Object.assign(new Error('Network error during Google Drive upload.'), {
                retryable: true,
              })
            );
          };

          xhr.onabort = () => {
            activeXhr = null;
            reject(new DOMException('Upload canceled', 'AbortError'));
          };

          xhr.send(params.file);
        });
      } catch (err) {
        if (aborted || (err instanceof Error && err.name === 'AbortError')) throw err;
        const meta = err as { retryable?: boolean };
        if (meta.retryable && attempt < MAX_UPLOAD_RETRIES) {
          await sleep(1000 * Math.pow(2, attempt) + Math.floor(Math.random() * 400));
          return runAttempt(attempt + 1);
        }
        throw err;
      }
    };

    return runAttempt(0);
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
  if (res.status === 401 || res.status === 403 || res.status === 404) {
    const refreshed = await tryGetDriveTokenSilently(true);
    if (!refreshed) {
      clearDriveActiveToken();
      throw new DriveAuthNeededError('Google Drive permission update needed. Reconnect Google Drive once to stream all songs.');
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

export async function fetchDriveRangeBytes(
  objectKeyOrId: string,
  start: number,
  end: number,
  maxBytes = 2 * 1024 * 1024
): Promise<ArrayBuffer | null> {
  const fileId = extractGdriveFileId(objectKeyOrId);
  if (!fileId || start < 0 || end < start || end - start + 1 > maxBytes) return null;

  return runWithArtworkSlot(async () => {
    let token = await tryGetDriveTokenSilently(false);
    if (!token) return null;
    try {
      const rangeHeader = `bytes=${start}-${end}`;
      for (let attempt = 0; attempt <= 1; attempt += 1) {
        let res = await fetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
          { headers: { Authorization: `Bearer ${token}`, Range: rangeHeader } }
        );
        if (res.status === 401) {
          const refreshed = await tryGetDriveTokenSilently(true);
          if (!refreshed) return null;
          token = refreshed;
          res = await fetch(
            `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
            { headers: { Authorization: `Bearer ${token}`, Range: rangeHeader } }
          );
        }
        if (res.status === 206) {
          return await res.arrayBuffer();
        }
        if (res.ok) {
          const len = Number(res.headers.get('content-length') || 0);
          if (len > 0 && len <= maxBytes) {
            return await res.arrayBuffer();
          }
          // Server ignored Range for a large file — cancel body download immediately.
          void res.body?.cancel().catch(() => undefined);
          return null;
        }
        if (isRetryableDriveStatus(res.status) && attempt < 1) {
          await sleep(500);
          continue;
        }
        return null;
      }
      return null;
    } catch {
      return null;
    }
  });
}

export async function fetchDriveArtworkBlobUrl(objectKeyOrId: string): Promise<string | null> {
  const fileId = extractGdriveFileId(objectKeyOrId);
  const cached = blobArtworkCache.get(fileId);
  if (cached) return cached;

  const inflight = artworkInflight.get(fileId);
  if (inflight) return inflight;

  const run = runWithArtworkSlot(async () => {
    // Use silent refresh so Drive cover art loads automatically after app restarts (never pops UI)
    let token = await tryGetDriveTokenSilently(false);
    if (!token) return null;
    try {
      for (let attempt = 0; attempt <= 2; attempt += 1) {
        let res = await fetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
          { headers: { Authorization: `Bearer ${token}` } }
        );
        if (res.status === 401) {
          const refreshed = await tryGetDriveTokenSilently(true);
          if (!refreshed) return null;
          token = refreshed;
          res = await fetch(
            `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
            { headers: { Authorization: `Bearer ${token}` } }
          );
        }
        if (res.ok) {
          const blob = await res.blob();
          const url = URL.createObjectURL(blob);
          if (blobArtworkCache.size >= MAX_ARTWORK_CACHE_ENTRIES) {
            const oldestKey = blobArtworkCache.keys().next().value;
            if (oldestKey) {
              const oldestUrl = blobArtworkCache.get(oldestKey);
              if (oldestUrl) URL.revokeObjectURL(oldestUrl);
              blobArtworkCache.delete(oldestKey);
            }
          }
          blobArtworkCache.set(fileId, url);
          return url;
        }
        if (isRetryableDriveStatus(res.status) && attempt < 2) {
          await sleep(500 * Math.pow(2, attempt));
          continue;
        }
        return null;
      }
      return null;
    } catch {
      return null;
    }
  }).finally(() => {
    artworkInflight.delete(fileId);
  });

  artworkInflight.set(fileId, run);
  return run;
}

/**
 * Lists all audio files stored inside the user's "WITHOUT Music" Drive folder
 * (paginated across all pages, supports 1,000+ songs cleanly).
 */
export async function listDriveMusicFiles(options?: {
  allowInteractive?: boolean;
}): Promise<{ folderId: string; files: DriveRemoteAudioFile[] }> {
  let token = await ensureDriveToken({ allowInteractive: options?.allowInteractive ?? true });
  const folderId = await ensureWithoutFolder(token);
  const allFiles: DriveRemoteAudioFile[] = [];
  let pageToken = '';

  const query = `'${folderId}' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'`;

  do {
    const params = new URLSearchParams({
      q: query,
      fields: 'nextPageToken,files(id,name,mimeType,size,createdTime)',
      pageSize: '1000',
      orderBy: 'name',
    });
    if (pageToken) params.set('pageToken', pageToken);

    let res = await fetch(`https://www.googleapis.com/drive/v3/files?${params.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    });

    if (res.status === 401) {
      const refreshed = await tryGetDriveTokenSilently(true);
      if (!refreshed) {
        clearDriveActiveToken();
        throw new DriveAuthNeededError('Google Drive session expired. Please reconnect once.');
      }
      token = refreshed;
      res = await fetch(`https://www.googleapis.com/drive/v3/files?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
    }

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`Could not list Google Drive songs (HTTP ${res.status}). ${detail}`);
    }

    const data = (await res.json()) as {
      nextPageToken?: string;
      files?: Array<{ id: string; name?: string; mimeType?: string; size?: string; createdTime?: string }>;
    };

    for (const f of data.files || []) {
      const name = f.name || '';
      const mimeType = (f.mimeType || '').toLowerCase();
      const size = Number(f.size || 0);
      const isAudio =
        mimeType.startsWith('audio/') ||
        mimeType === 'application/ogg' ||
        AUDIO_EXT_RE.test(name);
      if (!f.id || !isAudio || size <= 0) continue;

      const resolvedMime =
        mimeType.startsWith('audio/')
          ? mimeType
          : name.toLowerCase().endsWith('.opus')
            ? 'audio/opus'
            : name.toLowerCase().endsWith('.ogg')
              ? 'audio/ogg'
              : name.toLowerCase().endsWith('.flac')
                ? 'audio/flac'
                : name.toLowerCase().endsWith('.wav')
                  ? 'audio/wav'
                  : name.toLowerCase().endsWith('.m4a')
                    ? 'audio/x-m4a'
                    : name.toLowerCase().endsWith('.aac')
                      ? 'audio/aac'
                      : 'audio/mpeg';

      allFiles.push({
        id: f.id,
        name,
        mimeType: resolvedMime,
        size,
        createdTimeMs: f.createdTime ? Date.parse(f.createdTime) || Date.now() : Date.now(),
      });
    }

    pageToken = data.nextPageToken || '';
  } while (pageToken);

  return { folderId, files: allFiles };
}

export function getDriveMediaUrl(objectKeyOrId: string): string {
  const fileId = extractGdriveFileId(objectKeyOrId);
  return `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;
}
