import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  HardDrive,
  ImagePlus,
  Loader2,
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

export function UploadPage() {
  const {
    tasks,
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
  } = useUploads();
  const { user, profile, updatePreferences } = useAuth();
  const toast = useToast();
  const overSoftCap = (profile?.storageUsed ?? 0) >= SOFT_STORAGE_THRESHOLD_BYTES;
  const [dragging, setDragging] = useState(false);
  const [connectingDrive, setConnectingDrive] = useState(false);
  const [driveConnected, setDriveConnected] = useState(() => isDriveConnected(user?.uid));
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const opusSupported = canPlayOpus();

  useEffect(() => {
    setDriveConnected(isDriveConnected(user?.uid));
    return onDriveStateChange(() => setDriveConnected(isDriveConnected(user?.uid)));
  }, [user?.uid]);

  const handleConnectDrive = async () => {
    setConnectingDrive(true);
    try {
      const res = await connectGoogleDrive({ forceAccountPicker: false });
      setDriveConnected(true);
      setStorageTarget('gdrive');
      void updatePreferences({ driveConnected: true, driveEmail: res.email }).catch(() => undefined);
      toast.success('Google Drive connected', 'Uploads will save to your own 15 GB Drive folder automatically.');
    } catch (err) {
      toast.error('Google Drive connection failed', err instanceof Error ? err.message : undefined);
    } finally {
      setConnectingDrive(false);
    }
  };

  const queuedCount = tasks.filter((t) => t.status === 'queued').length;
  const completedCount = tasks.filter((t) => t.status === 'completed' || t.status === 'canceled').length;

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      void enqueueFiles(e.dataTransfer.files);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-3xl font-semibold text-white">Upload Music</h1>
          <p className="mt-1 text-sm text-zinc-400">
            Direct encrypted browser-to-cloud uploads. Audio files never pass through the API body.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {completedCount > 0 && (
            <button type="button" onClick={clearCompleted} className="btn-secondary py-2 text-xs">
              Clear Completed
            </button>
          )}
          {queuedCount > 0 && (
            <button type="button" onClick={() => void startAllQueued()} className="btn-primary py-2">
              <UploadCloud className="h-4 w-4" />
              Upload All ({queuedCount})
            </button>
          )}
        </div>
      </div>

      {/* Storage Destination Picker (Hybrid: Personal 15 GB Google Drive + Shared 10 GB B2) */}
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
            {connectingDrive ? <Loader2 className="h-5 w-5 animate-spin" /> : <HardDrive className="h-5 w-5" />}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-white">My Google Drive</span>
              <span className={cn(
                'rounded-full px-2 py-0.5 text-[10px] font-medium',
                driveConnected ? 'bg-emerald-500/15 text-emerald-300' : 'bg-white/10 text-zinc-300'
              )}>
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
              Ultra-fast streaming & seeking via private Backblaze B2 bucket.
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
          'cursor-pointer rounded-3xl border-2 border-dashed p-10 text-center transition-all duration-200',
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
        <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-brand-soft border border-violet-500/25 text-violet-300">
          <UploadCloud className="h-8 w-8" />
        </div>
        <h2 className="mt-5 font-display text-lg font-semibold text-white">
          Drop your audio files here, or click to browse
        </h2>
        <p className="mt-2 text-xs text-zinc-400">
          Supported: {SUPPORTED_AUDIO_EXTENSIONS.map((e) => e.toUpperCase()).join(', ')} ·{' '}
          {storageTarget === 'gdrive'
            ? 'No per-file limit (uses your 15 GB Google Drive · resumable upload)'
            : overSoftCap
              ? `9 GB+ used — max ${Math.round(AFTER_THRESHOLD_MAX_FILE_SIZE_BYTES / (1024 * 1024))} MB per file`
              : 'No file size limit under 9 GB (max 10 MB/file after 9 GB · multipart above 50 MB)'}
        </p>
        {!opusSupported && (
          <p className="mt-2 text-[11px] text-amber-300">
            Note: Your current browser reports limited OPUS playback support.
          </p>
        )}
      </div>

      {/* Upload Queue */}
      {tasks.length > 0 && (
        <div className="space-y-3">
          {tasks.map((task) => {
            const isBusy =
              task.status === 'optimizing' ||
              task.status === 'authorizing' ||
              task.status === 'uploading' ||
              task.status === 'verifying';
            const canEdit = task.status === 'queued' || task.status === 'error' || task.status === 'canceled';

            return (
              <div
                key={task.id}
                className="rounded-2xl border border-white/[0.08] bg-charcoal/80 p-4 md:p-5 space-y-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <p className="truncate text-sm font-medium text-white">{task.file.name}</p>
                      <span className="shrink-0 rounded-full bg-white/5 px-2 py-0.5 text-[10px] font-medium text-zinc-400">
                        {formatBytes(task.file.size, 1)}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-zinc-500">
                      {task.status === 'queued' && 'Ready to upload'}
                      {task.status === 'optimizing' &&
                        `Optimizing audio quality & shrinking size in browser · ${task.progress}% (first run downloads encoder once)`}
                      {task.status === 'authorizing' && 'Requesting signed upload authorization...'}
                      {task.status === 'uploading' && (() => {
                        const speed = task.speedBps && task.speedBps > 0 ? task.speedBps : 0;
                        const remainingBytes = Math.max(0, task.totalBytes - task.uploadedBytes);
                        const etaSec = speed > 0 ? Math.round(remainingBytes / speed) : 0;
                        const etaText =
                          etaSec >= 60
                            ? ` · ~${Math.floor(etaSec / 60)}m ${etaSec % 60}s left`
                            : etaSec > 0
                              ? ` · ~${etaSec}s left`
                              : '';
                        return `Uploading · ${task.progress}% (${formatBytes(task.uploadedBytes, 1)} / ${formatBytes(task.totalBytes, 1)})${
                          speed > 0 ? ` · ${formatBytes(speed, 1)}/s` : ''
                        }${etaText}`;
                      })()}
                      {task.status === 'verifying' && 'Verifying cloud object & saving metadata...'}
                      {task.status === 'completed' &&
                        (task.optimizationNote
                          ? `Uploaded · ${task.optimizationNote}`
                          : 'Uploaded and ready to stream')}
                      {task.status === 'canceled' && 'Canceled'}
                      {task.status === 'error' && (task.error || 'Upload failed')}
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5">
                    {task.status === 'queued' && (
                      <button
                        type="button"
                        onClick={() => void startUpload(task.id)}
                        className="btn-primary py-1.5 px-3 text-xs"
                      >
                        Upload
                      </button>
                    )}
                    {isBusy && (
                      <button
                        type="button"
                        onClick={() => cancelTask(task.id)}
                        className="btn-secondary py-1.5 px-3 text-xs text-rose-300"
                      >
                        <X className="h-3.5 w-3.5" />
                        Cancel
                      </button>
                    )}
                    {(task.status === 'error' || task.status === 'canceled') && (
                      <button
                        type="button"
                        onClick={() => void retryTask(task.id)}
                        className="btn-secondary py-1.5 px-3 text-xs"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        Retry
                      </button>
                    )}
                    {task.status === 'completed' && (
                      <CheckCircle2 className="h-5 w-5 text-emerald-400" />
                    )}
                    {isBusy && <Loader2 className="h-4 w-4 animate-spin text-violet-400" />}
                    <button
                      type="button"
                      onClick={() => removeTask(task.id)}
                      className="rounded-lg p-1.5 text-zinc-500 hover:bg-white/5 hover:text-zinc-200"
                      aria-label="Remove from list"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {/* Progress bar */}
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
                  <div className="flex items-center gap-2 rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    {task.duplicateWarning}
                  </div>
                )}

                {/* Editable metadata fields before upload */}
                {canEdit && (
                  <div className="grid grid-cols-1 gap-3 pt-1 sm:grid-cols-2 lg:grid-cols-5">
                    <input
                      value={task.title}
                      onChange={(e) => updateTask(task.id, { title: e.target.value })}
                      placeholder="Track title"
                      className="input-field py-2 text-xs"
                    />
                    <input
                      value={task.artist}
                      onChange={(e) => updateTask(task.id, { artist: e.target.value })}
                      placeholder="Artist"
                      className="input-field py-2 text-xs"
                    />
                    <input
                      value={task.album}
                      onChange={(e) => updateTask(task.id, { album: e.target.value })}
                      placeholder="Album"
                      className="input-field py-2 text-xs"
                    />
                    <select
                      value={task.genre}
                      onChange={(e) => updateTask(task.id, { genre: e.target.value })}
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
                      <span className="truncate">
                        {task.artworkFile ? 'Cover Ready ✓' : 'Cover Art'}
                      </span>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        className="sr-only"
                        onChange={(e) =>
                          updateTask(task.id, { artworkFile: e.target.files?.[0] || null })
                        }
                      />
                    </label>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
