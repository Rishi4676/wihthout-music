import { useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import { CheckCircle2, Download, Loader2, RefreshCw, Sparkles, X } from 'lucide-react';
import { WithoutLogo } from './WithoutLogo';
import { usePlayer } from '@/contexts/PlayerContext';
import { useToast } from '@/contexts/ToastContext';
import { notifyUpdateAvailable } from '@/services/notifications/musicReminders';
import { WithoutUpdater } from '@/services/update/nativeUpdaterPlugin';
import { formatBytes } from '@/utils/format';

interface RemoteVersion {
  versionCode: number;
  versionName: string;
  title?: string;
  apkUrl: string;
  forceUpdate?: boolean;
  features?: string[];
  notes?: string;
}

// CORS-safe endpoints (WebView blocks redirects from github.com -> release-assets.githubusercontent.com!)
const VERSION_CHECK_URL =
  'https://raw.githubusercontent.com/Rishi4676/wihthout-music/main/public/version.json';
const FALLBACK_VERSION_URL = 'https://without-music.pages.dev/version.json';
const CHECK_INTERVAL_MS = 15 * 60_000;

export function UpdateChecker() {
  const { stopPlayback } = usePlayer();
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const [apkUpdate, setApkUpdate] = useState<RemoteVersion | null>(null);
  const [webUpdate, setWebUpdate] = useState<RemoteVersion | null>(null);
  const [webUpdateReady, setWebUpdateReady] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState<{ percent: number; loaded: number; total: number } | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  // Android APK: compare installed versionCode against live release version.json
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let cancelled = false;
    let retryTimer: number | null = null;

    const checkApk = async (isRetry = false) => {
      try {
        const info = await CapApp.getInfo();
        const currentBuild = Number(info.build || 0);
        if (!Number.isFinite(currentBuild) || currentBuild <= 0) return;

        let remote: RemoteVersion | null = null;
        try {
          remote = (await WithoutUpdater.checkLatestVersion()) as RemoteVersion;
        } catch {
          for (const url of [VERSION_CHECK_URL, FALLBACK_VERSION_URL]) {
            try {
              const res = await fetch(`${url}?t=${Date.now()}`, { cache: 'no-store' });
              if (res.ok) {
                remote = (await res.json()) as RemoteVersion;
                break;
              }
            } catch {
              // Try next URL
            }
          }
        }

        if (cancelled) return;

        if (!remote) {
          if (!isRetry) {
            retryTimer = window.setTimeout(() => void checkApk(true), 2500);
          }
          return;
        }

        if (Number(remote.versionCode) > currentBuild && remote.apkUrl) {
          if (remote.forceUpdate) stopPlayback();
          setApkUpdate(remote);
          setDismissed(false);

          const headline = `New Update · v${remote.versionName}`;
          const summary =
            remote.features?.[0] ||
            remote.notes ||
            'Tap to update right inside WITHOUT — no browser, no uninstall needed.';
          void notifyUpdateAvailable({
            versionKey: `apk-${remote.versionCode}`,
            title: headline,
            body: `${remote.title || 'Update and enjoy the music!'} ${summary}`,
          }).then((sent) => {
            if (sent) toastRef.current.info(headline, summary);
          });
        }
      } catch {
        // Silent — never break playback when offline
      }
    };

    void checkApk(false);
    const timer = window.setInterval(() => void checkApk(false), CHECK_INTERVAL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void checkApk(false);
    };
    document.addEventListener('visibilitychange', onVisible);

    let appStateHandle: { remove: () => Promise<void> } | null = null;
    void CapApp.addListener('appStateChange', ({ isActive }) => {
      if (isActive) void checkApk(false);
    }).then((h) => {
      appStateHandle = h;
    });

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      document.removeEventListener('visibilitychange', onVisible);
      void appStateHandle?.remove();
    };
  }, [stopPlayback]);

  // Web / PWA: compare built versionCode against live /version.json + listen for SW updates
  useEffect(() => {
    if (Capacitor.isNativePlatform() || !import.meta.env.PROD) {
      return;
    }

    const currentWebBuild = typeof __APP_VERSION_CODE__ === 'number' ? __APP_VERSION_CODE__ : 0;

    const checkWebVersion = async () => {
      for (const url of ['/version.json', VERSION_CHECK_URL]) {
        try {
          const res = await fetch(`${url}?t=${Date.now()}`, { cache: 'no-store' });
          if (!res.ok) continue;
          const remote = (await res.json()) as RemoteVersion;
          if (currentWebBuild > 0 && Number(remote.versionCode) > currentWebBuild) {
            if (remote.forceUpdate) stopPlayback();
            setWebUpdate(remote);
            setWebUpdateReady(true);
            setDismissed(false);
            return;
          }
          return;
        } catch {
          // Try next endpoint
        }
      }
    };

    void checkWebVersion();
    const interval = window.setInterval(() => void checkWebVersion(), CHECK_INTERVAL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void checkWebVersion();
    };
    document.addEventListener('visibilitychange', onVisible);

    let registrationRef: ServiceWorkerRegistration | null = null;
    const onControllerChange = () => {
      setWebUpdateReady(true);
      toastRef.current.info('New update ready', 'Refresh to load the latest WITHOUT.');
    };

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);
      void navigator.serviceWorker.getRegistration().then((reg) => {
        if (!reg) return;
        registrationRef = reg;
        void reg.update().catch(() => undefined);
        reg.addEventListener('updatefound', () => {
          const sw = reg.installing;
          if (!sw) return;
          sw.addEventListener('statechange', () => {
            if (sw.state === 'installed' && navigator.serviceWorker.controller) {
              setWebUpdateReady(true);
              toastRef.current.info('New update ready', 'Refresh to load the latest WITHOUT.');
            }
          });
        });
      });
    }

    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
      }
      void registrationRef?.update().catch(() => undefined);
    };
  }, [stopPlayback]);

  const handleInAppUpdate = async () => {
    if (!apkUpdate) return;
    setStatusNote(null);
    setDownloading(true);
    setProgress({ percent: 0, loaded: 0, total: 0 });

    let listenerHandle: { remove: () => Promise<void> } | null = null;
    try {
      listenerHandle = await WithoutUpdater.addListener('downloadProgress', (p) => {
        setProgress(p);
      });
      const res = await WithoutUpdater.downloadAndInstall({ url: apkUpdate.apkUrl });
      if (res.status === 'permission_required') {
        setStatusNote('Turn ON "Allow from this source" for WITHOUT, then go back and tap Update Now again.');
      } else {
        setStatusNote('Tap "Update" in the Android popup to finish updating right in place.');
      }
    } catch {
      window.open(apkUpdate.apkUrl, '_blank', 'noreferrer');
      setStatusNote('Opening direct update download...');
    } finally {
      setDownloading(false);
      await listenerHandle?.remove().catch(() => undefined);
    }
  };

  const handleWebRefresh = async () => {
    try {
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.update().catch(() => undefined)));
      }
    } catch {
      // Ignore cache clear failures
    }
    window.location.reload();
  };

  const activeBarrier = apkUpdate || webUpdate;
  if ((!activeBarrier && !webUpdateReady) || (dismissed && !activeBarrier?.forceUpdate)) {
    return null;
  }

  // Full-screen update barrier on BOTH Android APK and Web when a newer versionCode is live
  if (activeBarrier) {
    const isNative = Boolean(apkUpdate);
    const features =
      activeBarrier.features && activeBarrier.features.length > 0
        ? activeBarrier.features
        : [
            'Faster, smoother streaming and track switching',
            'Latest bug fixes and stability improvements',
            'Updates right inside WITHOUT with zero data loss',
          ];

    return (
      <div className="fixed inset-0 z-[100] flex flex-col items-center justify-center overflow-y-auto bg-void/95 px-5 py-8 backdrop-blur-xl ambient-mesh">
        <div className="relative w-full max-w-md rounded-3xl border border-violet-500/30 bg-charcoal/95 p-6 shadow-glow sm:p-8">
          {!activeBarrier.forceUpdate && !downloading && (
            <button
              type="button"
              onClick={() => setDismissed(true)}
              className="absolute right-4 top-4 rounded-xl p-2 text-zinc-500 transition hover:bg-white/5 hover:text-zinc-200"
              aria-label="Close update screen"
            >
              <X className="h-5 w-5" />
            </button>
          )}

          <div className="flex flex-col items-center text-center">
            <WithoutLogo size="md" />

            <span className="mt-5 inline-flex items-center gap-1.5 rounded-full border border-violet-500/35 bg-violet-500/15 px-3 py-1 text-[11px] font-semibold text-violet-200">
              <Sparkles className="h-3.5 w-3.5" />
              New Version · v{activeBarrier.versionName}
            </span>

            <h1 className="mt-3 font-display text-2xl font-semibold text-white">
              {activeBarrier.title || 'Update and enjoy the music!'}
            </h1>
            <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
              {activeBarrier.notes || 'Updates directly inside the app — no browser, no uninstall needed.'}
            </p>
          </div>

          <div className="mt-6 rounded-2xl border border-white/[0.07] bg-obsidian/80 p-4">
            <p className="mb-2.5 text-[11px] font-semibold uppercase tracking-[0.16em] text-zinc-400">
              What&apos;s New in WITHOUT
            </p>
            <ul className="space-y-2.5">
              {features.map((item, idx) => (
                <li key={idx} className="flex items-start gap-2.5 text-xs leading-relaxed text-zinc-200">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </div>

          {isNative && downloading && progress && (
            <div className="mt-5 space-y-2">
              <div className="flex items-center justify-between text-xs text-zinc-300">
                <span className="inline-flex items-center gap-2">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-violet-400" />
                  Downloading update...
                </span>
                <span className="tabular-nums font-medium">
                  {progress.total > 0
                    ? `${progress.percent}% (${formatBytes(progress.loaded, 1)} / ${formatBytes(progress.total, 1)})`
                    : formatBytes(progress.loaded, 1)}
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full rounded-full bg-brand-gradient transition-all duration-150"
                  style={{ width: `${Math.max(4, progress.percent)}%` }}
                />
              </div>
            </div>
          )}

          {statusNote && (
            <p className="mt-4 rounded-xl border border-violet-500/25 bg-violet-500/10 px-3 py-2 text-center text-[11px] leading-relaxed text-violet-200">
              {statusNote}
            </p>
          )}

          <div className="mt-6 space-y-2.5">
            {isNative ? (
              <button
                type="button"
                onClick={() => void handleInAppUpdate()}
                disabled={downloading}
                className="btn-primary w-full py-3 text-sm"
              >
                {downloading ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Updating in app...
                  </>
                ) : (
                  <>
                    <Download className="h-4 w-4" />
                    Update Now (No Uninstall)
                  </>
                )}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleWebRefresh()}
                className="btn-primary w-full py-3 text-sm"
              >
                <RefreshCw className="h-4 w-4" />
                Update Web App Now
              </button>
            )}
            {!activeBarrier.forceUpdate && !downloading && (
              <button
                type="button"
                onClick={() => setDismissed(true)}
                className="btn-ghost w-full py-2 text-xs text-zinc-400"
              >
                Remind Me Later
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed bottom-20 left-4 right-4 z-[80] mx-auto max-w-sm rounded-2xl border border-violet-500/35 bg-obsidian/95 px-4 py-3 shadow-glow backdrop-blur-xl lg:bottom-6 lg:left-auto lg:right-6">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-white">New update ready</p>
          <p className="text-[11px] text-zinc-400">Refresh to load the latest WITHOUT.</p>
        </div>
        <button
          type="button"
          onClick={() => void handleWebRefresh()}
          className="btn-primary shrink-0 py-1.5 px-3 text-xs"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Refresh
        </button>
      </div>
    </div>
  );
}
