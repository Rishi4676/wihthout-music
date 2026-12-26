import { AnimatePresence, motion } from 'framer-motion';
import {
  ChevronDown,
  Heart,
  ListMusic,
  Loader2,
  Pause,
  Play,
  Radio,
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
import { ArtworkImage } from '@/components/common/ArtworkImage';
import { formatDuration } from '@/utils/format';
import { cn } from '@/utils/cn';

export function ExpandedPlayer() {
  const { user } = useAuth();
  const { songMap } = useLibrary();
  const toast = useToast();
  const {
    currentSong,
    currentArtworkUrl,
    isExpanded,
    isPlaying,
    isBuffering,
    isRefreshingUrl,
    volume,
    muted,
    shuffle,
    repeatMode,
    error,
    enginePlatform,
    setExpanded,
    setQueueOpen,
    togglePlay,
    playNext,
    playPrevious,
    seek,
    setVolume,
    toggleMute,
    toggleShuffle,
    cycleRepeatMode,
  } = usePlayer();
  const { currentTime, duration } = usePlayerTime();

  const liveSong = currentSong ? songMap.get(currentSong.songId) || currentSong : null;
  const effectiveDuration = duration > 0 ? duration : liveSong?.duration || 0;
  const progressPct = effectiveDuration > 0 ? Math.min(100, (currentTime / effectiveDuration) * 100) : 0;

  const handleFav = async () => {
    if (!user || !liveSong) return;
    try {
      await toggleSongFavorite(user.uid, liveSong.songId, !liveSong.isFavorite);
    } catch (err) {
      toast.error('Failed to update favourite', err instanceof Error ? err.message : undefined);
    }
  };

  return (
    <AnimatePresence>
      {isExpanded && liveSong && (
        <motion.div
          initial={{ opacity: 0, y: 40 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 40 }}
          transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
          className="fixed inset-0 z-[70] flex flex-col overflow-hidden bg-void"
        >
          {/* Ambient violet/blue glow backdrop */}
          <div className="pointer-events-none absolute inset-0">
            <div className="absolute left-1/2 top-1/4 h-[520px] w-[520px] -translate-x-1/2 rounded-full bg-violet-600/20 blur-[120px]" />
            <div className="absolute right-1/4 bottom-1/4 h-[420px] w-[420px] rounded-full bg-blue-600/15 blur-[120px]" />
          </div>

          {/* Header */}
          <div className="relative z-10 flex items-center justify-between px-6 py-4 safe-area-top">
            <button
              type="button"
              onClick={() => setExpanded(false)}
              className="btn-ghost rounded-full p-2"
              aria-label="Collapse player"
            >
              <ChevronDown className="h-6 w-6" />
            </button>

            <div className="flex flex-col items-center">
              <span className="text-[10px] font-semibold uppercase tracking-[0.22em] text-zinc-500">
                Streaming from Private Cloud
              </span>
              <span className="mt-0.5 inline-flex items-center gap-1.5 text-xs text-violet-300">
                <Radio className="h-3 w-3" />
                {enginePlatform === 'android-media3' ? 'Android Media3' : 'Cloud Range Stream'}
              </span>
            </div>

            <button
              type="button"
              onClick={() => {
                setExpanded(false);
                setQueueOpen(true);
              }}
              className="btn-ghost rounded-full p-2"
              aria-label="Open queue"
            >
              <ListMusic className="h-5 w-5" />
            </button>
          </div>

          {/* Main Artwork & Controls */}
          <div className="relative z-10 mx-auto flex w-full max-w-2xl flex-1 flex-col items-center justify-center px-6 pb-10 safe-area-bottom">
            <motion.div
              animate={{ scale: isPlaying ? 1 : 0.96 }}
              transition={{ duration: 0.35 }}
              className="aspect-square w-full max-w-[340px] overflow-hidden rounded-3xl shadow-[0_32px_80px_-20px_rgba(139,92,246,0.45)] border border-white/10"
            >
              <ArtworkImage
                objectKey={liveSong.artworkObjectKey}
                src={currentArtworkUrl}
                song={liveSong}
                eager
                alt={liveSong.title}
                fallbackText={liveSong.album || liveSong.title}
                className="h-full w-full"
                iconClassName="h-24 w-24"
              />
            </motion.div>

            <div className="mt-8 flex w-full max-w-md items-center justify-between gap-4">
              <div className="min-w-0">
                <h2 className="truncate font-display text-2xl font-semibold text-white">
                  {liveSong.title}
                </h2>
                <p className="mt-1 truncate text-sm text-zinc-400">
                  {liveSong.artist} · {liveSong.album}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleFav()}
                className={cn(
                  'shrink-0 rounded-full p-2.5 transition hover:bg-white/5',
                  liveSong.isFavorite ? 'text-violet-400' : 'text-zinc-400 hover:text-white'
                )}
                aria-label="Toggle favourite"
              >
                <Heart className={cn('h-6 w-6', liveSong.isFavorite && 'fill-current')} />
              </button>
            </div>

            {error && (
              <div className="mt-4 w-full max-w-md rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2 text-center text-xs text-rose-300">
                {error}
              </div>
            )}

            {/* Progress */}
            <div className="mt-7 w-full max-w-md">
              <input
                type="range"
                min={0}
                max={effectiveDuration > 0 ? effectiveDuration : 1}
                step={0.5}
                value={Math.min(currentTime, effectiveDuration || 1)}
                onChange={(e) => void seek(Number(e.target.value))}
                className="without-slider h-5 w-full"
                style={{
                  background: `linear-gradient(to right, #8b5cf6 0%, #3b82f6 ${progressPct}%, rgba(255,255,255,0.14) ${progressPct}%)`,
                  backgroundSize: '100% 5px',
                  backgroundPosition: 'center',
                  backgroundRepeat: 'no-repeat',
                  borderRadius: '9999px',
                }}
                aria-label="Seek track"
              />
              <div className="mt-1 flex justify-between text-xs tabular-nums text-zinc-400">
                <span>{formatDuration(currentTime)}</span>
                <span>{isRefreshingUrl ? 'Refreshing URL...' : formatDuration(effectiveDuration)}</span>
              </div>
            </div>

            {/* Transport */}
            <div className="mt-6 flex w-full max-w-md items-center justify-between">
              <button
                type="button"
                onClick={toggleShuffle}
                className={cn(
                  'rounded-full p-2.5 transition hover:bg-white/5',
                  shuffle ? 'text-violet-400' : 'text-zinc-500 hover:text-white'
                )}
              >
                <Shuffle className="h-5 w-5" />
              </button>

              <button
                type="button"
                onClick={() => void playPrevious()}
                className="rounded-full p-3 text-zinc-200 transition hover:bg-white/5 hover:text-white"
              >
                <SkipBack className="h-7 w-7" />
              </button>

              <button
                type="button"
                onClick={() => void togglePlay()}
                className="flex h-16 w-16 items-center justify-center rounded-full bg-brand-gradient text-white shadow-glow transition hover:scale-105 active:scale-95"
              >
                {isBuffering || isRefreshingUrl ? (
                  <Loader2 className="h-7 w-7 animate-spin" />
                ) : isPlaying ? (
                  <Pause className="h-7 w-7 fill-current" />
                ) : (
                  <Play className="h-7 w-7 fill-current translate-x-[2px]" />
                )}
              </button>

              <button
                type="button"
                onClick={() => void playNext()}
                className="rounded-full p-3 text-zinc-200 transition hover:bg-white/5 hover:text-white"
              >
                <SkipForward className="h-7 w-7" />
              </button>

              <button
                type="button"
                onClick={cycleRepeatMode}
                className={cn(
                  'rounded-full p-2.5 transition hover:bg-white/5',
                  repeatMode !== 'off' ? 'text-violet-400' : 'text-zinc-500 hover:text-white'
                )}
              >
                {repeatMode === 'one' ? <Repeat1 className="h-5 w-5" /> : <Repeat className="h-5 w-5" />}
              </button>
            </div>

            {/* Volume */}
            <div className="mt-7 flex w-full max-w-xs items-center gap-3">
              <button
                type="button"
                onClick={toggleMute}
                className="text-zinc-400 hover:text-white"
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
                className="without-slider h-4 flex-1"
                style={{
                  background: `linear-gradient(to right, #a78bfa ${(muted ? 0 : volume) * 100}%, rgba(255,255,255,0.14) ${(muted ? 0 : volume) * 100}%)`,
                  backgroundSize: '100% 4px',
                  backgroundPosition: 'center',
                  backgroundRepeat: 'no-repeat',
                  borderRadius: '9999px',
                }}
              />
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
