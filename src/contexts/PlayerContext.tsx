import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { CloudAudioEngine } from '@/services/music/audioEngine';
import {
  clearStreamUrlCache,
  fetchStreamUrlCached,
  getCachedStreamUrl,
  invalidateStreamUrl,
  prefetchStreamUrls,
} from '@/services/music/streamUrlCache';
import { resolveArtworkUrl } from '@/services/storage/artworkCache';
import {
  ensureDriveToken,
  fetchDriveAudioBlobUrl,
  getDriveMediaUrl,
  isGdriveKey,
} from '@/services/storage/googleDriveService';
import { detectArtworkMimeType } from '@/utils/extractArtwork';
import { recordPlaybackHistory, updateSongMetadata } from '@/services/firestore/db';
import { useAuth } from './AuthContext';
import { useToast } from './ToastContext';
import type { RepeatMode, Song } from '@/types';

const PREFS_KEY = 'without_player_prefs_v1';

interface StoredPrefs {
  volume: number;
  shuffle: boolean;
  repeatMode: RepeatMode;
}

function loadPrefs(): StoredPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return { volume: 0.85, shuffle: false, repeatMode: 'all' };
    const parsed = JSON.parse(raw) as Partial<StoredPrefs>;
    return {
      volume: typeof parsed.volume === 'number' ? Math.min(1, Math.max(0, parsed.volume)) : 0.85,
      shuffle: Boolean(parsed.shuffle),
      repeatMode:
        parsed.repeatMode === 'off' || parsed.repeatMode === 'all' || parsed.repeatMode === 'one'
          ? parsed.repeatMode
          : 'all',
    };
  } catch {
    return { volume: 0.85, shuffle: false, repeatMode: 'all' };
  }
}

interface PlaybackTimeContextValue {
  currentTime: number;
  duration: number;
}

interface PlayerContextValue {
  currentSong: Song | null;
  currentArtworkUrl: string | null;
  queue: Song[];
  queueIndex: number;
  isPlaying: boolean;
  isBuffering: boolean;
  isRefreshingUrl: boolean;
  volume: number;
  muted: boolean;
  shuffle: boolean;
  repeatMode: RepeatMode;
  error: string | null;
  enginePlatform: 'android-media3' | 'web-html5';
  isExpanded: boolean;
  isQueueOpen: boolean;
  playSong: (song: Song, queueContext?: Song[], startPositionSec?: number) => Promise<void>;
  togglePlay: () => Promise<void>;
  playNext: () => Promise<void>;
  playPrevious: () => Promise<void>;
  seek: (seconds: number) => Promise<void>;
  setVolume: (volume: number) => void;
  toggleMute: () => void;
  toggleShuffle: () => void;
  cycleRepeatMode: () => void;
  addToQueue: (song: Song) => void;
  removeFromQueue: (index: number) => void;
  clearQueue: () => void;
  setExpanded: (open: boolean) => void;
  setQueueOpen: (open: boolean) => void;
  stopPlayback: () => void;
}

const PlaybackTimeContext = createContext<PlaybackTimeContextValue>({ currentTime: 0, duration: 0 });
const PlayerContext = createContext<PlayerContextValue | null>(null);

export function PlayerProvider({ children }: { children: React.ReactNode }) {
  const { user, getIdToken, profile } = useAuth();
  const toast = useToast();

  const initialPrefs = useRef(loadPrefs()).current;
  const [currentSong, setCurrentSong] = useState<Song | null>(null);
  const [currentArtworkUrl, setCurrentArtworkUrl] = useState<string | null>(null);
  const [queue, setQueue] = useState<Song[]>([]);
  const [queueIndex, setQueueIndex] = useState(-1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [isRefreshingUrl, setIsRefreshingUrl] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolumeState] = useState(initialPrefs.volume);
  const [muted, setMuted] = useState(false);
  const [shuffle, setShuffle] = useState(initialPrefs.shuffle);
  const [repeatMode, setRepeatMode] = useState<RepeatMode>(initialPrefs.repeatMode);
  const [error, setError] = useState<string | null>(null);
  const [isExpanded, setExpanded] = useState(false);
  const [isQueueOpen, setQueueOpen] = useState(false);
  const [enginePlatform, setEnginePlatform] = useState<'android-media3' | 'web-html5'>('web-html5');

  const engineRef = useRef<CloudAudioEngine | null>(null);
  const currentSongRef = useRef<Song | null>(null);
  const queueRef = useRef<Song[]>([]);
  const queueIndexRef = useRef(-1);
  const shuffleRef = useRef(shuffle);
  const repeatModeRef = useRef(repeatMode);
  const currentTimeRef = useRef(0);
  const durationRef = useRef(0);
  const lastUiTickRef = useRef(-1);
  const isPlayingRef = useRef(false);
  const volumeRef = useRef(volume);
  const mutedRef = useRef(muted);
  const urlExpiresAtRef = useRef<number>(0);
  const lastHistoryWriteRef = useRef<number>(0);
  const savedDurationIdsRef = useRef<Set<string>>(new Set());
  const refreshAttemptsRef = useRef<number>(0);
  const playRequestIdRef = useRef<number>(0);
  const playSongInternalRef = useRef<(song: Song, startAt?: number) => Promise<void>>(async () => undefined);
  const playNextRef = useRef<() => Promise<void>>(async () => undefined);
  const playPreviousRef = useRef<() => Promise<void>>(async () => undefined);
  const userRef = useRef(user);
  const toastRef = useRef(toast);
  const refreshActiveSignedUrlRef = useRef<(preservePlay: boolean) => Promise<boolean>>(async () => false);

  currentSongRef.current = currentSong;
  userRef.current = user;
  toastRef.current = toast;
  queueRef.current = queue;
  queueIndexRef.current = queueIndex;
  shuffleRef.current = shuffle;
  repeatModeRef.current = repeatMode;
  currentTimeRef.current = currentTime;
  durationRef.current = duration;
  isPlayingRef.current = isPlaying;
  volumeRef.current = volume;
  mutedRef.current = muted;

  // Persist lightweight player prefs only (NEVER audio data)
  useEffect(() => {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ volume, shuffle, repeatMode }));
    } catch {
      // Ignore storage quota errors
    }
  }, [volume, shuffle, repeatMode]);

  const refreshActiveSignedUrl = useCallback(
    async (preservePlay: boolean) => {
      const song = currentSongRef.current;
      if (!song || !user || !engineRef.current) return false;
      setIsRefreshingUrl(true);
      try {
        if (song.storageProvider === 'gdrive' || isGdriveKey(song.r2ObjectKey)) {
          const forceReauth = refreshAttemptsRef.current >= 1;
          if (engineRef.current.platform === 'android-media3') {
            const token = await ensureDriveToken({
              allowInteractive: true,
              forceRefresh: forceReauth,
            });
            await engineRef.current.loadAndPlay({
              song,
              streamUrl: getDriveMediaUrl(song.r2ObjectKey),
              authToken: token,
              artworkUrl: `${window.location.origin}/default-cover-512.png`,
              startPositionSec: currentTimeRef.current,
              volume: mutedRef.current ? 0 : volumeRef.current,
              autoPlay: preservePlay,
            });
            urlExpiresAtRef.current = Date.now() + 3000_000;
          } else {
            const blobUrl = await fetchDriveAudioBlobUrl(song.r2ObjectKey);
            await engineRef.current.replaceStreamUrl(blobUrl, currentTimeRef.current, preservePlay);
            urlExpiresAtRef.current = 0;
          }
          setError(null);
          setIsRefreshingUrl(false);
          return true;
        }
        invalidateStreamUrl(song.songId);
        const signed = await fetchStreamUrlCached(song.songId, getIdToken, true);
        urlExpiresAtRef.current = signed.expiresAt;
        await engineRef.current.replaceStreamUrl(signed.url, currentTimeRef.current, preservePlay);
        setError(null);
        setIsRefreshingUrl(false);
        return true;
      } catch (err) {
        setIsRefreshingUrl(false);
        const message = err instanceof Error ? err.message : 'Unable to refresh stream authorization.';
        setError(message);
        return false;
      }
    },
    [getIdToken, user]
  );

  refreshActiveSignedUrlRef.current = refreshActiveSignedUrl;

  // Proactive refresh 45 seconds before signed playback URL expires
  useEffect(() => {
    if (!currentSong || !isPlaying) return;
    const interval = window.setInterval(() => {
      if (urlExpiresAtRef.current > 0 && urlExpiresAtRef.current - Date.now() < 45_000) {
        void refreshActiveSignedUrl(isPlayingRef.current);
      }
    }, 15_000);
    return () => window.clearInterval(interval);
  }, [currentSong, isPlaying, refreshActiveSignedUrl]);

  // Recover gracefully when browser reconnects from offline state
  useEffect(() => {
    const handleOnline = () => {
      if (currentSongRef.current && error) {
        toast.info('Back online', 'Refreshing cloud stream...');
        void refreshActiveSignedUrl(true);
      }
    };
    const handleOffline = () => {
      if (isPlayingRef.current) {
        setError('Offline — waiting for network connection to resume cloud stream.');
      }
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [error, refreshActiveSignedUrl, toast]);

  // Automatically stop audio and remove notification when the user closes the tab, slide, or app
  useEffect(() => {
    const handleCloseOrUnload = () => {
      void engineRef.current?.stop();
    };
    window.addEventListener('pagehide', handleCloseOrUnload);
    window.addEventListener('beforeunload', handleCloseOrUnload);
    return () => {
      window.removeEventListener('pagehide', handleCloseOrUnload);
      window.removeEventListener('beforeunload', handleCloseOrUnload);
    };
  }, []);

  // Initialize shared streaming engine ONCE (never destroy on Firebase user/token refresh!)
  useEffect(() => {
    const engine = new CloudAudioEngine({
      onPlayStateChange: (playing) => setIsPlaying(playing),
      onBufferingChange: (buffering) => setIsBuffering(buffering),
      onTimeUpdate: (time, dur) => {
        currentTimeRef.current = time;
        const quantized = Math.floor(time * 2) / 2;
        if (quantized !== lastUiTickRef.current) {
          lastUiTickRef.current = quantized;
          setCurrentTime(time);
        }
        if (dur > 0 && Math.abs(dur - durationRef.current) >= 0.5) {
          durationRef.current = dur;
          setDuration(dur);
        }

        // Persist missing track duration immediately as soon as real metadata loads
        const song = currentSongRef.current;
        const activeUser = userRef.current;
        if (
          activeUser &&
          song &&
          song.duration <= 0 &&
          dur > 1 &&
          !savedDurationIdsRef.current.has(song.songId)
        ) {
          savedDurationIdsRef.current.add(song.songId);
          void updateSongMetadata(activeUser.uid, song.songId, { duration: dur }).catch(() => {
            savedDurationIdsRef.current.delete(song.songId);
          });
        }

        // Save history position every 25 seconds while playing (Firestore traffic-friendly)
        if (activeUser && song && time > 3 && Date.now() - lastHistoryWriteRef.current > 25_000) {
          lastHistoryWriteRef.current = Date.now();
          void recordPlaybackHistory(activeUser.uid, song.songId, time, false).catch(() => undefined);
        }
      },
      onEnded: () => {
        if (repeatModeRef.current === 'one' && currentSongRef.current) {
          void playSongInternalRef.current(currentSongRef.current, 0);
        } else {
          void playNextRef.current();
        }
      },
      onError: (message, mayBeExpired) => {
        if (mayBeExpired && refreshAttemptsRef.current < 2 && currentSongRef.current) {
          refreshAttemptsRef.current += 1;
          void refreshActiveSignedUrlRef.current(true);
          return;
        }
        setError(message);
        toastRef.current.error('Playback error', message);
      },
      onNext: () => void playNextRef.current(),
      onPrevious: () => void playPreviousRef.current(),
    });
    engineRef.current = engine;
    setEnginePlatform(engine.platform);

    return () => {
      engine.destroy();
      engineRef.current = null;
    };
  }, []);

  // Keep Web Media Session artwork synced with real bitmap images (never empty [])
  useEffect(() => {
    if (!currentSong || !('mediaSession' in navigator)) return;
    const origin = window.location.origin;
    const artworkList: MediaImage[] = currentArtworkUrl
      ? [
          {
            src: currentArtworkUrl,
            sizes: '512x512',
            type: detectArtworkMimeType(currentSong.artworkObjectKey || currentArtworkUrl),
          },
        ]
      : [
          { src: `${origin}/icon-192.png`, sizes: '192x192', type: 'image/png' },
          { src: `${origin}/default-cover-512.png`, sizes: '512x512', type: 'image/png' },
        ];

    navigator.mediaSession.metadata = new MediaMetadata({
      title: currentSong.title,
      artist: currentSong.artist,
      album: currentSong.album,
      artwork: artworkList,
    });
  }, [currentSong, currentArtworkUrl]);

  // Stop playback & clear in-memory signed URL cache when user signs out
  useEffect(() => {
    if (!user) {
      clearStreamUrlCache();
      engineRef.current?.stop();
      setCurrentSong(null);
      setCurrentArtworkUrl(null);
      setQueue([]);
      setQueueIndex(-1);
      setIsPlaying(false);
      setCurrentTime(0);
      setDuration(0);
      setError(null);
      setExpanded(false);
    }
  }, [user]);

  const playSongInternal = useCallback(
    async (song: Song, startPositionSec = 0) => {
      if (!user || !engineRef.current) return;
      const reqId = ++playRequestIdRef.current;
      refreshAttemptsRef.current = 0;
      setError(null);
      setIsBuffering(true);
      setCurrentSong(song);
      // Immediately clear previous track's cover art & silence previous audio (0 ms perceived latency!)
      setCurrentArtworkUrl(null);
      lastUiTickRef.current = -1;
      setCurrentTime(startPositionSec);
      durationRef.current = song.duration || 0;
      setDuration(song.duration || 0);
      void engineRef.current.pause();

      // Resolve artwork URL in parallel (non-blocking)
      const fallbackArtUrl = `${window.location.origin}/default-cover-512.png`;
      const artworkPromise = resolveArtworkUrl(song.artworkObjectKey, getIdToken).then((art) => {
        if (playRequestIdRef.current === reqId && currentSongRef.current?.songId === song.songId) {
          setCurrentArtworkUrl(art);
        }
        return art;
      });

      // Pre-warm nearby queue tracks (next 3 & previous 2 B2 songs) so rapid skipping hits RAM in 0 ms
      const warmNearbyTracks = () => {
        if (playRequestIdRef.current !== reqId) return;
        const q = queueRef.current;
        if (q.length <= 1) return;
        const idx = queueIndexRef.current;
        const nearbyIds: string[] = [];
        for (const offset of [1, 2, 3, -1, -2]) {
          const wrapped = (idx + offset + q.length) % q.length;
          const candidate = q[wrapped];
          if (
            candidate &&
            candidate.songId !== song.songId &&
            candidate.storageProvider !== 'gdrive' &&
            !isGdriveKey(candidate.r2ObjectKey)
          ) {
            nearbyIds.push(candidate.songId);
          }
        }
        if (nearbyIds.length === 0) return;
        void prefetchStreamUrls(nearbyIds, getIdToken).then(() => {
          const cachedNext = getCachedStreamUrl(nearbyIds[0]);
          if (cachedNext && engineRef.current && playRequestIdRef.current === reqId) {
            engineRef.current.preloadNext(cachedNext.url);
          }
        });
      };

      try {
        const isDriveSong = song.storageProvider === 'gdrive' || isGdriveKey(song.r2ObjectKey);
        let streamUrl = '';
        let authToken: string | null = null;

        if (isDriveSong) {
          if (engineRef.current.platform === 'android-media3') {
            authToken = await ensureDriveToken();
            streamUrl = getDriveMediaUrl(song.r2ObjectKey);
            urlExpiresAtRef.current = Date.now() + 3000_000;
          } else {
            streamUrl = await fetchDriveAudioBlobUrl(song.r2ObjectKey);
            urlExpiresAtRef.current = 0; // In-memory Blob URL does not expire
          }
        } else {
          // Fast path: if signed URL is already cached in RAM, start IMMEDIATELY (0 ms Worker wait!)
          const signed = getCachedStreamUrl(song.songId) || (await fetchStreamUrlCached(song.songId, getIdToken));
          streamUrl = signed.url;
          urlExpiresAtRef.current = signed.expiresAt;
        }

        // Ignore stale async finishes if user already tapped another song
        if (playRequestIdRef.current !== reqId) return;

        // On native Android, wait briefly (150ms max) for non-blob artwork so skipping feels instant
        const resolvedArt =
          engineRef.current.platform === 'android-media3'
            ? await Promise.race([artworkPromise, new Promise<null>((r) => setTimeout(() => r(null), 150))])
            : null;
        if (playRequestIdRef.current !== reqId) return;
        const artUrl =
          resolvedArt && !resolvedArt.startsWith('blob:') ? resolvedArt : fallbackArtUrl;
        await engineRef.current.loadAndPlay({
          song,
          streamUrl,
          authToken,
          artworkUrl: artUrl,
          startPositionSec,
          volume: mutedRef.current ? 0 : volumeRef.current,
          autoPlay: true,
        });
        if (playRequestIdRef.current !== reqId) return;
        lastHistoryWriteRef.current = Date.now();
        void recordPlaybackHistory(user.uid, song.songId, startPositionSec, true).catch(() => undefined);
        window.setTimeout(warmNearbyTracks, 400);
      } catch (err) {
        if (playRequestIdRef.current !== reqId) return;
        setIsBuffering(false);
        setIsPlaying(false);
        const msg = err instanceof Error ? err.message : 'Unable to start cloud stream.';
        setError(msg);
        toast.error('Cannot stream track', msg);
      }
    },
    [user, getIdToken, toast]
  );

  playSongInternalRef.current = playSongInternal;

  const playSong = useCallback(
    async (song: Song, queueContext?: Song[], startPositionSec = 0) => {
      if (queueContext && queueContext.length > 0) {
        setQueue(queueContext);
        const idx = queueContext.findIndex((s) => s.songId === song.songId);
        setQueueIndex(idx >= 0 ? idx : 0);
      } else {
        const existingIdx = queueRef.current.findIndex((s) => s.songId === song.songId);
        if (existingIdx >= 0) {
          setQueueIndex(existingIdx);
        } else {
          setQueue((prev) => {
            const next = [...prev, song];
            setQueueIndex(next.length - 1);
            return next;
          });
        }
      }
      await playSongInternal(song, startPositionSec);
    },
    [playSongInternal]
  );

  const togglePlay = useCallback(async () => {
    if (!engineRef.current || !currentSongRef.current) return;
    if (isPlayingRef.current) {
      await engineRef.current.pause();
    } else {
      // If signed URL already expired while paused, refresh smoothly before resuming
      if (urlExpiresAtRef.current > 0 && urlExpiresAtRef.current - Date.now() < 15_000) {
        await refreshActiveSignedUrl(true);
      } else {
        await engineRef.current.resume().catch(async () => {
          await refreshActiveSignedUrl(true);
        });
      }
    }
  }, [refreshActiveSignedUrl]);

  const playNext = useCallback(async () => {
    const q = queueRef.current;
    if (q.length === 0) return;

    if (shuffleRef.current && q.length > 1) {
      let nextIdx = queueIndexRef.current;
      while (nextIdx === queueIndexRef.current) {
        nextIdx = Math.floor(Math.random() * q.length);
      }
      setQueueIndex(nextIdx);
      await playSongInternal(q[nextIdx], 0);
      return;
    }

    const nextIdx = queueIndexRef.current + 1;
    if (nextIdx < q.length) {
      setQueueIndex(nextIdx);
      await playSongInternal(q[nextIdx], 0);
    } else if (repeatModeRef.current === 'all' || profile?.preferences?.autoplay) {
      if (repeatModeRef.current === 'all') {
        setQueueIndex(0);
        await playSongInternal(q[0], 0);
      } else {
        setIsPlaying(false);
        await engineRef.current?.pause();
      }
    } else {
      setIsPlaying(false);
      await engineRef.current?.pause();
    }
  }, [playSongInternal, profile?.preferences?.autoplay]);

  const playPrevious = useCallback(async () => {
    const q = queueRef.current;
    if (currentTimeRef.current > 4 && currentSongRef.current) {
      await engineRef.current?.seek(0);
      setCurrentTime(0);
      return;
    }
    if (q.length === 0) return;
    const prevIdx = queueIndexRef.current - 1;
    if (prevIdx >= 0) {
      setQueueIndex(prevIdx);
      await playSongInternal(q[prevIdx], 0);
    } else if (repeatModeRef.current === 'all') {
      const last = q.length - 1;
      setQueueIndex(last);
      await playSongInternal(q[last], 0);
    } else {
      await engineRef.current?.seek(0);
      setCurrentTime(0);
    }
  }, [playSongInternal]);

  playNextRef.current = playNext;
  playPreviousRef.current = playPrevious;

  const seek = useCallback(async (seconds: number) => {
    currentTimeRef.current = seconds;
    lastUiTickRef.current = Math.floor(seconds * 2) / 2;
    setCurrentTime(seconds);
    await engineRef.current?.seek(seconds);
  }, []);

  const setVolume = useCallback((nextVol: number) => {
    const clamped = Math.min(1, Math.max(0, nextVol));
    setVolumeState(clamped);
    setMuted(clamped === 0);
    void engineRef.current?.setVolume(clamped);
  }, []);

  const toggleMute = useCallback(() => {
    setMuted((prev) => {
      const next = !prev;
      void engineRef.current?.setVolume(next ? 0 : volumeRef.current);
      return next;
    });
  }, []);

  const toggleShuffle = useCallback(() => setShuffle((prev) => !prev), []);

  const cycleRepeatMode = useCallback(() => {
    setRepeatMode((prev) => (prev === 'off' ? 'all' : prev === 'all' ? 'one' : 'off'));
  }, []);

  const addToQueue = useCallback(
    (song: Song) => {
      setQueue((prev) => [...prev, song]);
      toast.info('Added to queue', song.title);
    },
    [toast]
  );

  const removeFromQueue = useCallback((index: number) => {
    setQueue((prev) => prev.filter((_, i) => i !== index));
    setQueueIndex((prevIdx) => (index < prevIdx ? prevIdx - 1 : prevIdx));
  }, []);

  const clearQueue = useCallback(() => {
    const current = currentSongRef.current;
    if (current) {
      setQueue([current]);
      setQueueIndex(0);
    } else {
      setQueue([]);
      setQueueIndex(-1);
    }
  }, []);

  const stopPlayback = useCallback(() => {
    void engineRef.current?.stop();
    setCurrentSong(null);
    setCurrentArtworkUrl(null);
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setExpanded(false);
  }, []);

  const timeValue = useMemo<PlaybackTimeContextValue>(
    () => ({ currentTime, duration }),
    [currentTime, duration]
  );

  const playerValue = useMemo<PlayerContextValue>(
    () => ({
      currentSong,
      currentArtworkUrl,
      queue,
      queueIndex,
      isPlaying,
      isBuffering,
      isRefreshingUrl,
      volume,
      muted,
      shuffle,
      repeatMode,
      error,
      enginePlatform,
      isExpanded,
      isQueueOpen,
      playSong,
      togglePlay,
      playNext,
      playPrevious,
      seek,
      setVolume,
      toggleMute,
      toggleShuffle,
      cycleRepeatMode,
      addToQueue,
      removeFromQueue,
      clearQueue,
      setExpanded,
      setQueueOpen,
      stopPlayback,
    }),
    [
      currentSong,
      currentArtworkUrl,
      queue,
      queueIndex,
      isPlaying,
      isBuffering,
      isRefreshingUrl,
      volume,
      muted,
      shuffle,
      repeatMode,
      error,
      enginePlatform,
      isExpanded,
      isQueueOpen,
      playSong,
      togglePlay,
      playNext,
      playPrevious,
      seek,
      setVolume,
      toggleMute,
      toggleShuffle,
      cycleRepeatMode,
      addToQueue,
      removeFromQueue,
      clearQueue,
      stopPlayback,
    ]
  );

  return (
    <PlayerContext.Provider value={playerValue}>
      <PlaybackTimeContext.Provider value={timeValue}>{children}</PlaybackTimeContext.Provider>
    </PlayerContext.Provider>
  );
}

export function usePlayerTime(): PlaybackTimeContextValue {
  return useContext(PlaybackTimeContext);
}

export function usePlayer(): PlayerContextValue {
  const ctx = useContext(PlayerContext);
  if (!ctx) throw new Error('usePlayer must be used inside <PlayerProvider>.');
  return ctx;
}
