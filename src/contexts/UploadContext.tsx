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
import {
  executeSongUpload,
  getAdaptiveUploadProfile,
  type UploadAbortHandle,
} from '@/services/storage/uploadService';
import {
  GDRIVE_PREFIX,
  isDriveConnected,
  uploadFileToGoogleDrive,
} from '@/services/storage/googleDriveService';
import { createGdriveSong } from '@/services/firestore/db';
import { optimizeAudioFile, type OptimizationPreset } from '@/services/storage/audioOptimizer';
import { compressArtworkToJpeg, extractEmbeddedArtwork } from '@/utils/extractArtwork';
import { extractAudioFileTags } from '@/utils/id3Metadata';
import {
  buildDuplicateIndex,
  detectDuplicateFromIndex,
  readAudioDuration,
  validateArtworkFile,
  validateAudioFile,
} from '@/utils/audioValidation';
import { notifyBatchUploadComplete } from '@/services/notifications/musicReminders';
import { parseFilenameMetadata } from '@/utils/format';
import type { Song, StorageProviderType, UploadTask } from '@/types';

const PRESET_STORAGE_KEY = 'without_upload_quality_preset_v2';
const TARGET_STORAGE_KEY = 'without_upload_storage_target_v1';
const PROGRESS_FLUSH_MS = 350; // Smooth ~3fps updates with near-zero CPU/GC overhead
const ENQUEUE_CHUNK_SIZE = 150;
const EAGER_META_LIMIT = 12;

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

export interface LiveTaskProgress {
  progress: number;
  uploadedBytes: number;
  totalBytes: number;
  speedBps: number;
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

interface UploadStatusContextValue {
  isUploading: boolean;
  isBatchRunning: boolean;
  failedTasks: UploadTask[];
}

interface UploadContextValue {
  tasks: UploadTask[];
  progressMap: Record<string, LiveTaskProgress>;
  failedTasks: UploadTask[];
  isUploading: boolean;
  isBatchRunning: boolean;
  isQueueing: boolean;
  queueStats: UploadQueueStats;
  adaptiveLabel: string;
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

// Separate lightweight status context so DesktopSidebar & global shell NEVER re-render on progress ticks
const UploadStatusContext = createContext<UploadStatusContextValue | null>(null);
const UploadContext = createContext<UploadContextValue | null>(null);

export function UploadProvider({ children }: { children: React.ReactNode }) {
  const { user, profile, getIdToken } = useAuth();
  const { songs } = useLibrary();
  const toast = useToast();
  const [tasks, setTasks] = useState<UploadTask[]>([]);
  // Separate O(1) progress map holding ONLY the 1–4 actively uploading tasks!
  // Never clones the 1,000-item `tasks` array during upload progress!
  const [progressMap, setProgressMap] = useState<Record<string, LiveTaskProgress>>({});
  const [isQueueing, setIsQueueing] = useState(false);
  const [isBatchRunning, setIsBatchRunning] = useState(false);
  const [adaptiveLabel, setAdaptiveLabel] = useState(() => getAdaptiveUploadProfile().label);
  const [qualityPreset, setQualityPresetState] = useState<OptimizationPreset>(loadPreset);
  const [storageTarget, setStorageTargetState] = useState<StorageProviderType>(loadStorageTarget);

  const abortHandles = useRef<Map<string, UploadAbortHandle>>(new Map());
  const artworkCheckedRef = useRef<Set<string>>(new Set());
  const durationCheckedRef = useRef<Set<string>>(new Set());
  const tasksRef = useRef<UploadTask[]>([]);
  tasksRef.current = tasks;

  const pendingProgressRef = useRef<Map<string, LiveTaskProgress>>(new Map());
  const removeProgressIdsRef = useRef<Set<string>>(new Set());
  const progressFlushTimerRef = useRef<number | null>(null);
  const pauseRequestedRef = useRef(false);
  const batchModeRef = useRef(false);

  // Track real network speed changes adaptively
  useEffect(() => {
    const conn = (navigator as Navigator & {
      connection?: {
        addEventListener?: (ev: string, fn: () => void) => void;
        removeEventListener?: (ev: string, fn: () => void) => void;
      };
    }).connection;
    const onChange = () => setAdaptiveLabel(getAdaptiveUploadProfile().label);
    conn?.addEventListener?.('change', onChange);
    return () => conn?.removeEventListener?.('change', onChange);
  }, []);

  const flushProgress = useCallback(() => {
    if (progressFlushTimerRef.current !== null) {
      window.clearTimeout(progressFlushTimerRef.current);
      progressFlushTimerRef.current = null;
    }
    const updates = pendingProgressRef.current;
    const removals = removeProgressIdsRef.current;
    if (updates.size === 0 && removals.size === 0) return;

    const batchUpdates = new Map(updates);
    const batchRemovals = new Set(removals);
    updates.clear();
    removals.clear();

    setProgressMap((prev) => {
      const next = { ...prev };
      for (const id of batchRemovals) {
        delete next[id];
      }
      for (const [id, data] of batchUpdates) {
        next[id] = data;
      }
      return next;
    });
  }, []);

  useEffect(() => {
    return () => {
      if (progressFlushTimerRef.current !== null) {
        window.clearTimeout(progressFlushTimerRef.current);
      }
    };
  }, []);

  const setLiveProgress = useCallback(
    (id: string, data: LiveTaskProgress) => {
      removeProgressIdsRef.current.delete(id);
      pendingProgressRef.current.set(id, data);
      if (progressFlushTimerRef.current === null) {
        progressFlushTimerRef.current = window.setTimeout(flushProgress, PROGRESS_FLUSH_MS);
      }
    },
    [flushProgress]
  );

  const clearLiveProgress = useCallback(
    (id: string) => {
      pendingProgressRef.current.delete(id);
      removeProgressIdsRef.current.add(id);
      if (progressFlushTimerRef.current === null) {
        progressFlushTimerRef.current = window.setTimeout(flushProgress, PROGRESS_FLUSH_MS);
      }
    },
    [flushProgress]
  );

  const patchTaskMeta = useCallback((id: string, patch: Partial<UploadTask>) => {
    setTasks((prev) => {
      const idx = prev.findIndex((t) => t.id === id);
      if (idx === -1) return prev;
      const next = prev.slice();
      next[idx] = { ...prev[idx], ...patch };
      return next;
    });
  }, []);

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

          if (files.length > ENQUEUE_CHUNK_SIZE && offset + ENQUEUE_CHUNK_SIZE < files.length) {
            await new Promise<void>((r) => window.setTimeout(r, 0));
          }
        }

        setTasks((prev) => [...allAdded, ...prev]);

        if (!isLargeBatch) {
          for (const task of allAdded) {
            if (task.status === 'queued') {
              void readAudioDuration(task.file).then((duration) => {
                durationCheckedRef.current.add(task.id);
                if (duration > 0) patchTaskMeta(task.id, { duration });
              });
              void extractEmbeddedArtwork(task.file).then((artwork) => {
                artworkCheckedRef.current.add(task.id);
                if (artwork) patchTaskMeta(task.id, { artworkFile: artwork });
              });
              void extractAudioFileTags(task.file).then((tags) => {
                if (!tags) return;
                patchTaskMeta(task.id, {
                  ...(tags.title ? { title: tags.title } : {}),
                  ...(tags.artist ? { artist: tags.artist } : {}),
                  ...(tags.album ? { album: tags.album } : {}),
                  ...(tags.genre ? { genre: tags.genre } : {}),
                });
              });
            }
          }
        } else {
          toast.info(
            `Queued ${files.length} tracks smoothly`,
            'Adaptive uploader enabled — zero lag even for 1,000+ songs.'
          );
        }
      } finally {
        if (isLargeBatch) setIsQueueing(false);
      }
    },
    [songs, patchTaskMeta, profile?.storageUsed, storageTarget, toast]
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
          patchTaskMeta(id, { artworkFile: compressed });
        });
        return;
      }
      patchTaskMeta(id, patch);
    },
    [patchTaskMeta, toast]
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

      patchTaskMeta(id, {
        status: 'authorizing',
        progress: 0,
        uploadedBytes: 0,
        totalBytes: fileToUpload.size,
        speedBps: undefined,
        storageProvider: storageTarget,
        error: null,
      });
      setLiveProgress(id, { progress: 0, uploadedBytes: 0, totalBytes: fileToUpload.size, speedBps: 0 });

      // Just-in-time metadata & artwork extraction (max 1–4 files at once!)
      const needsArt = !artworkToUpload && !artworkCheckedRef.current.has(id);
      const needsDur = durationSec <= 0 && !durationCheckedRef.current.has(id);
      if (needsArt || needsDur) {
        const [artRes, durRes] = await Promise.all([
          needsArt ? extractEmbeddedArtwork(task.file).catch(() => null) : Promise.resolve(artworkToUpload),
          needsDur ? readAudioDuration(task.file).catch(() => 0) : Promise.resolve(durationSec),
        ]);
        if (needsArt) {
          artworkCheckedRef.current.add(id);
          if (artRes) artworkToUpload = artRes;
        }
        if (needsDur) {
          durationCheckedRef.current.add(id);
          if (durRes > 0) durationSec = durRes;
        }
      }

      if (qualityPreset !== 'original') {
        patchTaskMeta(id, { status: 'optimizing', error: null, optimizationNote: null });
        try {
          const opt = await optimizeAudioFile(task.file, qualityPreset, (pct) => {
            setLiveProgress(id, {
              progress: pct,
              uploadedBytes: 0,
              totalBytes: fileToUpload.size,
              speedBps: 0,
            });
          });
          fileToUpload = opt.file;
          optimizationNote = opt.note || null;
          if (opt.optimized) {
            patchTaskMeta(id, { totalBytes: opt.finalBytes, optimizationNote });
          }
        } catch (err) {
          console.warn('Audio optimization skipped, uploading original file:', err);
          optimizationNote = 'Optimizer unavailable — uploading original file.';
          patchTaskMeta(id, { optimizationNote });
        }
      }

      if (storageTarget === 'gdrive') {
        if (!user) {
          clearLiveProgress(id);
          patchTaskMeta(id, { status: 'error', error: 'Please sign in before uploading.' });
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
            setLiveProgress(id, { progress: pct, uploadedBytes: loaded, totalBytes: total, speedBps: smoothedSpeed });
          },
        });
        const artHandle = artworkToUpload
          ? uploadFileToGoogleDrive({ file: artworkToUpload, displayName: `cover_${Date.now()}.jpg` })
          : null;
        abortHandles.current.set(id, {
          abort: () => {
            abort();
            artHandle?.abort();
          },
        });

        try {
          patchTaskMeta(id, { status: 'uploading' });
          const [uploaded, artResult] = await Promise.all([
            drivePromise,
            artHandle ? artHandle.promise.catch(() => null) : Promise.resolve(null),
          ]);
          const artworkObjectKey = artResult ? `${GDRIVE_PREFIX}${artResult.fileId}` : null;
          patchTaskMeta(id, { status: 'verifying' });
          const songId = `gd_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
          const now = Date.now();
          const songDoc: Song = {
            songId,
            title: (task.title.trim() || task.file.name).slice(0, 200),
            artist: (task.artist.trim() || 'Unknown Artist').slice(0, 200),
            album: (task.album.trim() || 'Single').slice(0, 200),
            genre: (task.genre.trim() || 'Other').slice(0, 80),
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
          try {
            await createGdriveSong(user.uid, songDoc);
          } catch {
            // Retry Firestore write once so an uploaded Drive file isn't left unindexed
            await new Promise((r) => window.setTimeout(r, 900));
            await createGdriveSong(user.uid, songDoc);
          }
          abortHandles.current.delete(id);
          clearLiveProgress(id);
          patchTaskMeta(id, {
            status: 'completed',
            progress: 100,
            uploadedBytes: uploaded.fileSize,
            totalBytes: uploaded.fileSize,
            speedBps: undefined,
            songId,
            optimizationNote,
            error: null,
          });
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
          clearLiveProgress(id);
          if (err instanceof Error && err.name === 'AbortError') {
            patchTaskMeta(id, { status: 'canceled', speedBps: undefined, error: 'Upload canceled by user.' });
          } else {
            const message = err instanceof Error ? err.message : 'Google Drive upload failed.';
            patchTaskMeta(id, { status: 'error', speedBps: undefined, error: message });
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
          onStatus: (status) => patchTaskMeta(id, { status }),
          onProgress: (loaded, total, speedBps) => {
            const pct = total > 0 ? Math.min(99, Math.round((loaded / total) * 100)) : 0;
            setLiveProgress(id, { progress: pct, uploadedBytes: loaded, totalBytes: total, speedBps: speedBps || 0 });
          },
        },
      });

      abortHandles.current.set(id, controller);

      try {
        const result = await promise;
        abortHandles.current.delete(id);
        clearLiveProgress(id);
        patchTaskMeta(id, {
          status: 'completed',
          progress: 100,
          uploadedBytes: result.fileSize,
          totalBytes: result.fileSize,
          speedBps: undefined,
          songId: result.songId,
          optimizationNote,
          error: null,
        });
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
        clearLiveProgress(id);
        if (err instanceof Error && err.name === 'AbortError') {
          patchTaskMeta(id, { status: 'canceled', speedBps: undefined, error: 'Upload canceled by user.' });
        } else {
          const message = err instanceof Error ? err.message : 'Upload failed.';
          patchTaskMeta(id, { status: 'error', speedBps: undefined, error: message });
          if (!silent) toast.error(`Upload failed: ${task.title}`, message);
        }
        return false;
      }
    },
    [clearLiveProgress, getIdToken, patchTaskMeta, qualityPreset, setLiveProgress, storageTarget, toast, user]
  );

  const runBatchIds = useCallback(
    async (ids: string[]) => {
      if (ids.length === 0) return;
      pauseRequestedRef.current = false;
      const isLarge = ids.length > 5;
      batchModeRef.current = isLarge;
      setIsBatchRunning(true);

      const adaptive = getAdaptiveUploadProfile();
      setAdaptiveLabel(adaptive.label);

      let nextIdx = 0;
      let okCount = 0;
      let failCount = 0;

      if (isLarge) {
        toast.info(
          `Uploading ${ids.length} songs`,
          `Mode: ${adaptive.label} — zero-lag isolated progress updates.`
        );
      }

      try {
        const workerCount = Math.min(adaptive.songConcurrency, ids.length);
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
            toast.info('Upload queue paused', `${okCount} uploaded. Tap Upload All to resume.`);
          } else if (failCount === 0) {
            toast.success(`All ${okCount} songs uploaded!`, 'Your entire batch is ready to stream.');
            void notifyBatchUploadComplete(okCount, 0);
          } else {
            toast.warning(
              `Batch finished: ${okCount} uploaded, ${failCount} failed`,
              'Open the Failed tab to retry any skipped tracks.'
            );
            void notifyBatchUploadComplete(okCount, failCount);
          }
        }
      } finally {
        batchModeRef.current = false;
        setIsBatchRunning(false);
        flushProgress();
      }
    },
    [flushProgress, startUpload, toast]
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
        clearLiveProgress(id);
        patchTaskMeta(id, { status: 'canceled', speedBps: undefined, error: 'Upload canceled.' });
      }
    },
    [clearLiveProgress, patchTaskMeta]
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
        patchTaskMeta(id, { status: 'error', error: validation.error || 'Unsupported file' });
        return;
      }
      await startUpload(id);
    },
    [patchTaskMeta, profile?.storageUsed, startUpload, storageTarget]
  );

  const retryAllFailed = useCallback(async () => {
    const retryIds = tasksRef.current
      .filter((t) => t.status === 'error' || t.status === 'canceled')
      .map((t) => t.id);
    if (retryIds.length === 0) return;
    setTasks((prev) =>
      prev.map((t) =>
        t.status === 'error' || t.status === 'canceled'
          ? { ...t, status: 'queued', error: null, progress: 0, uploadedBytes: 0, speedBps: undefined }
          : t
      )
    );
    await runBatchIds(retryIds);
  }, [runBatchIds]);

  const removeTask = useCallback(
    (id: string) => {
      const handle = abortHandles.current.get(id);
      if (handle) {
        handle.abort();
        abortHandles.current.delete(id);
      }
      clearLiveProgress(id);
      artworkCheckedRef.current.delete(id);
      durationCheckedRef.current.delete(id);
      setTasks((prev) => prev.filter((t) => t.id !== id));
    },
    [clearLiveProgress]
  );

  const clearCompleted = useCallback(() => {
    setTasks((prev) => {
      const keep: UploadTask[] = [];
      for (const t of prev) {
        if (t.status === 'completed' || t.status === 'canceled') {
          clearLiveProgress(t.id);
          artworkCheckedRef.current.delete(t.id);
          durationCheckedRef.current.delete(t.id);
        } else {
          keep.push(t);
        }
      }
      return keep;
    });
  }, [clearLiveProgress]);

  const clearAll = useCallback(() => {
    pauseAll();
    pendingProgressRef.current.clear();
    removeProgressIdsRef.current.clear();
    artworkCheckedRef.current.clear();
    durationCheckedRef.current.clear();
    setProgressMap({});
    setTasks([]);
  }, [pauseAll]);

  // Base stats depend ONLY on `tasks` (never recomputed on progress ticks!)
  const baseStats = useMemo(() => {
    let queued = 0;
    let active = 0;
    let completed = 0;
    let failed = 0;
    let canceled = 0;
    let totalBytes = 0;
    let completedBytes = 0;

    for (const t of tasks) {
      totalBytes += t.totalBytes || 0;
      if (t.status === 'completed') {
        completed += 1;
        completedBytes += t.totalBytes || 0;
      } else if (t.status === 'queued') queued += 1;
      else if (t.status === 'error') failed += 1;
      else if (t.status === 'canceled') canceled += 1;
      else active += 1;
    }
    return { total: tasks.length, queued, active, completed, failed, canceled, totalBytes, completedBytes };
  }, [tasks]);

  // Adding active progress sums only the 1–4 items in `progressMap` (O(1)!)
  const queueStats = useMemo<UploadQueueStats>(() => {
    let activeUploaded = 0;
    let totalSpeedBps = 0;
    for (const p of Object.values(progressMap)) {
      activeUploaded += p.uploadedBytes || 0;
      totalSpeedBps += p.speedBps || 0;
    }
    return {
      total: baseStats.total,
      queued: baseStats.queued,
      active: baseStats.active,
      completed: baseStats.completed,
      failed: baseStats.failed,
      canceled: baseStats.canceled,
      totalBytes: baseStats.totalBytes,
      uploadedBytes: Math.min(baseStats.totalBytes, baseStats.completedBytes + activeUploaded),
      totalSpeedBps,
    };
  }, [baseStats, progressMap]);

  const failedTasks = useMemo(() => tasks.filter((t) => t.status === 'error'), [tasks]);
  const isUploading = baseStats.active > 0;

  const statusValue = useMemo<UploadStatusContextValue>(
    () => ({ isUploading, isBatchRunning, failedTasks }),
    [isUploading, isBatchRunning, failedTasks]
  );

  const stableStartUpload = useCallback(async (id: string) => {
    await startUpload(id);
  }, [startUpload]);

  const mainValue = useMemo<UploadContextValue>(
    () => ({
      tasks,
      progressMap,
      failedTasks,
      isUploading,
      isBatchRunning,
      isQueueing,
      queueStats,
      adaptiveLabel,
      qualityPreset,
      setQualityPreset,
      storageTarget,
      setStorageTarget,
      enqueueFiles,
      updateTask,
      startUpload: stableStartUpload,
      startAllQueued,
      pauseAll,
      cancelTask,
      retryTask,
      retryAllFailed,
      removeTask,
      clearCompleted,
      clearAll,
    }),
    [
      tasks,
      progressMap,
      failedTasks,
      isUploading,
      isBatchRunning,
      isQueueing,
      queueStats,
      adaptiveLabel,
      qualityPreset,
      setQualityPreset,
      storageTarget,
      setStorageTarget,
      enqueueFiles,
      updateTask,
      stableStartUpload,
      startAllQueued,
      pauseAll,
      cancelTask,
      retryTask,
      retryAllFailed,
      removeTask,
      clearCompleted,
      clearAll,
    ]
  );

  return (
    <UploadStatusContext.Provider value={statusValue}>
      <UploadContext.Provider value={mainValue}>{children}</UploadContext.Provider>
    </UploadStatusContext.Provider>
  );
}

/**
 * Lightweight hook for components that only care about uploading/error status (never re-renders on progress ticks!).
 */
export function useUploadStatus(): UploadStatusContextValue {
  const ctx = useContext(UploadStatusContext);
  if (!ctx) throw new Error('useUploadStatus must be used inside <UploadProvider>.');
  return ctx;
}

export function useUploads(): UploadContextValue {
  const ctx = useContext(UploadContext);
  if (!ctx) throw new Error('useUploads must be used inside <UploadProvider>.');
  return ctx;
}
