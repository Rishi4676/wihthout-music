export interface Env {
  // Optional native R2 binding (only needed when STORAGE_PROVIDER = "r2")
  AUDIO_BUCKET?: R2Bucket;

  // Storage provider selector: "b2" (Backblaze B2, no card required) or "r2" (Cloudflare R2)
  STORAGE_PROVIDER?: string;

  // Non-secret vars
  FIREBASE_PROJECT_ID: string;
  S3_BUCKET_NAME?: string;
  R2_BUCKET_NAME?: string; // Legacy alias for S3_BUCKET_NAME
  S3_ENDPOINT?: string;    // e.g. https://s3.us-west-004.backblazeb2.com
  S3_REGION?: string;      // e.g. us-west-004 (or "auto" for R2)
  ALLOWED_ORIGINS: string;
  MAX_FILE_SIZE_BYTES?: string;
  MAX_ARTWORK_SIZE_BYTES?: string;
  DEFAULT_STORAGE_QUOTA_BYTES?: string;
  SOFT_STORAGE_THRESHOLD_BYTES?: string;
  AFTER_THRESHOLD_MAX_FILE_SIZE_BYTES?: string;
  UPLOAD_URL_TTL_SECONDS?: string;
  PLAYBACK_URL_TTL_SECONDS?: string;
  REQUIRE_EMAIL_VERIFICATION?: string;
  MAINTENANCE_MODE?: string;
  MAINTENANCE_MESSAGE?: string;

  // Secrets (configured via `wrangler secret put`)
  S3_ACCESS_KEY_ID?: string;
  S3_SECRET_ACCESS_KEY?: string;
  // Legacy R2 secret aliases (still supported when STORAGE_PROVIDER = "r2")
  CLOUDFLARE_ACCOUNT_ID?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;

  FIREBASE_CLIENT_EMAIL: string;
  FIREBASE_PRIVATE_KEY: string;
}

export interface AuthenticatedUser {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
}

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string
  ) {
    super(message);
  }
}

export function getConfigNumber(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}
