import {
  ArrowDown,
  ArrowUp,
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
import { memo, useState } from 'react';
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
  selected?: boolean;
  onToggleSelect?: (songId: string) => void;
  extraActions?: React.ReactNode;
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
  selected,
  onToggleSelect,
  extraActions,
}: SongRowProps) {
  const { currentSong, isPlaying, playSong, togglePlay, addToQueue } = usePlayer();
  const { getIdToken } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);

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

  return (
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
          </p>
        </div>
      </button>

      {/* Album column (desktop) */}
      <div className="hidden md:block w-40 shrink-0 truncate text-xs text-zinc-500">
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

      {/* Context menu (⋮) */}
      <div className="relative shrink-0">
        <button
          type="button"
          onClick={() => setMenuOpen((prev) => !prev)}
          onBlur={() => window.setTimeout(() => setMenuOpen(false), 180)}
          className="rounded-lg p-2 text-zinc-300 transition hover:bg-white/10 hover:text-white"
          aria-label="More options"
        >
          <MoreVertical className="h-4 w-4" />
        </button>

        {menuOpen && (
          <div className="absolute right-0 top-10 z-50 w-52 rounded-xl border border-white/10 bg-charcoal-elevated p-1.5 shadow-surface">
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                addToQueue(song);
                setMenuOpen(false);
              }}
              className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs text-zinc-200 hover:bg-white/5"
            >
              <ListPlus className="h-3.5 w-3.5 text-zinc-400" />
              Add to Queue
            </button>
            {onFavorite && (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onFavorite(song);
                  setMenuOpen(false);
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs text-zinc-200 hover:bg-white/5"
              >
                <Heart
                  className={cn(
                    'h-3.5 w-3.5',
                    song.isFavorite ? 'fill-current text-violet-400' : 'text-zinc-400'
                  )}
                />
                {song.isFavorite ? 'Remove Favourite' : 'Add to Favourites'}
              </button>
            )}
            {onAddToPlaylist && (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onAddToPlaylist(song);
                  setMenuOpen(false);
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs text-zinc-200 hover:bg-white/5"
              >
                <Plus className="h-3.5 w-3.5 text-zinc-400" />
                Add to Playlist
              </button>
            )}
            {onMoveUp && (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onMoveUp();
                  setMenuOpen(false);
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs text-zinc-200 hover:bg-white/5"
              >
                <ArrowUp className="h-3.5 w-3.5 text-zinc-400" />
                Move Up
              </button>
            )}
            {onMoveDown && (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onMoveDown();
                  setMenuOpen(false);
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs text-zinc-200 hover:bg-white/5"
              >
                <ArrowDown className="h-3.5 w-3.5 text-zinc-400" />
                Move Down
              </button>
            )}
            {onEdit && (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onEdit(song);
                  setMenuOpen(false);
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs text-zinc-200 hover:bg-white/5"
              >
                <Pencil className="h-3.5 w-3.5 text-zinc-400" />
                Edit Info &amp; Cover
              </button>
            )}
            {onRemoveFromPlaylist && (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onRemoveFromPlaylist();
                  setMenuOpen(false);
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs text-amber-300 hover:bg-amber-500/10"
              >
                <X className="h-3.5 w-3.5" />
                Remove from Playlist
              </button>
            )}
            {onDelete && (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onDelete(song);
                  setMenuOpen(false);
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs text-rose-400 hover:bg-rose-500/10"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete from Cloud
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
});
