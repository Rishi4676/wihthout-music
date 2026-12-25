import { importPKCS8, SignJWT } from 'jose';
import { type Env, HttpError } from '../types';

interface CachedAccessToken {
  token: string;
  expiresAt: number;
}

let cachedToken: CachedAccessToken | null = null;

function normalizePrivateKey(raw: string): string {
  return raw.replace(/\\n/g, '\n').trim();
}

async function getGoogleAccessToken(env: Env): Promise<string> {
  if (!env.FIREBASE_CLIENT_EMAIL || !env.FIREBASE_PRIVATE_KEY || !env.FIREBASE_PROJECT_ID) {
    throw new HttpError(
      503,
      'Firebase service account secrets are not configured on the Worker (FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY).',
      'FIREBASE_SA_MISSING'
    );
  }

  const now = Date.now();
  if (cachedToken && cachedToken.expiresAt - 60_000 > now) {
    return cachedToken.token;
  }

  const privateKey = await importPKCS8(normalizePrivateKey(env.FIREBASE_PRIVATE_KEY), 'RS256');
  const assertion = await new SignJWT({
    scope: 'https://www.googleapis.com/auth/datastore',
  })
    .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
    .setIssuer(env.FIREBASE_CLIENT_EMAIL)
    .setSubject(env.FIREBASE_CLIENT_EMAIL)
    .setAudience('https://oauth2.googleapis.com/token')
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(privateKey);

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });

  if (!tokenRes.ok) {
    const errText = await tokenRes.text();
    throw new HttpError(502, `Failed to obtain Google OAuth token: ${errText.slice(0, 200)}`, 'OAUTH_FAILED');
  }

  const tokenData = (await tokenRes.json()) as { access_token: string; expires_in: number };
  cachedToken = {
    token: tokenData.access_token,
    expiresAt: now + (tokenData.expires_in || 3600) * 1000,
  };
  return cachedToken.token;
}

type FirestoreValue =
  | { stringValue: string }
  | { integerValue: string }
  | { doubleValue: number }
  | { booleanValue: boolean }
  | { nullValue: null };

function toFirestoreFields(record: Record<string, string | number | boolean | null>): Record<string, FirestoreValue> {
  const fields: Record<string, FirestoreValue> = {};
  for (const [k, v] of Object.entries(record)) {
    if (v === null) fields[k] = { nullValue: null };
    else if (typeof v === 'string') fields[k] = { stringValue: v };
    else if (typeof v === 'boolean') fields[k] = { booleanValue: v };
    else if (Number.isInteger(v)) fields[k] = { integerValue: String(v) };
    else fields[k] = { doubleValue: v };
  }
  return fields;
}

function fromFirestoreValue(val: Record<string, unknown> | undefined): unknown {
  if (!val) return undefined;
  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('nullValue' in val) return null;
  return undefined;
}

function fromFirestoreDoc(doc: { name?: string; fields?: Record<string, Record<string, unknown>> }): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (doc.fields) {
    for (const [k, v] of Object.entries(doc.fields)) {
      out[k] = fromFirestoreValue(v);
    }
  }
  return out;
}

function docUrl(env: Env, path: string): string {
  return `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/${path}`;
}

export async function createSongDocument(
  env: Env,
  uid: string,
  songId: string,
  data: {
    title: string;
    artist: string;
    album: string;
    genre: string;
    duration: number;
    fileSize: number;
    mimeType: string;
    r2ObjectKey: string;
    artworkObjectKey: string | null;
    uploadedAt: number;
    updatedAt: number;
    isFavorite: boolean;
  }
): Promise<void> {
  const token = await getGoogleAccessToken(env);
  const res = await fetch(`${docUrl(env, `users/${uid}/songs`)}?documentId=${encodeURIComponent(songId)}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      fields: toFirestoreFields({
        songId,
        ...data,
      }),
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new HttpError(502, `Firestore create song failed: ${errText.slice(0, 200)}`, 'FIRESTORE_WRITE_FAILED');
  }
}

export async function getSongDocument(
  env: Env,
  uid: string,
  songId: string
): Promise<Record<string, unknown> | null> {
  const token = await getGoogleAccessToken(env);
  const res = await fetch(docUrl(env, `users/${uid}/songs/${songId}`), {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new HttpError(502, 'Failed to read song metadata from Firestore.', 'FIRESTORE_READ_FAILED');
  }
  const doc = (await res.json()) as { fields?: Record<string, Record<string, unknown>> };
  return fromFirestoreDoc(doc);
}

export async function deleteSongDocument(env: Env, uid: string, songId: string): Promise<void> {
  const token = await getGoogleAccessToken(env);
  const res = await fetch(docUrl(env, `users/${uid}/songs/${songId}`), {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok && res.status !== 404) {
    throw new HttpError(502, 'Failed to delete song metadata from Firestore.', 'FIRESTORE_DELETE_FAILED');
  }
}

export async function updateSongArtworkKey(
  env: Env,
  uid: string,
  songId: string,
  artworkObjectKey: string | null
): Promise<void> {
  const token = await getGoogleAccessToken(env);
  const res = await fetch(
    `${docUrl(env, `users/${uid}/songs/${songId}`)}?updateMask.fieldPaths=artworkObjectKey&updateMask.fieldPaths=updatedAt`,
    {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        fields: toFirestoreFields({
          artworkObjectKey,
          updatedAt: Date.now(),
        }),
      }),
    }
  );
  if (!res.ok) {
    const errText = await res.text();
    throw new HttpError(502, `Failed to update song artwork: ${errText.slice(0, 200)}`, 'FIRESTORE_WRITE_FAILED');
  }
}

export async function getUserDocument(
  env: Env,
  uid: string
): Promise<Record<string, unknown> | null> {
  const token = await getGoogleAccessToken(env);
  const res = await fetch(docUrl(env, `users/${uid}`), {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new HttpError(502, 'Failed to read user profile from Firestore.', 'FIRESTORE_READ_FAILED');
  }
  const doc = (await res.json()) as { fields?: Record<string, Record<string, unknown>> };
  return fromFirestoreDoc(doc);
}

export async function updateUserStorageUsed(
  env: Env,
  uid: string,
  storageUsed: number,
  storageQuota?: number
): Promise<void> {
  const token = await getGoogleAccessToken(env);
  const safeUsed = Math.max(0, Math.round(storageUsed));
  const payload: Record<string, string | number | boolean | null> = {
    storageUsed: safeUsed,
  };
  const maskParams = ['updateMask.fieldPaths=storageUsed'];

  if (typeof storageQuota === 'number' && storageQuota > 0) {
    payload.storageQuota = Math.round(storageQuota);
    maskParams.push('updateMask.fieldPaths=storageQuota');
  }

  const res = await fetch(`${docUrl(env, `users/${uid}`)}?${maskParams.join('&')}`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fields: toFirestoreFields(payload) }),
  });

  if (!res.ok && res.status !== 404) {
    const errText = await res.text();
    throw new HttpError(502, `Failed to update user storageUsed: ${errText.slice(0, 200)}`, 'FIRESTORE_WRITE_FAILED');
  }
}

export async function listUserCollectionDocs(
  env: Env,
  uid: string,
  subcollection: string
): Promise<Array<Record<string, unknown>>> {
  const token = await getGoogleAccessToken(env);
  const results: Array<Record<string, unknown>> = [];
  let pageToken: string | undefined;

  do {
    const url = new URL(docUrl(env, `users/${uid}/${subcollection}`));
    url.searchParams.set('pageSize', '200');
    if (pageToken) url.searchParams.set('pageToken', pageToken);

    const res = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) break;
    const data = (await res.json()) as {
      documents?: Array<{ fields?: Record<string, Record<string, unknown>> }>;
      nextPageToken?: string;
    };
    for (const doc of data.documents || []) {
      results.push(fromFirestoreDoc(doc));
    }
    pageToken = data.nextPageToken;
  } while (pageToken);

  return results;
}

export async function listUserSongsFromFirestore(
  env: Env,
  uid: string
): Promise<Array<Record<string, unknown>>> {
  return listUserCollectionDocs(env, uid, 'songs');
}
