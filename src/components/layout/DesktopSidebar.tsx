import { useMemo } from 'react';
import { NavLink } from 'react-router-dom';
import {
  Clock,
  Disc3,
  HardDrive,
  Heart,
  Home,
  Library,
  ListMusic,
  Mic2,
  Music2,
  Settings,
  Tag,
  UploadCloud,
} from 'lucide-react';
import { WithoutLogo } from '@/components/common/WithoutLogo';
import { useAuth } from '@/contexts/AuthContext';
import { useLibrary } from '@/contexts/LibraryContext';
import { useUploadStatus } from '@/contexts/UploadContext';
import { isGdriveKey } from '@/services/storage/googleDriveService';
import { formatBytes } from '@/utils/format';
import { R2_FREE_TIER_TARGET_BYTES } from '@/utils/constants';
import { cn } from '@/utils/cn';

const MAIN_NAV = [
  { label: 'Home', to: '/', icon: Home, end: true },
  { label: 'My Library', to: '/library', icon: Library },
  { label: 'Songs', to: '/songs', icon: Music2 },
  { label: 'Albums', to: '/albums', icon: Disc3 },
  { label: 'Artists', to: '/artists', icon: Mic2 },
  { label: 'Playlists', to: '/playlists', icon: ListMusic },
  { label: 'Genres', to: '/genres', icon: Tag },
  { label: 'Favourites', to: '/favorites', icon: Heart },
  { label: 'Recently Played', to: '/history', icon: Clock },
];

const SYSTEM_NAV = [
  { label: 'Upload Music', to: '/upload', icon: UploadCloud },
  { label: 'Cloud Storage', to: '/storage', icon: HardDrive },
  { label: 'Settings', to: '/settings', icon: Settings },
];

export function DesktopSidebar() {
  const { profile } = useAuth();
  const { songs } = useLibrary();
  const { isUploading } = useUploadStatus();
  const used = profile?.storageUsed ?? 0;
  const quota = profile?.storageQuota || R2_FREE_TIER_TARGET_BYTES;
  const pct = Math.min(100, quota > 0 ? (used / quota) * 100 : 0);

  const driveBytes = useMemo(() => {
    let total = 0;
    for (const s of songs) {
      if (s.storageProvider === 'gdrive' || isGdriveKey(s.r2ObjectKey)) {
        total += s.fileSize || 0;
      }
    }
    return total;
  }, [songs]);

  return (
    <aside className="hidden lg:flex w-64 shrink-0 flex-col border-r border-white/[0.06] bg-obsidian/90 px-4 py-6">
      <NavLink to="/" className="px-2 focus:outline-none">
        <WithoutLogo size="md" />
        <p className="mt-1.5 pl-12 text-[10px] uppercase tracking-[0.2em] text-zinc-500">
          Your space. Everywhere.
        </p>
      </NavLink>

      <nav className="mt-8 flex-1 space-y-6 overflow-y-auto pr-1" aria-label="Primary navigation">
        <div className="space-y-1">
          {MAIN_NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) =>
                cn(
                  'group flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-all duration-150',
                  isActive
                    ? 'bg-gradient-to-r from-violet-500/20 to-blue-500/10 text-white border border-violet-500/25 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]'
                    : 'border border-transparent text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-100'
                )
              }
            >
              {({ isActive }) => (
                <>
                  <item.icon
                    className={cn(
                      'h-[18px] w-[18px] shrink-0 transition-colors',
                      isActive ? 'text-violet-300' : 'text-zinc-500 group-hover:text-zinc-300'
                    )}
                  />
                  <span className="truncate">{item.label}</span>
                </>
              )}
            </NavLink>
          ))}
        </div>

        <div className="border-t border-white/[0.06] pt-5 space-y-1">
          <p className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-[0.18em] text-zinc-500">
            Cloud
          </p>
          {SYSTEM_NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              className={({ isActive }) =>
                cn(
                  'group flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-all duration-150',
                  isActive
                    ? 'bg-gradient-to-r from-violet-500/20 to-blue-500/10 text-white border border-violet-500/25'
                    : 'border border-transparent text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-100'
                )
              }
            >
              {({ isActive }) => (
                <>
                  <item.icon
                    className={cn(
                      'h-[18px] w-[18px] shrink-0 transition-colors',
                      isActive ? 'text-violet-300' : 'text-zinc-500 group-hover:text-zinc-300'
                    )}
                  />
                  <span className="truncate flex-1">{item.label}</span>
                  {item.to === '/upload' && isUploading && (
                    <span className="h-2 w-2 rounded-full bg-violet-400 animate-pulse" />
                  )}
                </>
              )}
            </NavLink>
          ))}
        </div>
      </nav>

      {/* Cloud Storage Snapshot (B2 + Google Drive) */}
      <NavLink
        to="/storage"
        className="mt-4 rounded-2xl border border-white/[0.07] bg-charcoal/80 p-3.5 transition hover:border-violet-500/30"
      >
        <div className="flex items-center justify-between text-xs">
          <span className="font-medium text-zinc-300">Private Cloud</span>
          <span className="text-zinc-400">{formatBytes(used + driveBytes, 1)}</span>
        </div>
        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
          <div
            className="h-full rounded-full bg-brand-gradient transition-all duration-500"
            style={{ width: `${Math.max(pct > 0 ? 2 : driveBytes > 0 ? 4 : 0, pct)}%` }}
          />
        </div>
        <p className="mt-2 text-[11px] text-zinc-400 truncate">
          Drive: {formatBytes(driveBytes, 1)} · B2: {formatBytes(used, 1)} / {formatBytes(quota, 0)}
        </p>
      </NavLink>
    </aside>
  );
}
