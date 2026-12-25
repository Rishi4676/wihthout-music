import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cloud,
  Gauge,
  HardDrive,
  ImagePlus,
  Loader2,
  Pause,
  Pencil,
  RotateCcw,
  Sparkles,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import { useUploads, type LiveTaskProgress } from '@/contexts/UploadContext';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/contexts/ToastContext';
import {
  connectGoogleDrive,
  getStoredDriveFolderId,
  isDriveConnected,
  onDriveStateChange,
} from '@/services/storage/googleDriveService';
import { OPTIMIZATION_PRESETS, type OptimizationPreset } from '@/services/storage/audioOptimizer';
import { canPlayOpus } from '@/utils/audioValidation';
import {
  AFTER_THRESHOLD_MAX_FILE_SIZE_BYTES,
  GENRE_OPTIONS,
  SOFT_STORAGE_THRESHOLD_BYTES,
  SUPPORTED_AUDIO_EXTENSIONS,
} from '@/utils/constants';
import { formatBytes } from '@/utils/format';
import { cn } from '@/utils/cn';
import type { UploadTask } from '@/types';

type FilterTab = 'all' | 'active' | 'queued' | 'completed' | 'failed';
const PAGE_SIZE = 40;
const AUTO_EXPAND_LIMIT = 8;

function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  if (seconds >= 3600) {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    return `~${h}h ${m}m left`;
  }
  if (seconds >= 60) {
    return `~${Math.floor(seconds / 60)}m ${seconds % 60}s left`;
  }
  return `~${seconds}s left`;
}

interface UploadTaskRowProps {
  task: UploadTask;
  liveProgress?: LiveTaskProgress;
  compactMode: boolean;
  onStart: (id: string) => void;
  onCancel: (id: string) => void;
  onRetry: (id: string) => void;
  onRemove: (id: string) => void;
  onUpdate: (
    id: string,
    patch: Partial<Pick<UploadTask, 'title' | 'artist' | 'album' | 'genre' | 'artworkFile'>>
  ) => void;
}

const UploadTaskRow = memo(function UploadTaskRow({
  task,
  liveProgress,
  compactMode,
  onStart,
  onCancel,
  onRetry,
  onRemove,
  onUpdate,
}: UploadTaskRowProps) {
  const [expanded, setExpanded] = useState(!compactMode);
  const isBusy =
    task.status === 'optimizing' ||
    task.status === 'authorizing' ||
    task.status === 'uploading' ||
    task.status === 'verifying';
  const canEdit =
    task.status === 'queued' || task.status === 'error' || task.status === 'canceled';

  const progress = liveProgress ? liveProgress.progress : task.progress;
  const uploadedBytes = liveProgress ? liveProgress.uploadedBytes : task.uploadedBytes;
  const totalBytes = liveProgress?.totalBytes || task.totalBytes;
  const speed = liveProgress ? liveProgress.speedBps : task.speedBps || 0;

  const statusLine = (() => {
    if (task.status === 'queued') return 'Ready to upload';
    if (task.status === 'optimizing') return `Optimizing audio · ${progress}%`;
    if (task.status === 'authorizing') return 'Authorizing...';
    if (task.status === 'uploading') {
      const remaining = Math.max(0, totalBytes - uploadedBytes);
      const eta = speed > 0 ? formatEta(Math.round(remaining / speed)) : '';
      return `${progress}% · ${formatBytes(uploadedBytes, 1)} / ${formatBytes(totalBytes, 1)}${
        speed > 0 ? ` · ${formatBytes(speed, 1)}/s` : ''
      }${eta ? ` · ${eta}` : ''}`;
    }
    if (task.status === 'verifying') return 'Saving metadata...';
    if (task.status === 'completed') {
      return task.optimizationNote
        ? `Uploaded · ${task.optimizationNote}`
        : 'Uploaded and ready to stream';
    }
    if (task.status === 'canceled') return 'Paused / Canceled';
    return task.error || 'Upload failed';
  })();

  const showInputs = canEdit && (!compactMode || expanded);
  const scaleRatio = task.status === 'completed' ? 1 : Math.min(1, Math.max(0, progress / 100));

  return (
    <div className="cv-row rounded-2xl border border-white/[0.08] bg-charcoal/80 p-3 sm:p-3.5 space-y-2.5">
      <div className="flex items-center justify-between gap-2.5">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <p className="truncate text-sm font-medium text-white">{task.title || task.file.name}</p>
            <span className="shrink-0 rounded-full bg-white/5 px-2 py-0.5 text-[10px] font-medium text-zinc-400">
              {formatBytes(task.file.size, 1)}
            </span>
          </div>
          <p
            className={cn(
              'mt-0.5 truncate text-xs',
              task.status === 'error'
                ? 'text-rose-300'
                : task.status === 'completed'
                  ? 'text-emerald-300/90'
                  : 'text-zinc-500'
            )}
          >
            {statusLine}
          </p>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {canEdit && compactMode && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="btn-ghost py-1.5 px-2 text-xs text-zinc-400 hover:text-white"
              aria-label="Edit metadata"
            >
              <Pencil className="h-3.5 w-3.5" />
              {expanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            </button>
          )}
          {task.status === 'queued' && (
            <button
              type="button"
              onClick={() => onStart(task.id)}
              className="btn-primary py-1.5 px-2.5 text-xs"
            >
              Upload
            </button>
          )}
          {isBusy && (
            <button
              type="button"
              onClick={() => onCancel(task.id)}
              className="btn-secondary py-1.5 px-2.5 text-xs text-rose-300"
              aria-label="Cancel upload"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          {(task.status === 'error' || task.status === 'canceled') && (
            <button
              type="button"
              onClick={() => onRetry(task.id)}
              className="btn-secondary py-1.5 px-2.5 text-xs"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Retry</span>
            </button>
          )}
          {task.status === 'completed' && <CheckCircle2 className="h-4.5 w-4.5 text-emerald-400 mr-0.5" />}
          {isBusy && <Loader2 className="h-4 w-4 animate-spin text-violet-400" />}
          <button
            type="button"
            onClick={() => onRemove(task.id)}
            className="rounded-lg p-1.5 text-zinc-500 hover:bg-white/5 hover:text-zinc-200"
            aria-label="Remove from list"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* GPU-composited progress bar (transform: scaleX avoids browser reflow!) */}
      {(isBusy || task.status === 'completed') && (
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
          <div
            className={cn(
              'gpu-progress-fill h-full w-full rounded-full',
              task.status === 'completed' ? 'bg-emerald-400' : 'bg-brand-gradient'
            )}
            style={{ transform: `scaleX(${scaleRatio})` }}
          />
        </div>
      )}

      {task.duplicateWarning && (
        <div className="flex items-center gap-2 rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-200">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{task.duplicateWarning}</span>
        </div>
      )}

      {showInputs && (
        <div className="grid grid-cols-1 gap-2.5 pt-1 sm:grid-cols-2 lg:grid-cols-5">
          <input
            value={task.title}
            onChange={(e) => onUpdate(task.id, { title: e.target.value })}
            placeholder="Track title"
            className="input-field py-2 text-xs"
          />
          <input
            value={task.artist}
            onChange={(e) => onUpdate(task.id, { artist: e.target.value })}
            placeholder="Artist"
            className="input-field py-2 text-xs"
          />
          <input
            value={task.album}
            onChange={(e) => onUpdate(task.id, { album: e.target.value })}
            placeholder="Album"
            className="input-field py-2 text-xs"
          />
          <select
            value={task.genre}
            onChange={(e) => onUpdate(task.id, { genre: e.target.value })}
            className="input-field py-2 text-xs"
          >
            {GENRE_OPTIONS.map((g) => (
              <option key={g} value={g} className="bg-charcoal">
                {g}
              </option>
            ))}
          </select>
          <label className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-white/15 bg-obsidian px-3 py-2 text-xs text-zinc-400 transition hover:border-violet-500/40 hover:text-zinc-200">
            <ImagePlus className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{task.artworkFile ? 'Cover Ready ✓' : 'Cover Art'}</span>
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="sr-only"
              onChange={(e) =>
                onUpdate(task.id, { artworkFile: e.target.files?.[0] || null })
              }
            />
          </label>
        </div>
      )}
    </div>
  );
});

export function UploadPage() {
  const {
    tasks,
    progressMap,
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
    startUpload,
    startAllQueued,
    pauseAll,
    cancelTask,
    retryTask,
    retryAllFailed,
    removeTask,
    clearCompleted,
    clearAll,
  } = useUploads();
  const { user, profile, updatePreferences } = useAuth();
  const toast = useToast();
  const overSoftCap = (profile?.storageUsed ?? 0) >= SOFT_STORAGE_THRESHOLD_BYTES;

  const [dragging, setDragging] = useState(false);
  const [connectingDrive, setConnectingDrive] = useState(false);
  const [driveConnected, setDriveConnected] = useState(() => isDriveConnected(user?.uid));
  const [activeTab, setActiveTab] = useState<FilterTab>('all');
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const opusSupported = canPlayOpus();

  useEffect(() => {
    setDriveConnected(isDriveConnected(user?.uid));
    return onDriveStateChange(() => setDriveConnected(isDriveConnected(user?.uid)));
  }, [user?.uid]);

  useEffect(() => {
    setVisibleLimit(PAGE_SIZE);
  }, [activeTab]);

  const handleConnectDrive = async () => {
    setConnectingDrive(true);
    try {
      const res = await connectGoogleDrive({ forceAccountPicker: false });
      setDriveConnected(true);
      setStorageTarget('gdrive');
      void updatePreferences({
        driveConnected: true,
        driveEmail: res.email,
        driveFolderId: getStoredDriveFolderId(user?.uid),
      }).catch(() => undefined);
      toast.success(
        'Google Drive connected',
        'Uploads will save to your own 15 GB Drive folder automatically.'
      );
    } catch (err) {
      toast.error('Google Drive connection failed', err instanceof Error ? err.message : undefined);
    } finally {
      setConnectingDrive(false);
    }
  };

  const handleStartRow = useCallback((id: string) => void startUpload(id), [startUpload]);
  const handleRetryRow = useCallback((id: string) => void retryTask(id), [retryTask]);

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      void enqueueFiles(e.dataTransfer.files);
    }
  };

  const compactMode = queueStats.total > AUTO_EXPAND_LIMIT;
  const overallRatio =
    queueStats.totalBytes > 0
      ? Math.min(1, Math.max(0, queueStats.uploadedBytes / queueStats.totalBytes))
      : 0;
  const overallPercent = Math.round(overallRatio * 100);
  const overallEta =
    queueStats.totalSpeedBps > 0
      ? formatEta(
          Math.round(
            Math.max(0, queueStats.totalBytes - queueStats.uploadedBytes) / queueStats.totalSpeedBps
          )
        )
      : '';

  const filteredTasks = useMemo(() => {
    if (activeTab === 'all') {
      const active: UploadTask[] = [];
      const rest: UploadTask[] = [];
      for (const t of tasks) {
        if (
          t.status === 'optimizing' ||
          t.status === 'authorizing' ||
          t.status === 'uploading' ||
          t.status === 'verifying'
        ) {
          active.push(t);
        } else {
          rest.push(t);
        }
      }
      return [...active, ...rest];
    }
    if (activeTab === 'active') {
      return tasks.filter(
        (t) =>
          t.status === 'optimizing' ||
          t.status === 'authorizing' ||
          t.status === 'uploading' ||
          t.status === 'verifying'
      );
    }
    if (activeTab === 'queued') return tasks.filter((t) => t.status === 'queued');
    if (activeTab === 'completed') return tasks.filter((t) => t.status === 'completed');
    return tasks.filter((t) => t.status === 'error' || t.status === 'canceled');
  }, [tasks, activeTab]);

  const visibleTasks = useMemo(
    () => filteredTasks.slice(0, visibleLimit),
    [filteredTasks, visibleLimit]
  );
  const remainingCount = Math.max(0, filteredTasks.length - visibleTasks.length);

  return (
    <div className="space-y-5 md:space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold text-white">Upload Music</h1>
          <p className="mt-1 inline-flex items-center gap-1.5 text-xs sm:text-sm text-zinc-400">
            <Gauge className="h-3.5 w-3.5 text-violet-300 shrink-0" />
            <span>{adaptiveLabel} · Zero-lag engine for 1,000+ songs</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {queueStats.failed + queueStats.canceled > 0 && !isBatchRunning && (
            <button
              type="button"
              onClick={() => void retryAllFailed()}
              className="btn-secondary py-2 text-xs"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Retry ({queueStats.failed + queueStats.canceled})
            </button>
          )}
          {queueStats.completed + queueStats.canceled > 0 && (
            <button type="button" onClick={clearCompleted} className="btn-secondary py-2 text-xs">
              Clear Done
            </button>
          )}
          {isBatchRunning || queueStats.active > 0 ? (
            <button
              type="button"
              onClick={pauseAll}
              className="btn-secondary py-2 text-xs text-amber-200 border-amber-500/30"
            >
              <Pause className="h-4 w-4" />
              Pause Queue
            </button>
          ) : (
            queueStats.queued > 0 && (
              <button
                type="button"
                onClick={() => void startAllQueued()}
                className="btn-primary py-2 flex-1 sm:flex-initial"
              >
                <UploadCloud className="h-4 w-4" />
                Upload All ({queueStats.queued})
              </button>
            )
          )}
        </div>
      </div>

      {/* Adaptive Storage Destination Picker */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <button
          type="button"
          onClick={() => {
            setStorageTarget('gdrive');
            if (!driveConnected) void handleConnectDrive();
          }}
          className={cn(
            'flex items-start gap-3 rounded-2xl border p-3.5 sm:p-4 text-left transition-all',
            storageTarget === 'gdrive'
              ? 'border-violet-400/70 bg-violet-500/12 shadow-glow'
              : 'border-white/[0.08] bg-charcoal/70 hover:border-white/20'
          )}
        >
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-500/15 text-blue-300">
            {connectingDrive ? (
              <Loader2 className="h-5 w-5 animate-spin" />
            ) : (
              <HardDrive className="h-5 w-5" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-white">My Google Drive</span>
              <span
                className={cn(
                  'rounded-full px-2 py-0.5 text-[10px] font-medium shrink-0',
                  driveConnected ? 'bg-emerald-500/15 text-emerald-300' : 'bg-white/10 text-zinc-300'
                )}
              >
                {driveConnected ? 'Connected' : '15 GB Free'}
              </span>
            </div>
            <p className="mt-1 text-xs text-zinc-400">
              Private <span className="text-zinc-200">WITHOUT Music</span> folder in your Drive.
            </p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => setStorageTarget('b2')}
          className={cn(
            'flex items-start gap-3 rounded-2xl border p-3.5 sm:p-4 text-left transition-all',
            storageTarget === 'b2'
              ? 'border-violet-400/70 bg-violet-500/12 shadow-glow'
              : 'border-white/[0.08] bg-charcoal/70 hover:border-white/20'
          )}
        >
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-violet-500/15 text-violet-300">
            <Cloud className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-white">Shared Cloud (B2)</span>
              <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-medium text-zinc-300 shrink-0">
                10 GB Shared
              </span>
            </div>
            <p className="mt-1 text-xs text-zinc-400">
              Fastest streaming &amp; seeking via Backblaze B2.
            </p>
          </div>
        </button>
      </div>

      {/* Optimizer Quality Selector */}
      <div className="rounded-2xl border border-violet-500/20 bg-gradient-to-r from-violet-950/35 via-charcoal/80 to-blue-950/25 p-3.5 sm:p-4">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div className="space-y-0.5">
            <p className="inline-flex items-center gap-2 text-sm font-semibold text-white">
              <Sparkles className="h-4 w-4 text-violet-300" />
              Smart Cloud Storage Optimizer
            </p>
            <p className="text-xs text-zinc-400">
              {OPTIMIZATION_PRESETS.find((p) => p.id === qualityPreset)?.description}
            </p>
          </div>
          <select
            value={qualityPreset}
            onChange={(e) => setQualityPreset(e.target.value as OptimizationPreset)}
            className="input-field w-full md:w-80 py-2 text-xs shrink-0"
            aria-label="Audio optimization preset"
          >
            {OPTIMIZATION_PRESETS.map((p) => (
              <option key={p.id} value={p.id} className="bg-charcoal">
                {p.label} ({p.approxPer4Min})
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Dropzone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        onClick={() => fileInputRef.current?.click()}
        className={cn(
          'cursor-pointer rounded-3xl border-2 border-dashed p-6 sm:p-9 text-center transition-all duration-200',
          dragging
            ? 'border-violet-400 bg-violet-500/10 shadow-glow'
            : 'border-white/15 bg-charcoal/50 hover:border-violet-500/50 hover:bg-charcoal/80'
        )}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".mp3,.wav,.flac,.m4a,.aac,.ogg,.opus,audio/*"
          className="sr-only"
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              void enqueueFiles(e.target.files);
              e.target.value = '';
            }
          }}
        />
        <div className="mx-auto flex h-12 w-12 sm:h-14 sm:w-14 items-center justify-center rounded-2xl bg-brand-soft border border-violet-500/25 text-violet-300">
          {isQueueing ? <Loader2 className="h-6 w-6 animate-spin" /> : <UploadCloud className="h-6 w-6" />}
        </div>
        <h2 className="mt-3.5 font-display text-base sm:text-lg font-semibold text-white">
          {isQueueing ? 'Preparing your songs smoothly...' : 'Drop audio files here, or tap to browse'}
        </h2>
        <p className="mt-1 text-xs text-zinc-400">
          {SUPPORTED_AUDIO_EXTENSIONS.map((e) => e.toUpperCase()).join(', ')} ·{' '}
          {storageTarget === 'gdrive'
            ? 'Unlimited per file (15 GB Google Drive)'
            : overSoftCap
              ? `9 GB+ used — max ${Math.round(AFTER_THRESHOLD_MAX_FILE_SIZE_BYTES / (1024 * 1024))} MB/file`
              : 'Parallel adaptive chunks above 25 MB'}
        </p>
        {!opusSupported && (
          <p className="mt-2 text-[11px] text-amber-300">
            Note: Your current browser reports limited OPUS playback support.
          </p>
        )}
      </div>

      {/* Adaptive Batch Stats Dashboard */}
      {queueStats.total > 0 && (
        <div className="rounded-2xl border border-white/[0.08] bg-charcoal/85 p-3.5 sm:p-4 space-y-3">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-xl bg-obsidian/70 border border-white/[0.05] px-3 py-2">
              <p className="text-[10px] uppercase tracking-wider text-zinc-500">Progress</p>
              <p className="text-sm font-semibold text-white tabular-nums">
                {queueStats.completed} / {queueStats.total} ({overallPercent}%)
              </p>
            </div>
            <div className="rounded-xl bg-obsidian/70 border border-white/[0.05] px-3 py-2">
              <p className="text-[10px] uppercase tracking-wider text-zinc-500">Data</p>
              <p className="text-sm font-semibold text-white tabular-nums truncate">
                {formatBytes(queueStats.uploadedBytes, 1)} / {formatBytes(queueStats.totalBytes, 1)}
              </p>
            </div>
            <div className="rounded-xl bg-obsidian/70 border border-white/[0.05] px-3 py-2">
              <p className="text-[10px] uppercase tracking-wider text-zinc-500">Speed</p>
              <p className="text-sm font-semibold text-violet-300 tabular-nums">
                {queueStats.totalSpeedBps > 0 ? `${formatBytes(queueStats.totalSpeedBps, 1)}/s` : '—'}
              </p>
            </div>
            <div className="rounded-xl bg-obsidian/70 border border-white/[0.05] px-3 py-2">
              <p className="text-[10px] uppercase tracking-wider text-zinc-500">ETA</p>
              <p className="text-sm font-semibold text-emerald-300 tabular-nums truncate">
                {overallEta || (queueStats.completed === queueStats.total ? 'Done' : '—')}
              </p>
            </div>
          </div>

          <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
            <div
              className={cn(
                'gpu-progress-fill h-full w-full rounded-full',
                queueStats.completed === queueStats.total ? 'bg-emerald-400' : 'bg-brand-gradient'
              )}
              style={{ transform: `scaleX(${overallRatio})` }}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
              {(
                [
                  { id: 'all', label: `All (${queueStats.total})` },
                  { id: 'active', label: `Active (${queueStats.active})` },
                  { id: 'queued', label: `Queued (${queueStats.queued})` },
                  { id: 'completed', label: `Done (${queueStats.completed})` },
                  { id: 'failed', label: `Failed (${queueStats.failed + queueStats.canceled})` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={cn(
                    'shrink-0 rounded-full px-3 py-1 text-[11px] font-medium transition',
                    activeTab === tab.id
                      ? 'bg-violet-500/25 text-violet-200 border border-violet-400/40'
                      : 'bg-white/[0.04] text-zinc-400 border border-transparent hover:text-white'
                  )}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            {!isBatchRunning && (
              <button
                type="button"
                onClick={clearAll}
                className="shrink-0 text-[11px] text-zinc-500 hover:text-rose-300 transition"
              >
                Clear All
              </button>
            )}
          </div>
        </div>
      )}

      {/* Windowed Upload Queue (max 40 DOM rows + content-visibility: auto) */}
      {visibleTasks.length > 0 && (
        <div className="space-y-2">
          {visibleTasks.map((task) => (
            <UploadTaskRow
              key={task.id}
              task={task}
              liveProgress={progressMap[task.id]}
              compactMode={compactMode}
              onStart={handleStartRow}
              onCancel={cancelTask}
              onRetry={handleRetryRow}
              onRemove={removeTask}
              onUpdate={updateTask}
            />
          ))}

          {remainingCount > 0 && (
            <button
              type="button"
              onClick={() => setVisibleLimit((prev) => prev + PAGE_SIZE)}
              className="btn-secondary w-full py-2.5 text-xs"
            >
              Show {Math.min(PAGE_SIZE, remainingCount)} More ({remainingCount} hidden for smooth 60fps)
            </button>
          )}
        </div>
      )}
    </div>
  );
}
