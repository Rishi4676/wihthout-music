import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cloud,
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
import { useUploads } from '@/contexts/UploadContext';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/contexts/ToastContext';
import {
  connectGoogleDrive,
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

  const statusLine = (() => {
    if (task.status === 'queued') return 'Ready to upload';
    if (task.status === 'optimizing') {
      return `Optimizing audio · ${task.progress}%`;
    }
    if (task.status === 'authorizing') return 'Authorizing...';
    if (task.status === 'uploading') {
      const speed = task.speedBps && task.speedBps > 0 ? task.speedBps : 0;
      const remaining = Math.max(0, task.totalBytes - task.uploadedBytes);
      const eta = speed > 0 ? formatEta(Math.round(remaining / speed)) : '';
      return `Uploading · ${task.progress}% (${formatBytes(task.uploadedBytes, 1)} / ${formatBytes(task.totalBytes, 1)})${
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

  return (
    <div className="rounded-2xl border border-white/[0.08] bg-charcoal/80 p-3.5 md:p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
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

        <div className="flex items-center gap-1.5 shrink-0">
          {canEdit && compactMode && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="btn-ghost py-1.5 px-2 text-xs text-zinc-400 hover:text-white"
              aria-label="Edit metadata"
            >
              <Pencil className="h-3.5 w-3.5" />
              {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>
          )}
          {task.status === 'queued' && (
            <button
              type="button"
              onClick={() => onStart(task.id)}
              className="btn-primary py-1.5 px-3 text-xs"
            >
              Upload
            </button>
          )}
          {isBusy && (
            <button
              type="button"
              onClick={() => onCancel(task.id)}
              className="btn-secondary py-1.5 px-3 text-xs text-rose-300"
            >
              <X className="h-3.5 w-3.5" />
              Cancel
            </button>
          )}
          {(task.status === 'error' || task.status === 'canceled') && (
            <button
              type="button"
              onClick={() => onRetry(task.id)}
              className="btn-secondary py-1.5 px-3 text-xs"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Retry
            </button>
          )}
          {task.status === 'completed' && <CheckCircle2 className="h-5 w-5 text-emerald-400" />}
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

      {(isBusy || task.status === 'completed') && (
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
          <div
            className={cn(
              'h-full rounded-full transition-all duration-200',
              task.status === 'completed' ? 'bg-emerald-400' : 'bg-brand-gradient'
            )}
            style={{ width: `${task.status === 'completed' ? 100 : task.progress}%` }}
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
    isBatchRunning,
    isQueueing,
    queueStats,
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

  // Reset pagination when switching filter tabs
  useEffect(() => {
    setVisibleLimit(PAGE_SIZE);
  }, [activeTab]);

  const handleConnectDrive = async () => {
    setConnectingDrive(true);
    try {
      const res = await connectGoogleDrive({ forceAccountPicker: false });
      setDriveConnected(true);
      setStorageTarget('gdrive');
      void updatePreferences({ driveConnected: true, driveEmail: res.email }).catch(() => undefined);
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
  const overallPercent =
    queueStats.totalBytes > 0
      ? Math.min(100, Math.round((queueStats.uploadedBytes / queueStats.totalBytes) * 100))
      : 0;
  const overallEta =
    queueStats.totalSpeedBps > 0
      ? formatEta(
          Math.round(
            Math.max(0, queueStats.totalBytes - queueStats.uploadedBytes) / queueStats.totalSpeedBps
          )
        )
      : '';

  // Filter & slice tasks so the DOM stays under 40 rows even with 1,000+ songs queued!
  const filteredTasks = useMemo(() => {
    if (activeTab === 'all') {
      // Pin active uploads at top so users always see live progress immediately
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
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-3xl font-semibold text-white">Upload Music</h1>
          <p className="mt-1 text-sm text-zinc-400">
            Smooth parallel cloud uploads — select 1 song or 1,000+ with zero lag.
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
              <button type="button" onClick={() => void startAllQueued()} className="btn-primary py-2">
                <UploadCloud className="h-4 w-4" />
                Upload All ({queueStats.queued})
              </button>
            )
          )}
        </div>
      </div>

      {/* Storage Destination Picker */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <button
          type="button"
          onClick={() => {
            setStorageTarget('gdrive');
            if (!driveConnected) void handleConnectDrive();
          }}
          className={cn(
            'flex items-start gap-3 rounded-2xl border p-4 text-left transition-all',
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
                  'rounded-full px-2 py-0.5 text-[10px] font-medium',
                  driveConnected ? 'bg-emerald-500/15 text-emerald-300' : 'bg-white/10 text-zinc-300'
                )}
              >
                {driveConnected ? 'Connected' : '15 GB Free Each'}
              </span>
            </div>
            <p className="mt-1 text-xs text-zinc-400">
              Stored privately in your own Google Drive <span className="text-zinc-200">WITHOUT Music</span> folder.
            </p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => setStorageTarget('b2')}
          className={cn(
            'flex items-start gap-3 rounded-2xl border p-4 text-left transition-all',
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
              <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-medium text-zinc-300">
                10 GB Shared
              </span>
            </div>
            <p className="mt-1 text-xs text-zinc-400">
              Ultra-fast streaming &amp; seeking via private Backblaze B2 bucket.
            </p>
          </div>
        </button>
      </div>

      {/* Storage Optimizer Quality Selector */}
      <div className="rounded-2xl border border-violet-500/20 bg-gradient-to-r from-violet-950/35 via-charcoal/80 to-blue-950/25 p-4 md:p-5">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="space-y-1">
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
          'cursor-pointer rounded-3xl border-2 border-dashed p-8 md:p-10 text-center transition-all duration-200',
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
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-brand-soft border border-violet-500/25 text-violet-300">
          {isQueueing ? <Loader2 className="h-7 w-7 animate-spin" /> : <UploadCloud className="h-7 w-7" />}
        </div>
        <h2 className="mt-4 font-display text-lg font-semibold text-white">
          {isQueueing ? 'Preparing your songs smoothly...' : 'Drop your audio files here, or click to browse'}
        </h2>
        <p className="mt-1.5 text-xs text-zinc-400">
          Supported: {SUPPORTED_AUDIO_EXTENSIONS.map((e) => e.toUpperCase()).join(', ')} ·{' '}
          {storageTarget === 'gdrive'
            ? 'No per-file limit (uses your 15 GB Google Drive · batch-ready)'
            : overSoftCap
              ? `9 GB+ used — max ${Math.round(AFTER_THRESHOLD_MAX_FILE_SIZE_BYTES / (1024 * 1024))} MB per file`
              : 'No file size limit under 9 GB (5× parallel chunks above 25 MB)'}
        </p>
        {!opusSupported && (
          <p className="mt-2 text-[11px] text-amber-300">
            Note: Your current browser reports limited OPUS playback support.
          </p>
        )}
      </div>

      {/* Live Batch Summary Bar (ideal for 100–1,000+ song queues) */}
      {queueStats.total > 0 && (
        <div className="rounded-2xl border border-white/[0.08] bg-charcoal/85 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-zinc-300">
              <span className="font-semibold text-white">
                {queueStats.completed} / {queueStats.total} uploaded ({overallPercent}%)
              </span>
              <span className="text-zinc-500">
                {formatBytes(queueStats.uploadedBytes, 1)} / {formatBytes(queueStats.totalBytes, 1)}
              </span>
              {queueStats.totalSpeedBps > 0 && (
                <span className="text-violet-300 font-medium">
                  {formatBytes(queueStats.totalSpeedBps, 1)}/s{overallEta ? ` · ${overallEta}` : ''}
                </span>
              )}
            </div>
            {!isBatchRunning && (
              <button
                type="button"
                onClick={clearAll}
                className="text-[11px] text-zinc-500 hover:text-rose-300 transition"
              >
                Clear All
              </button>
            )}
          </div>

          <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
            <div
              className={cn(
                'h-full rounded-full transition-all duration-300',
                queueStats.completed === queueStats.total ? 'bg-emerald-400' : 'bg-brand-gradient'
              )}
              style={{ width: `${overallPercent}%` }}
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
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
                  'rounded-full px-3 py-1 text-[11px] font-medium transition',
                  activeTab === tab.id
                    ? 'bg-violet-500/25 text-violet-200 border border-violet-400/40'
                    : 'bg-white/[0.04] text-zinc-400 border border-transparent hover:text-white'
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Windowed Upload Queue (max 40 DOM rows per page for smooth 60fps even with 1,000+ songs!) */}
      {visibleTasks.length > 0 && (
        <div className="space-y-2.5">
          {visibleTasks.map((task) => (
            <UploadTaskRow
              key={task.id}
              task={task}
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
              Show {Math.min(PAGE_SIZE, remainingCount)} More ({remainingCount} hidden for smooth performance)
            </button>
          )}
        </div>
      )}
    </div>
  );
}
