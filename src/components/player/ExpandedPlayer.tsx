import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlarmClock,
  BarChart3,
  Check,
  ChevronDown,
  Copy,
  Gauge,
  Heart,
  ListMusic,
  ListPlus,
  Loader2,
  MoreVertical,
  Music2,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  Repeat,
  Repeat1,
  Repeat2,
  Shuffle,
  SkipBack,
  SkipForward,
  Trash2,
  Type,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { usePlayer, usePlayerTime } from '@/contexts/PlayerContext';
import { useAuth } from '@/contexts/AuthContext';
import { useLibrary } from '@/contexts/LibraryContext';
import { useToast } from '@/contexts/ToastContext';
import { toggleSongFavorite } from '@/services/firestore/db';
import { fetchSongLyrics, type SongLyrics } from '@/services/music/lyricsService';
import {
  getResolvedSongMeta,
  queueSongMetadataResolution,
  subscribeResolvedMeta,
} from '@/services/storage/songMetadataResolver';
import { ArtworkImage } from '@/components/common/ArtworkImage';
import { AddToPlaylistModal } from '@/components/music/AddToPlaylistModal';
import { EditSongModal } from '@/components/music/EditSongModal';
import { formatDuration } from '@/utils/format';
import { cn } from '@/utils/cn';
import type { Song } from '@/types';

type PlayerTab = 'queue' | 'song' | 'lyrics';
type ActiveSheet = 'none' | 'eq' | 'sleep' | 'speed' | 'menu';

const EQ_BAND_LABELS = ['60Hz', '230Hz', '910Hz', '3.6kHz', '14kHz'];

const EQ_PRESETS: Array<{ name: string; bands: number[] }> = [
  { name: 'Normal', bands: [0, 0, 0, 0, 0] },
  { name: 'Bass Boost', bands: [7, 5, 1, 0, 1] },
  { name: 'Vocal', bands: [-2, 1, 5, 4, 1] },
  { name: 'Rock', bands: [5, 3, -1, 3, 5] },
  { name: 'Pop', bands: [-1, 2, 5, 3, -1] },
  { name: 'Jazz', bands: [4, 2, -1, 2, 4] },
  { name: 'Classical', bands: [4, 2, -1, 3, 4] },
  { name: 'Electronic', bands: [6, 3, 0, 2, 5] },
];

const SPEED_PRESETS = [0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0];
const SLEEP_PRESETS = [5, 10, 15, 30, 45, 60];

function formatCountdown(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function ExpandedPlayer() {
  const { user } = useAuth();
  const { songMap } = useLibrary();
  const toast = useToast();
  const {
    currentSong,
    currentArtworkUrl,
    queue,
    queueIndex,
    isExpanded,
    isPlaying,
    isBuffering,
    isRefreshingUrl,
    volume,
    muted,
    shuffle,
    repeatMode,
    playbackSpeed,
    eqEnabled,
    eqBands,
    eqPreset,
    sleepTimerMode,
    sleepTimerRemainingSec,
    loopA,
    loopB,
    error,
    enginePlatform,
    setExpanded,
    playSong,
    removeFromQueue,
    clearQueue,
    togglePlay,
    playNext,
    playPrevious,
    seek,
    setVolume,
    toggleMute,
    toggleShuffle,
    cycleRepeatMode,
    setPlaybackSpeed,
    setEqualizer,
    setSleepTimer,
    cycleAbLoop,
    clearAbLoop,
  } = usePlayer();
  const { currentTime, duration } = usePlayerTime();

  const [activeTab, setActiveTab] = useState<PlayerTab>('song');
  const [activeSheet, setActiveSheet] = useState<ActiveSheet>('none');
  const [showVolumeBar, setShowVolumeBar] = useState(false);
  const [customSleepMin, setCustomSleepMin] = useState('20');
  const [playlistSong, setPlaylistSong] = useState<Song | null>(null);
  const [editingSong, setEditingSong] = useState<Song | null>(null);
  const [metaRev, setMetaRev] = useState(0);

  // Lyrics state
  const [lyrics, setLyrics] = useState<SongLyrics | null>(null);
  const [lyricsLoading, setLyricsLoading] = useState(false);
  const [lyricsFetchedKey, setLyricsFetchedKey] = useState<string | null>(null);
  const activeLyricRef = useRef<HTMLButtonElement | null>(null);

  const liveSong = currentSong ? songMap.get(currentSong.songId) || currentSong : null;
  void metaRev;
  const resolvedMeta = liveSong ? getResolvedSongMeta(liveSong) : null;
  const effectiveDuration = duration > 0 ? duration : liveSong?.duration || 0;

  useEffect(() => {
    if (!liveSong) return;
    queueSongMetadataResolution([liveSong], 1);
    return subscribeResolvedMeta(() => setMetaRev((v) => v + 1));
  }, [liveSong?.songId]);
  const progressPct = effectiveDuration > 0 ? Math.min(100, (currentTime / effectiveDuration) * 100) : 0;

  // Reset transient sheets when player closes
  useEffect(() => {
    if (!isExpanded) {
      setActiveSheet('none');
      setShowVolumeBar(false);
    }
  }, [isExpanded]);

  // Load lyrics whenever Lyrics tab is open for the current song
  useEffect(() => {
    if (!isExpanded || activeTab !== 'lyrics' || !liveSong) return;
    const key = liveSong.songId;
    if (lyricsFetchedKey === key) return;

    let active = true;
    setLyricsLoading(true);
    setLyrics(null);
    void fetchSongLyrics(liveSong).then((res) => {
      if (!active) return;
      setLyrics(res);
      setLyricsFetchedKey(key);
      setLyricsLoading(false);
    });
    return () => {
      active = false;
    };
  }, [isExpanded, activeTab, liveSong?.songId, liveSong?.title, liveSong?.artist, liveSong?.album, lyricsFetchedKey]);

  // Reset lyrics cache key when song changes
  useEffect(() => {
    if (liveSong?.songId && lyricsFetchedKey && lyricsFetchedKey !== liveSong.songId) {
      setLyrics(null);
      setLyricsFetchedKey(null);
    }
  }, [liveSong?.songId, lyricsFetchedKey]);

  const activeLyricIndex = useMemo(() => {
    if (!lyrics?.synced || lyrics.lines.length === 0) return -1;
    let idx = -1;
    for (let i = 0; i < lyrics.lines.length; i += 1) {
      if (currentTime >= lyrics.lines[i].timeSec - 0.15) idx = i;
      else break;
    }
    return idx;
  }, [lyrics, currentTime]);

  useEffect(() => {
    if (activeTab === 'lyrics' && activeLyricIndex >= 0) {
      activeLyricRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [activeTab, activeLyricIndex]);

  const handleRetryLyrics = async () => {
    if (!liveSong) return;
    setLyricsLoading(true);
    setLyrics(null);
    const res = await fetchSongLyrics(liveSong, true);
    setLyrics(res);
    setLyricsFetchedKey(liveSong.songId);
    setLyricsLoading(false);
  };

  const handleFav = async () => {
    if (!user || !liveSong) return;
    try {
      await toggleSongFavorite(user.uid, liveSong.songId, !liveSong.isFavorite);
    } catch (err) {
      toast.error('Failed to update favourite', err instanceof Error ? err.message : undefined);
    }
  };

  const handleCopyTrack = async () => {
    if (!liveSong) return;
    const text = `${liveSong.title} — ${liveSong.artist}${liveSong.album && liveSong.album !== 'Single' ? ` (${liveSong.album})` : ''}`;
    try {
      await navigator.clipboard.writeText(text);
      toast.success('Copied track info', text);
    } catch {
      toast.info(text);
    }
    setActiveSheet('none');
  };

  // Windowed queue view (keeps 1,000+ song queues silky smooth)
  const { queueWindowStart, visibleQueue } = useMemo(() => {
    const start = Math.max(0, queueIndex - 15);
    const end = Math.min(queue.length, start + 120);
    return { queueWindowStart: start, visibleQueue: queue.slice(start, end) };
  }, [queue, queueIndex]);

  const isLoopA = loopA !== null && loopB === null;
  const isLoopAB = loopA !== null && loopB !== null;
  const hasSleepTimer = sleepTimerMode !== 'off';
  const speedLabel = Number.isInteger(playbackSpeed)
    ? `${playbackSpeed}.0`
    : String(Number(playbackSpeed.toFixed(2)));
  const webEqNote =
    enginePlatform === 'web-html5' &&
    liveSong &&
    liveSong.storageProvider !== 'gdrive' &&
    !liveSong.r2ObjectKey.startsWith('gdrive:');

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

          {/* Header: Collapse | Queue | Song | Lyrics | More (...) */}
          <div className="relative z-10 flex items-center justify-between gap-2 px-4 py-3 sm:px-6 sm:py-4 safe-area-top">
            <button
              type="button"
              onClick={() => setExpanded(false)}
              className="btn-ghost shrink-0 rounded-full p-2"
              aria-label="Collapse player"
            >
              <ChevronDown className="h-6 w-6" />
            </button>

            <div className="flex items-center justify-center gap-1 sm:gap-2">
              <button
                type="button"
                onClick={() => setActiveTab('queue')}
                className={cn(
                  'flex flex-col items-center gap-0.5 rounded-xl px-3 py-1.5 transition',
                  activeTab === 'queue' ? 'text-white' : 'text-zinc-500 hover:text-zinc-200'
                )}
              >
                <ListMusic className={cn('h-4 w-4 sm:h-5 sm:w-5', activeTab === 'queue' && 'text-violet-300')} />
                <span className="text-[11px] font-medium">Queue</span>
              </button>

              <span className="h-5 w-px bg-white/15" />

              <button
                type="button"
                onClick={() => setActiveTab('song')}
                className={cn(
                  'flex flex-col items-center gap-0.5 rounded-xl px-3 py-1.5 transition',
                  activeTab === 'song' ? 'text-white' : 'text-zinc-500 hover:text-zinc-200'
                )}
              >
                <Music2 className={cn('h-4 w-4 sm:h-5 sm:w-5', activeTab === 'song' && 'text-violet-300')} />
                <span className="text-[11px] font-medium">Song</span>
              </button>

              <span className="h-5 w-px bg-white/15" />

              <button
                type="button"
                onClick={() => setActiveTab('lyrics')}
                className={cn(
                  'flex flex-col items-center gap-0.5 rounded-xl px-3 py-1.5 transition',
                  activeTab === 'lyrics' ? 'text-white' : 'text-zinc-500 hover:text-zinc-200'
                )}
              >
                <Type className={cn('h-4 w-4 sm:h-5 sm:w-5', activeTab === 'lyrics' && 'text-violet-300')} />
                <span className="text-[11px] font-medium">Lyrics</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => setActiveSheet((s) => (s === 'menu' ? 'none' : 'menu'))}
              className="btn-ghost shrink-0 rounded-full p-2"
              aria-label="More player options"
            >
              <MoreVertical className="h-5 w-5" />
            </button>
          </div>

          {/* Center Body (switches cleanly between Queue, Song, and Lyrics) */}
          <div className="relative z-10 mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col items-center justify-center px-6 pb-4">
            {activeTab === 'queue' ? (
              <div className="flex h-full w-full flex-col overflow-hidden rounded-3xl border border-white/[0.08] bg-charcoal/55 backdrop-blur-md">
                <div className="flex items-center justify-between border-b border-white/[0.07] px-4 py-3">
                  <div>
                    <h2 className="font-display text-sm font-semibold text-white">Up Next</h2>
                    <p className="text-[11px] text-zinc-400">
                      {queue.length} track{queue.length === 1 ? '' : 's'}
                    </p>
                  </div>
                  {queue.length > 1 && (
                    <button
                      type="button"
                      onClick={clearQueue}
                      className="rounded-lg px-2.5 py-1 text-xs text-zinc-400 hover:bg-white/5 hover:text-white"
                    >
                      Clear
                    </button>
                  )}
                </div>
                <div className="flex-1 overflow-y-auto p-2.5 space-y-1">
                  {queue.length === 0 ? (
                    <p className="p-8 text-center text-sm text-zinc-500">Your queue is empty.</p>
                  ) : (
                    <>
                      {queueWindowStart > 0 && (
                        <p className="px-3 py-1 text-[11px] text-zinc-500">
                          Showing from track #{queueWindowStart + 1} of {queue.length}
                        </p>
                      )}
                      {visibleQueue.map((song, offset) => {
                        const idx = queueWindowStart + offset;
                        const isCurrent = idx === queueIndex;
                        return (
                          <div
                            key={`${song.songId}-${idx}`}
                            className={cn(
                              'cv-row flex items-center gap-3 rounded-xl px-2.5 py-2 transition',
                              isCurrent
                                ? 'border border-violet-500/30 bg-violet-500/15'
                                : 'border border-transparent hover:bg-white/5'
                            )}
                          >
                            <button
                              type="button"
                              onClick={() => void playSong(song, queue)}
                              className="flex min-w-0 flex-1 items-center gap-3 text-left"
                            >
                              <ArtworkImage
                                objectKey={song.artworkObjectKey}
                                song={song}
                                alt={song.title}
                                fallbackText={song.title}
                                className="h-10 w-10 shrink-0 rounded-lg"
                              />
                              <div className="min-w-0 flex-1">
                                <p
                                  className={cn(
                                    'truncate text-sm font-medium',
                                    isCurrent ? 'text-violet-300' : 'text-white'
                                  )}
                                >
                                  {song.title}
                                </p>
                                <p className="truncate text-xs text-zinc-400">{song.artist}</p>
                              </div>
                            </button>
                            <span className="text-[11px] tabular-nums text-zinc-500">
                              {formatDuration(song.duration)}
                            </span>
                            {!isCurrent && (
                              <button
                                type="button"
                                onClick={() => removeFromQueue(idx)}
                                className="rounded-lg p-1.5 text-zinc-500 hover:bg-white/10 hover:text-rose-400"
                                aria-label={`Remove ${song.title}`}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </>
                  )}
                </div>
              </div>
            ) : activeTab === 'lyrics' ? (
              <div className="flex h-full w-full flex-col overflow-hidden rounded-3xl border border-white/[0.08] bg-charcoal/45 backdrop-blur-md">
                <div className="flex items-center justify-between border-b border-white/[0.07] px-4 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-white">{liveSong.title}</p>
                    <p className="truncate text-[11px] text-zinc-400">
                      {liveSong.artist}
                      {lyrics?.synced ? ' · Synced (tap any line to jump)' : lyrics ? ' · Lyrics' : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRetryLyrics()}
                    disabled={lyricsLoading}
                    className="rounded-lg p-2 text-zinc-400 transition hover:bg-white/5 hover:text-white disabled:opacity-50"
                    aria-label="Refresh lyrics"
                  >
                    <RefreshCw className={cn('h-4 w-4', lyricsLoading && 'animate-spin')} />
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto px-5 py-8">
                  {lyricsLoading ? (
                    <div className="flex h-full flex-col items-center justify-center gap-3 text-zinc-400">
                      <Loader2 className="h-6 w-6 animate-spin text-violet-400" />
                      <p className="text-sm">Searching lyrics for this song...</p>
                    </div>
                  ) : !lyrics ? (
                    <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
                      <Type className="h-10 w-10 text-zinc-600" />
                      <div>
                        <p className="text-sm font-medium text-zinc-200">Lyrics not found</p>
                        <p className="mt-1 text-xs text-zinc-500">
                          Try editing the song title or artist name for better matches.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleRetryLyrics()}
                        className="btn-secondary mt-1 py-2 text-xs"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        Retry
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-4 py-12 text-center">
                      {lyrics.lines.map((line, idx) => {
                        const isActive = lyrics.synced && idx === activeLyricIndex;
                        const isPast = lyrics.synced && idx < activeLyricIndex;
                        return (
                          <button
                            key={`${idx}-${line.timeSec}`}
                            ref={isActive ? activeLyricRef : undefined}
                            type="button"
                            disabled={!lyrics.synced}
                            onClick={() => {
                              if (lyrics.synced && line.timeSec >= 0) void seek(line.timeSec);
                            }}
                            className={cn(
                              'block w-full rounded-xl px-2 py-1 text-center font-display transition-all duration-300',
                              isActive
                                ? 'scale-[1.03] text-xl sm:text-2xl font-semibold text-white'
                                : isPast
                                  ? 'text-base sm:text-lg text-zinc-500 hover:text-zinc-300'
                                  : lyrics.synced
                                    ? 'text-base sm:text-lg text-zinc-400 hover:text-zinc-200'
                                    : 'cursor-default text-base sm:text-lg leading-relaxed text-zinc-200'
                            )}
                          >
                            {line.text}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="flex w-full flex-col items-center justify-center">
                <motion.div
                  animate={{ scale: isPlaying ? 1 : 0.96 }}
                  transition={{ duration: 0.35 }}
                  className="aspect-square w-full max-w-[320px] sm:max-w-[340px] overflow-hidden rounded-3xl border border-white/10 shadow-[0_32px_80px_-20px_rgba(139,92,246,0.45)]"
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

                <div className="mt-7 w-full max-w-md text-center">
                  <h2 className="truncate font-display text-2xl font-semibold text-white">
                    {liveSong.title}
                  </h2>
                  <p className="mt-1 truncate text-sm text-zinc-400">
                    {resolvedMeta?.artist || liveSong.artist}
                    {resolvedMeta?.album && resolvedMeta.album !== 'Single'
                      ? ` · ${resolvedMeta.album}`
                      : liveSong.album && liveSong.album !== 'Single'
                        ? ` · ${liveSong.album}`
                        : ''}
                  </p>
                </div>

                {error && (
                  <div className="mt-3 w-full max-w-md rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2 text-center text-xs text-rose-300">
                    {error}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Bottom Controls (always accessible across Song, Queue, and Lyrics tabs!) */}
          <div className="relative z-10 mx-auto w-full max-w-md px-6 pb-8 safe-area-bottom">
            {/* 6 Quick-Action Icons Row (matching screenshot layout) */}
            <div className="flex items-center justify-between px-1">
              <button
                type="button"
                onClick={() => void handleFav()}
                className={cn(
                  'rounded-full p-2 transition hover:bg-white/5',
                  liveSong.isFavorite ? 'text-violet-400' : 'text-zinc-300 hover:text-white'
                )}
                aria-label="Toggle favourite"
                title="Favourite"
              >
                <Heart className={cn('h-5 w-5', liveSong.isFavorite && 'fill-current')} />
              </button>

              <button
                type="button"
                onClick={() => setPlaylistSong(liveSong)}
                className="rounded-full p-2 text-zinc-300 transition hover:bg-white/5 hover:text-white"
                aria-label="Add to playlist"
                title="Add to playlist"
              >
                <ListPlus className="h-5 w-5" />
              </button>

              <button
                type="button"
                onClick={() => setActiveSheet((s) => (s === 'eq' ? 'none' : 'eq'))}
                className={cn(
                  'relative rounded-full p-2 transition hover:bg-white/5',
                  eqEnabled ? 'text-violet-400' : 'text-zinc-300 hover:text-white'
                )}
                aria-label="Equalizer"
                title="Equalizer"
              >
                <BarChart3 className="h-5 w-5" />
                {eqEnabled && (
                  <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-violet-400" />
                )}
              </button>

              <button
                type="button"
                onClick={() => setActiveSheet((s) => (s === 'sleep' ? 'none' : 'sleep'))}
                className={cn(
                  'relative rounded-full p-2 transition hover:bg-white/5',
                  hasSleepTimer ? 'text-violet-400' : 'text-zinc-300 hover:text-white'
                )}
                aria-label="Sleep timer"
                title="Sleep timer"
              >
                <AlarmClock className="h-5 w-5" />
                {sleepTimerMode === 'countdown' && sleepTimerRemainingSec !== null && (
                  <span className="absolute -top-1 left-1/2 -translate-x-1/2 rounded-full bg-violet-600 px-1.5 text-[9px] font-semibold tabular-nums text-white">
                    {formatCountdown(sleepTimerRemainingSec)}
                  </span>
                )}
                {sleepTimerMode === 'endOfTrack' && (
                  <span className="absolute -top-1 left-1/2 -translate-x-1/2 rounded-full bg-violet-600 px-1.5 text-[9px] font-semibold text-white">
                    End
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => setShowVolumeBar((v) => !v)}
                className={cn(
                  'rounded-full p-2 transition hover:bg-white/5',
                  showVolumeBar ? 'text-violet-400' : 'text-zinc-300 hover:text-white'
                )}
                aria-label="Volume"
                title="Volume"
              >
                {muted || volume === 0 ? <VolumeX className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
              </button>

              <button
                type="button"
                onClick={() => setActiveSheet((s) => (s === 'speed' ? 'none' : 'speed'))}
                className={cn(
                  'relative flex items-center gap-0.5 rounded-full px-2 py-1.5 transition hover:bg-white/5',
                  playbackSpeed !== 1 ? 'text-violet-400' : 'text-zinc-300 hover:text-white'
                )}
                aria-label="Playback speed"
                title="Playback speed"
              >
                <Gauge className="h-5 w-5" />
                <span className="text-[10px] font-semibold tabular-nums">{speedLabel}</span>
              </button>
            </div>

            {/* Expandable Inline Volume Slider */}
            {showVolumeBar && (
              <div className="mt-3 flex items-center gap-3 rounded-2xl border border-white/[0.08] bg-charcoal-elevated/85 px-4 py-2.5">
                <button
                  type="button"
                  onClick={toggleMute}
                  className="text-zinc-300 hover:text-white"
                  aria-label={muted ? 'Unmute' : 'Mute'}
                >
                  {muted || volume === 0 ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
                </button>
                <div className="relative flex h-6 flex-1 items-center">
                  <div className="pointer-events-none h-1 w-full overflow-hidden rounded-full bg-white/15">
                    <div
                      className="gpu-progress-fill h-full w-full bg-violet-500"
                      style={{ transform: `scaleX(${muted ? 0 : volume})` }}
                    />
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={muted ? 0 : volume}
                    onChange={(e) => setVolume(Number(e.target.value))}
                    className="without-slider absolute inset-0 h-full w-full"
                    aria-label="Volume slider"
                  />
                </div>
                <span className="w-9 text-right text-[11px] tabular-nums text-zinc-400">
                  {Math.round((muted ? 0 : volume) * 100)}%
                </span>
              </div>
            )}

            {/* Progress Bar + A-B Loop button */}
            <div className="mt-4 flex items-center gap-2.5">
              <span className="w-10 text-[11px] tabular-nums text-zinc-400">
                {formatDuration(currentTime)}
              </span>
              <div className="relative flex h-6 flex-1 items-center">
                <div className="pointer-events-none h-[4px] w-full overflow-hidden rounded-full bg-white/15">
                  <div
                    className="gpu-progress-fill h-full w-full bg-brand-gradient"
                    style={{ transform: `scaleX(${Math.max(0, Math.min(1, progressPct / 100))})` }}
                  />
                </div>
                <input
                  type="range"
                  min={0}
                  max={effectiveDuration > 0 ? effectiveDuration : 1}
                  step={0.5}
                  value={Math.min(currentTime, effectiveDuration || 1)}
                  onChange={(e) => void seek(Number(e.target.value))}
                  className="without-slider absolute inset-0 h-full w-full"
                  aria-label="Seek track"
                />
              </div>
              <span className="w-10 text-right text-[11px] tabular-nums text-zinc-400">
                {isRefreshingUrl ? '...' : formatDuration(effectiveDuration)}
              </span>
              <button
                type="button"
                onClick={cycleAbLoop}
                className={cn(
                  'relative shrink-0 rounded-lg p-1.5 transition hover:bg-white/5',
                  isLoopA || isLoopAB ? 'text-violet-400' : 'text-zinc-400 hover:text-white'
                )}
                aria-label="A-B repeat loop"
                title={
                  isLoopAB
                    ? `A-B Loop (${formatDuration(loopA!)}–${formatDuration(loopB!)}) — tap to clear`
                    : isLoopA
                      ? `Loop start A: ${formatDuration(loopA!)} — tap to set B`
                      : 'Set A-B repeat loop'
                }
              >
                <Repeat2 className="h-4 w-4" />
                {(isLoopA || isLoopAB) && (
                  <span className="absolute -top-1.5 right-0 rounded bg-violet-600 px-1 text-[8px] font-bold text-white">
                    {isLoopAB ? 'AB' : 'A'}
                  </span>
                )}
              </button>
            </div>

            {/* Transport Row */}
            <div className="mt-5 flex items-center justify-between">
              <button
                type="button"
                onClick={toggleShuffle}
                className={cn(
                  'rounded-full p-2.5 transition hover:bg-white/5',
                  shuffle ? 'text-violet-400' : 'text-zinc-400 hover:text-white'
                )}
                aria-label="Shuffle"
              >
                <Shuffle className="h-5 w-5" />
              </button>

              <button
                type="button"
                onClick={() => void playPrevious()}
                className="rounded-full p-3 text-zinc-100 transition hover:bg-white/5 hover:text-white"
                aria-label="Previous"
              >
                <SkipBack className="h-7 w-7 fill-current" />
              </button>

              <button
                type="button"
                onClick={() => void togglePlay()}
                className="flex h-16 w-16 items-center justify-center rounded-full bg-brand-gradient text-white shadow-glow transition hover:scale-105 active:scale-95"
                aria-label={isPlaying ? 'Pause' : 'Play'}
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
                className="rounded-full p-3 text-zinc-100 transition hover:bg-white/5 hover:text-white"
                aria-label="Next"
              >
                <SkipForward className="h-7 w-7 fill-current" />
              </button>

              <button
                type="button"
                onClick={cycleRepeatMode}
                className={cn(
                  'rounded-full p-2.5 transition hover:bg-white/5',
                  repeatMode !== 'off' ? 'text-violet-400' : 'text-zinc-400 hover:text-white'
                )}
                aria-label={`Repeat: ${repeatMode}`}
              >
                {repeatMode === 'one' ? <Repeat1 className="h-5 w-5" /> : <Repeat className="h-5 w-5" />}
              </button>
            </div>
          </div>

          {/* Feature Bottom Sheets (Equalizer, Sleep Timer, Playback Speed, Player Menu) */}
          <AnimatePresence>
            {activeSheet !== 'none' && (
              <div className="fixed inset-0 z-[80] flex items-end justify-center sm:items-center sm:p-4">
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  onClick={() => setActiveSheet('none')}
                  className="absolute inset-0 bg-black/70 backdrop-blur-sm"
                />

                <motion.div
                  initial={{ opacity: 0, y: 24 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: 24 }}
                  transition={{ duration: 0.2 }}
                  className="relative z-10 w-full max-w-md rounded-t-3xl border border-white/10 bg-charcoal-elevated p-5 pb-[max(env(safe-area-inset-bottom,0px),1.25rem)] shadow-surface sm:rounded-3xl"
                >
                  <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-white/20 sm:hidden" />

                  {activeSheet === 'eq' && (
                    <div className="space-y-4">
                      <div className="flex items-center justify-between">
                        <div>
                          <h3 className="font-display text-base font-semibold text-white">Equalizer</h3>
                          <p className="text-[11px] text-zinc-400">
                            {webEqNote
                              ? 'Hardware EQ applies on Android & Google Drive streams'
                              : `${eqPreset} · 5-band audio shaping`}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setEqualizer(!eqEnabled, eqBands, eqPreset)}
                          className={cn(
                            'rounded-full px-3.5 py-1 text-xs font-semibold transition',
                            eqEnabled
                              ? 'bg-violet-600 text-white'
                              : 'border border-white/15 bg-white/5 text-zinc-300'
                          )}
                        >
                          {eqEnabled ? 'ON' : 'OFF'}
                        </button>
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        {EQ_PRESETS.map((p) => (
                          <button
                            key={p.name}
                            type="button"
                            onClick={() => setEqualizer(true, p.bands, p.name)}
                            className={cn(
                              'rounded-full px-3 py-1 text-xs transition',
                              eqEnabled && eqPreset === p.name
                                ? 'bg-violet-500/30 border border-violet-400/60 text-white'
                                : 'border border-white/10 bg-white/[0.04] text-zinc-300 hover:bg-white/10'
                            )}
                          >
                            {p.name}
                          </button>
                        ))}
                      </div>

                      <div className="grid grid-cols-5 gap-2 pt-2">
                        {EQ_BAND_LABELS.map((label, idx) => (
                          <div key={label} className="flex flex-col items-center gap-2">
                            <span className="text-[10px] tabular-nums text-violet-300">
                              {eqBands[idx] > 0 ? `+${eqBands[idx]}` : eqBands[idx]}dB
                            </span>
                            <div className="flex h-28 items-center justify-center">
                              <input
                                type="range"
                                min={-12}
                                max={12}
                                step={1}
                                value={eqBands[idx]}
                                onChange={(e) => {
                                  const next = [...eqBands];
                                  next[idx] = Number(e.target.value);
                                  setEqualizer(true, next, 'Custom');
                                }}
                                className="without-slider w-24 -rotate-90"
                                style={{
                                  background: `linear-gradient(to right, #8b5cf6 ${((eqBands[idx] + 12) / 24) * 100}%, rgba(255,255,255,0.16) ${((eqBands[idx] + 12) / 24) * 100}%)`,
                                  backgroundSize: '100% 4px',
                                  backgroundPosition: 'center',
                                  backgroundRepeat: 'no-repeat',
                                  borderRadius: '9999px',
                                }}
                                aria-label={`EQ ${label}`}
                              />
                            </div>
                            <span className="text-[10px] text-zinc-500">{label}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {activeSheet === 'sleep' && (
                    <div className="space-y-4">
                      <div className="flex items-center justify-between">
                        <h3 className="font-display text-base font-semibold text-white">Sleep Timer</h3>
                        <button
                          type="button"
                          onClick={() => setActiveSheet('none')}
                          className="rounded-lg p-1 text-zinc-400 hover:bg-white/5 hover:text-white"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>

                      <div className="grid grid-cols-3 gap-2">
                        {SLEEP_PRESETS.map((min) => (
                          <button
                            key={min}
                            type="button"
                            onClick={() => {
                              setSleepTimer(min);
                              setActiveSheet('none');
                            }}
                            className="rounded-xl border border-white/10 bg-white/[0.04] py-2.5 text-sm font-medium text-zinc-100 transition hover:border-violet-400/50 hover:bg-violet-500/15"
                          >
                            {min} min
                          </button>
                        ))}
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          setSleepTimer('endOfTrack');
                          setActiveSheet('none');
                        }}
                        className={cn(
                          'flex w-full items-center justify-between rounded-xl border px-3.5 py-2.5 text-sm transition',
                          sleepTimerMode === 'endOfTrack'
                            ? 'border-violet-400/60 bg-violet-500/20 text-white'
                            : 'border-white/10 bg-white/[0.04] text-zinc-200 hover:bg-white/10'
                        )}
                      >
                        <span>End of current track</span>
                        {sleepTimerMode === 'endOfTrack' && <Check className="h-4 w-4 text-violet-300" />}
                      </button>

                      <form
                        className="flex items-center gap-2"
                        onSubmit={(e) => {
                          e.preventDefault();
                          const n = Number(customSleepMin);
                          if (Number.isFinite(n) && n >= 1) {
                            setSleepTimer(n);
                            setActiveSheet('none');
                          }
                        }}
                      >
                        <input
                          type="number"
                          min={1}
                          max={180}
                          value={customSleepMin}
                          onChange={(e) => setCustomSleepMin(e.target.value)}
                          placeholder="Minutes"
                          className="input-field py-2 text-sm"
                        />
                        <button type="submit" className="btn-primary shrink-0 py-2 text-xs">
                          Set Custom
                        </button>
                      </form>

                      {hasSleepTimer && (
                        <button
                          type="button"
                          onClick={() => {
                            setSleepTimer(null);
                            setActiveSheet('none');
                            toast.info('Sleep timer turned off');
                          }}
                          className="w-full rounded-xl border border-rose-500/30 bg-rose-500/10 py-2 text-xs font-medium text-rose-300 hover:bg-rose-500/20"
                        >
                          Turn Off Sleep Timer
                        </button>
                      )}
                    </div>
                  )}

                  {activeSheet === 'speed' && (
                    <div className="space-y-4">
                      <div className="flex items-center justify-between">
                        <div>
                          <h3 className="font-display text-base font-semibold text-white">Playback Speed</h3>
                          <p className="text-xs text-violet-300 tabular-nums">{playbackSpeed.toFixed(2)}×</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setPlaybackSpeed(1.0)}
                          className="rounded-lg px-2.5 py-1 text-xs text-zinc-400 hover:bg-white/5 hover:text-white"
                        >
                          Reset 1.0×
                        </button>
                      </div>

                      <input
                        type="range"
                        min={0.5}
                        max={2.0}
                        step={0.05}
                        value={playbackSpeed}
                        onChange={(e) => setPlaybackSpeed(Number(e.target.value))}
                        className="without-slider h-5 w-full"
                        style={{
                          background: `linear-gradient(to right, #8b5cf6 ${((playbackSpeed - 0.5) / 1.5) * 100}%, rgba(255,255,255,0.16) ${((playbackSpeed - 0.5) / 1.5) * 100}%)`,
                          backgroundSize: '100% 5px',
                          backgroundPosition: 'center',
                          backgroundRepeat: 'no-repeat',
                          borderRadius: '9999px',
                        }}
                      />

                      <div className="flex flex-wrap gap-2">
                        {SPEED_PRESETS.map((s) => (
                          <button
                            key={s}
                            type="button"
                            onClick={() => setPlaybackSpeed(s)}
                            className={cn(
                              'rounded-full px-3.5 py-1.5 text-xs font-medium tabular-nums transition',
                              Math.abs(playbackSpeed - s) < 0.01
                                ? 'bg-violet-600 text-white'
                                : 'border border-white/10 bg-white/[0.04] text-zinc-300 hover:bg-white/10'
                            )}
                          >
                            {s.toFixed(s % 1 === 0 ? 1 : 2).replace(/0$/, '')}×
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {activeSheet === 'menu' && (
                    <div className="space-y-1">
                      <div className="mb-3 flex items-center gap-3 border-b border-white/[0.07] pb-3">
                        <ArtworkImage
                          objectKey={liveSong.artworkObjectKey}
                          src={currentArtworkUrl}
                          song={liveSong}
                          eager
                          alt={liveSong.title}
                          fallbackText={liveSong.title}
                          className="h-12 w-12 shrink-0 rounded-xl"
                        />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-semibold text-white">{liveSong.title}</p>
                          <p className="truncate text-xs text-zinc-400">{liveSong.artist}</p>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          setActiveSheet('none');
                          setPlaylistSong(liveSong);
                        }}
                        className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm text-zinc-100 hover:bg-white/[0.08]"
                      >
                        <ListPlus className="h-4 w-4 text-zinc-400" />
                        Add to Playlist
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setActiveSheet('none');
                          setEditingSong(liveSong);
                        }}
                        className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm text-zinc-100 hover:bg-white/[0.08]"
                      >
                        <Pencil className="h-4 w-4 text-zinc-400" />
                        Edit Info &amp; Cover
                      </button>
                      <button
                        type="button"
                        onClick={() => setActiveSheet('eq')}
                        className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm text-zinc-100 hover:bg-white/[0.08]"
                      >
                        <BarChart3 className="h-4 w-4 text-zinc-400" />
                        Equalizer ({eqEnabled ? eqPreset : 'Off'})
                      </button>
                      <button
                        type="button"
                        onClick={() => setActiveSheet('sleep')}
                        className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm text-zinc-100 hover:bg-white/[0.08]"
                      >
                        <AlarmClock className="h-4 w-4 text-zinc-400" />
                        Sleep Timer
                      </button>
                      <button
                        type="button"
                        onClick={() => setActiveSheet('speed')}
                        className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm text-zinc-100 hover:bg-white/[0.08]"
                      >
                        <Gauge className="h-4 w-4 text-zinc-400" />
                        Playback Speed ({speedLabel}×)
                      </button>
                      {(isLoopA || isLoopAB) && (
                        <button
                          type="button"
                          onClick={() => {
                            clearAbLoop();
                            setActiveSheet('none');
                          }}
                          className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm text-amber-300 hover:bg-amber-500/10"
                        >
                          <Repeat2 className="h-4 w-4" />
                          Clear A-B Loop
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleCopyTrack()}
                        className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm text-zinc-100 hover:bg-white/[0.08]"
                      >
                        <Copy className="h-4 w-4 text-zinc-400" />
                        Copy Track Info
                      </button>
                    </div>
                  )}
                </motion.div>
              </div>
            )}
          </AnimatePresence>

          <AddToPlaylistModal song={playlistSong} onClose={() => setPlaylistSong(null)} />
          <EditSongModal song={editingSong} onClose={() => setEditingSong(null)} />
        </motion.div>
      )}
    </AnimatePresence>
  );
}
