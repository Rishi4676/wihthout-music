import { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { CheckCircle2, HardDrive, Loader2, ShieldCheck } from 'lucide-react';
import { WithoutLogo } from './WithoutLogo';
import { useAuth } from '@/contexts/AuthContext';
import { useLibrary } from '@/contexts/LibraryContext';
import { useToast } from '@/contexts/ToastContext';
import {
  DRIVE_SCOPE_VERSION,
  connectGoogleDrive,
  getDriveAccessToken,
  getStoredDriveFolderId,
  getStoredDriveProfile,
  isGdriveKey,
  onDriveStateChange,
  tryGetDriveTokenSilently,
} from '@/services/storage/googleDriveService';

const DISMISS_SESSION_PREFIX = 'without_drive_prompt_dismissed_v1:';

function isDismissedThisSession(uid: string): boolean {
  try {
    return sessionStorage.getItem(`${DISMISS_SESSION_PREFIX}${uid}`) === '1';
  } catch {
    return false;
  }
}

function markDismissedThisSession(uid: string): void {
  try {
    sessionStorage.setItem(`${DISMISS_SESSION_PREFIX}${uid}`, '1');
  } catch {
    // Ignore storage errors
  }
}

/**
 * Prompts signed-in users on first open (both Website and Android App) to connect
 * their own Google Drive once — or re-approve when Drive scope upgrades to drive.readonly.
 * Never blocks users who prefer Backblaze B2 (they can tap "Skip for now").
 */
export function DriveConnectPrompt() {
  const { user, profile, updatePreferences } = useAuth();
  const { songs, loading: libraryLoading } = useLibrary();
  const toast = useToast();

  const [open, setOpen] = useState(false);
  const [needsUpgrade, setNeedsUpgrade] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [driveTick, setDriveTick] = useState(0);

  useEffect(() => onDriveStateChange(() => setDriveTick((t) => t + 1)), []);

  useEffect(() => {
    if (!user || libraryLoading) {
      setOpen(false);
      return;
    }
    if (isDismissedThisSession(user.uid)) {
      setOpen(false);
      return;
    }

    let active = true;
    const evaluate = async () => {
      const stored = getStoredDriveProfile(user.uid);
      const hasDriveSongs = songs.some(
        (s) => s.storageProvider === 'gdrive' || isGdriveKey(s.r2ObjectKey)
      );
      const connected = Boolean(stored?.connected || profile?.preferences?.driveConnected);
      const outdatedScope = connected && stored?.scopeVersion !== DRIVE_SCOPE_VERSION;

      // Active valid token with current scope — nothing to ask!
      if (getDriveAccessToken() && !outdatedScope) {
        if (active) setOpen(false);
        return;
      }

      // Already connected on Android with current scope? Try silent refresh first (zero popup!)
      if (Capacitor.isNativePlatform() && connected && !outdatedScope) {
        const silent = await tryGetDriveTokenSilently(false);
        if (silent) {
          if (active) setOpen(false);
          return;
        }
      }

      // Show prompt when:
      // 1. User has never connected Google Drive, OR
      // 2. User connected before drive.readonly was added (scope upgrade), OR
      // 3. On Web, user has Drive songs and needs a quick 1-tap session reconnect
      const shouldShow =
        !connected ||
        outdatedScope ||
        (!Capacitor.isNativePlatform() && hasDriveSongs && !getDriveAccessToken());

      if (active) {
        setNeedsUpgrade(outdatedScope);
        setOpen(shouldShow);
      }
    };

    void evaluate();
    return () => {
      active = false;
    };
  }, [user, profile?.preferences?.driveConnected, songs, libraryLoading, driveTick]);

  const handleConnect = async () => {
    if (!user) return;
    setBusy(true);
    setError(null);
    try {
      const res = await connectGoogleDrive({ forceAccountPicker: false });
      void updatePreferences({
        driveConnected: true,
        driveEmail: res.email,
        driveFolderId: getStoredDriveFolderId(user.uid),
      }).catch(() => undefined);
      setOpen(false);
      toast.success(
        'Google Drive connected',
        res.email ? `Linked to ${res.email} — ready to stream!` : 'Ready to stream your music!'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google Drive connection failed.';
      setError(msg);
      toast.error('Drive connection failed', msg);
    } finally {
      setBusy(false);
    }
  };

  const handleSkip = () => {
    if (user) markDismissedThisSession(user.uid);
    setOpen(false);
  };

  if (!open || !user) return null;

  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center overflow-y-auto bg-void/90 px-5 py-8 backdrop-blur-xl ambient-mesh">
      <div className="w-full max-w-md rounded-3xl border border-violet-500/30 bg-charcoal/95 p-6 shadow-glow sm:p-8">
        <div className="flex flex-col items-center text-center">
          <WithoutLogo size="md" />

          <div className="mt-5 flex h-14 w-14 items-center justify-center rounded-2xl border border-blue-500/30 bg-blue-500/15 text-blue-300">
            <HardDrive className="h-7 w-7" />
          </div>

          <h1 className="mt-4 font-display text-2xl font-semibold text-white">
            {needsUpgrade ? 'Update Google Drive Access' : 'Connect Your Google Drive'}
          </h1>
          <p className="mt-2 text-xs leading-relaxed text-zinc-400">
            {needsUpgrade
              ? 'Approve Google Drive read access once so WITHOUT can stream all of your Drive songs smoothly with zero Source errors.'
              : 'Connect your own Google Drive to store, sync, and stream all your personal music directly in WITHOUT.'}
          </p>
        </div>

        <div className="mt-5 space-y-2.5 rounded-2xl border border-white/[0.07] bg-obsidian/80 p-4 text-xs text-zinc-300">
          <div className="flex items-start gap-2.5">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
            <span>
              Your Drive stays <strong>100% private to your account</strong> ({user.email}).
            </span>
          </div>
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-violet-400" />
            <span>
              On Google&apos;s screen, tick <strong>&ldquo;See and download all your Google Drive files&rdquo;</strong> and tap <strong>Continue</strong>.
            </span>
          </div>
        </div>

        {error && (
          <p className="mt-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-center text-[11px] leading-relaxed text-rose-200">
            {error}
          </p>
        )}

        <div className="mt-6 space-y-2.5">
          <button
            type="button"
            onClick={() => void handleConnect()}
            disabled={busy}
            className="btn-primary w-full py-3 text-sm"
          >
            {busy ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Connecting Google Drive...
              </>
            ) : (
              <>
                <HardDrive className="h-4 w-4" />
                {needsUpgrade ? 'Reconnect Google Drive' : 'Connect Google Drive'}
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleSkip}
            disabled={busy}
            className="btn-ghost w-full py-2 text-xs text-zinc-400 hover:text-zinc-200"
          >
            Skip for now (Later / Backblaze B2)
          </button>
        </div>
      </div>
    </div>
  );
}
