import { AwsClient } from 'aws4fetch';
import { type Env, HttpError } from '../types';

export const ALLOWED_AUDIO_MIME_TO_EXT: Record<string, string> = {
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/aacp': 'aac',
  'audio/ogg': 'ogg',
  'audio/opus': 'opus',
  'application/ogg': 'ogg',
};

export const ALLOWED_ARTWORK_MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

export interface StorageConfig {
  provider: 'b2' | 'r2';
  client: AwsClient;
  endpoint: string;
  bucket: string;
  region: string;
}

export function isStorageConfigured(env: Env): boolean {
  const hasBucket = Boolean(env.S3_BUCKET_NAME || env.R2_BUCKET_NAME);
  const hasCreds = Boolean(
    (env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY) ||
      (env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY)
  );
  const hasEndpoint = Boolean(env.S3_ENDPOINT || env.CLOUDFLARE_ACCOUNT_ID);
  return hasBucket && hasCreds && hasEndpoint;
}

function getStorageConfig(env: Env): StorageConfig {
  const provider = env.STORAGE_PROVIDER?.toLowerCase() === 'r2' ? 'r2' : 'b2';
  const bucket = env.S3_BUCKET_NAME || env.R2_BUCKET_NAME || '';
  const accessKeyId = env.S3_ACCESS_KEY_ID || env.R2_ACCESS_KEY_ID || '';
  const secretAccessKey = env.S3_SECRET_ACCESS_KEY || env.R2_SECRET_ACCESS_KEY || '';
  const rawEndpoint =
    env.S3_ENDPOINT ||
    (env.CLOUDFLARE_ACCOUNT_ID
      ? `https://${env.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com`
      : '');
  const endpoint = rawEndpoint.replace(/\/+$/, '');
  const region = env.S3_REGION || (provider === 'r2' ? 'auto' : 'us-west-004');

  if (!bucket || !accessKeyId || !secretAccessKey || !endpoint) {
    throw new HttpError(
      503,
      'Cloud storage secrets are not configured on the Worker (S3_BUCKET_NAME, S3_ENDPOINT, S3_REGION, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY).',
      'STORAGE_CONFIG_MISSING'
    );
  }

  const client = new AwsClient({
    accessKeyId,
    secretAccessKey,
    service: 's3',
    region,
  });

  return { provider, client, endpoint, bucket, region };
}

function objectUrl(cfg: StorageConfig, objectKey: string): URL {
  return new URL(`${cfg.endpoint}/${cfg.bucket}/${objectKey}`);
}

export function buildAudioObjectKey(uid: string, songId: string, ext: string): string {
  const rand = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  return `users/${uid}/audio/${songId}-${rand}.${ext}`;
}

export function buildArtworkObjectKey(uid: string, ext: string): string {
  const id = crypto.randomUUID();
  return `users/${uid}/artwork/${id}.${ext}`;
}

export function assertObjectKeyOwnership(uid: string, objectKey: string): void {
  if (!objectKey || objectKey.includes('..') || objectKey.includes('//')) {
    throw new HttpError(400, 'Invalid object key.', 'INVALID_OBJECT_KEY');
  }
  const prefix = `users/${uid}/`;
  if (!objectKey.startsWith(prefix)) {
    throw new HttpError(403, 'Access denied for the requested object.', 'OBJECT_FORBIDDEN');
  }
}

export async function createPresignedPutUrl(
  env: Env,
  objectKey: string,
  contentType: string,
  ttlSeconds: number
): Promise<{ url: string; expiresAt: number }> {
  const cfg = getStorageConfig(env);
  const url = objectUrl(cfg, objectKey);
  url.searchParams.set('X-Amz-Expires', String(ttlSeconds));

  const signed = await cfg.client.sign(url.toString(), {
    method: 'PUT',
    headers: { 'Content-Type': contentType },
    aws: { signQuery: true },
  });

  return {
    url: signed.url,
    expiresAt: Date.now() + ttlSeconds * 1000,
  };
}

export async function createPresignedGetUrl(
  env: Env,
  objectKey: string,
  ttlSeconds: number
): Promise<{ url: string; expiresAt: number }> {
  const cfg = getStorageConfig(env);
  const url = objectUrl(cfg, objectKey);
  url.searchParams.set('X-Amz-Expires', String(ttlSeconds));

  const signed = await cfg.client.sign(url.toString(), {
    method: 'GET',
    aws: { signQuery: true },
  });

  return {
    url: signed.url,
    expiresAt: Date.now() + ttlSeconds * 1000,
  };
}

export async function createPresignedPartUploadUrl(
  env: Env,
  objectKey: string,
  uploadId: string,
  partNumber: number,
  ttlSeconds: number
): Promise<{ url: string; expiresAt: number }> {
  const cfg = getStorageConfig(env);
  const url = objectUrl(cfg, objectKey);
  url.searchParams.set('partNumber', String(partNumber));
  url.searchParams.set('uploadId', uploadId);
  url.searchParams.set('X-Amz-Expires', String(ttlSeconds));

  const signed = await cfg.client.sign(url.toString(), {
    method: 'PUT',
    aws: { signQuery: true },
  });

  return {
    url: signed.url,
    expiresAt: Date.now() + ttlSeconds * 1000,
  };
}

const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

export async function headObject(
  env: Env,
  objectKey: string
): Promise<{ size: number; contentType: string | null } | null> {
  if (env.AUDIO_BUCKET && env.STORAGE_PROVIDER?.toLowerCase() === 'r2') {
    const obj = await env.AUDIO_BUCKET.head(objectKey);
    if (!obj) return null;
    return { size: obj.size, contentType: obj.httpMetadata?.contentType ?? null };
  }

  const cfg = getStorageConfig(env);
  const res = await cfg.client.fetch(objectUrl(cfg, objectKey).toString(), {
    method: 'HEAD',
    headers: { 'X-Amz-Content-Sha256': EMPTY_SHA256 },
  });
  if (res.status === 404) return null;
  if (res.ok) {
    const len = Number(res.headers.get('Content-Length') || 0);
    return { size: Number.isFinite(len) ? len : 0, contentType: res.headers.get('Content-Type') };
  }

  // Fallback for Backblaze B2 when HEAD returns 403: verify via ListObjectsV2 (already verified working on B2)
  const listUrl = new URL(`${cfg.endpoint}/${cfg.bucket}`);
  listUrl.searchParams.set('list-type', '2');
  listUrl.searchParams.set('prefix', objectKey);
  listUrl.searchParams.set('max-keys', '5');
  const listRes = await cfg.client.fetch(listUrl.toString(), {
    method: 'GET',
    headers: { 'X-Amz-Content-Sha256': EMPTY_SHA256 },
  });
  if (!listRes.ok) {
    const errText = await listRes.text().catch(() => '');
    throw new HttpError(
      502,
      `Storage verify failed (HEAD ${res.status}, LIST ${listRes.status}): ${errText.slice(0, 140)}`,
      'STORAGE_HEAD_FAILED'
    );
  }
  const xml = await listRes.text();
  const blocks = xml.match(/<Contents>[\s\S]*?<\/Contents>/g) || [];
  for (const block of blocks) {
    const keyMatch = block.match(/<Key>([\s\S]*?)<\/Key>/);
    const sizeMatch = block.match(/<Size>(\d+)<\/Size>/);
    if (!keyMatch || !sizeMatch) continue;
    if (unescapeXml(keyMatch[1]) === objectKey) {
      return { size: Number(sizeMatch[1]) || 0, contentType: null };
    }
  }
  return null;
}

export async function deleteObject(env: Env, objectKey: string): Promise<void> {
  if (env.AUDIO_BUCKET && env.STORAGE_PROVIDER?.toLowerCase() === 'r2') {
    await env.AUDIO_BUCKET.delete(objectKey);
    return;
  }

  const cfg = getStorageConfig(env);
  const res = await cfg.client.fetch(objectUrl(cfg, objectKey).toString(), {
    method: 'DELETE',
    headers: { 'X-Amz-Content-Sha256': EMPTY_SHA256 },
  });
  if (!res.ok && res.status !== 404 && res.status !== 204) {
    throw new HttpError(502, `Storage DELETE failed (HTTP ${res.status}).`, 'STORAGE_DELETE_FAILED');
  }
}

export async function createMultipartUpload(
  env: Env,
  objectKey: string,
  contentType: string
): Promise<{ uploadId: string }> {
  if (env.AUDIO_BUCKET && env.STORAGE_PROVIDER?.toLowerCase() === 'r2') {
    const mp = await env.AUDIO_BUCKET.createMultipartUpload(objectKey, {
      httpMetadata: { contentType },
    });
    return { uploadId: mp.uploadId };
  }

  const cfg = getStorageConfig(env);
  const url = objectUrl(cfg, objectKey);
  url.searchParams.set('uploads', '');
  const res = await cfg.client.fetch(url.toString(), {
    method: 'POST',
    headers: { 'Content-Type': contentType },
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new HttpError(502, `Multipart init failed: ${errText.slice(0, 180)}`, 'MULTIPART_INIT_FAILED');
  }
  const xml = await res.text();
  const match = xml.match(/<UploadId>([^<]+)<\/UploadId>/);
  if (!match) {
    throw new HttpError(502, 'Multipart init response missing UploadId.', 'MULTIPART_INIT_FAILED');
  }
  return { uploadId: match[1] };
}

export async function completeMultipartUpload(
  env: Env,
  objectKey: string,
  uploadId: string,
  parts: Array<{ partNumber: number; etag: string }>
): Promise<void> {
  if (env.AUDIO_BUCKET && env.STORAGE_PROVIDER?.toLowerCase() === 'r2') {
    const upload = env.AUDIO_BUCKET.resumeMultipartUpload(objectKey, uploadId);
    await upload.complete(parts);
    return;
  }

  const cfg = getStorageConfig(env);
  const url = objectUrl(cfg, objectKey);
  url.searchParams.set('uploadId', uploadId);

  const sorted = [...parts].sort((a, b) => a.partNumber - b.partNumber);
  const partsXml = sorted
    .map((p) => {
      const cleanEtag = p.etag.replace(/^"|"$/g, '');
      return `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>"${cleanEtag}"</ETag></Part>`;
    })
    .join('');
  const body = `<CompleteMultipartUpload>${partsXml}</CompleteMultipartUpload>`;

  const res = await cfg.client.fetch(url.toString(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/xml' },
    body,
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new HttpError(502, `Multipart complete failed: ${errText.slice(0, 180)}`, 'MULTIPART_COMPLETE_FAILED');
  }
}

export async function abortMultipartUpload(
  env: Env,
  objectKey: string,
  uploadId: string
): Promise<void> {
  if (env.AUDIO_BUCKET && env.STORAGE_PROVIDER?.toLowerCase() === 'r2') {
    const upload = env.AUDIO_BUCKET.resumeMultipartUpload(objectKey, uploadId);
    await upload.abort().catch(() => undefined);
    return;
  }

  const cfg = getStorageConfig(env);
  const url = objectUrl(cfg, objectKey);
  url.searchParams.set('uploadId', uploadId);
  await cfg.client.fetch(url.toString(), { method: 'DELETE' }).catch(() => undefined);
}

let b2CorsEnsured = false;

/**
 * Configures S3-compatible CORS on Backblaze B2 so direct browser presigned PUT (uploads),
 * GET (HTTP Range / 206 streaming), and HEAD work cleanly with strict ALLOWED_ORIGINS.
 * (Backblaze's default web UI CORS preset only enables GET/HEAD, blocking PUT uploads.)
 */
export async function ensureS3BucketCors(env: Env): Promise<{ applied: boolean; status?: number; detail?: string }> {
  const cfg = getStorageConfig(env);
  if (cfg.provider !== 'b2') {
    return { applied: false, detail: 'Not a B2 bucket' };
  }
  if (b2CorsEnsured) {
    return { applied: true, detail: 'Already ensured in this isolate' };
  }

  // Backblaze B2 only accepts http:// and https:// origins (rejects custom schemes like capacitor://).
  // Note: Capacitor Android uses androidScheme: "https", so its origin is https://localhost.
  const origins = (env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter((o) => /^https?:\/\//i.test(o));

  if (origins.length === 0) {
    return { applied: false, detail: 'No ALLOWED_ORIGINS configured' };
  }

  const originTags = origins.map((o) => `<AllowedOrigin>${o}</AllowedOrigin>`).join('');
  const xml =
    `<CORSConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/">` +
    `<CORSRule>` +
    originTags +
    `<AllowedMethod>GET</AllowedMethod>` +
    `<AllowedMethod>PUT</AllowedMethod>` +
    `<AllowedMethod>HEAD</AllowedMethod>` +
    `<AllowedHeader>*</AllowedHeader>` +
    `<ExposeHeader>ETag</ExposeHeader>` +
    `<ExposeHeader>Content-Range</ExposeHeader>` +
    `<ExposeHeader>Accept-Ranges</ExposeHeader>` +
    `<ExposeHeader>Content-Length</ExposeHeader>` +
    `<MaxAgeSeconds>3600</MaxAgeSeconds>` +
    `</CORSRule>` +
    `</CORSConfiguration>`;

  const url = new URL(`${cfg.endpoint}/${cfg.bucket}/`);
  url.searchParams.set('cors', '');

  const res = await cfg.client.fetch(url.toString(), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/xml' },
    body: xml,
  });

  if (res.ok) {
    b2CorsEnsured = true;
    return { applied: true, status: res.status };
  }

  const errText = await res.text().catch(() => '');
  console.warn('Backblaze B2 PutBucketCors failed:', res.status, errText.slice(0, 300));

  // Fallback: Backblaze B2 Native API b2_update_bucket (sets exact s3_put/s3_get/s3_head CORS rules)
  try {
    const authKey = btoa(`${env.S3_ACCESS_KEY_ID || ''}:${env.S3_SECRET_ACCESS_KEY || ''}`);
    const authRes = await fetch('https://api.backblazeb2.com/b2api/v3/b2_authorize_account', {
      headers: { Authorization: `Basic ${authKey}` },
    });
    if (!authRes.ok) {
      return {
        applied: false,
        status: res.status,
        detail: `S3 PutBucketCors(${res.status}): ${errText.slice(0, 140)} | B2 auth(${authRes.status})`,
      };
    }
    const authData = (await authRes.json()) as {
      accountId: string;
      authorizationToken: string;
      apiInfo?: { storageApi?: { apiUrl?: string } };
      apiUrl?: string;
    };
    const apiUrl = authData.apiInfo?.storageApi?.apiUrl || authData.apiUrl || '';
    const listRes = await fetch(`${apiUrl}/b2api/v3/b2_list_buckets`, {
      method: 'POST',
      headers: {
        Authorization: authData.authorizationToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ accountId: authData.accountId, bucketName: cfg.bucket }),
    });
    if (!listRes.ok) {
      return {
        applied: false,
        status: listRes.status,
        detail: `B2 list_buckets failed (${listRes.status})`,
      };
    }
    const listData = (await listRes.json()) as { buckets?: Array<{ bucketId: string; bucketName: string }> };
    const found = listData.buckets?.find((b) => b.bucketName === cfg.bucket);
    if (!found) {
      return { applied: false, status: 404, detail: `Bucket ${cfg.bucket} not found in B2 account.` };
    }
    const updRes = await fetch(`${apiUrl}/b2api/v3/b2_update_bucket`, {
      method: 'POST',
      headers: {
        Authorization: authData.authorizationToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        accountId: authData.accountId,
        bucketId: found.bucketId,
        corsRules: [
          {
            corsRuleName: 'without-web-and-android',
            allowedOrigins: origins,
            allowedOperations: ['s3_get', 's3_put', 's3_head'],
            allowedHeaders: ['*'],
            exposeHeaders: ['etag', 'content-range', 'accept-ranges', 'content-length'],
            maxAgeSeconds: 3600,
          },
        ],
      }),
    });
    if (!updRes.ok) {
      const updErr = await updRes.text().catch(() => '');
      return {
        applied: false,
        status: updRes.status,
        detail: `B2 update_bucket(${updRes.status}): ${updErr.slice(0, 180)}`,
      };
    }
    b2CorsEnsured = true;
    return { applied: true, status: 200, detail: 'Applied via B2 native API' };
  } catch (fallbackErr) {
    return {
      applied: false,
      status: res.status,
      detail: `S3(${res.status}): ${errText.slice(0, 120)} | B2 err: ${fallbackErr instanceof Error ? fallbackErr.message : 'unknown'}`,
    };
  }
}

function unescapeXml(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

export async function computeUserStorageUsage(
  env: Env,
  uid: string
): Promise<{
  totalBytes: number;
  audioBytes: number;
  artworkBytes: number;
  objectCount: number;
  audioCount: number;
}> {
  const prefix = `users/${uid}/`;
  let totalBytes = 0;
  let audioBytes = 0;
  let artworkBytes = 0;
  let objectCount = 0;
  let audioCount = 0;

  if (env.AUDIO_BUCKET && env.STORAGE_PROVIDER?.toLowerCase() === 'r2') {
    let cursor: string | undefined;
    do {
      const listed = await env.AUDIO_BUCKET.list({ prefix, limit: 500, cursor });
      for (const obj of listed.objects) {
        objectCount += 1;
        totalBytes += obj.size;
        if (obj.key.startsWith(`${prefix}audio/`)) {
          audioCount += 1;
          audioBytes += obj.size;
        } else if (obj.key.startsWith(`${prefix}artwork/`)) {
          artworkBytes += obj.size;
        }
      }
      cursor = listed.truncated ? listed.cursor : undefined;
    } while (cursor);
    return { totalBytes, audioBytes, artworkBytes, objectCount, audioCount };
  }

  const cfg = getStorageConfig(env);
  let continuationToken: string | undefined;

  do {
    const url = new URL(`${cfg.endpoint}/${cfg.bucket}`);
    url.searchParams.set('list-type', '2');
    url.searchParams.set('prefix', prefix);
    url.searchParams.set('max-keys', '1000');
    if (continuationToken) url.searchParams.set('continuation-token', continuationToken);

    const res = await cfg.client.fetch(url.toString(), { method: 'GET' });
    if (!res.ok) {
      throw new HttpError(502, `Storage LIST failed (HTTP ${res.status}).`, 'STORAGE_LIST_FAILED');
    }

    const xml = await res.text();
    const contentBlocks = xml.match(/<Contents>[\s\S]*?<\/Contents>/g) || [];
    for (const block of contentBlocks) {
      const keyMatch = block.match(/<Key>([\s\S]*?)<\/Key>/);
      const sizeMatch = block.match(/<Size>(\d+)<\/Size>/);
      if (!keyMatch || !sizeMatch) continue;
      const key = unescapeXml(keyMatch[1]);
      const size = Number(sizeMatch[1]) || 0;
      objectCount += 1;
      totalBytes += size;
      if (key.startsWith(`${prefix}audio/`)) {
        audioCount += 1;
        audioBytes += size;
      } else if (key.startsWith(`${prefix}artwork/`)) {
        artworkBytes += size;
      }
    }

    const truncatedMatch = xml.match(/<IsTruncated>(true|false)<\/IsTruncated>/i);
    const tokenMatch = xml.match(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/);
    continuationToken =
      truncatedMatch?.[1]?.toLowerCase() === 'true' && tokenMatch
        ? unescapeXml(tokenMatch[1])
        : undefined;
  } while (continuationToken);

  return { totalBytes, audioBytes, artworkBytes, objectCount, audioCount };
}

export async function listUserStorageObjects(
  env: Env,
  uid: string
): Promise<Array<{ key: string; size: number }>> {
  const prefix = `users/${uid}/`;
  const items: Array<{ key: string; size: number }> = [];

  if (env.AUDIO_BUCKET && env.STORAGE_PROVIDER?.toLowerCase() === 'r2') {
    let cursor: string | undefined;
    do {
      const listed = await env.AUDIO_BUCKET.list({ prefix, limit: 500, cursor });
      for (const obj of listed.objects) {
        items.push({ key: obj.key, size: obj.size });
      }
      cursor = listed.truncated ? listed.cursor : undefined;
    } while (cursor);
    return items;
  }

  const cfg = getStorageConfig(env);
  let continuationToken: string | undefined;

  do {
    const url = new URL(`${cfg.endpoint}/${cfg.bucket}`);
    url.searchParams.set('list-type', '2');
    url.searchParams.set('prefix', prefix);
    url.searchParams.set('max-keys', '1000');
    if (continuationToken) url.searchParams.set('continuation-token', continuationToken);

    const res = await cfg.client.fetch(url.toString(), {
      method: 'GET',
      headers: { 'X-Amz-Content-Sha256': EMPTY_SHA256 },
    });
    if (!res.ok) {
      throw new HttpError(502, `Storage LIST failed (HTTP ${res.status}).`, 'STORAGE_LIST_FAILED');
    }

    const xml = await res.text();
    const blocks = xml.match(/<Contents>[\s\S]*?<\/Contents>/g) || [];
    for (const block of blocks) {
      const keyMatch = block.match(/<Key>([\s\S]*?)<\/Key>/);
      const sizeMatch = block.match(/<Size>(\d+)<\/Size>/);
      if (!keyMatch || !sizeMatch) continue;
      items.push({ key: unescapeXml(keyMatch[1]), size: Number(sizeMatch[1]) || 0 });
    }

    const truncatedMatch = xml.match(/<IsTruncated>(true|false)<\/IsTruncated>/i);
    const tokenMatch = xml.match(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/);
    continuationToken =
      truncatedMatch?.[1]?.toLowerCase() === 'true' && tokenMatch
        ? unescapeXml(tokenMatch[1])
        : undefined;
  } while (continuationToken);

  return items;
}
