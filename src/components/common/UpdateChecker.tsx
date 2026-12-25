import { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import { Download, RefreshCw, X } from 'lucide-react';

interface RemoteVersion {
  versionCode: number;
  versionName: string;
  apkUrl: string;
  notes?: string;
}

const VERSION_CHECK_URL = 'https://without-music.pages.dev/version.json';
const FALLBACK_VERSION_URL =
  'https://github.com/Rishi4676/wihthout-music/releases/download/latest/version.json';
const CHECK_INTERVAL_MS = 15 * 60_000;

export function UpdateChecker() {
  const [apkUpdate, setApkUpdate] = useState<RemoteVersion | null>(null);
  const [webUpdateReady, setWebUpdateReady] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  // Android APK: automatically check latest version.json against installed versionCode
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
            // Try fallback
          }
        }
        if (remote && Number(remote.versionCode) > currentBuild && remote.apkUrl) {
          setApkUpdate(remote);
          setDismissed(false);
        }
      } catch {
        // Silent — never interrupt music playback if offline
      }
    };

    void checkApk();
    const timer = window.setInterval(() => void checkApk(), CHECK_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, []);

  // Web / PWA: detect newly deployed Service Worker and notify cleanly
  useEffect(() => {
    if (Capacitor.isNativePlatform() || !('serviceWorker' in navigator) || !import.meta.env.PROD) {
      return;
    }

    let registrationRef: ServiceWorkerRegistration | null = null;
    const onControllerChange = () => {
      setWebUpdateReady(true);
    };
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

  if (dismissed || (!apkUpdate && !webUpdateReady)) return null;

  if (apkUpdate) {
    return (
      <div className="fixed bottom-20 left-4 right-4 z-[80] mx-auto max-w-md rounded-2xl border border-violet-500/40 bg-obsidian/95 p-4 shadow-glow backdrop-blur-xl lg:bottom-6 lg:left-auto lg:right-6">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-white">
              Update Available · v{apkUpdate.versionName}
            </p>
            <p className="mt-1 text-xs leading-relaxed text-zinc-400">
              {apkUpdate.notes || 'A newer version of WITHOUT is ready. Installs right on top — no uninstall needed.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setDismissed(true)}
            className="rounded-lg p-1 text-zinc-500 hover:bg-white/5 hover:text-zinc-200"
            aria-label="Dismiss update notice"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="mt-3 flex items-center gap-2">
          <a
            href={apkUpdate.apkUrl}
            target="_blank"
            rel="noreferrer"
            className="btn-primary flex-1 py-2 text-xs"
          >
            <Download className="h-3.5 w-3.5" />
            Update Now
          </a>
          <button
            type="button"
            onClick={() => setDismissed(true)}
            className="btn-secondary py-2 px-3 text-xs"
          >
            Later
          </button>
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
