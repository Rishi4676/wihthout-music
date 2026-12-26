export interface UserPreferences {
  defaultVolume: number;
  autoplay: boolean;
  rememberPosition: boolean;
  defaultView: 'grid' | 'list';
  driveConnected?: boolean;
  driveEmail?: string | null;
  driveFolderId?: string | null;
}

export interface UserProfile {
  uid: string;
  displayName: string;
  email: string;
  photoURL: string | null;
  createdAt: number;
  lastLoginAt: number;
  storageUsed: number;
  storageQuota: number;
  preferences: UserPreferences;
}

export type StorageProviderType = 'b2' | 'gdrive';

export interface Song {
  songId: string;
  title: string;
  artist: string;
  album: string;
  genre: string;
  duration: number;
  fileSize: number;
  mimeType: string;
  r2ObjectKey: string;
  artworkObjectKey: string | null;
  storageProvider?: StorageProviderType;
  uploadedAt: number;
  updatedAt: number;
  isFavorite: boolean;
}

export interface SongEditableFields {
  title?: string;
  artist?: string;
  album?: string;
  genre?: string;
  isFavorite?: boolean;
  duration?: number;
}

export interface Album {
  albumId: string;
  title: string;
  artist: string;
  artworkObjectKey: string | null;
  createdAt: number;
}

export interface Playlist {
  playlistId: string;
  name: string;
  description: string;
  artworkObjectKey: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface PlaylistItem {
  itemId: string;
  songId: string;
  position: number;
  addedAt: number;
}

export interface HistoryEntry {
  historyId: string;
  songId: string;
  playedAt: number;
  lastPosition: number;
  playCount?: number;
}

export type RepeatMode = 'off' | 'all' | 'one';

export type SortOption = 'uploadedAt' | 'title' | 'artist' | 'recentlyPlayed';

export type UploadStatus =
  | 'queued'
  | 'optimizing'
  | 'authorizing'
  | 'uploading'
  | 'verifying'
  | 'completed'
  | 'error'
  | 'canceled';

export interface UploadTask {
  id: string;
  file: File;
  artworkFile: File | null;
  title: string;
  artist: string;
  album: string;
  genre: string;
  duration: number;
  status: UploadStatus;
  progress: number;
  uploadedBytes: number;
  totalBytes: number;
  speedBps?: number;
  error: string | null;
  duplicateWarning: string | null;
  optimizationNote?: string | null;
  storageProvider?: StorageProviderType;
  songId?: string;
  createdAt: number;
}

export interface StorageSummary {
  storageUsed: number;
  storageQuota: number;
  totalSongs: number;
  totalAudioFiles: number;
  freeTierTargetBytes: number;
  remainingBytes: number;
  usagePercent: number;
  recentUploads: Array<{
    songId: string;
    title: string;
    artist: string;
    fileSize: number;
    mimeType: string;
    uploadedAt: number;
  }>;
  reconciledAt: number;
  bucketNote: string;
  quotaLimited?: boolean;
}

export interface SignedUrlResponse {
  url: string;
  expiresAt: number;
  objectKey: string;
}

export interface UploadAuthorizeResponse {
  songId: string;
  mode: 'single' | 'multipart';
  objectKey: string;
  uploadUrl?: string;
  uploadId?: string;
  partSize?: number;
  totalParts?: number;
  requiredHeaders: Record<string, string>;
  expiresAt: number;
  artwork?: {
    objectKey: string;
    uploadUrl: string;
    contentType: string;
  };
}

export interface MultipartPartUrlResponse {
  partNumber: number;
  uploadUrl: string;
  expiresAt: number;
}

export interface ToastMessage {
  id: string;
  type: 'success' | 'error' | 'warning' | 'info';
  title: string;
  description?: string;
}
