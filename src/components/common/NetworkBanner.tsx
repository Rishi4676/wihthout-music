import { useEffect, useRef, useState } from 'react';
import { RefreshCw, Wifi, WifiOff } from 'lucide-react';
import { API_BASE_URL } from '@/utils/constants';

type NetState = 'online' | 'slow' | 'offline' | 'stream-offline' | 'recovered';

interface NetworkConnection {
  effectiveType?: string;
  rtt?: number;
  addEventListener?: (event: string, listener: () => void) => void;
  removeEventListener?: (event: string, listener: () => void) => void;
}

export const STREAM_OFFLINE_EVENT = 'without:stream-offline';

export function NetworkBanner() {
  const [state, setState] = useState<NetState>(() =>
    typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'online'
  );
  const [checking, setChecking] = useState(false);
  const recoverTimerRef = useRef<number | null>(null);

  const clearRecoverTimer = () => {
    if (recoverTimerRef.current !== null) {
      window.clearTimeout(recoverTimerRef.current);
      recoverTimerRef.current = null;
    }
  };

  const showRecovered = () => {
    clearRecoverTimer();
    setState('recovered');
    recoverTimerRef.current = window.setTimeout(() => {
      recoverTimerRef.current = null;
      setState('online');
    }, 2800);
  };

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
      else showRecovered();
    } catch {
      setState('stream-offline');
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    const conn = (navigator as Navigator & { connection?: NetworkConnection }).connection;

    const evaluate = () => {
      if (!navigator.onLine) {
        clearRecoverTimer();
        setState((prev) => (prev === 'stream-offline' ? 'stream-offline' : 'offline'));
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
        if (prev === 'offline' || prev === 'stream-offline') {
          clearRecoverTimer();
          recoverTimerRef.current = window.setTimeout(() => {
            recoverTimerRef.current = null;
            setState('online');
          }, 2800);
          return 'recovered';
        }
        return prev;
      });
    };

    const onOffline = () => {
      clearRecoverTimer();
      setState((prev) => (prev === 'stream-offline' ? 'stream-offline' : 'offline'));
    };
    const onOnline = () => showRecovered();
    const onStreamOffline = () => {
      clearRecoverTimer();
      setState('stream-offline');
    };

    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    window.addEventListener(STREAM_OFFLINE_EVENT, onStreamOffline);
    conn?.addEventListener?.('change', evaluate);
    evaluate();

    return () => {
      clearRecoverTimer();
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
      window.removeEventListener(STREAM_OFFLINE_EVENT, onStreamOffline);
      conn?.removeEventListener?.('change', evaluate);
    };
  }, []);

  if (state === 'online') return null;

  if (state === 'recovered') {
    return (
      <div className="fixed left-1/2 top-[max(env(safe-area-inset-top,0px),1rem)] z-[95] -translate-x-1/2 flex items-center gap-2 rounded-full border border-emerald-500/40 bg-obsidian/95 px-4 py-1.5 text-xs font-medium text-emerald-300 shadow-lg backdrop-blur-xl">
        <Wifi className="h-3.5 w-3.5 shrink-0" />
        <span>Back online — ready to stream!</span>
      </div>
    );
  }

  if (state === 'slow') {
    return (
      <div className="fixed left-1/2 top-[max(env(safe-area-inset-top,0px),1rem)] z-[95] -translate-x-1/2 max-w-[92vw] flex items-center gap-2 rounded-full border border-amber-500/35 bg-obsidian/95 px-4 py-1.5 text-xs text-amber-200 shadow-lg backdrop-blur-xl">
        <Wifi className="h-3.5 w-3.5 shrink-0 animate-pulse" />
        <span className="truncate">Slow connection — keeping your music smooth</span>
      </div>
    );
  }

  // Non-blocking compact offline popup (never freezes the app while buffered audio keeps playing!)
  return (
    <div className="fixed left-1/2 top-[max(env(safe-area-inset-top,0px),1rem)] z-[95] -translate-x-1/2 max-w-[94vw] flex items-center gap-2.5 rounded-2xl border border-rose-500/40 bg-obsidian/95 px-3.5 py-2 text-xs text-rose-100 shadow-xl backdrop-blur-xl">
      <WifiOff className="h-4 w-4 shrink-0 text-rose-400" />
      <span className="leading-snug">
        {state === 'stream-offline'
          ? "Offline — can't stream from cloud right now"
          : "You're offline — check Wi-Fi or mobile data"}
      </span>
      <button
        type="button"
        onClick={() => void probeConnection()}
        disabled={checking}
        className="ml-1 inline-flex shrink-0 items-center gap-1 rounded-full border border-rose-400/35 bg-rose-500/20 px-2.5 py-1 text-[11px] font-medium text-rose-100 transition hover:bg-rose-500/30"
      >
        <RefreshCw className={`h-3 w-3 ${checking ? 'animate-spin' : ''}`} />
        Retry
      </button>
    </div>
  );
}
