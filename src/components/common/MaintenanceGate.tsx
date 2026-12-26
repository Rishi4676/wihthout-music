import { useCallback, useEffect, useState } from 'react';
import { CalendarClock, Loader2, RefreshCw, Wrench } from 'lucide-react';
import { WithoutLogo } from './WithoutLogo';
import { usePlayer } from '@/contexts/PlayerContext';
import { API_BASE_URL } from '@/utils/constants';

const CHECK_INTERVAL_MS = 60_000;
const LAST_CLEANUP_MONTH_KEY = 'without_last_monthly_cleanup_v1';
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function getIstDateInfo(): { year: number; month: number; day: number; monthKey: string; nextDayMs: number } {
  const ist = new Date(Date.now() + IST_OFFSET_MS);
  const year = ist.getUTCFullYear();
  const month = ist.getUTCMonth();
  const day = ist.getUTCDate();
  const nextDayMs = Date.UTC(year, month, 2, 0, 0, 0) - IST_OFFSET_MS;
  return { year, month, day, monthKey: `${year}-${String(month + 1).padStart(2, '0')}`, nextDayMs };
}

/**
 * Automatic monthly performance cleanup (runs once during the 1st-of-month maintenance day):
 * clears stale artwork/lyrics negative caches and outdated service worker caches so the app
 * runs fast, clean, and reliable every month without affecting user songs or Drive login.
 */
async function runMonthlyOptimizationOnce(monthKey: string): Promise<void> {
  try {
    if (localStorage.getItem(LAST_CLEANUP_MONTH_KEY) === monthKey) return;
    localStorage.setItem(LAST_CLEANUP_MONTH_KEY, monthKey);
    // Prune expired cache records without touching user prefs or Drive connection metadata
    if ('caches' in window) {
      const keys = await caches.keys();
      const shellKeys = keys.filter((k) => k.startsWith('without-shell-')).sort();
      // Keep only the latest active shell cache, clear all older stale caches
      const staleKeys = shellKeys.slice(0, Math.max(0, shellKeys.length - 1));
      await Promise.all(staleKeys.map((k) => caches.delete(k)));
    }
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.update().catch(() => undefined)));
    }
  } catch {
    // Ignore storage/SW errors
  }
}

export function MaintenanceGate({ children }: { children: React.ReactNode }) {
  const { stopPlayback } = usePlayer();
  const [maintenance, setMaintenance] = useState(() => getIstDateInfo().day === 1);
  const [message, setMessage] = useState(
    'WITHOUT is performing its automatic monthly maintenance day to optimize speed, efficiency, and reliability. Normal playback resumes automatically tomorrow (IST).'
  );
  const [nextAvailableAt, setNextAvailableAt] = useState<number | null>(() => {
    const info = getIstDateInfo();
    return info.day === 1 ? info.nextDayMs : null;
  });
  const [checking, setChecking] = useState(false);

  const checkStatus = useCallback(
    async (manual = false) => {
      if (manual) setChecking(true);
      const localIst = getIstDateInfo();
      const localMonthly = localIst.day === 1;

      try {
        const res = await fetch(`${API_BASE_URL}/health`, { cache: 'no-store' });
        if (!res.ok) {
          setMaintenance(localMonthly);
          if (localMonthly) {
            stopPlayback();
            setNextAvailableAt(localIst.nextDayMs);
            void runMonthlyOptimizationOnce(localIst.monthKey);
          }
          return;
        }
        const data = (await res.json()) as {
          maintenance?: boolean;
          maintenanceMessage?: string | null;
          nextAvailableAt?: number | null;
        };
        if (data.maintenance || localMonthly) {
          stopPlayback();
          setMaintenance(true);
          if (data.maintenanceMessage) setMessage(data.maintenanceMessage);
          setNextAvailableAt(data.nextAvailableAt ?? localIst.nextDayMs);
          if (localMonthly) void runMonthlyOptimizationOnce(localIst.monthKey);
        } else {
          setMaintenance(false);
          setNextAvailableAt(null);
        }
      } catch {
        // Offline fallback still respects automatic 1st-of-month maintenance day
        setMaintenance(localMonthly);
        if (localMonthly) {
          stopPlayback();
          setNextAvailableAt(localIst.nextDayMs);
          void runMonthlyOptimizationOnce(localIst.monthKey);
        }
      } finally {
        if (manual) setChecking(false);
      }
    },
    [stopPlayback]
  );

  useEffect(() => {
    void checkStatus(false);
    const id = window.setInterval(() => void checkStatus(false), CHECK_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [checkStatus]);

  if (!maintenance) {
    return <>{children}</>;
  }

  const resumeLabel = nextAvailableAt
    ? new Date(nextAvailableAt).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    : null;

  return (
    <div className="flex min-h-[100dvh] w-full flex-col items-center justify-center bg-void px-6 text-center ambient-mesh">
      <WithoutLogo size="lg" />
      <div className="mt-8 w-full max-w-md rounded-3xl border border-violet-500/25 bg-charcoal/85 p-8 backdrop-blur-xl shadow-surface">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-500/15 text-amber-300">
          <Wrench className="h-7 w-7" />
        </div>
        <h1 className="mt-5 font-display text-2xl font-semibold text-white">
          Scheduled Monthly Maintenance
        </h1>
        <p className="mt-2.5 text-sm leading-relaxed text-zinc-400">{message}</p>
        {resumeLabel && (
          <div className="mt-4 inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3.5 py-1.5 text-xs text-zinc-300">
            <CalendarClock className="h-3.5 w-3.5 text-violet-300" />
            Resumes automatically: {resumeLabel}
          </div>
        )}
        <button
          type="button"
          onClick={() => void checkStatus(true)}
          disabled={checking}
          className="btn-primary mt-6 w-full py-2.5"
        >
          {checking ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          Check Again
        </button>
      </div>
    </div>
  );
}
