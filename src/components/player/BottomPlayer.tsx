import { useEffect, useState } from 'react';
import {
  Heart,
  ListMusic,
  Loader2,
  Maximize2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { usePlayer, usePlayerTime } from '@/contexts/PlayerContext';
import { useAuth } from '@/contexts/AuthContext';
import { useLibrary } from '@/contexts/LibraryContext';
import { useToast } from '@/contexts/ToastContext';
import { toggleSongFavorite } from '@/services/firestore/db';
import {
  getResolvedSongMeta,
  queueSongMetadataResolution,
  subscribeResolvedMeta,
} from '@/services/storage/songMetadataResolver';
import { ArtworkImage } from '@/components/common/ArtworkImage';
import { formatDuration } from '@/utils/format';
import { cn } from '@/utils/cn';

export function BottomPlayer() {
  const { user } = useAuth();
  const { songMap } = useLibrary();
  const toast = useToast();
  const {
    currentSong,
    currentArtworkUrl,
    isPlaying,
    isBuffering,
    isRefreshingUrl,
    volume,
    muted,
    shuffle,
    repeatMode,
    isQueueOpen,
    togglePlay,
    playNext,
    playPrevious,
    seek,
    setVolume,
    toggleMute,
    toggleShuffle,
    cycleRepeatMode,
    setExpanded,
    setQueueOpen,
  } = usePlayer();
  const { currentTime, duration } = usePlayerTime();
  const [metaRev, setMetaRev] = useState(0);

  useEffect(() => {
    if (!currentSong) return;
    queueSongMetadataResolution([currentSong], 1);
    return subscribeResolvedMeta(() => setMetaRev((v) => v + 1));
  }, [currentSong?.songId]);

  if (!currentSong) return null;

  const liveSong = songMap.get(currentSong.songId) || currentSong;
  void metaRev;
  const resolvedMeta = getResolvedSongMeta(liveSong);
  const effectiveDuration = duration > 0 ? duration : liveSong.duration || 0;
  const progressPct = effectiveDuration > 0 ? Math.min(100, (currentTime / effectiveDuration) * 100) : 0;

  const handleToggleFav = async () => {
    if (!user) return;
    try {
      await toggleSongFavorite(user.uid, liveSong.songId, !liveSong.isFavorite);
    } catch (err) {
      toast.error('Failed to update favourite', err instanceof Error ? err.message : undefined);
    }
  };

  return (
    <div className="fixed bottom-[calc(59px+max(env(safe-area-inset-bottom,0px),0.5rem))] left-0 right-0 z-30 border-t border-white/[0.08] bg-obsidian/92 backdrop-blur-2xl lg:bottom-0 lg:left-64">
      {/* Slim GPU-composited progress bar across top on mobile (zero layout reflow) */}
      <div className="h-[2px] w-full overflow-hidden bg-white/10 lg:hidden">
        <div
          className="gpu-progress-fill h-full w-full bg-brand-gradient"
          style={{ transform: `scaleX(${Math.max(0, Math.min(1, progressPct / 100))})` }}
        />
      </div>

      <div className="flex h-[74px] items-center justify-between gap-3 px-3 md:px-6 lg:h-[86px]">
        {/* Track info */}
        <div className="flex min-w-0 flex-1 items-center gap-3 lg:flex-[0.33]">
          <button
            type="button"
            onClick={() => setExpanded(true)}
            className="group relative h-11 w-11 shrink-0 overflow-hidden rounded-xl lg:h-13 lg:w-13 focus:outline-none"
            aria-label="Expand player"
          >
            <ArtworkImage
              objectKey={liveSong.artworkObjectKey}
              src={currentArtworkUrl}
              song={liveSong}
              eager
              alt={liveSong.title}
              fallbackText={liveSong.album || liveSong.title}
              className="h-11 w-11 rounded-xl lg:h-12 lg:w-12"
            />
          </button>

          <div className="min-w-0 flex-1">
            <button
              type="button"
              onClick={() => setExpanded(true)}
              className="block max-w-full truncate text-left text-sm font-medium text-white hover:text-violet-300 transition-colors"
            >
              {liveSong.title}
            </button>
            <p className="truncate text-xs text-zinc-400">
              {isRefreshingUrl ? 'Refreshing stream...' : resolvedMeta.artist}
            </p>
          </div>

          <button
            type="button"
            onClick={() => void handleToggleFav()}
            className={cn(
              'hidden sm:inline-flex rounded-lg p-2 transition-colors hover:bg-white/5',
              liveSong.isFavorite ? 'text-violet-400' : 'text-zinc-500 hover:text-zinc-200'
            )}
            aria-label={liveSong.isFavorite ? 'Remove from favourites' : 'Add to favourites'}
          >
            <Heart className={cn('h-4 w-4', liveSong.isFavorite && 'fill-current')} />
          </button>
        </div>

        {/* Center transport controls */}
        <div className="flex flex-col items-center gap-1.5 lg:flex-[0.42] lg:max-w-xl">
          <div className="flex items-center gap-2 md:gap-3">
            <button
              type="button"
              onClick={toggleShuffle}
              className={cn(
                'hidden sm:inline-flex rounded-lg p-1.5 transition-colors hover:bg-white/5',
                shuffle ? 'text-violet-400' : 'text-zinc-500 hover:text-zinc-200'
              )}
              aria-label="Toggle shuffle"
              title="Shuffle"
            >
              <Shuffle className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={() => void playPrevious()}
              className="rounded-lg p-1.5 text-zinc-300 transition-colors hover:bg-white/5 hover:text-white"
              aria-label="Previous track"
            >
              <SkipBack className="h-4 w-4 md:h-5 md:w-5" />
            </button>

            <button
              type="button"
              onClick={() => void togglePlay()}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-brand-gradient text-white shadow-glow transition hover:scale-105 active:scale-95 focus:outline-none focus:ring-2 focus:ring-violet-400/60"
              aria-label={isPlaying ? 'Pause' : 'Play'}
            >
              {isBuffering || isRefreshingUrl ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : isPlaying ? (
                <Pause className="h-4 w-4 fill-current" />
              ) : (
                <Play className="h-4 w-4 fill-current translate-x-[1px]" />
              )}
            </button>

            <button
              type="button"
              onClick={() => void playNext()}
              className="rounded-lg p-1.5 text-zinc-300 transition-colors hover:bg-white/5 hover:text-white"
              aria-label="Next track"
            >
              <SkipForward className="h-4 w-4 md:h-5 md:w-5" />
            </button>

            <button
              type="button"
              onClick={cycleRepeatMode}
              className={cn(
                'hidden sm:inline-flex rounded-lg p-1.5 transition-colors hover:bg-white/5',
                repeatMode !== 'off' ? 'text-violet-400' : 'text-zinc-500 hover:text-zinc-200'
              )}
              aria-label={`Repeat mode: ${repeatMode}`}
              title={`Repeat: ${repeatMode}`}
            >
              {repeatMode === 'one' ? <Repeat1 className="h-4 w-4" /> : <Repeat className="h-4 w-4" />}
            </button>
          </div>

          <div className="hidden w-full items-center gap-2.5 lg:flex">
            <span className="w-10 text-right text-[11px] tabular-nums text-zinc-500">
              {formatDuration(currentTime)}
            </span>
            <input
              type="range"
              min={0}
              max={effectiveDuration > 0 ? effectiveDuration : 1}
              step={0.5}
              value={Math.min(currentTime, effectiveDuration || 1)}
              onChange={(e) => void seek(Number(e.target.value))}
              className="without-slider h-4 flex-1"
              style={{
                background: `linear-gradient(to right, #8b5cf6 0%, #3b82f6 ${progressPct}%, rgba(255,255,255,0.12) ${progressPct}%)`,
                backgroundSize: '100% 4px',
                backgroundPosition: 'center',
                backgroundRepeat: 'no-repeat',
                borderRadius: '9999px',
              }}
              aria-label="Seek audio position"
            />
            <span className="w-10 text-[11px] tabular-nums text-zinc-500">
              {formatDuration(effectiveDuration)}
            </span>
          </div>
        </div>

        {/* Right utility controls */}
        <div className="flex items-center justify-end gap-1.5 lg:flex-[0.25]">
          <button
            type="button"
            onClick={() => setQueueOpen(!isQueueOpen)}
            className={cn(
              'hidden sm:inline-flex rounded-lg p-2 transition-colors hover:bg-white/5',
              isQueueOpen ? 'text-violet-400' : 'text-zinc-400 hover:text-white'
            )}
            aria-label="Toggle playback queue"
            title="Queue"
          >
            <ListMusic className="h-4 w-4" />
          </button>

          <div className="hidden xl:flex items-center gap-2">
            <button
              type="button"
              onClick={toggleMute}
              className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/5 hover:text-white"
              aria-label={muted ? 'Unmute' : 'Mute'}
            >
              {muted || volume === 0 ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={muted ? 0 : volume}
              onChange={(e) => setVolume(Number(e.target.value))}
              className="without-slider h-4 w-20"
              style={{
                background: `linear-gradient(to right, #a78bfa ${(muted ? 0 : volume) * 100}%, rgba(255,255,255,0.14) ${(muted ? 0 : volume) * 100}%)`,
                backgroundSize: '100% 4px',
                backgroundPosition: 'center',
                backgroundRepeat: 'no-repeat',
                borderRadius: '9999px',
              }}
              aria-label="Volume"
            />
          </div>

          <button
            type="button"
            onClick={() => setExpanded(true)}
            className="rounded-lg p-2 text-zinc-400 transition-colors hover:bg-white/5 hover:text-white"
            aria-label="Expand full player"
            title="Expand player"
          >
            <Maximize2 className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
