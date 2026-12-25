import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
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
import {
  buildDuplicateIndex,
  detectDuplicateFromIndex,
  readAudioDuration,
  validateArtworkFile,
  validateAudioFile,
} from '@/utils/audioValidation';
import { parseFilenameMetadata } from '@/utils/format';
import type { Song, StorageProviderType, UploadTask } from '@/types';

const PRESET_STORAGE_KEY = 'without_upload_quality_preset_v2';
const TARGET_STORAGE_KEY = 'without_upload_storage_target_v1';
const PROGRESS_FLUSH_MS = 250; // 4 fps smooth batched updates — prevents lag with 1000+ songs
const ENQUEUE_CHUNK_SIZE = 150;
const EAGER_META_LIMIT = 12; // Only pre-extract duration/artwork eagerly for small batches
const BATCH_CONCURRENCY = 3;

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
  return 'original';
}

export interface UploadQueueStats {
  total: number;
  queued: number;
  active: number;
  completed: number;
  failed: number;
  canceled: number;
  totalBytes: number;
  uploadedBytes: number;
  totalSpeedBps: number;
}

interface UploadContextValue {
  tasks: UploadTask[];
  failedTasks: UploadTask[];
  isUploading: boolean;
  isBatchRunning: boolean;
  isQueueing: boolean;
  queueStats: UploadQueueStats;
  qualityPreset: OptimizationPreset;
  setQualityPreset: (preset: OptimizationPreset) => void;
  storageTarget: StorageProviderType;
  setStorageTarget: (target: StorageProviderType) => void;
  enqueueFiles: (files: FileList | File[]) => Promise<void>;
  updateTask: (
    id: string,
    patch: Partial<Pick<UploadTask, 'title' | 'artist' | 'album' | 'genre' | 'artworkFile'>>
  ) => void;
  startUpload: (id: string) => Promise<void>;
  startAllQueued: () => Promise<void>;
  pauseAll: () => void;
  cancelTask: (id: string) => void;
  retryTask: (id: string) => Promise<void>;
  retryAllFailed: () => Promise<void>;
  removeTask: (id: string) => void;
  clearCompleted: () => void;
  clearAll: () => void;
}

const UploadContext = createContext<UploadContextValue | null>(null);

export function UploadProvider({ children }: { children: React.ReactNode }) {
  const { user, profile, getIdToken } = useAuth();
  const { songs } = useLibrary();
  const toast = useToast();
  const [tasks, setTasks] = useState<UploadTask[]>([]);
  const [isQueueing, setIsQueueing] = useState(false);
  const [isBatchRunning, setIsBatchRunning] = useState(false);
  const [qualityPreset, setQualityPresetState] = useState<OptimizationPreset>(loadPreset);
  const [storageTarget, setStorageTargetState] = useState<StorageProviderType>(loadStorageTarget);

  const abortHandles = useRef<Map<string, UploadAbortHandle>>(new Map());
  const artworkCheckedRef = useRef<Set<string>>(new Set());
  const durationCheckedRef = useRef<Set<string>>(new Set());
  const tasksRef = useRef<UploadTask[]>([]);
  tasksRef.current = tasks;

  // Batched patch queue so progress ticks from 3 concurrent uploads never clone 1000-item arrays 21x/sec
  const pendingPatchesRef = useRef<Map<string, Partial<UploadTask>>>(new Map());
  const flushTimerRef = useRef<number | null>(null);
  const pauseRequestedRef = useRef(false);
  const batchModeRef = useRef(false);

  const flushPatches = useCallback(() => {
    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    const pending = pendingPatchesRef.current;
    if (pending.size === 0) return;

    const batch = new Map(pending);
    pending.clear();

    setTasks((prev) => {
      let changed = false;
      const next = prev.map((task) => {
        const patch = batch.get(task.id);
        if (!patch) return task;
        changed = true;
        return { ...task, ...patch };
      });
      return changed ? next : prev;
    });
  }, []);

  useEffect(() => {
    return () => {
      if (flushTimerRef.current !== null) {
        window.clearTimeout(flushTimerRef.current);
      }
    };
  }, []);

  const patchTask = useCallback(
    (id: string, patch: Partial<UploadTask>, immediate = false) => {
      const existing = pendingPatchesRef.current.get(id);
      pendingPatchesRef.current.set(id, existing ? { ...existing, ...patch } : patch);

      if (immediate) {
        flushPatches();
        return;
      }
      if (flushTimerRef.current === null) {
        flushTimerRef.current = window.setTimeout(flushPatches, PROGRESS_FLUSH_MS);
      }
    },
    [flushPatches]
  );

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

  const enqueueFiles = useCallback(
    async (incoming: FileList | File[]) => {
      const files = Array.from(incoming);
      if (files.length === 0) return;

      const isLargeBatch = files.length > EAGER_META_LIMIT;
      if (isLargeBatch) setIsQueueing(true);

      // Build O(1) duplicate lookup index ONCE (instead of scanning entire library per file!)
      const dupIndex = buildDuplicateIndex(songs);
      const usedBytes = storageTarget === 'b2' ? (profile?.storageUsed ?? 0) : 0;
      const now = Date.now();
      const allAdded: UploadTask[] = [];

      try {
        for (let offset = 0; offset < files.length; offset += ENQUEUE_CHUNK_SIZE) {
          const slice = files.slice(offset, offset + ENQUEUE_CHUNK_SIZE);
          const chunkTasks: UploadTask[] = new Array(slice.length);

          for (let i = 0; i < slice.length; i += 1) {
            const file = slice[i];
            const validation = validateAudioFile(file, usedBytes);
            const parsed = parseFilenameMetadata(file.name);
            const duplicateWarning = detectDuplicateFromIndex(
              dupIndex,
              parsed.title,
              parsed.artist,
              file.size
            );
            const id = `upl-${now}-${offset + i}-${Math.random().toString(36).slice(2, 6)}`;

            chunkTasks[i] = {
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
              createdAt: now + offset + i,
            };
          }

          allAdded.push(...chunkTasks);

          // Yield control between chunks so 1,000+ files never freeze the screen or touch events
          if (files.length > ENQUEUE_CHUNK_SIZE && offset + ENQUEUE_CHUNK_SIZE < files.length) {
            await new Promise<void>((r) => window.setTimeout(r, 0));
          }
        }

        setTasks((prev) => [...allAdded, ...prev]);

        // Only eagerly read duration/artwork for small selections (<= 12 files).
        // For large batches (e.g. 1,000 songs), extraction runs just-in-time per active worker
        // so selecting 1,000 files uses near-zero RAM and feels instant!
        if (!isLargeBatch) {
          for (const task of allAdded) {
            if (task.status === 'queued') {
              void readAudioDuration(task.file).then((duration) => {
                durationCheckedRef.current.add(task.id);
                if (duration > 0) patchTask(task.id, { duration });
              });
              void extractEmbeddedArtwork(task.file).then((artwork) => {
                artworkCheckedRef.current.add(task.id);
                if (artwork) patchTask(task.id, { artworkFile: artwork });
              });
            }
          }
        } else {
          toast.info(
            `Queued ${files.length} tracks smoothly`,
            'Metadata & cover art load automatically as each song uploads (zero lag).'
          );
        }
      } finally {
        if (isLargeBatch) setIsQueueing(false);
      }
    },
    [songs, patchTask, profile?.storageUsed, storageTarget, toast]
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
        void compressArtworkToJpeg(patch.artworkFile, 512, 0.84).then((compressed) => {
          artworkCheckedRef.current.add(id);
          patchTask(id, { artworkFile: compressed }, true);
        });
        return;
      }
      patchTask(id, patch, true);
    },
    [patchTask, toast]
  );

  const startUpload = useCallback(
    async (id: string, suppressToast = false): Promise<boolean> => {
      const task = tasksRef.current.find((t) => t.id === id);
      if (
        !task ||
        task.status === 'optimizing' ||
        task.status === 'uploading' ||
        task.status === 'authorizing' ||
        task.status === 'verifying'
      ) {
        return false;
      }

      const silent = suppressToast || batchModeRef.current;
      let fileToUpload = task.file;
      let artworkToUpload = task.artworkFile;
      let durationSec = task.duration || 0;
      let optimizationNote: string | null = null;

      patchTask(
        id,
        {
          status: 'authorizing',
          progress: 0,
          uploadedBytes: 0,
          totalBytes: fileToUpload.size,
          speedBps: undefined,
          storageProvider: storageTarget,
          error: null,
        },
        true
      );

      // Just-in-time extraction (at most 3 files touch disk/decoder at once!)
      const needsArt = !artworkToUpload && !artworkCheckedRef.current.has(id);
      const needsDur = durationSec <= 0 && !durationCheckedRef.current.has(id);
      if (needsArt || needsDur) {
        const [artRes, durRes] = await Promise.all([
          needsArt
            ? extractEmbeddedArtwork(task.file).catch(() => null)
            : Promise.resolve(artworkToUpload),
          needsDur
            ? readAudioDuration(task.file).catch(() => 0)
            : Promise.resolve(durationSec),
        ]);
        if (needsArt) {
          artworkCheckedRef.current.add(id);
          if (artRes) {
            artworkToUpload = artRes;
            patchTask(id, { artworkFile: artRes });
          }
        }
        if (needsDur) {
          durationCheckedRef.current.add(id);
          if (durRes > 0) {
            durationSec = durRes;
            patchTask(id, { duration: durRes });
          }
        }
      }

      if (qualityPreset !== 'original') {
        patchTask(id, { status: 'optimizing', progress: 0, error: null, optimizationNote: null }, true);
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

      if (storageTarget === 'gdrive') {
        if (!user) {
          patchTask(id, { status: 'error', error: 'Please sign in before uploading.' }, true);
          return false;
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
          patchTask(id, { status: 'uploading' }, true);
          const [uploaded, artResult] = await Promise.all([
            drivePromise,
            artHandle ? artHandle.promise.catch(() => null) : Promise.resolve(null),
          ]);
          const artworkObjectKey = artResult ? `${GDRIVE_PREFIX}${artResult.fileId}` : null;
          patchTask(id, { status: 'verifying', speedBps: undefined }, true);
          const songId = `gd_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
          const now = Date.now();
          const songDoc: Song = {
            songId,
            title: task.title.trim() || task.file.name,
            artist: task.artist.trim() || 'Unknown Artist',
            album: task.album.trim() || 'Single',
            genre: task.genre.trim() || 'Other',
            duration: Math.max(0, Math.round(durationSec)),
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
          patchTask(
            id,
            {
              status: 'completed',
              progress: 100,
              uploadedBytes: uploaded.fileSize,
              totalBytes: uploaded.fileSize,
              speedBps: undefined,
              songId,
              optimizationNote,
              error: null,
            },
            true
          );
          if (!silent) {
            toast.success(
              'Saved to your Google Drive',
              `"${task.title}" is stored in your private 15 GB Drive folder.`
            );
          }
          return true;
        } catch (err) {
          artHandle?.abort();
          abortHandles.current.delete(id);
          if (err instanceof Error && err.name === 'AbortError') {
            patchTask(id, { status: 'canceled', speedBps: undefined, error: 'Upload canceled by user.' }, true);
          } else {
            const message = err instanceof Error ? err.message : 'Google Drive upload failed.';
            patchTask(id, { status: 'error', speedBps: undefined, error: message }, true);
            if (!silent) toast.error(`Upload failed: ${task.title}`, message);
          }
          return false;
        }
      }

      const { promise, controller } = executeSongUpload({
        file: fileToUpload,
        artworkFile: artworkToUpload,
        title: task.title.trim() || task.file.name,
        artist: task.artist.trim() || 'Unknown Artist',
        album: task.album.trim() || 'Single',
        genre: task.genre.trim() || 'Other',
        duration: durationSec,
        getIdToken,
        callbacks: {
          onStatus: (status) => patchTask(id, { status }, true),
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
        patchTask(
          id,
          {
            status: 'completed',
            progress: 100,
            uploadedBytes: result.fileSize,
            totalBytes: result.fileSize,
            speedBps: undefined,
            songId: result.songId,
            optimizationNote,
            error: null,
          },
          true
        );
        if (!silent) {
          toast.success(
            'Upload complete',
            optimizationNote
              ? `"${task.title}" ready (${optimizationNote}).`
              : `"${task.title}" is now ready to stream from your private cloud.`
          );
        }
        return true;
      } catch (err) {
        abortHandles.current.delete(id);
        if (err instanceof Error && err.name === 'AbortError') {
          patchTask(id, { status: 'canceled', speedBps: undefined, error: 'Upload canceled by user.' }, true);
        } else {
          const message = err instanceof Error ? err.message : 'Upload failed.';
          patchTask(id, { status: 'error', speedBps: undefined, error: message }, true);
          if (!silent) toast.error(`Upload failed: ${task.title}`, message);
        }
        return false;
      }
    },
    [getIdToken, patchTask, qualityPreset, storageTarget, toast, user]
  );

  const runBatchIds = useCallback(
    async (ids: string[]) => {
      if (ids.length === 0) return;
      pauseRequestedRef.current = false;
      const isLarge = ids.length > 5;
      batchModeRef.current = isLarge;
      setIsBatchRunning(true);

      let nextIdx = 0;
      let okCount = 0;
      let failCount = 0;

      if (isLarge) {
        toast.info(
          `Uploading ${ids.length} songs`,
          `Running ${BATCH_CONCURRENCY} uploads in parallel with smooth throttled updates.`
        );
      }

      try {
        const workerCount = Math.min(BATCH_CONCURRENCY, ids.length);
        const workers = Array.from({ length: workerCount }, async () => {
          while (!pauseRequestedRef.current) {
            const current = nextIdx;
            nextIdx += 1;
            if (current >= ids.length) return;
            const ok = await startUpload(ids[current], isLarge);
            if (ok) okCount += 1;
            else if (!pauseRequestedRef.current) failCount += 1;
          }
        });
        await Promise.all(workers);

        if (isLarge) {
          if (pauseRequestedRef.current) {
            toast.info('Upload queue paused', `${okCount} uploaded. Tap Resume Queue anytime.`);
          } else if (failCount === 0) {
            toast.success(
              `All ${okCount} songs uploaded!`,
              'Your entire batch is now ready to stream.'
            );
          } else {
            toast.warning(
              `Batch finished: ${okCount} uploaded, ${failCount} failed`,
              'Open the Failed tab to retry any skipped tracks.'
            );
          }
        }
      } finally {
        batchModeRef.current = false;
        setIsBatchRunning(false);
        flushPatches();
      }
    },
    [flushPatches, startUpload, toast]
  );

  const startAllQueued = useCallback(async () => {
    const queuedIds = tasksRef.current.filter((t) => t.status === 'queued').map((t) => t.id);
    await runBatchIds(queuedIds);
  }, [runBatchIds]);

  const pauseAll = useCallback(() => {
    pauseRequestedRef.current = true;
    for (const handle of abortHandles.current.values()) {
      handle.abort();
    }
    abortHandles.current.clear();
  }, []);

  const cancelTask = useCallback(
    (id: string) => {
      const handle = abortHandles.current.get(id);
      if (handle) {
        handle.abort();
        abortHandles.current.delete(id);
      } else {
        patchTask(id, { status: 'canceled', speedBps: undefined, error: 'Upload canceled.' }, true);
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
        patchTask(id, { status: 'error', error: validation.error || 'Unsupported file' }, true);
        return;
      }
      await startUpload(id);
    },
    [patchTask, profile?.storageUsed, startUpload, storageTarget]
  );

  const retryAllFailed = useCallback(async () => {
    const retryIds = tasksRef.current
      .filter((t) => t.status === 'error' || t.status === 'canceled')
      .map((t) => t.id);
    if (retryIds.length === 0) return;
    // Reset statuses to queued cleanly before batch start
    setTasks((prev) =>
      prev.map((t) =>
        t.status === 'error' || t.status === 'canceled'
          ? { ...t, status: 'queued', error: null, progress: 0, uploadedBytes: 0, speedBps: undefined }
          : t
      )
    );
    await runBatchIds(retryIds);
  }, [runBatchIds]);

  const removeTask = useCallback((id: string) => {
    const handle = abortHandles.current.get(id);
    if (handle) {
      handle.abort();
      abortHandles.current.delete(id);
    }
    pendingPatchesRef.current.delete(id);
    artworkCheckedRef.current.delete(id);
    durationCheckedRef.current.delete(id);
    setTasks((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const clearCompleted = useCallback(() => {
    setTasks((prev) => {
      const keep: UploadTask[] = [];
      for (const t of prev) {
        if (t.status === 'completed' || t.status === 'canceled') {
          pendingPatchesRef.current.delete(t.id);
          artworkCheckedRef.current.delete(t.id);
          durationCheckedRef.current.delete(t.id);
        } else {
          keep.push(t);
        }
      }
      return keep;
    });
  }, []);

  const clearAll = useCallback(() => {
    pauseAll();
    pendingPatchesRef.current.clear();
    artworkCheckedRef.current.clear();
    durationCheckedRef.current.clear();
    setTasks([]);
  }, [pauseAll]);

  // Single-pass stats computation (O(N) once per flush, zero redundant .filter() loops!)
  const queueStats = useMemo<UploadQueueStats>(() => {
    let queued = 0;
    let active = 0;
    let completed = 0;
    let failed = 0;
    let canceled = 0;
    let totalBytes = 0;
    let uploadedBytes = 0;
    let totalSpeedBps = 0;

    for (const t of tasks) {
      totalBytes += t.totalBytes || 0;
      if (t.status === 'completed') {
        completed += 1;
        uploadedBytes += t.totalBytes || 0;
      } else if (t.status === 'queued') {
        queued += 1;
      } else if (t.status === 'error') {
        failed += 1;
      } else if (t.status === 'canceled') {
        canceled += 1;
      } else {
        active += 1;
        uploadedBytes += t.uploadedBytes || 0;
        totalSpeedBps += t.speedBps || 0;
      }
    }

    return {
      total: tasks.length,
      queued,
      active,
      completed,
      failed,
      canceled,
      totalBytes,
      uploadedBytes,
      totalSpeedBps,
    };
  }, [tasks]);

  const failedTasks = useMemo(() => tasks.filter((t) => t.status === 'error'), [tasks]);
  const isUploading = queueStats.active > 0;

  return (
    <UploadContext.Provider
      value={{
        tasks,
        failedTasks,
        isUploading,
        isBatchRunning,
        isQueueing,
        queueStats,
        qualityPreset,
        setQualityPreset,
        storageTarget,
        setStorageTarget,
        enqueueFiles,
        updateTask,
        startUpload: async (id) => {
          await startUpload(id);
        },
        startAllQueued,
        pauseAll,
        cancelTask,
        retryTask,
        retryAllFailed,
        removeTask,
        clearCompleted,
        clearAll,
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
