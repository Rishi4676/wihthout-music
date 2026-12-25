import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import {
  ChevronRight,
  Clock,
  Download,
  HardDrive,
  Heart,
  ListMusic,
  LogOut,
  Settings,
} from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useLibrary } from '@/contexts/LibraryContext';
import { isGdriveKey } from '@/services/storage/googleDriveService';
import { formatBytes } from '@/utils/format';
import { R2_FREE_TIER_TARGET_BYTES } from '@/utils/constants';

export function ProfilePage() {
  const { user, profile, logout } = useAuth();
  const { songs, playlists, favoriteSongs } = useLibrary();

  const name = profile?.displayName || user?.displayName || 'Listener';
  const initials = name
    .split(/\s+/)
    .map((s) => s[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
  const used = profile?.storageUsed ?? 0;
  const quota = profile?.storageQuota || R2_FREE_TIER_TARGET_BYTES;

  const driveBytes = useMemo(() => {
    let total = 0;
    for (const s of songs) {
      if (s.storageProvider === 'gdrive' || isGdriveKey(s.r2ObjectKey)) {
        total += s.fileSize || 0;
      }
    }
    return total;
  }, [songs]);

  const links = [
    { label: 'Playlists', to: '/playlists', icon: ListMusic, meta: `${playlists.length}` },
    { label: 'Favourites', to: '/favorites', icon: Heart, meta: `${favoriteSongs.length}` },
    { label: 'Recently Played', to: '/history', icon: Clock, meta: '' },
    { label: 'Cloud Storage', to: '/storage', icon: HardDrive, meta: formatBytes(used + driveBytes, 1) },
    { label: 'Android App & Updates', to: '/download', icon: Download, meta: 'Latest' },
    { label: 'Settings', to: '/settings', icon: Settings, meta: '' },
  ];

  return (
    <div className="space-y-6 max-w-2xl">
      <div className="flex items-center gap-4 rounded-3xl border border-white/[0.08] bg-charcoal/80 p-6">
        <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl bg-brand-gradient font-display text-xl font-bold text-white shadow-glow">
          {initials || 'W'}
        </div>
        <div className="min-w-0 flex-1">
          <h1 className="truncate font-display text-2xl font-semibold text-white">{name}</h1>
          <p className="truncate text-xs text-zinc-400">{user?.email}</p>
          <p className="mt-1 text-xs text-violet-300">
            {songs.length} tracks · Drive: {formatBytes(driveBytes, 1)} · B2: {formatBytes(used, 1)} / {formatBytes(quota, 0)}
          </p>
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-white/[0.07] bg-charcoal/70 divide-y divide-white/[0.05]">
        {links.map((item) => (
          <Link
            key={item.to}
            to={item.to}
            className="flex items-center justify-between gap-3 px-4 py-3.5 transition hover:bg-white/[0.04]"
          >
            <div className="flex items-center gap-3">
              <item.icon className="h-5 w-5 text-violet-400" />
              <span className="text-sm font-medium text-white">{item.label}</span>
            </div>
            <div className="flex items-center gap-2 text-xs text-zinc-500">
              {item.meta && <span>{item.meta}</span>}
              <ChevronRight className="h-4 w-4" />
            </div>
          </Link>
        ))}
      </div>

      <button
        type="button"
        onClick={() => void logout()}
        className="flex w-full items-center justify-center gap-2 rounded-2xl border border-rose-500/25 bg-rose-500/10 py-3 text-sm font-medium text-rose-300 hover:bg-rose-500/20"
      >
        <LogOut className="h-4 w-4" />
        Sign Out
      </button>
    </div>
  );
}
