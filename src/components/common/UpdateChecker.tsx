import { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import { CheckCircle2, Download, RefreshCw, Sparkles, X } from 'lucide-react';
import { WithoutLogo } from './WithoutLogo';
import { usePlayer } from '@/contexts/PlayerContext';

interface RemoteVersion {
  versionCode: number;
  versionName: string;
  title?: string;
  apkUrl: string;
  forceUpdate?: boolean;
  features?: string[];
  notes?: string;
}

const VERSION_CHECK_URL = 'https://without-music.pages.dev/version.json';
const FALLBACK_VERSION_URL =
  'https://github.com/Rishi4676/wihthout-music/releases/download/latest/version.json';
const CHECK_INTERVAL_MS = 15 * 60_000;

export function UpdateChecker() {
  const { stopPlayback } = usePlayer();
  const [apkUpdate, setApkUpdate] = useState<RemoteVersion | null>(null);
  const [webUpdateReady, setWebUpdateReady] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  // Android APK: automatically compare installed versionCode against live version.json
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;

    const checkApk = async () => {
      try {
        const info = await CapApp.getInfo();
        const currentBuild = Number(info.build || 0);
        if (!Number.isFinite(currentBuild) || currentBuild <= 0) return;

        let remote: RemoteVersion | null = null;
        for (const url of [VERSION_CHECK_URL, FALLBACK_VERSION_URL]) {
          try {
            const res = await fetch(`${url}?t=${Date.now()}`, { cache: 'no-store' });
            if (res.ok) {
              remote = (await res.json()) as RemoteVersion;
              break;
            }
          } catch {
            // Try GitHub Releases fallback
          }
        }
        if (remote && Number(remote.versionCode) > currentBuild && remote.apkUrl) {
          if (remote.forceUpdate) stopPlayback();
          setApkUpdate(remote);
          setDismissed(false);
        }
      } catch {
        // Silent — never break playback when offline
      }
    };

    void checkApk();
    const timer = window.setInterval(() => void checkApk(), CHECK_INTERVAL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void checkApk();
    };
    document.addEventListener('visibilitychange', onVisible);

    let appStateHandle: { remove: () => Promise<void> } | null = null;
    void CapApp.addListener('appStateChange', ({ isActive }) => {
      if (isActive) void checkApk();
    }).then((h) => {
      appStateHandle = h;
    });

    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      void appStateHandle?.remove();
    };
  }, [stopPlayback]);

  // Web / PWA: detect newly deployed Service Worker and show refresh bar
  useEffect(() => {
    if (Capacitor.isNativePlatform() || !('serviceWorker' in navigator) || !import.meta.env.PROD) {
      return;
    }

    let registrationRef: ServiceWorkerRegistration | null = null;
    const onControllerChange = () => setWebUpdateReady(true);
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
          }
        });
      });
    });

    const interval = window.setInterval(() => {
      void registrationRef?.update().catch(() => undefined);
    }, CHECK_INTERVAL_MS);

    return () => {
      navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
      window.clearInterval(interval);
    };
  }, []);

  if ((!apkUpdate && !webUpdateReady) || (dismissed && !apkUpdate?.forceUpdate)) return null;

  // Full-screen "Update and enjoy the music!" barrier screen inside the Android APK
  if (apkUpdate) {
    const features =
      apkUpdate.features && apkUpdate.features.length > 0
        ? apkUpdate.features
        : [
            'Faster, smoother streaming and track switching',
            'Latest bug fixes and stability improvements',
            'Installs right over your current app with zero data loss',
          ];

    return (
      <div className="fixed inset-0 z-[100] flex flex-col items-center justify-center overflow-y-auto bg-void/95 px-5 py-8 backdrop-blur-xl ambient-mesh">
        <div className="relative w-full max-w-md rounded-3xl border border-violet-500/30 bg-charcoal/95 p-6 shadow-glow sm:p-8">
          {!apkUpdate.forceUpdate && (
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
              New Version · v{apkUpdate.versionName}
            </span>

            <h1 className="mt-3 font-display text-2xl font-semibold text-white">
              {apkUpdate.title || 'Update and enjoy the music!'}
            </h1>
            <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
              {apkUpdate.notes || 'Installs directly over your existing app — no uninstall needed.'}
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

          <div className="mt-6 space-y-2.5">
            <a
              href={apkUpdate.apkUrl}
              target="_blank"
              rel="noreferrer"
              className="btn-primary w-full py-3 text-sm"
            >
              <Download className="h-4 w-4" />
              Update Now (No Uninstall)
            </a>
            {!apkUpdate.forceUpdate && (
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
          onClick={() => window.location.reload()}
          className="btn-primary shrink-0 py-1.5 px-3 text-xs"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Refresh
        </button>
      </div>
    </div>
  );
}
