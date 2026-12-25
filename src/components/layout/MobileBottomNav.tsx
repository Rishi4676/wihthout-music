import { NavLink } from 'react-router-dom';
import { Home, Library, ListMusic, UploadCloud, User } from 'lucide-react';
import { cn } from '@/utils/cn';

const ITEMS = [
  { label: 'Home', to: '/', icon: Home, end: true },
  { label: 'Library', to: '/library', icon: Library },
  { label: 'Playlists', to: '/playlists', icon: ListMusic },
  { label: 'Upload', to: '/upload', icon: UploadCloud },
  { label: 'Profile', to: '/profile', icon: User },
];

export function MobileBottomNav() {
  return (
    <nav
      className="fixed bottom-0 left-0 right-0 z-40 flex items-center justify-around border-t border-white/[0.08] bg-obsidian/95 backdrop-blur-xl px-2 pt-1.5 safe-area-bottom lg:hidden"
      aria-label="Mobile navigation"
    >
      {ITEMS.map((item) => (
        <NavLink
          key={item.to}
          to={item.to}
          end={item.end}
          className={({ isActive }) =>
            cn(
              'flex h-[52px] flex-col items-center justify-center gap-1 rounded-xl px-3 text-[11px] font-medium transition-colors',
              isActive ? 'text-violet-300' : 'text-zinc-500 hover:text-zinc-200'
            )
          }
        >
          <item.icon className="h-5 w-5" />
          <span>{item.label}</span>
        </NavLink>
      ))}
    </nav>
  );
}
