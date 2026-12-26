import { Heart, Pause, Play } from 'lucide-react';
import { usePlayer } from '@/contexts/PlayerContext';
import { useAuth } from '@/contexts/AuthContext';
import { fetchStreamUrlCached } from '@/services/music/streamUrlCache';
import { isGdriveKey } from '@/services/storage/googleDriveService';
import { ArtworkImage } from '@/components/common/ArtworkImage';
import { cn } from '@/utils/cn';
import type { Song } from '@/types';

interface SongCardProps {
  song: Song;
  queueContext?: Song[];
  onFavorite?: (song: Song) => void;
}

export function SongCard({ song, queueContext, onFavorite }: SongCardProps) {
  const { currentSong, isPlaying, playSong, togglePlay } = usePlayer();
  const { getIdToken } = useAuth();
  const isCurrent = currentSong?.songId === song.songId;

  const warmTrack = () => {
    if (song.storageProvider === 'gdrive' || isGdriveKey(song.r2ObjectKey)) return;
    void fetchStreamUrlCached(song.songId, getIdToken).catch(() => undefined);
  };

  const handlePlay = () => {
    if (isCurrent) void togglePlay();
    else void playSong(song, queueContext);
  };

  return (
    <div
      onMouseEnter={warmTrack}
      onPointerDown={warmTrack}
      className="surface-card group relative flex flex-col rounded-2xl p-3"
    >
      <div className="relative aspect-square w-full overflow-hidden rounded-xl">
        <ArtworkImage
          objectKey={song.artworkObjectKey}
          song={song}
          alt={song.title}
          fallbackText={song.album || song.title}
          className="h-full w-full transition-transform duration-300 group-hover:scale-105"
        />
        <button
          type="button"
          onClick={handlePlay}
          className={cn(
            'absolute bottom-2.5 right-2.5 flex h-10 w-10 items-center justify-center rounded-full bg-brand-gradient text-white shadow-glow transition-all duration-200',
            isCurrent && isPlaying
              ? 'opacity-100 scale-100'
              : 'opacity-95 sm:translate-y-2 sm:opacity-0 sm:group-hover:translate-y-0 sm:group-hover:opacity-100'
          )}
          aria-label={isCurrent && isPlaying ? `Pause ${song.title}` : `Play ${song.title}`}
        >
          {isCurrent && isPlaying ? (
            <Pause className="h-4 w-4 fill-current" />
          ) : (
            <Play className="h-4 w-4 fill-current translate-x-[1px]" />
          )}
        </button>
      </div>

      <div className="mt-3 flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className={cn('truncate text-sm font-medium', isCurrent ? 'text-violet-300' : 'text-white')}>
            {song.title}
          </p>
          <p className="mt-0.5 truncate text-xs text-zinc-400">{song.artist}</p>
        </div>
        {onFavorite && (
          <button
            type="button"
            onClick={() => onFavorite(song)}
            className={cn(
              'shrink-0 rounded-lg p-1 transition hover:bg-white/5',
              song.isFavorite ? 'text-violet-400' : 'text-zinc-600 hover:text-zinc-300'
            )}
            aria-label="Toggle favourite"
          >
            <Heart className={cn('h-3.5 w-3.5', song.isFavorite && 'fill-current')} />
          </button>
        )}
      </div>
    </div>
  );
}
