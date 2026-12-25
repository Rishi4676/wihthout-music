import { useEffect, useState } from 'react';
import { RefreshCw, Wifi, WifiOff } from 'lucide-react';
import { API_BASE_URL } from '@/utils/constants';

type NetState = 'online' | 'slow' | 'offline' | 'recovered';

interface NetworkConnection {
  effectiveType?: string;
  rtt?: number;
  addEventListener?: (event: string, listener: () => void) => void;
  removeEventListener?: (event: string, listener: () => void) => void;
}

export function NetworkBanner() {
  const [state, setState] = useState<NetState>(() =>
    typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'online'
  );
  const [checking, setChecking] = useState(false);

  const probeConnection = async () => {
    if (!navigator.onLine) {
      setState('offline');
      return;
    }
    setChecking(true);
    const started = performance.now();
    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 5000);
      await fetch(`${API_BASE_URL}/health?t=${Date.now()}`, {
        cache: 'no-store',
        signal: controller.signal,
      });
      window.clearTimeout(timer);
      const elapsed = performance.now() - started;
      if (elapsed > 2600) setState('slow');
      else setState('online');
    } catch {
      setState('offline');
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    const conn = (navigator as Navigator & { connection?: NetworkConnection }).connection;

    const evaluate = () => {
      if (!navigator.onLine) {
        setState('offline');
        return;
      }
      if (
        conn &&
        (conn.effectiveType === 'slow-2g' ||
          conn.effectiveType === '2g' ||
          (typeof conn.rtt === 'number' && conn.rtt > 1200))
      ) {
        setState('slow');
        return;
      }
      setState((prev) => {
        if (prev === 'offline') {
          window.setTimeout(() => setState('online'), 2500);
          return 'recovered';
        }
        return 'online';
      });
    };

    const onOffline = () => setState('offline');
    const onOnline = () => {
      setState('recovered');
      window.setTimeout(() => setState('online'), 2500);
    };

    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    conn?.addEventListener?.('change', evaluate);
    evaluate();

    return () => {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
      conn?.removeEventListener?.('change', evaluate);
    };
  }, []);

  if (state === 'online') return null;

  if (state === 'recovered') {
    return (
      <div className="fixed left-1/2 top-4 z-[95] -translate-x-1/2 rounded-full border border-emerald-500/35 bg-obsidian/95 px-4 py-1.5 text-xs font-medium text-emerald-300 shadow-lg backdrop-blur-xl flex items-center gap-2 safe-area-top">
        <Wifi className="h-3.5 w-3.5" />
        Back online — ready to stream!
      </div>
    );
  }

  if (state === 'slow') {
    return (
      <div className="fixed left-1/2 top-4 z-[95] -translate-x-1/2 max-w-[92vw] rounded-2xl border border-amber-500/35 bg-obsidian/95 px-4 py-2 text-xs text-amber-200 shadow-lg backdrop-blur-xl flex items-center gap-2 safe-area-top">
        <Wifi className="h-3.5 w-3.5 shrink-0 animate-pulse" />
        <span className="truncate">Internet is slow — hang tight, keeping your music smooth.</span>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-[95] flex items-center justify-center bg-black/75 px-5 backdrop-blur-md">
      <div className="w-full max-w-sm rounded-3xl border border-rose-500/30 bg-charcoal p-6 text-center shadow-surface">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-rose-500/15 text-rose-300">
          <WifiOff className="h-7 w-7" />
        </div>
        <h2 className="mt-4 font-display text-xl font-semibold text-white">No Internet</h2>
        <p className="mt-2 text-xs leading-relaxed text-zinc-400">
          You&apos;re offline right now. Check your Wi-Fi or mobile data — your music library is safely waiting.
        </p>
        <button
          type="button"
          onClick={() => void probeConnection()}
          disabled={checking}
          className="btn-primary mt-5 w-full py-2.5 text-xs"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`} />
          {checking ? 'Checking connection...' : 'Try Again'}
        </button>
      </div>
    </div>
  );
}
