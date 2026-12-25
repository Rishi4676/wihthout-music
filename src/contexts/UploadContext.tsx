import React, { createContext, useCallback, useContext, useRef, useState } from 'react';
import { useAuth } from './AuthContext';
import { useLibrary } from './LibraryContext';
import { useToast } from './ToastContext';
import { executeSongUpload, type UploadAbortHandle } from '@/services/storage/uploadService';
import {
  GDRIVE_PREFIX,
  isDriveConnected,
  uploadFileToGoogleDrive,
} from '@/services/storage/googleDriveService';
import { createGdriveSong } from '@/services/firestore/db';
import { optimizeAudioFile, type OptimizationPreset } from '@/services/storage/audioOptimizer';
import { compressArtworkToJpeg, extractEmbeddedArtwork } from '@/utils/extractArtwork';
import { detectDuplicateSong, readAudioDuration, validateArtworkFile, validateAudioFile } from '@/utils/audioValidation';
import { parseFilenameMetadata } from '@/utils/format';
import type { Song, StorageProviderType, UploadTask } from '@/types';

const PRESET_STORAGE_KEY = 'without_upload_quality_preset_v2';
const TARGET_STORAGE_KEY = 'without_upload_storage_target_v1';

function loadStorageTarget(): StorageProviderType {
  try {
    const val = localStorage.getItem(TARGET_STORAGE_KEY);
    if (val === 'gdrive' || val === 'b2') return val;
  } catch {
    // Ignore
  }
  return isDriveConnected() ? 'gdrive' : 'b2';
}

function loadPreset(): OptimizationPreset {
  try {
    const val = localStorage.getItem(PRESET_STORAGE_KEY);
    if (val === 'opus-112' || val === 'opus-80' || val === 'aac-128' || val === 'original') {
      return val;
    }
  } catch {
    // Ignore storage errors
  }
  // Default to Instant Direct Upload (no slow 31 MB WASM download or CPU transcoding).
  // Users can optionally switch to AAC 128k / OPUS 112k / OPUS 80k to shrink large WAV/FLAC files.
  return 'original';
}

interface UploadContextValue {
  tasks: UploadTask[];
  failedTasks: UploadTask[];
  isUploading: boolean;
  qualityPreset: OptimizationPreset;
  setQualityPreset: (preset: OptimizationPreset) => void;
  storageTarget: StorageProviderType;
  setStorageTarget: (target: StorageProviderType) => void;
  enqueueFiles: (files: FileList | File[]) => Promise<void>;
  updateTask: (id: string, patch: Partial<Pick<UploadTask, 'title' | 'artist' | 'album' | 'genre' | 'artworkFile'>>) => void;
  startUpload: (id: string) => Promise<void>;
  startAllQueued: () => Promise<void>;
  cancelTask: (id: string) => void;
  retryTask: (id: string) => Promise<void>;
  removeTask: (id: string) => void;
  clearCompleted: () => void;
}

const UploadContext = createContext<UploadContextValue | null>(null);

export function UploadProvider({ children }: { children: React.ReactNode }) {
  const { user, profile, getIdToken } = useAuth();
  const { songs } = useLibrary();
  const toast = useToast();
  const [tasks, setTasks] = useState<UploadTask[]>([]);
  const [qualityPreset, setQualityPresetState] = useState<OptimizationPreset>(loadPreset);
  const [storageTarget, setStorageTargetState] = useState<StorageProviderType>(loadStorageTarget);
  const abortHandles = useRef<Map<string, UploadAbortHandle>>(new Map());
  const artworkCheckedRef = useRef<Set<string>>(new Set());
  const tasksRef = useRef<UploadTask[]>([]);
  tasksRef.current = tasks;

  const setQualityPreset = useCallback((preset: OptimizationPreset) => {
    setQualityPresetState(preset);
    try {
      localStorage.setItem(PRESET_STORAGE_KEY, preset);
    } catch {
      // Ignore storage errors
    }
  }, []);

  const setStorageTarget = useCallback((target: StorageProviderType) => {
    setStorageTargetState(target);
    try {
      localStorage.setItem(TARGET_STORAGE_KEY, target);
    } catch {
      // Ignore storage errors
    }
  }, []);

  const patchTask = useCallback((id: string, patch: Partial<UploadTask>) => {
    setTasks((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  }, []);

  const enqueueFiles = useCallback(
    async (incoming: FileList | File[]) => {
      const files = Array.from(incoming);
      const newTasks: UploadTask[] = [];

      const usedBytes = profile?.storageUsed ?? 0;
      for (const file of files) {
        const validation = validateAudioFile(file, storageTarget === 'b2' ? usedBytes : 0);
        const parsed = parseFilenameMetadata(file.name);
        const duplicateWarning = detectDuplicateSong(songs, parsed.title, parsed.artist, file.size);
        const id = `upl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

        newTasks.push({
          id,
          file,
          artworkFile: null,
          title: parsed.title,
          artist: parsed.artist,
          album: 'Single',
          genre: 'Other',
          duration: 0,
          status: validation.valid ? 'queued' : 'error',
          progress: 0,
          uploadedBytes: 0,
          totalBytes: file.size,
          error: validation.valid ? null : validation.error || 'Unsupported file',
          duplicateWarning,
          createdAt: Date.now(),
        });
      }

      setTasks((prev) => [...newTasks, ...prev]);

      // Extract local audio durations & embedded cover art asynchronously without blocking UI
      for (const task of newTasks) {
        if (task.status === 'queued') {
          void readAudioDuration(task.file).then((duration) => {
            if (duration > 0) patchTask(task.id, { duration });
          });
          void extractEmbeddedArtwork(task.file).then((artwork) => {
            artworkCheckedRef.current.add(task.id);
            if (artwork) {
              patchTask(task.id, { artworkFile: artwork });
            }
          });
        }
      }
    },
    [songs, patchTask, profile?.storageUsed, storageTarget]
  );

  const updateTask = useCallback(
    (
      id: string,
      patch: Partial<Pick<UploadTask, 'title' | 'artist' | 'album' | 'genre' | 'artworkFile'>>
    ) => {
      if (patch.artworkFile) {
        const check = validateArtworkFile(patch.artworkFile);
        if (!check.valid) {
          toast.error('Invalid artwork', check.error);
          return;
        }
        // Automatically resize & compress manually picked covers to 512px JPEG (~30-50 KB)
        void compressArtworkToJpeg(patch.artworkFile, 512, 0.84).then((compressed) => {
          patchTask(id, { artworkFile: compressed });
        });
        return;
      }
      patchTask(id, patch);
    },
    [patchTask, toast]
  );

  const startUpload = useCallback(
    async (id: string) => {
      const task = tasksRef.current.find((t) => t.id === id);
      if (
        !task ||
        task.status === 'optimizing' ||
        task.status === 'uploading' ||
        task.status === 'authorizing' ||
        task.status === 'verifying'
      ) {
        return;
      }

      let fileToUpload = task.file;
      let artworkToUpload = task.artworkFile;
      let optimizationNote: string | null = null;

      // Guarantee embedded cover art finishes extracting once before upload starts
      if (!artworkToUpload && !artworkCheckedRef.current.has(id)) {
        artworkCheckedRef.current.add(id);
        artworkToUpload = await extractEmbeddedArtwork(task.file).catch(() => null);
        if (artworkToUpload) {
          patchTask(id, { artworkFile: artworkToUpload });
        }
      }

      if (qualityPreset !== 'original') {
        patchTask(id, { status: 'optimizing', progress: 0, error: null, optimizationNote: null });
        try {
          const opt = await optimizeAudioFile(task.file, qualityPreset, (pct) => {
            patchTask(id, { progress: pct });
          });
          fileToUpload = opt.file;
          optimizationNote = opt.note || null;
          if (opt.optimized) {
            patchTask(id, { totalBytes: opt.finalBytes, optimizationNote });
          }
        } catch (err) {
          console.warn('Audio optimization skipped, uploading original file:', err);
          optimizationNote = 'Optimizer unavailable — uploading original file.';
          patchTask(id, { optimizationNote });
        }
      }

      patchTask(id, {
        status: 'authorizing',
        progress: 0,
        uploadedBytes: 0,
        totalBytes: fileToUpload.size,
        storageProvider: storageTarget,
        error: null,
      });

      if (storageTarget === 'gdrive') {
        if (!user) {
          patchTask(id, { status: 'error', error: 'Please sign in before uploading.' });
          return;
        }
        let sampleTime = Date.now();
        let sampleBytes = 0;
        let smoothedSpeed = 0;

        const { promise: drivePromise, abort } = uploadFileToGoogleDrive({
          file: fileToUpload,
          displayName: `${(task.title.trim() || task.file.name).replace(/[/\\:*?"<>|]+/g, ' ')}__${Date.now()}.${
            fileToUpload.name.split('.').pop() || 'mp3'
          }`,
          onProgress: (loaded, total) => {
            const now = Date.now();
            const dtSec = Math.max(0.05, (now - sampleTime) / 1000);
            if (dtSec >= 0.25 || loaded >= total) {
              const inst = Math.max(0, loaded - sampleBytes) / dtSec;
              smoothedSpeed = smoothedSpeed > 0 ? smoothedSpeed * 0.65 + inst * 0.35 : inst;
              sampleTime = now;
              sampleBytes = loaded;
            }
            const pct = total > 0 ? Math.min(99, Math.round((loaded / total) * 100)) : 0;
            patchTask(id, {
              status: 'uploading',
              uploadedBytes: loaded,
              totalBytes: total,
              progress: pct,
              speedBps: smoothedSpeed,
            });
          },
        });
        // Upload cover art IN PARALLEL with audio (single-request multipart upload!)
        const artHandle = artworkToUpload
          ? uploadFileToGoogleDrive({
              file: artworkToUpload,
              displayName: `cover_${Date.now()}.jpg`,
            })
          : null;
        abortHandles.current.set(id, {
          abort: () => {
            abort();
            artHandle?.abort();
          },
        });

        try {
          patchTask(id, { status: 'uploading' });
          const [uploaded, artResult] = await Promise.all([
            drivePromise,
            artHandle ? artHandle.promise.catch(() => null) : Promise.resolve(null),
          ]);
          const artworkObjectKey = artResult ? `${GDRIVE_PREFIX}${artResult.fileId}` : null;
          patchTask(id, { status: 'verifying', speedBps: undefined });
          const songId = `gd_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
          const now = Date.now();
          const songDoc: Song = {
            songId,
            title: task.title.trim() || task.file.name,
            artist: task.artist.trim() || 'Unknown Artist',
            album: task.album.trim() || 'Single',
            genre: task.genre.trim() || 'Other',
            duration: Math.max(0, Math.round(task.duration || 0)),
            fileSize: uploaded.fileSize,
            mimeType: fileToUpload.type || 'audio/mpeg',
            r2ObjectKey: `${GDRIVE_PREFIX}${uploaded.fileId}`,
            artworkObjectKey,
            storageProvider: 'gdrive',
            uploadedAt: now,
            updatedAt: now,
            isFavorite: false,
          };
          await createGdriveSong(user.uid, songDoc);
          abortHandles.current.delete(id);
          patchTask(id, {
            status: 'completed',
            progress: 100,
            uploadedBytes: uploaded.fileSize,
            totalBytes: uploaded.fileSize,
            speedBps: undefined,
            songId,
            optimizationNote,
            error: null,
          });
          toast.success(
            'Saved to your Google Drive',
            `"${task.title}" is stored in your private 15 GB Drive folder.`
          );
        } catch (err) {
          artHandle?.abort();
          abortHandles.current.delete(id);
          if (err instanceof Error && err.name === 'AbortError') {
            patchTask(id, { status: 'canceled', speedBps: undefined, error: 'Upload canceled by user.' });
          } else {
            const message = err instanceof Error ? err.message : 'Google Drive upload failed.';
            patchTask(id, { status: 'error', speedBps: undefined, error: message });
            toast.error(`Upload failed: ${task.title}`, message);
          }
        }
        return;
      }

      const { promise, controller } = executeSongUpload({
        file: fileToUpload,
        artworkFile: artworkToUpload,
        title: task.title.trim() || task.file.name,
        artist: task.artist.trim() || 'Unknown Artist',
        album: task.album.trim() || 'Single',
        genre: task.genre.trim() || 'Other',
        duration: task.duration,
        getIdToken,
        callbacks: {
          onStatus: (status) => patchTask(id, { status }),
          onProgress: (loaded, total, speedBps) => {
            const pct = total > 0 ? Math.min(99, Math.round((loaded / total) * 100)) : 0;
            patchTask(id, { uploadedBytes: loaded, totalBytes: total, progress: pct, speedBps });
          },
        },
      });

      abortHandles.current.set(id, controller);

      try {
        const result = await promise;
        abortHandles.current.delete(id);
        patchTask(id, {
          status: 'completed',
          progress: 100,
          uploadedBytes: result.fileSize,
          totalBytes: result.fileSize,
          songId: result.songId,
          optimizationNote,
          error: null,
        });
        toast.success(
          'Upload complete',
          optimizationNote
            ? `"${task.title}" ready (${optimizationNote}).`
            : `"${task.title}" is now ready to stream from your private cloud.`
        );
      } catch (err) {
        abortHandles.current.delete(id);
        if (err instanceof Error && err.name === 'AbortError') {
          patchTask(id, { status: 'canceled', error: 'Upload canceled by user.' });
        } else {
          const message = err instanceof Error ? err.message : 'Upload failed.';
          patchTask(id, { status: 'error', error: message });
          toast.error(`Upload failed: ${task.title}`, message);
        }
      }
    },
    [getIdToken, patchTask, qualityPreset, storageTarget, toast, user]
  );

  const startAllQueued = useCallback(async () => {
    const queued = tasksRef.current.filter((t) => t.status === 'queued');
    let nextIdx = 0;
    const workers = Array.from({ length: Math.min(3, queued.length) }, async () => {
      while (nextIdx < queued.length) {
        const task = queued[nextIdx++];
        if (task) await startUpload(task.id);
      }
    });
    await Promise.all(workers);
  }, [startUpload]);

  const cancelTask = useCallback(
    (id: string) => {
      const handle = abortHandles.current.get(id);
      if (handle) {
        handle.abort();
        abortHandles.current.delete(id);
      } else {
        patchTask(id, { status: 'canceled', error: 'Upload canceled.' });
      }
    },
    [patchTask]
  );

  const retryTask = useCallback(
    async (id: string) => {
      const task = tasksRef.current.find((t) => t.id === id);
      if (!task) return;
      const validation = validateAudioFile(
        task.file,
        storageTarget === 'b2' ? (profile?.storageUsed ?? 0) : 0
      );
      if (!validation.valid) {
        patchTask(id, { status: 'error', error: validation.error || 'Unsupported file' });
        return;
      }
      await startUpload(id);
    },
    [patchTask, profile?.storageUsed, startUpload, storageTarget]
  );

  const removeTask = useCallback((id: string) => {
    const handle = abortHandles.current.get(id);
    if (handle) {
      handle.abort();
      abortHandles.current.delete(id);
    }
    setTasks((prev) => prev.filter((t) => t.id !== id));
    artworkCheckedRef.current.delete(id);
  }, []);

  const clearCompleted = useCallback(() => {
    setTasks((prev) => prev.filter((t) => t.status !== 'completed' && t.status !== 'canceled'));
  }, []);

  const failedTasks = tasks.filter((t) => t.status === 'error');
  const isUploading = tasks.some(
    (t) =>
      t.status === 'optimizing' ||
      t.status === 'authorizing' ||
      t.status === 'uploading' ||
      t.status === 'verifying'
  );

  return (
    <UploadContext.Provider
      value={{
        tasks,
        failedTasks,
        isUploading,
        qualityPreset,
        setQualityPreset,
        storageTarget,
        setStorageTarget,
        enqueueFiles,
        updateTask,
        startUpload,
        startAllQueued,
        cancelTask,
        retryTask,
        removeTask,
        clearCompleted,
      }}
    >
      {children}
    </UploadContext.Provider>
  );
}

export function useUploads(): UploadContextValue {
  const ctx = useContext(UploadContext);
  if (!ctx) throw new Error('useUploads must be used inside <UploadProvider>.');
  return ctx;
}
