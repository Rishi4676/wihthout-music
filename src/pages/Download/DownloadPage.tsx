import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, Download, Smartphone } from 'lucide-react';
import { WithoutLogo } from '@/components/common/WithoutLogo';

interface VersionInfo {
  versionName: string;
  versionCode: number;
  apkUrl: string;
  notes?: string;
}

const DEFAULT_INFO: VersionInfo = {
  versionName: '1.4.0',
  versionCode: 7,
  apkUrl: 'https://github.com/Rishi4676/wihthout-music/releases/download/latest/WITHOUT-android.apk',
  notes: 'Direct Android APK download — installs right over your existing app without uninstalling.',
};

export function DownloadPage() {
  const [info, setInfo] = useState<VersionInfo>(DEFAULT_INFO);

  useEffect(() => {
    void fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: VersionInfo | null) => {
        if (data?.apkUrl) setInfo(data);
      })
      .catch(() => undefined);
  }, []);

  return (
    <div className="flex min-h-[100dvh] w-full flex-col items-center justify-center bg-void px-4 py-10 ambient-mesh">
      <div className="w-full max-w-md rounded-3xl border border-white/[0.08] bg-charcoal/85 p-7 text-center shadow-surface backdrop-blur-xl sm:p-8">
        <div className="flex justify-center">
          <WithoutLogo size="lg" />
        </div>
        <div className="mt-6 inline-flex items-center gap-1.5 rounded-full border border-violet-500/30 bg-violet-500/10 px-3 py-1 text-[11px] font-medium text-violet-300">
          <Smartphone className="h-3.5 w-3.5" />
          Android App · v{info.versionName}
        </div>
        <h1 className="mt-4 font-display text-2xl font-semibold text-white">
          Download WITHOUT for Android
        </h1>
        <p className="mt-2 text-xs leading-relaxed text-zinc-400">
          {info.notes || DEFAULT_INFO.notes}
        </p>

        <a
          href={info.apkUrl}
          className="btn-primary mt-6 w-full py-3 text-sm"
        >
          <Download className="h-4 w-4" />
          Download WITHOUT-android.apk (v{info.versionName})
        </a>

        <div className="mt-6 space-y-2 rounded-2xl border border-white/[0.06] bg-obsidian/70 p-4 text-left text-xs text-zinc-400">
          <p className="flex items-start gap-2">
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
            Direct APK — no zip file to extract.
          </p>
          <p className="flex items-start gap-2">
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
            Updates install right on top of v1.1.0+ — no uninstall needed.
          </p>
          <p className="flex items-start gap-2">
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
            Includes native Google Sign-In, background Media3 playback, and hybrid 15 GB Drive + B2 storage.
          </p>
        </div>

        <Link to="/" className="btn-ghost mt-5 w-full text-xs">
          Open Web App
        </Link>
      </div>
    </div>
  );
}
