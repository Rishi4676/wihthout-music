export const APP_NAME = 'WITHOUT';
export const APP_TAGLINE = 'Your music. Your space. Everywhere.';

// Official Cloudflare R2 Standard Storage free tier allowance (account-wide, NOT per user).
// Subject to current Cloudflare pricing and eligibility.
const envFreeTier = Number(import.meta.env.VITE_R2_FREE_TIER_BYTES);
export const R2_FREE_TIER_TARGET_BYTES =
  Number.isFinite(envFreeTier) && envFreeTier > 0 ? envFreeTier : 10_000_000_000; // 10 GB-month (decimal GB)

export const FREE_TIER_DOCS = {
  r2: {
    storage: '10 GB-month Standard storage (account-wide)',
    classA: '1,000,000 Class A operations / month',
    classB: '10,000,000 Class B operations / month',
    egress: 'Zero egress fees',
    overageNote: 'Overages bill pay-as-you-go without a hard stop. Standard rate updates to $0.0185/GB-month starting Jan 1, 2027 (existing accounts Mar 15, 2027).',
  },
  workers: {
    requests: '100,000 requests / day (account-wide)',
    cpuTime: '10 ms CPU time / invocation',
    memory: '128 MB per isolate',
  },
  firebaseSpark: {
    authMau: '50,000 MAUs free (Email/Password, Google, Anonymous)',
    firestoreStorage: '1 GiB stored data',
    firestoreReads: '50,000 reads / day',
    firestoreWrites: '20,000 writes / day',
    firestoreDeletes: '20,000 deletes / day',
    firestoreEgress: '10 GiB / month outbound',
    note: 'Hard daily caps on Spark plan (no surprise overage billing). Phone/SMS Auth requires Blaze.',
  },
};

export const REQUIRE_EMAIL_VERIFICATION =
  import.meta.env.VITE_REQUIRE_EMAIL_VERIFICATION !== 'false';

export const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || 'http://127.0.0.1:8787').replace(
  /\/+$/,
  ''
);

export const DEFAULT_USER_PREFERENCES = {
  defaultVolume: 0.85,
  autoplay: true,
  rememberPosition: true,
  defaultView: 'list' as const,
};

export const STORAGE_WARNING_THRESHOLDS = {
  caution: 70,
  warning: 85,
  critical: 95,
};

export const SOFT_STORAGE_THRESHOLD_BYTES = 9_000_000_000; // 9 GB — no per-file cap below this
export const AFTER_THRESHOLD_MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB cap after 9 GB used
export const MAX_AUDIO_FILE_SIZE_BYTES = 9_000_000_000; // Effective hard cap when < 9 GB used
export const MULTIPART_THRESHOLD_BYTES = 25 * 1024 * 1024; // 25 MB (parallel chunks sooner!)
export const MULTIPART_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MB parts
export const MAX_ARTWORK_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB

export const SUPPORTED_AUDIO_EXTENSIONS = ['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'opus'] as const;

export const SUPPORTED_AUDIO_MIME_TYPES = new Set([
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/flac',
  'audio/x-flac',
  'audio/mp4',
  'audio/x-m4a',
  'audio/m4a',
  'audio/aac',
  'audio/aacp',
  'audio/ogg',
  'audio/opus',
  'application/ogg',
]);

export const SUPPORTED_ARTWORK_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

export const GENRE_OPTIONS = [
  'Ambient',
  'Alternative',
  'Classical',
  'Electronic',
  'Experimental',
  'Hip-Hop',
  'Indie',
  'Instrumental',
  'Jazz',
  'Lo-Fi',
  'Pop',
  'R&B',
  'Rock',
  'Soundtrack',
  'Other',
];
