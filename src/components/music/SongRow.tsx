import {
  ArrowDown,
  ArrowUp,
  CheckSquare,
  Heart,
  ListPlus,
  MoreVertical,
  Pause,
  Pencil,
  Play,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { usePlayer } from '@/contexts/PlayerContext';
import { useAuth } from '@/contexts/AuthContext';
import { fetchStreamUrlCached } from '@/services/music/streamUrlCache';
import { isGdriveKey } from '@/services/storage/googleDriveService';
import { ArtworkImage } from '@/components/common/ArtworkImage';
import { formatBytes, formatTrackDuration } from '@/utils/format';
import { cn } from '@/utils/cn';
import type { Song } from '@/types';

interface SongRowProps {
  song: Song;
  index?: number;
  queueContext?: Song[];
  showSize?: boolean;
  onFavorite?: (song: Song) => void;
  onEdit?: (song: Song) => void;
  onAddToPlaylist?: (song: Song) => void;
  onDelete?: (song: Song) => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  onRemoveFromPlaylist?: () => void;
  onMark?: (song: Song) => void;
  selected?: boolean;
  onToggleSelect?: (songId: string) => void;
  extraActions?: React.ReactNode;
}

interface MenuPosition {
  top: number;
  left: number;
  isMobile: boolean;
}

export const SongRow = memo(function SongRow({
  song,
  index,
  queueContext,
  showSize = false,
  onFavorite,
  onEdit,
  onAddToPlaylist,
  onDelete,
  onMoveUp,
  onMoveDown,
  onRemoveFromPlaylist,
  onMark,
  selected,
  onToggleSelect,
  extraActions,
}: SongRowProps) {
  const { currentSong, isPlaying, playSong, togglePlay, addToQueue } = usePlayer();
  const { getIdToken } = useAuth();
  const [menuPos, setMenuPos] = useState<MenuPosition | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const isCurrent = currentSong?.songId === song.songId;

  const warmTrack = () => {
    if (song.storageProvider === 'gdrive' || isGdriveKey(song.r2ObjectKey)) return;
    void fetchStreamUrlCached(song.songId, getIdToken).catch(() => undefined);
  };

  const handlePlay = () => {
    if (isCurrent) {
      void togglePlay();
    } else {
      void playSong(song, queueContext);
    }
  };

  const closeMenu = useCallback(() => setMenuPos(null), []);

  const toggleMenu = useCallback((e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (menuPos) {
      setMenuPos(null);
      return;
    }
    const isMobile = window.innerWidth < 640;
    if (isMobile) {
      setMenuPos({ top: 0, left: 0, isMobile: true });
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const menuWidth = 224;
    const estHeight = 280;
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < estHeight && rect.top > estHeight;
    const top = openUp
      ? Math.max(12, rect.top - estHeight - 6)
      : Math.min(window.innerHeight - estHeight - 12, rect.bottom + 6);
    const left = Math.max(12, Math.min(window.innerWidth - menuWidth - 12, rect.right - menuWidth));
    setMenuPos({ top, left, isMobile: false });
  }, [menuPos]);

  useEffect(() => {
    if (!menuPos) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') closeMenu();
    };
    const onScrollOrResize = () => {
      if (!menuPos.isMobile) closeMenu();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [menuPos, closeMenu]);

  const subtitleAlbum = song.album && song.album !== 'Single' ? song.album : null;

  const menuActions = menuPos ? (
    <div className="space-y-0.5">
      <button
        type="button"
        onClick={() => {
          addToQueue(song);
          closeMenu();
        }}
        className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm sm:text-xs text-zinc-100 transition hover:bg-white/[0.08]"
      >
        <ListPlus className="h-4 w-4 sm:h-3.5 sm:w-3.5 text-zinc-400 shrink-0" />
        Add to Queue
      </button>
      {onFavorite && (
        <button
          type="button"
          onClick={() => {
            onFavorite(song);
            closeMenu();
          }}
          className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm sm:text-xs text-zinc-100 transition hover:bg-white/[0.08]"
        >
          <Heart
            className={cn(
              'h-4 w-4 sm:h-3.5 sm:w-3.5 shrink-0',
              song.isFavorite ? 'fill-current text-violet-400' : 'text-zinc-400'
            )}
          />
          {song.isFavorite ? 'Remove Favourite' : 'Add to Favourites'}
        </button>
      )}
      {onAddToPlaylist && (
        <button
          type="button"
          onClick={() => {
            onAddToPlaylist(song);
            closeMenu();
          }}
          className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm sm:text-xs text-zinc-100 transition hover:bg-white/[0.08]"
        >
          <Plus className="h-4 w-4 sm:h-3.5 sm:w-3.5 text-zinc-400 shrink-0" />
          Add to Playlist
        </button>
      )}
      {onMoveUp && (
        <button
          type="button"
          onClick={() => {
            onMoveUp();
            closeMenu();
          }}
          className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm sm:text-xs text-zinc-100 transition hover:bg-white/[0.08]"
        >
          <ArrowUp className="h-4 w-4 sm:h-3.5 sm:w-3.5 text-zinc-400 shrink-0" />
          Move Up
        </button>
      )}
      {onMoveDown && (
        <button
          type="button"
          onClick={() => {
            onMoveDown();
            closeMenu();
          }}
          className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm sm:text-xs text-zinc-100 transition hover:bg-white/[0.08]"
        >
          <ArrowDown className="h-4 w-4 sm:h-3.5 sm:w-3.5 text-zinc-400 shrink-0" />
          Move Down
        </button>
      )}
      {onEdit && (
        <button
          type="button"
          onClick={() => {
            onEdit(song);
            closeMenu();
          }}
          className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm sm:text-xs text-zinc-100 transition hover:bg-white/[0.08]"
        >
          <Pencil className="h-4 w-4 sm:h-3.5 sm:w-3.5 text-zinc-400 shrink-0" />
          Edit Info &amp; Cover
        </button>
      )}
      {onMark && (
        <button
          type="button"
          onClick={() => {
            onMark(song);
            closeMenu();
          }}
          className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm sm:text-xs text-zinc-100 transition hover:bg-white/[0.08]"
        >
          <CheckSquare className="h-4 w-4 sm:h-3.5 sm:w-3.5 text-zinc-400 shrink-0" />
          Mark
        </button>
      )}
      {onRemoveFromPlaylist && (
        <button
          type="button"
          onClick={() => {
            onRemoveFromPlaylist();
            closeMenu();
          }}
          className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm sm:text-xs text-amber-300 transition hover:bg-amber-500/10"
        >
          <X className="h-4 w-4 sm:h-3.5 sm:w-3.5 shrink-0" />
          Remove from Playlist
        </button>
      )}
      {onDelete && (
        <button
          type="button"
          onClick={() => {
            onDelete(song);
            closeMenu();
          }}
          className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm sm:text-xs text-rose-400 transition hover:bg-rose-500/10"
        >
          <Trash2 className="h-4 w-4 sm:h-3.5 sm:w-3.5 shrink-0" />
          Delete from Cloud
        </button>
      )}
    </div>
  ) : null;

  return (
    <>
      <div
        onMouseEnter={warmTrack}
        onPointerDown={warmTrack}
        className={cn(
          'cv-row group relative flex items-center gap-2.5 sm:gap-3 rounded-xl px-2.5 py-2 sm:px-3 sm:py-2.5 transition-colors',
          isCurrent
            ? 'bg-violet-500/12 border border-violet-500/25'
            : 'border border-transparent hover:bg-white/[0.04]'
        )}
      >
        {onToggleSelect && (
          <input
            type="checkbox"
            checked={Boolean(selected)}
            onChange={() => onToggleSelect(song.songId)}
            className="h-4 w-4 shrink-0 rounded border-white/20 bg-obsidian accent-violet-500"
            aria-label={`Select ${song.title}`}
          />
        )}

        {/* Index / play trigger (desktop/tablet only so mobile song title gets full width!) */}
        <button
          type="button"
          onClick={handlePlay}
          className="hidden sm:flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-xs text-zinc-500 transition hover:bg-violet-500/20 hover:text-white"
          aria-label={isCurrent && isPlaying ? `Pause ${song.title}` : `Play ${song.title}`}
        >
          {isCurrent && isPlaying ? (
            <Pause className="h-4 w-4 fill-current text-violet-300" />
          ) : (
            <>
              <span className={cn('group-hover:hidden', isCurrent && 'text-violet-300 font-semibold')}>
                {index !== undefined ? index + 1 : <Play className="h-3.5 w-3.5 fill-current" />}
              </span>
              <Play className="hidden h-3.5 w-3.5 fill-current text-white group-hover:block" />
            </>
          )}
        </button>

        {/* Artwork + full-width title & metadata */}
        <button
          type="button"
          onClick={handlePlay}
          className="flex min-w-0 flex-1 items-center gap-3 text-left"
        >
          <div className="relative h-11 w-11 shrink-0 overflow-hidden rounded-lg sm:h-10 sm:w-10">
            <ArtworkImage
              objectKey={song.artworkObjectKey}
              song={song}
              alt={song.title}
              fallbackText={song.album || song.title}
              className="h-full w-full"
            />
            {isCurrent && isPlaying && (
              <div className="flex sm:hidden absolute inset-0 items-center justify-center bg-black/50">
                <Pause className="h-4 w-4 fill-current text-violet-300" />
              </div>
            )}
          </div>

          <div className="min-w-0 flex-1">
            <p
              className={cn(
                'truncate text-[14px] font-medium leading-snug',
                isCurrent ? 'text-violet-300' : 'text-white'
              )}
            >
              {song.title}
            </p>
            <p className="mt-0.5 truncate text-xs text-zinc-400">
              <span className="sm:hidden tabular-nums text-zinc-500">
                {formatTrackDuration(song.duration)} ·{' '}
              </span>
              {song.artist || 'Unknown Artist'}
              {subtitleAlbum ? (
                <span className="md:hidden text-zinc-500"> · {subtitleAlbum}</span>
              ) : null}
            </p>
          </div>
        </button>

        {/* Album / Movie column (desktop) */}
        <div className="hidden md:block w-44 shrink-0 truncate text-xs text-zinc-400">
          {song.album || 'Single'}
        </div>

        {/* Size optional (desktop) */}
        {showSize && (
          <div className="hidden lg:block w-24 shrink-0 text-right text-xs tabular-nums text-zinc-500">
            {formatBytes(song.fileSize, 1)}
          </div>
        )}

        {/* Duration (tablet/desktop; shown inline on mobile subtitle) */}
        <span className="hidden sm:block w-12 shrink-0 text-right text-xs tabular-nums text-zinc-500">
          {formatTrackDuration(song.duration)}
        </span>

        {/* Quick Favorite (desktop/tablet; inside menu on mobile so title never squishes) */}
        {onFavorite && (
          <button
            type="button"
            onClick={() => onFavorite(song)}
            className={cn(
              'hidden sm:inline-flex rounded-lg p-1.5 transition hover:bg-white/5',
              song.isFavorite
                ? 'text-violet-400'
                : 'text-zinc-500 opacity-70 hover:opacity-100 hover:text-zinc-200'
            )}
            aria-label={song.isFavorite ? 'Remove favourite' : 'Add favourite'}
          >
            <Heart className={cn('h-4 w-4', song.isFavorite && 'fill-current')} />
          </button>
        )}

        {/* Quick Delete (desktop/tablet; inside ⋮ menu on mobile) */}
        {onDelete && (
          <button
            type="button"
            onClick={() => onDelete(song)}
            className="hidden sm:inline-flex rounded-lg p-1.5 text-zinc-500 opacity-60 transition hover:bg-rose-500/10 hover:text-rose-400 group-hover:opacity-100"
            aria-label={`Delete ${song.title}`}
            title="Delete song from cloud"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        )}

        {extraActions}

        {/* Context menu trigger (⋮) */}
        <button
          ref={triggerRef}
          type="button"
          onClick={toggleMenu}
          className={cn(
            'shrink-0 rounded-lg p-2 transition hover:bg-white/10 hover:text-white',
            menuPos ? 'bg-white/10 text-white' : 'text-zinc-300'
          )}
          aria-label="More options"
          aria-expanded={Boolean(menuPos)}
        >
          <MoreVertical className="h-4 w-4" />
        </button>
      </div>

      {/* Portal menu: NEVER clipped by .cv-row, overflow-hidden, or neighboring songs! */}
      {menuPos &&
        createPortal(
          <div className="fixed inset-0 z-[120]" role="dialog" aria-label={`Options for ${song.title}`}>
            {/* Backdrop dismiss */}
            <div
              className={cn(
                'fixed inset-0',
                menuPos.isMobile ? 'bg-black/65 backdrop-blur-[2px]' : 'bg-transparent'
              )}
              onClick={closeMenu}
            />

            {menuPos.isMobile ? (
              /* Mobile Bottom Sheet */
              <div className="fixed bottom-0 left-0 right-0 z-[121] rounded-t-3xl border-t border-white/10 bg-charcoal-elevated px-4 pb-[max(env(safe-area-inset-bottom,0px),1rem)] pt-3 shadow-surface">
                <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-white/20" />
                <div className="mb-3 flex items-center gap-3 border-b border-white/[0.07] pb-3">
                  <ArtworkImage
                    objectKey={song.artworkObjectKey}
                    song={song}
                    eager
                    alt={song.title}
                    fallbackText={song.album || song.title}
                    className="h-12 w-12 shrink-0 rounded-xl"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-white">{song.title}</p>
                    <p className="truncate text-xs text-zinc-400">
                      {song.artist}
                      {subtitleAlbum ? ` · ${subtitleAlbum}` : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={closeMenu}
                    className="rounded-xl p-2 text-zinc-400 hover:bg-white/5 hover:text-white"
                    aria-label="Close menu"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                {menuActions}
              </div>
            ) : (
              /* Desktop / Tablet Smart-Positioned Popover */
              <div
                style={{ top: `${menuPos.top}px`, left: `${menuPos.left}px` }}
                className="fixed z-[121] w-56 rounded-2xl border border-white/12 bg-charcoal-elevated/98 p-1.5 shadow-surface backdrop-blur-xl"
              >
                {menuActions}
              </div>
            )}
          </div>,
          document.body
        )}
    </>
  );
});
