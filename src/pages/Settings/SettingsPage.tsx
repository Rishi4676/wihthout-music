import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CheckCircle2,
  HardDrive,
  History,
  Loader2,
  LogOut,
  Moon,
  Search,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  UploadCloud,
  User,
  X,
} from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useLibrary } from '@/contexts/LibraryContext';
import { usePlayer } from '@/contexts/PlayerContext';
import { useToast } from '@/contexts/ToastContext';
import {
  analyzeUserMoodProfile,
  areRemindersEnabled,
  COMEBACK_DELAY_OPTIONS,
  getComebackDelayMinutes,
  getExactAlarmGranted,
  openExactAlarmSettings,
  sendTestAfterCloseNotification,
  sendTestMoodNotification,
  setComebackDelayMinutes,
  setRemindersEnabled,
  syncDailyMusicReminders,
} from '@/services/notifications/musicReminders';
import { checkWorkerHealth } from '@/services/storage/apiClient';
import { useDeleteSong } from '@/hooks/useDeleteSong';
import { API_BASE_URL } from '@/utils/constants';
import { formatBytes } from '@/utils/format';

const SLEEP_OPTIONS = [0, 15, 30, 45, 60];

export function SettingsPage() {
  const {
    user,
    profile,
    emailVerified,
    updateDisplayName,
    updatePreferences,
    logout,
  } = useAuth();
  const { songs, history } = useLibrary();
  const { enginePlatform, isPlaying, togglePlay } = usePlayer();
  const toast = useToast();
  const { requestDelete, deleteModal } = useDeleteSong();

  const [displayName, setDisplayName] = useState(profile?.displayName || user?.displayName || '');
  const [saving, setSaving] = useState(false);
  const [healthStatus, setHealthStatus] = useState<string | null>(null);
  const [checkingHealth, setCheckingHealth] = useState(false);

  // Screenshot-inspired Settings tools
  const [rememberLastTab, setRememberLastTab] = useState(() => {
    try {
      return localStorage.getItem('without_remember_last_tab') === 'true';
    } catch {
      return false;
    }
  });
  const [dailyReminders, setDailyReminders] = useState(() => areRemindersEnabled());
  const [comebackDelay, setComebackDelay] = useState(() => getComebackDelayMinutes());
  const moodProfile = useMemo(() => analyzeUserMoodProfile(history, songs), [history, songs]);
  const [testingNotify, setTestingNotify] = useState(false);
  const [testingAfterClose, setTestingAfterClose] = useState(false);
  const [exactAlarmOk, setExactAlarmOk] = useState(true);

  useEffect(() => {
    void getExactAlarmGranted().then(setExactAlarmOk);
  }, []);
  const [sleepOpen, setSleepOpen] = useState(false);
  const [sleepMinutes, setSleepMinutes] = useState(0);
  const [dupOpen, setDupOpen] = useState(false);
  const sleepTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (sleepTimerRef.current) window.clearTimeout(sleepTimerRef.current);
    };
  }, []);

  const setSleepTimer = (mins: number) => {
    if (sleepTimerRef.current) {
      window.clearTimeout(sleepTimerRef.current);
      sleepTimerRef.current = null;
    }
    setSleepMinutes(mins);
    setSleepOpen(false);
    if (mins === 0) {
      toast.info('Sleep timer off');
      return;
    }
    toast.success('Sleep timer set', `Playback will pause automatically in ${mins} minutes.`);
    sleepTimerRef.current = window.setTimeout(() => {
      setSleepMinutes(0);
      if (isPlaying) void togglePlay();
      toast.info('Sleep timer finished', 'Music paused.');
    }, mins * 60_000);
  };

  const duplicates = useMemo(() => {
    const groups = new Map<string, typeof songs>();
    for (const song of songs) {
      const key = `${song.title.trim().toLowerCase()}::${song.fileSize}`;
      const list = groups.get(key) || [];
      list.push(song);
      groups.set(key, list);
    }
    return Array.from(groups.values()).filter((g) => g.length > 1);
  }, [songs]);

  const toggleRememberTab = (checked: boolean) => {
    setRememberLastTab(checked);
    try {
      localStorage.setItem('without_remember_last_tab', String(checked));
    } catch {
      // Ignore storage errors
    }
  };

  const toggleDailyReminders = async (checked: boolean) => {
    setDailyReminders(checked);
    setRemindersEnabled(checked);
    const ok = await syncDailyMusicReminders(history, songs, checked, true);
    if (checked) {
      if (ok) {
        toast.success(
          'Daily mood reminders ON',
          `Detected mood: ${moodProfile.moodLabel}. Fires even when the app is closed.`
        );
      } else {
        toast.info('Reminders enabled', 'Allow notifications in your device settings to receive music alerts.');
      }
    } else {
      toast.info('Daily reminders turned off');
    }
  };

  const handleComebackDelayChange = (minutes: number) => {
    setComebackDelay(minutes);
    setComebackDelayMinutes(minutes);
    if (minutes === 0) {
      toast.info('After-close reminder off');
    } else {
      const label = COMEBACK_DELAY_OPTIONS.find((o) => o.minutes === minutes)?.label || `${minutes} min`;
      toast.success(
        'After-close reminder updated',
        `You will be gently reminded to listen ${label} after closing the app.`
      );
    }
  };

  const handleTestMoodNotification = async () => {
    setTestingNotify(true);
    try {
      const res = await sendTestMoodNotification(history, songs);
      if (res.sent) {
        toast.success(res.title, res.body);
      } else {
        toast.info('Allow notifications to preview', res.body);
      }
    } finally {
      setTestingNotify(false);
    }
  };

  const handleTestAfterClose = async () => {
    setTestingAfterClose(true);
    try {
      const res = await sendTestAfterCloseNotification(history, songs);
      if (res.sent) {
        toast.success(
          'Close the app now!',
          'Your reminder notification will arrive in 10 seconds even after closing WITHOUT.'
        );
      } else {
        toast.info('Allow notifications first', 'Enable notifications in your device settings.');
      }
    } finally {
      setTestingAfterClose(false);
    }
  };

  const handleSaveName = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!displayName.trim()) return;
    setSaving(true);
    try {
      await updateDisplayName(displayName.trim());
      toast.success('Profile updated');
    } catch (err) {
      toast.error('Failed to update profile', err instanceof Error ? err.message : undefined);
    } finally {
      setSaving(false);
    }
  };

  const handleCheckWorker = async () => {
    setCheckingHealth(true);
    setHealthStatus(null);
    try {
      const res = await checkWorkerHealth();
      const storageOk = res.storageConfigured ?? res.r2Configured;
      const providerName =
        res.provider === 'b2' ? 'Backblaze B2' : res.provider === 'r2' ? 'Cloudflare R2' : 'Cloud Storage';
      setHealthStatus(
        `Online · Storage (${providerName}): ${storageOk ? 'configured' : 'missing secrets'} · Firebase: ${res.firebaseConfigured ? 'configured' : 'missing project ID'}`
      );
    } catch (err) {
      setHealthStatus(err instanceof Error ? `Offline: ${err.message}` : 'Unable to reach Worker.');
    } finally {
      setCheckingHealth(false);
    }
  };

  return (
    <div className="space-y-5 max-w-3xl">
      <div>
        <h1 className="font-display text-2xl font-semibold text-white md:text-3xl">Settings</h1>
        <p className="mt-0.5 text-xs text-zinc-400">
          Basics, display, playback controls, and cloud account.
        </p>
      </div>

      {/* Basics 2x3 Icon Grid (inspired by mobile reference) */}
      <section className="rounded-3xl border border-white/[0.08] bg-charcoal/80 p-5">
        <h2 className="mb-4 text-sm font-semibold text-zinc-300">Basics</h2>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <Link
            to="/upload"
            className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-white/[0.06] bg-obsidian/70 py-4 text-center transition hover:border-violet-500/35 hover:bg-violet-500/10"
          >
            <UploadCloud className="h-5 w-5 text-violet-300" />
            <span className="text-xs font-medium text-white">Upload Music</span>
          </Link>

          <button
            type="button"
            onClick={() => setSleepOpen(true)}
            className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-white/[0.06] bg-obsidian/70 py-4 text-center transition hover:border-violet-500/35 hover:bg-violet-500/10"
          >
            <Moon className="h-5 w-5 text-blue-300" />
            <span className="text-xs font-medium text-white">
              {sleepMinutes > 0 ? `Sleep (${sleepMinutes}m)` : 'Sleep Timer'}
            </span>
          </button>

          <Link
            to="/storage"
            className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-white/[0.06] bg-obsidian/70 py-4 text-center transition hover:border-violet-500/35 hover:bg-violet-500/10"
          >
            <HardDrive className="h-5 w-5 text-emerald-300" />
            <span className="text-xs font-medium text-white">Cloud Storage</span>
          </Link>

          <button
            type="button"
            onClick={() => setDupOpen(true)}
            className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-white/[0.06] bg-obsidian/70 py-4 text-center transition hover:border-violet-500/35 hover:bg-violet-500/10"
          >
            <Search className="h-5 w-5 text-amber-300" />
            <span className="text-xs font-medium text-white">
              Duplicates{duplicates.length > 0 ? ` (${duplicates.length})` : ''}
            </span>
          </button>

          <Link
            to="/storage"
            className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-white/[0.06] bg-obsidian/70 py-4 text-center transition hover:border-violet-500/35 hover:bg-violet-500/10"
          >
            <Sparkles className="h-5 w-5 text-violet-300" />
            <span className="text-xs font-medium text-white">Clean Unused</span>
          </Link>

          <Link
            to="/playlists"
            className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-white/[0.06] bg-obsidian/70 py-4 text-center transition hover:border-violet-500/35 hover:bg-violet-500/10"
          >
            <SlidersHorizontal className="h-5 w-5 text-zinc-300" />
            <span className="text-xs font-medium text-white">Playlists</span>
          </Link>
        </div>
      </section>

      {/* Display & Audio Controls */}
      <section className="rounded-3xl border border-white/[0.08] bg-charcoal/80 p-5 space-y-3">
        <h2 className="text-sm font-semibold text-zinc-300">Display &amp; Playback</h2>

        <label className="flex items-center justify-between gap-4 rounded-2xl border border-white/[0.05] bg-obsidian px-4 py-3 cursor-pointer">
          <div className="flex items-center gap-3">
            <History className="h-4 w-4 text-violet-300 shrink-0" />
            <div>
              <p className="text-sm font-medium text-white">Remember last closed tab</p>
              <p className="text-xs text-zinc-500">Save your preferred mobile tab locally.</p>
            </div>
          </div>
          <input
            type="checkbox"
            checked={rememberLastTab}
            onChange={(e) => toggleRememberTab(e.target.checked)}
            className="h-4 w-4 accent-violet-500"
          />
        </label>

        <div className="rounded-2xl border border-white/[0.05] bg-obsidian px-4 py-3 space-y-2.5">
          <label className="flex items-center justify-between gap-4 cursor-pointer">
            <div>
              <p className="text-sm font-medium text-white">Daily music mood reminders</p>
              <p className="text-xs text-zinc-500">
                Mood: <span className="text-violet-300">{moodProfile.moodLabel}</span>
                {moodProfile.topGenre ? ` · ${moodProfile.topGenre}` : ''}
                {moodProfile.peakHour !== null ? ` · Peak: ${moodProfile.peakHour}:00` : ''}
              </p>
            </div>
            <input
              type="checkbox"
              checked={dailyReminders}
              onChange={(e) => void toggleDailyReminders(e.target.checked)}
              className="h-4 w-4 accent-violet-500"
            />
          </label>
          <div className="flex flex-col gap-2.5 border-t border-white/[0.05] pt-2.5 text-[11px] text-zinc-400">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>Remind to listen after closing app:</span>
              <select
                value={comebackDelay}
                onChange={(e) => handleComebackDelayChange(Number(e.target.value))}
                disabled={!dailyReminders}
                className="rounded-lg border border-white/10 bg-charcoal px-2.5 py-1 text-[11px] text-white outline-none focus:border-violet-400 disabled:opacity-50"
                aria-label="Remind after closing app"
              >
                {COMEBACK_DELAY_OPTIONS.map((opt) => (
                  <option key={opt.minutes} value={opt.minutes} className="bg-charcoal">
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-zinc-500">
                {exactAlarmOk
                  ? 'Fires on time even when WITHOUT is completely closed.'
                  : 'Allow Exact Alarms so reminders arrive on time when closed.'}
              </span>
              <div className="flex flex-wrap items-center gap-2">
                {!exactAlarmOk && (
                  <button
                    type="button"
                    onClick={() => void openExactAlarmSettings().then(setExactAlarmOk)}
                    className="btn-primary shrink-0 py-1 px-2.5 text-[11px]"
                  >
                    Enable Exact Alerts
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleTestAfterClose()}
                  disabled={testingAfterClose}
                  className="btn-secondary shrink-0 py-1 px-2.5 text-[11px]"
                >
                  {testingAfterClose ? 'Scheduled...' : 'Test Closed (10s)'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleTestMoodNotification()}
                  disabled={testingNotify}
                  className="btn-secondary shrink-0 py-1 px-2.5 text-[11px]"
                >
                  {testingNotify ? 'Sending...' : 'Test Alert'}
                </button>
              </div>
            </div>
          </div>
        </div>

        <label className="flex items-center justify-between gap-4 rounded-2xl border border-white/[0.05] bg-obsidian px-4 py-3 cursor-pointer">
          <div>
            <p className="text-sm font-medium text-white">Autoplay queue</p>
            <p className="text-xs text-zinc-500">Continue playing the next track when a song finishes.</p>
          </div>
          <input
            type="checkbox"
            checked={profile?.preferences?.autoplay ?? true}
            onChange={(e) => void updatePreferences({ autoplay: e.target.checked })}
            className="h-4 w-4 accent-violet-500"
          />
        </label>

        <label className="flex items-center justify-between gap-4 rounded-2xl border border-white/[0.05] bg-obsidian px-4 py-3 cursor-pointer">
          <div>
            <p className="text-sm font-medium text-white">Remember playback position</p>
            <p className="text-xs text-zinc-500">Sync recent listening positions to Firestore for resuming.</p>
          </div>
          <input
            type="checkbox"
            checked={profile?.preferences?.rememberPosition ?? true}
            onChange={(e) => void updatePreferences({ rememberPosition: e.target.checked })}
            className="h-4 w-4 accent-violet-500"
          />
        </label>

        <button
          type="button"
          onClick={() => setDupOpen(true)}
          className="flex w-full items-center justify-between gap-4 rounded-2xl border border-white/[0.05] bg-obsidian px-4 py-3 text-left transition hover:border-violet-500/30"
        >
          <div>
            <p className="text-sm font-medium text-white">Detect duplication</p>
            <p className="text-xs text-zinc-500">Find and remove duplicate songs to save free cloud space.</p>
          </div>
          <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-xs text-zinc-300">
            {duplicates.length} group{duplicates.length === 1 ? '' : 's'}
          </span>
        </button>

        <div className="rounded-2xl border border-white/[0.05] bg-obsidian p-4 text-xs text-zinc-400 leading-relaxed space-y-1.5">
          <div className="flex items-center gap-2 font-medium text-zinc-200">
            <ShieldCheck className="h-4 w-4 text-violet-400" />
            Streaming &amp; Device Storage Note
          </div>
          <p>
            Active engine: <span className="text-violet-300 font-medium">{enginePlatform}</span>.
          </p>
          <p>
            WITHOUT does not save full audio files to localStorage, IndexedDB, or permanent offline downloads. Small temporary browser or native audio RAM buffers are used for smooth streaming and seeking.
          </p>
        </div>
      </section>

      {/* Account Profile */}
      <section className="rounded-3xl border border-white/[0.08] bg-charcoal/80 p-5 space-y-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-500/15 text-violet-300">
            <User className="h-5 w-5" />
          </div>
          <div>
            <h2 className="font-display text-base font-semibold text-white">Account Profile</h2>
            <p className="text-xs text-zinc-400">{user?.email}</p>
          </div>
        </div>

        <form onSubmit={handleSaveName} className="flex flex-col gap-3 sm:flex-row">
          <input
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="Your display name"
            className="input-field flex-1"
            maxLength={120}
          />
          <button type="submit" disabled={saving} className="btn-primary shrink-0">
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            Save Name
          </button>
        </form>

        <div className="flex items-center gap-2 text-xs">
          {emailVerified ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-3 py-1 text-emerald-300">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Email verified
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-3 py-1 text-amber-300">
              Email not verified
            </span>
          )}
        </div>
      </section>

      {/* Backend diagnostics */}
      <section className="rounded-3xl border border-white/[0.08] bg-charcoal/80 p-5 space-y-3">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <Server className="h-5 w-5 text-blue-400" />
            <div>
              <h2 className="font-display text-base font-semibold text-white">Cloudflare Worker API</h2>
              <p className="text-xs text-zinc-500 break-all">{API_BASE_URL}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void handleCheckWorker()}
            disabled={checkingHealth}
            className="btn-secondary py-2 text-xs shrink-0"
          >
            {checkingHealth ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Check Health'}
          </button>
        </div>
        {healthStatus && (
          <p className="rounded-xl border border-white/10 bg-obsidian px-3.5 py-2.5 text-xs text-zinc-300">
            {healthStatus}
          </p>
        )}
      </section>

      <div className="pt-1">
        <button
          type="button"
          onClick={() => void logout()}
          className="inline-flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-sm font-medium text-rose-300 transition hover:bg-rose-500/20"
        >
          <LogOut className="h-4 w-4" />
          Sign Out
        </button>
      </div>

      {/* Sleep Timer Modal */}
      {sleepOpen && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={() => setSleepOpen(false)} />
          <div className="relative z-10 w-full max-w-sm rounded-2xl border border-white/10 bg-charcoal-elevated p-5 shadow-surface space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold text-white">Sleep Timer</h2>
              <button type="button" onClick={() => setSleepOpen(false)} className="rounded-lg p-1 text-zinc-400 hover:bg-white/5">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              {SLEEP_OPTIONS.map((mins) => (
                <button
                  key={mins}
                  type="button"
                  onClick={() => setSleepTimer(mins)}
                  className={sleepMinutes === mins ? 'btn-primary py-2.5' : 'btn-secondary py-2.5'}
                >
                  {mins === 0 ? 'Off' : `${mins} minutes`}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Duplicate Finder Modal */}
      {dupOpen && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={() => setDupOpen(false)} />
          <div className="relative z-10 w-full max-w-lg rounded-2xl border border-white/10 bg-charcoal-elevated p-5 shadow-surface space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold text-white">Duplicate Songs</h2>
              <button type="button" onClick={() => setDupOpen(false)} className="rounded-lg p-1 text-zinc-400 hover:bg-white/5">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="max-h-80 space-y-3 overflow-y-auto pr-1">
              {duplicates.length === 0 ? (
                <p className="py-8 text-center text-sm text-zinc-400">
                  No duplicate songs found! Your library is clean.
                </p>
              ) : (
                duplicates.map((group, gi) => (
                  <div key={gi} className="rounded-xl border border-white/10 bg-obsidian p-3 space-y-2">
                    <p className="text-xs font-semibold text-amber-300">
                      {group[0].title} ({formatBytes(group[0].fileSize, 1)}) · {group.length} copies
                    </p>
                    {group.map((song) => (
                      <div key={song.songId} className="flex items-center justify-between gap-2 text-xs text-zinc-300">
                        <span className="truncate">{song.artist} — {new Date(song.uploadedAt).toLocaleDateString()}</span>
                        <button
                          type="button"
                          onClick={() => requestDelete(song)}
                          className="rounded-lg p-1.5 text-rose-400 hover:bg-rose-500/10"
                          title="Delete this copy"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {deleteModal}
    </div>
  );
}
