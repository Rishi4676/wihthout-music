import { useEffect, useRef } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { DesktopSidebar } from './DesktopSidebar';
import { MobileBottomNav } from './MobileBottomNav';
import { BottomPlayer } from '@/components/player/BottomPlayer';
import { ExpandedPlayer } from '@/components/player/ExpandedPlayer';
import { QueueDrawer } from '@/components/player/QueueDrawer';
import { WithoutLogo } from '@/components/common/WithoutLogo';
import { DriveConnectPrompt } from '@/components/common/DriveConnectPrompt';
import { usePlayer } from '@/contexts/PlayerContext';
import { cn } from '@/utils/cn';

const MOBILE_TOP_TABS = [
  { label: 'SONGS', to: '/songs' },
  { label: 'ALBUMS', to: '/albums' },
  { label: 'ARTISTS', to: '/artists' },
  { label: 'PLAYLIST', to: '/playlists' },
  { label: 'GENRES', to: '/genres' },
  { label: 'SETTINGS', to: '/settings' },
];

export function AppShell() {
  const { currentSong } = usePlayer();
  const location = useLocation();
  const navigate = useNavigate();
  const restoredTabRef = useRef(false);

  // Restore last visited tab once on launch when enabled in Settings
  useEffect(() => {
    if (restoredTabRef.current) return;
    restoredTabRef.current = true;
    try {
      const remember = localStorage.getItem('without_remember_last_tab') === 'true';
      const last = localStorage.getItem('without_last_tab');
      if (remember && location.pathname === '/' && last && MOBILE_TOP_TABS.some((t) => t.to === last)) {
        navigate(last, { replace: true });
      }
    } catch {
      // Ignore storage errors
    }
  }, [location.pathname, navigate]);

  useEffect(() => {
    try {
      const remember = localStorage.getItem('without_remember_last_tab') === 'true';
      if (remember && MOBILE_TOP_TABS.some((t) => t.to === location.pathname)) {
        localStorage.setItem('without_last_tab', location.pathname);
      }
    } catch {
      // Ignore storage errors
    }
  }, [location.pathname]);

  return (
    <div className="relative flex h-[100dvh] w-full overflow-hidden bg-void text-white">
      <DesktopSidebar />

      <div className="relative flex flex-1 flex-col overflow-hidden ambient-mesh">
        {/* Compact mobile top bar + scrollable section tabs */}
        <header className="shrink-0 border-b border-white/[0.06] bg-obsidian/90 backdrop-blur-xl safe-area-top lg:hidden">
          <div className="flex h-12 items-center justify-between px-4">
            <WithoutLogo size="sm" />
            <span className="text-[10px] uppercase tracking-[0.2em] text-zinc-500">Cloud Player</span>
          </div>
          <nav
            className="flex items-center gap-1 overflow-x-auto px-2 no-scrollbar"
            aria-label="Library tabs"
          >
            {MOBILE_TOP_TABS.map((tab) => (
              <NavLink
                key={tab.to}
                to={tab.to}
                className={({ isActive }) =>
                  cn(
                    'relative shrink-0 px-3.5 py-2.5 text-[11px] font-semibold tracking-[0.12em] transition-colors',
                    isActive ? 'text-violet-300' : 'text-zinc-400 hover:text-zinc-100'
                  )
                }
              >
                {({ isActive }) => (
                  <>
                    {tab.label}
                    {isActive && (
                      <span className="absolute bottom-0 left-2 right-2 h-[2px] rounded-full bg-brand-gradient" />
                    )}
                  </>
                )}
              </NavLink>
            ))}
          </nav>
        </header>

        <main
          className={`flex-1 overflow-y-auto px-4 py-4 md:px-8 md:py-7 ${
            currentSong ? 'pb-44 lg:pb-32' : 'pb-24 lg:pb-12'
          }`}
        >
          <div className="mx-auto w-full max-w-6xl">
            <Outlet />
          </div>
        </main>
      </div>

      <BottomPlayer />
      <MobileBottomNav />
      <QueueDrawer />
      <ExpandedPlayer />
      <DriveConnectPrompt />
    </div>
  );
}
