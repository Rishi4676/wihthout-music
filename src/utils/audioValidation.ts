import {
  AFTER_THRESHOLD_MAX_FILE_SIZE_BYTES,
  MAX_ARTWORK_FILE_SIZE_BYTES,
  SOFT_STORAGE_THRESHOLD_BYTES,
  SUPPORTED_ARTWORK_MIME_TYPES,
  SUPPORTED_AUDIO_EXTENSIONS,
  SUPPORTED_AUDIO_MIME_TYPES,
} from './constants';
import type { Song } from '@/types';

const EXTENSION_MIME_FALLBACK: Record<string, string> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  flac: 'audio/flac',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  opus: 'audio/opus',
};

export function getFileExtension(name: string): string {
  const parts = name.toLowerCase().split('.');
  return parts.length > 1 ? parts.pop() || '' : '';
}

export function resolveAudioMimeType(file: File): string {
  const ext = getFileExtension(file.name);
  if (file.type && SUPPORTED_AUDIO_MIME_TYPES.has(file.type.toLowerCase())) {
    if (file.type === 'application/ogg' && ext === 'opus') return 'audio/opus';
    return file.type.toLowerCase();
  }
  return EXTENSION_MIME_FALLBACK[ext] || file.type || 'application/octet-stream';
}

export function validateAudioFile(
  file: File,
  currentStorageUsedBytes = 0
): { valid: boolean; error?: string; mimeType?: string } {
  const ext = getFileExtension(file.name);
  const isSupportedExt = (SUPPORTED_AUDIO_EXTENSIONS as readonly string[]).includes(ext);
  const mimeType = resolveAudioMimeType(file);
  const isSupportedMime = SUPPORTED_AUDIO_MIME_TYPES.has(mimeType);

  if (!isSupportedExt && !isSupportedMime) {
    return {
      valid: false,
      error: `Unsupported format (${ext || file.type || 'unknown'}). Allowed: ${SUPPORTED_AUDIO_EXTENSIONS.map((e) => e.toUpperCase()).join(', ')}.`,
    };
  }

  if (file.size === 0) {
    return { valid: false, error: 'The selected file is empty (0 bytes).' };
  }

  if (
    currentStorageUsedBytes >= SOFT_STORAGE_THRESHOLD_BYTES &&
    file.size > AFTER_THRESHOLD_MAX_FILE_SIZE_BYTES
  ) {
    return {
      valid: false,
      error: `Storage has passed 9 GB — uploads are now limited to ${Math.round(AFTER_THRESHOLD_MAX_FILE_SIZE_BYTES / (1024 * 1024))} MB per file.`,
    };
  }

  return { valid: true, mimeType };
}

export function validateArtworkFile(file: File): { valid: boolean; error?: string } {
  if (!SUPPORTED_ARTWORK_MIME_TYPES.has(file.type.toLowerCase())) {
    return {
      valid: false,
      error: 'Artwork must be a JPEG, PNG, or WebP image.',
    };
  }
  if (file.size === 0 || file.size > MAX_ARTWORK_FILE_SIZE_BYTES) {
    return {
      valid: false,
      error: `Artwork must be smaller than ${Math.round(MAX_ARTWORK_FILE_SIZE_BYTES / (1024 * 1024))} MB.`,
    };
  }
  return { valid: true };
}

export function canPlayOpus(): boolean {
  if (typeof document === 'undefined') return true;
  const audio = document.createElement('audio');
  return audio.canPlayType('audio/ogg; codecs="opus"') !== '' || audio.canPlayType('audio/opus') !== '';
}

export function detectDuplicateSong(
  songs: Song[],
  title: string,
  artist: string,
  fileSize: number
): string | null {
  const normTitle = title.trim().toLowerCase();
  const normArtist = artist.trim().toLowerCase();

  const exactSizeMatch = songs.find(
    (s) => s.fileSize === fileSize && s.title.trim().toLowerCase() === normTitle
  );
  if (exactSizeMatch) {
    return `Matches existing track "${exactSizeMatch.title}" (same title and file size).`;
  }

  const metadataMatch = songs.find(
    (s) =>
      s.title.trim().toLowerCase() === normTitle &&
      s.artist.trim().toLowerCase() === normArtist
  );
  if (metadataMatch) {
    return `Similar track "${metadataMatch.title}" by ${metadataMatch.artist} already exists in your library.`;
  }

  return null;
}

export function readAudioDuration(file: File): Promise<number> {
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const audio = new Audio();
    const cleanup = () => {
      audio.src = '';
      URL.revokeObjectURL(objectUrl);
    };
    const timer = window.setTimeout(() => {
      cleanup();
      resolve(0);
    }, 6000);

    audio.preload = 'metadata';
    audio.onloadedmetadata = () => {
      window.clearTimeout(timer);
      const d = Number.isFinite(audio.duration) ? Math.round(audio.duration) : 0;
      cleanup();
      resolve(d);
    };
    audio.onerror = () => {
      window.clearTimeout(timer);
      cleanup();
      resolve(0);
    };
    audio.src = objectUrl;
  });
}
