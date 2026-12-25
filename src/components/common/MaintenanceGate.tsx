import { useCallback, useEffect, useState } from 'react';
import { Loader2, RefreshCw, Wrench } from 'lucide-react';
import { WithoutLogo } from './WithoutLogo';
import { usePlayer } from '@/contexts/PlayerContext';
import { API_BASE_URL } from '@/utils/constants';

const CHECK_INTERVAL_MS = 60_000;

export function MaintenanceGate({ children }: { children: React.ReactNode }) {
  const { stopPlayback } = usePlayer();
  const [maintenance, setMaintenance] = useState(false);
  const [message, setMessage] = useState(
    'WITHOUT is currently updating. Music playback is paused briefly — please check back in a moment.'
  );
  const [checking, setChecking] = useState(false);

  const checkStatus = useCallback(
    async (manual = false) => {
      if (manual) setChecking(true);
      try {
        const res = await fetch(`${API_BASE_URL}/health`, { cache: 'no-store' });
        if (!res.ok) return;
        const data = (await res.json()) as {
          maintenance?: boolean;
          maintenanceMessage?: string | null;
        };
        if (data.maintenance) {
          stopPlayback();
          setMaintenance(true);
          if (data.maintenanceMessage) setMessage(data.maintenanceMessage);
        } else {
          setMaintenance(false);
        }
      } catch {
        // Ignore transient offline errors so cached app shell stays usable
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

  return (
    <div className="flex min-h-[100dvh] w-full flex-col items-center justify-center bg-void px-6 text-center ambient-mesh">
      <WithoutLogo size="lg" />
      <div className="mt-8 w-full max-w-md rounded-3xl border border-violet-500/25 bg-charcoal/85 p-8 backdrop-blur-xl shadow-surface">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-500/15 text-amber-300">
          <Wrench className="h-7 w-7" />
        </div>
        <h1 className="mt-5 font-display text-2xl font-semibold text-white">
          App Under Maintenance
        </h1>
        <p className="mt-2.5 text-sm leading-relaxed text-zinc-400">{message}</p>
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
