import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  HardDrive,
  Info,
  Loader2,
  RefreshCw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useLibrary } from '@/contexts/LibraryContext';
import { useUploads } from '@/contexts/UploadContext';
import { usePlayer } from '@/contexts/PlayerContext';
import { useToast } from '@/contexts/ToastContext';
import { cleanupOrphanFiles, deleteSongRemote, fetchStorageSummary } from '@/services/storage/apiClient';
import {
  clearDriveSession,
  connectGoogleDrive,
  deleteFileFromGoogleDrive,
  fetchDriveStorageQuota,
  getConnectedDriveEmail,
  getStoredDriveFolderId,
  isDriveConnected,
  isGdriveKey,
  onDriveStateChange,
  tryGetDriveTokenSilently,
  type DriveQuotaInfo,
} from '@/services/storage/googleDriveService';
import { syncDriveSongsToLibrary } from '@/services/storage/driveSync';
import {
  analyzeAndFixDriveMetadata,
  type MetadataFixProgress,
} from '@/services/storage/driveMetadataSync';
import { deleteGdriveSongDoc } from '@/services/firestore/db';
import { invalidateStreamUrl } from '@/services/music/streamUrlCache';
import { ConfirmModal } from '@/components/common/ConfirmModal';
import { useDeleteSong } from '@/hooks/useDeleteSong';
import {
  FREE_TIER_DOCS,
  R2_FREE_TIER_TARGET_BYTES,
  STORAGE_WARNING_THRESHOLDS,
} from '@/utils/constants';
import { formatBytes, formatRelativeDate } from '@/utils/format';
import type { StorageSummary } from '@/types';

export function StoragePage() {
  const { user, getIdToken, updatePreferences } = useAuth();
  const { songs, removeSongOptimistically, restoreSong } = useLibrary();
  const { failedTasks, retryTask, removeTask } = useUploads();
  const { currentSong, stopPlayback } = usePlayer();
  const toast = useToast();

  const [summary, setSummary] = useState<StorageSummary | null>(null);
  const [driveConnected, setDriveConnected] = useState(() => isDriveConnected(user?.uid));
  const [driveEmail, setDriveEmail] = useState<string | null>(() => getConnectedDriveEmail(user?.uid));
  const [driveQuota, setDriveQuota] = useState<DriveQuotaInfo | null>(null);
  const [driveBusy, setDriveBusy] = useState(false);
  const [driveSyncing, setDriveSyncing] = useState(false);
  const [fixingMeta, setFixingMeta] = useState(false);
  const [metaProgress, setMetaProgress] = useState<MetadataFixProgress | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(60);

  const loadSummary = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchStorageSummary(getIdToken);
      setSummary(data);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Could not reach the Cloudflare Worker to verify live cloud storage usage.'
      );
    } finally {
      setLoading(false);
    }
  }, [getIdToken]);

  const loadDriveQuota = useCallback(async (allowInteractive = false) => {
    const connected = isDriveConnected(user?.uid);
    setDriveConnected(connected);
    setDriveEmail(getConnectedDriveEmail(user?.uid));
    if (!connected) {
      setDriveQuota(null);
      return;
    }
    setDriveBusy(true);
    try {
      let token = await tryGetDriveTokenSilently(false);
      if (!token && allowInteractive) {
        const res = await connectGoogleDrive({ forceAccountPicker: false });
        token = res.accessToken;
        setDriveEmail(res.email);
      }
      if (!token) {
        // Keep showing as connected (persisted!) — never pop up login automatically on page load.
        setDriveQuota(null);
        return;
      }
      const q = await fetchDriveStorageQuota();
      setDriveQuota(q);
    } catch {
      // Never wipe persisted connection state just because of a temporary network/token hiccup
      setDriveQuota(null);
    } finally {
      setDriveBusy(false);
    }
  }, [user?.uid]);

  useEffect(() => {
    void loadSummary();
    void loadDriveQuota();
    return onDriveStateChange(() => {
      setDriveConnected(isDriveConnected(user?.uid));
      setDriveEmail(getConnectedDriveEmail(user?.uid));
    });
  }, [loadSummary, loadDriveQuota, user?.uid]);

  const handleConnectDrive = async (forceAccountPicker = false) => {
    setDriveBusy(true);
    try {
      const res = await connectGoogleDrive({ forceAccountPicker });
      setDriveConnected(true);
      setDriveEmail(res.email);
      // Persist permanently to Firestore user preferences so it's remembered on every device
      void updatePreferences({
        driveConnected: true,
        driveEmail: res.email,
        driveFolderId: getStoredDriveFolderId(user?.uid),
      }).catch(() => undefined);
      const q = await fetchDriveStorageQuota().catch(() => null);
      if (q) setDriveQuota(q);
      toast.success('Google Drive connected', 'Your personal 15 GB Drive stays linked automatically.');
    } catch (err) {
      toast.error('Google Drive failed', err instanceof Error ? err.message : undefined);
    } finally {
      setDriveBusy(false);
    }
  };

  const handleSyncDriveSongs = async () => {
    if (!user) return;
    setDriveSyncing(true);
    try {
      const result = await syncDriveSongsToLibrary({
        uid: user.uid,
        existingSongs: songs,
        allowInteractive: true,
      });
      void updatePreferences({
        driveConnected: true,
        driveEmail: getConnectedDriveEmail(user.uid),
        driveFolderId: result.folderId,
      }).catch(() => undefined);
      if (result.imported > 0) {
        toast.success(
          `Synced ${result.imported} missing song${result.imported === 1 ? '' : 's'}!`,
          `Scanned ${result.scanned} Drive audio files (${result.alreadySynced} already in library).`
        );
      } else if (result.scanned > 0) {
        toast.info(
          'Library already up to date',
          `All ${result.scanned} songs in your WITHOUT Music Drive folder are synced.`
        );
      } else {
        toast.info(
          'No app-uploaded files found',
          'Google Drive only exposes files uploaded through WITHOUT. Re-upload any missing tracks via Upload.'
        );
      }
    } catch (err) {
      toast.error('Drive sync failed', err instanceof Error ? err.message : undefined);
    } finally {
      setDriveSyncing(false);
    }
  };

  const handleFixMovieArtistTags = async () => {
    if (!user) return;
    setFixingMeta(true);
    setMetaProgress({ scanned: 0, total: songs.length, updated: 0 });
    try {
      const result = await analyzeAndFixDriveMetadata({
        uid: user.uid,
        songs,
        onProgress: (p) => setMetaProgress(p),
      });
      if (result.updated > 0) {
        toast.success(
          `Updated ${result.updated} songs!`,
          'Real movie/album names and music artists are now organized in Albums & Artists.'
        );
      } else {
        toast.info('Tags already clean', `Checked ${result.scanned} tracks — no missing movie/artist tags found.`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (/quota|resource-exhausted|429/i.test(msg)) {
        toast.warning(
          'Daily Firestore limit reached',
          'Free 50,000 reads/day resets at ~1:30 PM IST. Tap Fix Movie & Artist Tags again after reset.'
        );
      } else {
        toast.error('Tag scan failed', msg || undefined);
      }
    } finally {
      setFixingMeta(false);
      setMetaProgress(null);
    }
  };

  const handleDisconnectDrive = () => {
    clearDriveSession();
    setDriveConnected(false);
    setDriveEmail(null);
    setDriveQuota(null);
    void updatePreferences({ driveConnected: false, driveEmail: null }).catch(() => undefined);
    toast.info('Google Drive disconnected', 'Your uploaded files remain safely in your Drive.');
  };

  const { requestDelete, deleteModal } = useDeleteSong(() => void loadSummary());

  const usagePercent = summary?.usagePercent ?? 0;
  const warningLevel =
    usagePercent >= STORAGE_WARNING_THRESHOLDS.critical
      ? 'critical'
      : usagePercent >= STORAGE_WARNING_THRESHOLDS.warning
        ? 'warning'
        : usagePercent >= STORAGE_WARNING_THRESHOLDS.caution
          ? 'caution'
          : 'ok';

  const toggleSelect = (songId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(songId)) next.delete(songId);
      else next.add(songId);
      return next;
    });
  };

  const handleBulkDelete = async () => {
    setDeleting(true);
    const targets = Array.from(selectedIds)
      .map((id) => songs.find((s) => s.songId === id))
      .filter((s): s is typeof songs[number] => Boolean(s));

    for (const song of targets) {
      invalidateStreamUrl(song.songId);
      if (currentSong?.songId === song.songId) stopPlayback();
      removeSongOptimistically(song.songId);
    }

    setDeleting(false);
    setConfirmOpen(false);
    setSelectedIds(new Set());

    const results = await Promise.allSettled(
      targets.map(async (song) => {
        const isDrive = song.storageProvider === 'gdrive' || isGdriveKey(song.r2ObjectKey);
        if (isDrive) {
          const ops: Array<Promise<unknown>> = [
            deleteFileFromGoogleDrive(song.r2ObjectKey, user?.uid),
          ];
          if (song.artworkObjectKey && isGdriveKey(song.artworkObjectKey)) {
            ops.push(
              deleteFileFromGoogleDrive(song.artworkObjectKey, user?.uid).catch(() => undefined)
            );
          }
          if (user) await deleteGdriveSongDoc(user.uid, song.songId);
          await Promise.allSettled(ops);
        } else {
          await deleteSongRemote(getIdToken, song.songId);
        }
      })
    );

    let ok = 0;
    let fail = 0;
    results.forEach((res, idx) => {
      if (res.status === 'fulfilled') ok += 1;
      else {
        fail += 1;
        restoreSong(targets[idx]);
      }
    });

    if (fail === 0) toast.success(`Deleted ${ok} file${ok === 1 ? '' : 's'} from cloud storage`);
    else toast.warning(`Deleted ${ok}, restored ${fail} failed`);
    void loadSummary();
  };

  const handleCleanupOrphans = async () => {
    setCleaning(true);
    try {
      const res = await cleanupOrphanFiles(getIdToken);
      setCleanupOpen(false);
      if (res.deletedCount === 0) {
        toast.info('Storage is already clean', 'No unused or duplicate leftover files were found.');
      } else {
        toast.success(
          `Reclaimed ${formatBytes(res.reclaimedBytes, 1)}`,
          `Removed ${res.deletedCount} unused leftover file${res.deletedCount === 1 ? '' : 's'} from your cloud bucket.`
        );
      }
      void loadSummary();
    } catch (err) {
      toast.error('Cleanup failed', err instanceof Error ? err.message : undefined);
    } finally {
      setCleaning(false);
    }
  };

  const sortedBySize = useMemo(() => [...songs].sort((a, b) => b.fileSize - a.fileSize), [songs]);
  const visibleBySize = useMemo(() => sortedBySize.slice(0, visibleLimit), [sortedBySize, visibleLimit]);
  const remainingStorageCount = Math.max(0, sortedBySize.length - visibleBySize.length);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-3xl font-semibold text-white">Cloud Storage</h1>
          <p className="mt-1 text-sm text-zinc-400">
            Live server-reconciled storage metrics from your private cloud bucket.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => setCleanupOpen(true)}
            disabled={loading || cleaning}
            className="btn-secondary py-2"
          >
            {cleaning ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4 text-violet-300" />}
            Clean Up Unused Files
          </button>
          <button
            type="button"
            onClick={() => void loadSummary()}
            disabled={loading}
            className="btn-secondary py-2"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            Reconcile Storage
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-200 leading-relaxed">
          <AlertTriangle className="h-5 w-5 shrink-0 mt-0.5" />
          <div>
            {/quota|resource-exhausted|429/i.test(error) ? (
              <>
                <p className="font-semibold">Daily Free Firestore Limit Reached</p>
                <p className="mt-1 text-amber-200/80">{error}</p>
                <p className="mt-1 text-amber-200/70">
                  Your Cloudflare Worker and Google Drive are working normally. Limits reset automatically at midnight PT (~1:30 PM IST).
                </p>
              </>
            ) : (
              <>
                <p className="font-semibold">Live Storage Reconciliation Unavailable</p>
                <p className="mt-1 text-amber-200/80">{error}</p>
                <p className="mt-1 text-amber-200/70">
                  No fake or hardcoded storage values are shown. Retry in a moment.
                </p>
              </>
            )}
          </div>
        </div>
      )}

      {!error && summary?.quotaLimited && (
        <div className="flex items-start gap-3 rounded-2xl border border-blue-500/25 bg-blue-500/10 p-3.5 text-xs text-blue-200 leading-relaxed">
          <Info className="h-4 w-4 shrink-0 mt-0.5" />
          <p>{summary.bucketNote}</p>
        </div>
      )}

      {/* Personal Google Drive Storage Card (15 GB Free Per Person) */}
      <div className="rounded-3xl border border-blue-500/20 bg-gradient-to-br from-blue-950/30 via-charcoal/80 to-charcoal/80 p-6 md:p-7">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-blue-300">
              My Google Drive (15 GB Free Per Person)
            </p>
            <p className="mt-2 font-display text-3xl font-semibold text-white">
              {driveQuota ? formatBytes(driveQuota.usageBytes) : driveConnected ? 'Connected' : 'Not Connected'}
            </p>
            <p className="mt-1 text-xs text-zinc-400">
              {driveQuota
                ? `of ${formatBytes(driveQuota.limitBytes)} total Google Drive storage (${formatBytes(driveQuota.remainingBytes, 1)} free)${driveEmail ? ` · ${driveEmail}` : ''}`
                : driveConnected
                  ? `Linked${driveEmail ? ` to ${driveEmail}` : ''} — stays connected automatically with silent sync.`
                  : 'Connect your own Google Drive once so your songs never use the shared 10 GB B2 bucket.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {driveConnected ? (
              <>
                <button
                  type="button"
                  onClick={() => void handleFixMovieArtistTags()}
                  disabled={fixingMeta || driveSyncing || driveBusy}
                  className="btn-secondary py-2 text-xs"
                >
                  {fixingMeta ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5 text-violet-300" />
                  )}
                  {metaProgress
                    ? `Analyzing ${metaProgress.scanned}/${metaProgress.total}...`
                    : 'Fix Movie & Artist Tags'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleSyncDriveSongs()}
                  disabled={driveSyncing || driveBusy}
                  className="btn-primary py-2 text-xs"
                >
                  {driveSyncing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  Sync Songs
                </button>
                <button
                  type="button"
                  onClick={() => void loadDriveQuota(true)}
                  disabled={driveBusy}
                  className="btn-secondary py-2 text-xs"
                >
                  {driveBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                  {driveQuota ? 'Refresh' : 'Sync Quota'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleConnectDrive(true)}
                  disabled={driveBusy}
                  className="btn-secondary py-2 text-xs"
                >
                  Switch
                </button>
                <button
                  type="button"
                  onClick={handleDisconnectDrive}
                  className="btn-ghost py-2 text-xs text-zinc-400 hover:text-white"
                >
                  Disconnect
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => void handleConnectDrive(false)}
                disabled={driveBusy}
                className="btn-primary py-2 text-xs"
              >
                {driveBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <HardDrive className="h-3.5 w-3.5" />}
                Connect Google Drive
              </button>
            )}
          </div>
        </div>
        {driveQuota && (
          <div className="mt-4 h-2.5 w-full overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full rounded-full bg-gradient-to-r from-blue-500 to-cyan-400 transition-all duration-500"
              style={{ width: `${Math.max(driveQuota.usagePercent > 0 ? 1.5 : 0, driveQuota.usagePercent)}%` }}
            />
          </div>
        )}
      </div>

      {/* Storage Overview Card */}
      <div className="rounded-3xl border border-white/[0.08] bg-charcoal/80 p-6 md:p-8">
        <div className="flex flex-col gap-6 md:flex-row md:items-center md:justify-between">
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-violet-300">Cloud Usage</p>
            <p className="mt-2 font-display text-4xl font-semibold text-white">
              {summary ? formatBytes(summary.storageUsed) : '—'}
            </p>
            <p className="mt-1 text-sm text-zinc-400">
              of {summary ? formatBytes(summary.storageQuota) : formatBytes(R2_FREE_TIER_TARGET_BYTES)} configured allowance
            </p>
          </div>

          <div className="grid grid-cols-3 gap-4 text-center sm:gap-6">
            <div className="rounded-2xl border border-white/[0.06] bg-obsidian px-4 py-3">
              <p className="text-[11px] text-zinc-500">Songs</p>
              <p className="mt-1 font-display text-xl font-semibold text-white">
                {summary ? summary.totalSongs : songs.length}
              </p>
            </div>
            <div className="rounded-2xl border border-white/[0.06] bg-obsidian px-4 py-3">
              <p className="text-[11px] text-zinc-500">Audio Files</p>
              <p className="mt-1 font-display text-xl font-semibold text-white">
                {summary ? summary.totalAudioFiles : '—'}
              </p>
            </div>
            <div className="rounded-2xl border border-white/[0.06] bg-obsidian px-4 py-3">
              <p className="text-[11px] text-zinc-500">Remaining</p>
              <p className="mt-1 font-display text-base font-semibold text-emerald-400 whitespace-nowrap">
                {summary ? formatBytes(summary.remainingBytes, 1) : '—'}
              </p>
            </div>
          </div>
        </div>

        <div className="mt-6">
          <div className="mb-2 flex items-center justify-between text-xs text-zinc-400">
            <span>{summary ? `${usagePercent.toFixed(2)}% used` : 'Awaiting Worker response'}</span>
            {summary && (
              <span>Last reconciled {formatRelativeDate(summary.reconciledAt)}</span>
            )}
          </div>
          <div className="h-3 w-full overflow-hidden rounded-full bg-white/10">
            <div
              className={`h-full rounded-full transition-all duration-500 ${
                warningLevel === 'critical'
                  ? 'bg-rose-500'
                  : warningLevel === 'warning'
                    ? 'bg-amber-400'
                    : 'bg-brand-gradient'
              }`}
              style={{ width: `${summary ? Math.max(usagePercent > 0 ? 1.5 : 0, usagePercent) : 0}%` }}
            />
          </div>
        </div>

        {warningLevel !== 'ok' && summary && (
          <div className="mt-4 flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            You have used {usagePercent.toFixed(1)}% of your configured storage target. Exceeding your provider&apos;s free tier may incur pay-as-you-go charges.
          </div>
        )}
      </div>

      {/* Failed Uploads (Session) */}
      {failedTasks.length > 0 && (
        <section className="space-y-3">
          <h2 className="font-display text-lg font-semibold text-rose-300">
            Failed Uploads ({failedTasks.length})
          </h2>
          <div className="space-y-2 rounded-2xl border border-rose-500/25 bg-rose-500/5 p-3">
            {failedTasks.map((task) => (
              <div key={task.id} className="flex items-center justify-between gap-3 rounded-xl bg-obsidian/70 px-3.5 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-white">{task.title}</p>
                  <p className="truncate text-xs text-rose-300">{task.error}</p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button type="button" onClick={() => void retryTask(task.id)} className="btn-secondary py-1.5 px-3 text-xs">
                    Retry
                  </button>
                  <button type="button" onClick={() => removeTask(task.id)} className="btn-ghost p-1.5">
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Individual File Sizes + Multi-delete */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 font-display text-lg font-semibold text-white">
            <HardDrive className="h-5 w-5 text-violet-400" />
            Stored Audio Files
          </h2>
          {selectedIds.size > 0 && (
            <button
              type="button"
              onClick={() => setConfirmOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-rose-500"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Delete Selected ({selectedIds.size})
            </button>
          )}
        </div>

        <div className="overflow-hidden rounded-2xl border border-white/[0.06] bg-charcoal/60">
          {sortedBySize.length === 0 ? (
            <p className="p-8 text-center text-sm text-zinc-500">No files stored in the cloud yet.</p>
          ) : (
            <>
              <div className="divide-y divide-white/[0.05]">
                {visibleBySize.map((song) => (
                  <div key={song.songId} className="cv-row flex items-center gap-3 px-4 py-3 hover:bg-white/[0.02]">
                    <input
                      type="checkbox"
                      checked={selectedIds.has(song.songId)}
                      onChange={() => toggleSelect(song.songId)}
                      className="h-4 w-4 rounded border-white/20 bg-obsidian accent-violet-500"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <p className="truncate text-sm font-medium text-white">{song.title}</p>
                        <span className="shrink-0 rounded-full bg-white/[0.06] px-2 py-0.5 text-[10px] font-medium text-zinc-300">
                          {song.storageProvider === 'gdrive' || isGdriveKey(song.r2ObjectKey) ? 'Drive' : 'B2'}
                        </span>
                      </div>
                      <p className="truncate text-xs text-zinc-500">
                        {song.artist} · {song.mimeType} · Uploaded {formatRelativeDate(song.uploadedAt)}
                      </p>
                    </div>
                    <span className="shrink-0 text-xs font-medium tabular-nums text-zinc-300">
                      {formatBytes(song.fileSize, 2)}
                    </span>
                    <button
                      type="button"
                      onClick={() => requestDelete(song)}
                      className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-rose-500/10 hover:text-rose-400"
                      aria-label={`Delete ${song.title}`}
                      title="Delete from cloud storage"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>
              {remainingStorageCount > 0 && (
                <div className="border-t border-white/[0.06] p-3">
                  <button
                    type="button"
                    onClick={() => setVisibleLimit((prev) => prev + 60)}
                    className="btn-secondary w-full py-2 text-xs"
                  >
                    Show {Math.min(60, remainingStorageCount)} More ({remainingStorageCount} remaining)
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </section>

      {/* Free-Tier Transparency Panel */}
      <section className="rounded-2xl border border-white/[0.07] bg-obsidian/80 p-5 space-y-4">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <Cloud className="h-4 w-4 text-blue-400" />
          Free-Tier Quota Reference (Verified Guidance)
        </div>
        <div className="grid grid-cols-1 gap-4 text-xs text-zinc-400 md:grid-cols-3">
          <div className="space-y-1.5 rounded-xl border border-white/[0.05] bg-charcoal/50 p-3.5">
            <p className="font-semibold text-zinc-200">Private Object Storage (B2 / R2)</p>
            <p>• 10 GB free storage (no card on Backblaze B2)</p>
            <p>• B2: Free egress up to 3× avg storage / month</p>
            <p>• R2: 1M Class A, 10M Class B, zero egress</p>
            <p className="flex items-center gap-1 text-emerald-400">
              <CheckCircle2 className="h-3.5 w-3.5" /> Private signed URLs only
            </p>
          </div>
          <div className="space-y-1.5 rounded-xl border border-white/[0.05] bg-charcoal/50 p-3.5">
            <p className="font-semibold text-zinc-200">Cloudflare Workers</p>
            <p>• {FREE_TIER_DOCS.workers.requests}</p>
            <p>• {FREE_TIER_DOCS.workers.cpuTime}</p>
            <p>• {FREE_TIER_DOCS.workers.memory}</p>
          </div>
          <div className="space-y-1.5 rounded-xl border border-white/[0.05] bg-charcoal/50 p-3.5">
            <p className="font-semibold text-zinc-200">Firebase Spark (Free)</p>
            <p>• {FREE_TIER_DOCS.firebaseSpark.authMau}</p>
            <p>• {FREE_TIER_DOCS.firebaseSpark.firestoreStorage}</p>
            <p>• {FREE_TIER_DOCS.firebaseSpark.firestoreReads}</p>
            <p>• {FREE_TIER_DOCS.firebaseSpark.firestoreWrites}</p>
          </div>
        </div>
        <p className="flex items-start gap-2 text-[11px] text-zinc-500 leading-relaxed">
          <Info className="h-3.5 w-3.5 shrink-0 mt-0.5" />
          This app never promises unlimited free storage. {FREE_TIER_DOCS.r2.overageNote} Small temporary audio buffers remain in browser/native RAM during streaming, and permanent offline downloads are disabled.
        </p>
      </section>

      <ConfirmModal
        open={cleanupOpen}
        title="Clean up unused leftover files?"
        description="This scans your private cloud folder and deletes only unreferenced files (such as failed or interrupted upload copies) that are not linked to any song, album, or playlist in your library."
        confirmLabel="Scan & Clean Up"
        busy={cleaning}
        onConfirm={() => void handleCleanupOrphans()}
        onCancel={() => setCleanupOpen(false)}
      />

      <ConfirmModal
        open={confirmOpen}
        title={`Delete ${selectedIds.size} file${selectedIds.size === 1 ? '' : 's'} from cloud?`}
        description="Selected audio files and artwork will be permanently removed from your private cloud bucket and Firestore library."
        confirmLabel="Delete Permanently"
        destructive
        busy={deleting}
        onConfirm={() => void handleBulkDelete()}
        onCancel={() => setConfirmOpen(false)}
      />
      {deleteModal}
    </div>
  );
}
