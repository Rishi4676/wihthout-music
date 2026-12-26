import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { CloudAudioEngine } from '@/services/music/audioEngine';
import {
  clearStreamUrlCache,
  fetchStreamUrlCached,
  getCachedStreamUrl,
  invalidateStreamUrl,
  prefetchStreamUrls,
} from '@/services/music/streamUrlCache';
import { resolveSongArtworkUrl } from '@/services/storage/artworkCache';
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
  playbackSpeed?: number;
  eqEnabled?: boolean;
  eqBands?: number[];
  eqPreset?: string;
}

const DEFAULT_EQ_BANDS = [0, 0, 0, 0, 0];

function loadPrefs(): StoredPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) {
      return {
        volume: 0.85,
        shuffle: false,
        repeatMode: 'all',
        playbackSpeed: 1,
        eqEnabled: false,
        eqBands: DEFAULT_EQ_BANDS,
        eqPreset: 'Normal',
      };
    }
    const parsed = JSON.parse(raw) as Partial<StoredPrefs>;
    const validBands =
      Array.isArray(parsed.eqBands) && parsed.eqBands.length === 5
        ? parsed.eqBands.map((b) => Math.min(12, Math.max(-12, Number(b) || 0)))
        : DEFAULT_EQ_BANDS;
    return {
      volume: typeof parsed.volume === 'number' ? Math.min(1, Math.max(0, parsed.volume)) : 0.85,
      shuffle: Boolean(parsed.shuffle),
      repeatMode:
        parsed.repeatMode === 'off' || parsed.repeatMode === 'all' || parsed.repeatMode === 'one'
          ? parsed.repeatMode
          : 'all',
      playbackSpeed:
        typeof parsed.playbackSpeed === 'number'
          ? Math.min(2, Math.max(0.5, parsed.playbackSpeed))
          : 1,
      eqEnabled: Boolean(parsed.eqEnabled),
      eqBands: validBands,
      eqPreset: typeof parsed.eqPreset === 'string' ? parsed.eqPreset : 'Normal',
    };
  } catch {
    return {
      volume: 0.85,
      shuffle: false,
      repeatMode: 'all',
      playbackSpeed: 1,
      eqEnabled: false,
      eqBands: DEFAULT_EQ_BANDS,
      eqPreset: 'Normal',
    };
  }
}

interface PlaybackTimeContextValue {
  currentTime: number;
  duration: number;
}

export type SleepTimerMode = 'off' | 'endOfTrack' | 'countdown';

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
  playbackSpeed: number;
  eqEnabled: boolean;
  eqBands: number[];
  eqPreset: string;
  sleepTimerMode: SleepTimerMode;
  sleepTimerRemainingSec: number | null;
  loopA: number | null;
  loopB: number | null;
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
  setPlaybackSpeed: (speed: number) => void;
  setEqualizer: (enabled: boolean, bands: number[], preset?: string) => void;
  setSleepTimer: (minutes: number | 'endOfTrack' | null) => void;
  cycleAbLoop: () => void;
  clearAbLoop: () => void;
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
  const [playbackSpeed, setPlaybackSpeedState] = useState<number>(initialPrefs.playbackSpeed ?? 1);
  const [eqEnabled, setEqEnabledState] = useState<boolean>(Boolean(initialPrefs.eqEnabled));
  const [eqBands, setEqBandsState] = useState<number[]>(initialPrefs.eqBands ?? DEFAULT_EQ_BANDS);
  const [eqPreset, setEqPresetState] = useState<string>(initialPrefs.eqPreset ?? 'Normal');
  const [sleepTimerMode, setSleepTimerMode] = useState<SleepTimerMode>('off');
  const [sleepTimerEndsAt, setSleepTimerEndsAt] = useState<number | null>(null);
  const [sleepTimerRemainingSec, setSleepTimerRemainingSec] = useState<number | null>(null);
  const [loopA, setLoopA] = useState<number | null>(null);
  const [loopB, setLoopB] = useState<number | null>(null);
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
  const sleepTimerModeRef = useRef<SleepTimerMode>(sleepTimerMode);
  const loopARef = useRef<number | null>(loopA);
  const loopBRef = useRef<number | null>(loopB);
  const playbackSpeedRef = useRef(playbackSpeed);
  const eqEnabledRef = useRef(eqEnabled);
  const eqBandsRef = useRef(eqBands);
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
  sleepTimerModeRef.current = sleepTimerMode;
  loopARef.current = loopA;
  loopBRef.current = loopB;
  playbackSpeedRef.current = playbackSpeed;
  eqEnabledRef.current = eqEnabled;
  eqBandsRef.current = eqBands;
  currentTimeRef.current = currentTime;
  durationRef.current = duration;
  isPlayingRef.current = isPlaying;
  volumeRef.current = volume;
  mutedRef.current = muted;

  // Persist lightweight player prefs only (NEVER audio data)
  useEffect(() => {
    try {
      localStorage.setItem(
        PREFS_KEY,
        JSON.stringify({ volume, shuffle, repeatMode, playbackSpeed, eqEnabled, eqBands, eqPreset })
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [volume, shuffle, repeatMode, playbackSpeed, eqEnabled, eqBands, eqPreset]);

  // Countdown tick for sleep timer
  useEffect(() => {
    if (sleepTimerMode !== 'countdown' || !sleepTimerEndsAt) {
      setSleepTimerRemainingSec(null);
      return;
    }
    const update = () => {
      const left = Math.max(0, Math.ceil((sleepTimerEndsAt - Date.now()) / 1000));
      setSleepTimerRemainingSec(left);
      if (left <= 0) {
        setSleepTimerMode('off');
        setSleepTimerEndsAt(null);
        setSleepTimerRemainingSec(null);
        void engineRef.current?.pause();
        toastRef.current.info('Sleep timer finished', 'Playback paused.');
      }
    };
    update();
    const id = window.setInterval(update, 1000);
    return () => window.clearInterval(id);
  }, [sleepTimerMode, sleepTimerEndsAt]);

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

        // Enforce A-B repeat loop if both points are set
        if (
          loopARef.current !== null &&
          loopBRef.current !== null &&
          loopBRef.current > loopARef.current + 0.5 &&
          time >= loopBRef.current
        ) {
          currentTimeRef.current = loopARef.current;
          void engineRef.current?.seek(loopARef.current);
          return;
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
        if (sleepTimerModeRef.current === 'endOfTrack') {
          setSleepTimerMode('off');
          setSleepTimerEndsAt(null);
          setSleepTimerRemainingSec(null);
          setIsPlaying(false);
          toastRef.current.info('Sleep timer finished', 'Paused at end of track.');
          return;
        }
        if (repeatModeRef.current === 'one' && currentSongRef.current) {
          void playSongInternalRef.current(currentSongRef.current, 0);
        } else {
          void playNextRef.current();
        }
      },
      onError: (message, mayBeExpired) => {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          window.dispatchEvent(new CustomEvent('without:stream-offline'));
          setError('Offline — waiting for internet connection to resume cloud stream.');
          return;
        }
        if (mayBeExpired && refreshAttemptsRef.current < 2 && currentSongRef.current) {
          refreshAttemptsRef.current += 1;
          void refreshActiveSignedUrlRef.current(true);
          return;
        }
        if (/network|connection|internet|offline/i.test(message)) {
          window.dispatchEvent(new CustomEvent('without:stream-offline'));
        }
        setError(message);
        toastRef.current.error('Playback error', message);
      },
      onNext: () => void playNextRef.current(),
      onPrevious: () => void playPreviousRef.current(),
    });
    engineRef.current = engine;
    setEnginePlatform(engine.platform);
    void engine.setPlaybackSpeed(playbackSpeedRef.current);
    void engine.setEqualizer(eqEnabledRef.current, eqBandsRef.current);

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
      setLoopA(null);
      setLoopB(null);
      lastUiTickRef.current = -1;
      setCurrentTime(startPositionSec);
      durationRef.current = song.duration || 0;
      setDuration(song.duration || 0);
      void engineRef.current.pause();

      // Resolve artwork URL in parallel (non-blocking) AND push directly to Android notification when ready!
      const fallbackArtUrl = `${window.location.origin}/default-cover-512.png`;
      let playbackStarted = false;
      let latestResolvedArt: string | null = null;
      const artworkPromise = resolveSongArtworkUrl(song, getIdToken).then((art) => {
        if (playRequestIdRef.current === reqId && currentSongRef.current?.songId === song.songId) {
          latestResolvedArt = art;
          setCurrentArtworkUrl(art);
          // Push BOTH blob: (embedded Drive art) and https:// covers live to Android notification & lock screen!
          if (playbackStarted && art && engineRef.current?.platform === 'android-media3') {
            void engineRef.current.updateArtwork(song.songId, art);
          }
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

        // Start audio IMMEDIATELY (0 ms wait!) — send initial art if already ready, else push live once loaded.
        const initialArtUrl =
          latestResolvedArt && !String(latestResolvedArt).startsWith('blob:')
            ? latestResolvedArt
            : fallbackArtUrl;
        void artworkPromise;
        await engineRef.current.loadAndPlay({
          song,
          streamUrl,
          authToken,
          artworkUrl: initialArtUrl,
          startPositionSec,
          volume: mutedRef.current ? 0 : volumeRef.current,
          autoPlay: true,
        });
        if (playRequestIdRef.current !== reqId) return;
        playbackStarted = true;
        if (latestResolvedArt && engineRef.current.platform === 'android-media3') {
          void engineRef.current.updateArtwork(song.songId, latestResolvedArt);
        }
        lastHistoryWriteRef.current = Date.now();
        void recordPlaybackHistory(user.uid, song.songId, startPositionSec, true).catch(() => undefined);
        window.setTimeout(warmNearbyTracks, 400);
        // Quietly warm next track's artwork so skipping shows cover & notification instantly!
        const q = queueRef.current;
        const nextSong = q.length > 1 ? q[(queueIndexRef.current + 1) % q.length] : null;
        if (nextSong && nextSong.songId !== song.songId) {
          window.setTimeout(() => {
            if (playRequestIdRef.current === reqId) {
              void resolveSongArtworkUrl(nextSong, getIdToken).catch(() => undefined);
            }
          }, 900);
        }
      } catch (err) {
        if (playRequestIdRef.current !== reqId) return;
        setIsBuffering(false);
        setIsPlaying(false);
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          window.dispatchEvent(new CustomEvent('without:stream-offline'));
          setError('Offline — cannot stream from cloud right now.');
          return;
        }
        const msg = err instanceof Error ? err.message : 'Unable to start cloud stream.';
        if (/network|failed to fetch|offline/i.test(msg)) {
          window.dispatchEvent(new CustomEvent('without:stream-offline'));
        }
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

  const setPlaybackSpeed = useCallback((speed: number) => {
    const clamped = Math.min(2, Math.max(0.5, Number(speed.toFixed(2))));
    setPlaybackSpeedState(clamped);
    void engineRef.current?.setPlaybackSpeed(clamped);
  }, []);

  const setEqualizer = useCallback((enabled: boolean, bands: number[], preset = 'Custom') => {
    const normalized = [0, 1, 2, 3, 4].map((i) => Math.min(12, Math.max(-12, Number(bands[i] || 0))));
    setEqEnabledState(enabled);
    setEqBandsState(normalized);
    setEqPresetState(preset);
    void engineRef.current?.setEqualizer(enabled, normalized);
  }, []);

  const setSleepTimer = useCallback((minutes: number | 'endOfTrack' | null) => {
    if (minutes === null) {
      setSleepTimerMode('off');
      setSleepTimerEndsAt(null);
      setSleepTimerRemainingSec(null);
      return;
    }
    if (minutes === 'endOfTrack') {
      setSleepTimerMode('endOfTrack');
      setSleepTimerEndsAt(null);
      setSleepTimerRemainingSec(null);
      toast.info('Sleep timer set', 'Playback will pause after this track.');
      return;
    }
    const safeMin = Math.min(180, Math.max(1, Math.round(minutes)));
    setSleepTimerMode('countdown');
    setSleepTimerEndsAt(Date.now() + safeMin * 60_000);
    setSleepTimerRemainingSec(safeMin * 60);
    toast.info('Sleep timer set', `Playback will pause in ${safeMin} min.`);
  }, [toast]);

  const cycleAbLoop = useCallback(() => {
    const now = currentTimeRef.current;
    if (loopARef.current === null) {
      setLoopA(now);
      toast.info('A-B loop start set', `Point A saved at ${Math.floor(now)}s. Tap again to set B.`);
      return;
    }
    if (loopBRef.current === null) {
      if (now <= loopARef.current + 1) {
        toast.info('Point B must be after A', 'Play further ahead and tap again.');
        return;
      }
      setLoopB(now);
      toast.info('A-B loop active', 'Repeating selected section.');
      return;
    }
    setLoopA(null);
    setLoopB(null);
    toast.info('A-B loop cleared');
  }, [toast]);

  const clearAbLoop = useCallback(() => {
    setLoopA(null);
    setLoopB(null);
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
      setPlaybackSpeed,
      setEqualizer,
      setSleepTimer,
      cycleAbLoop,
      clearAbLoop,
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
      setPlaybackSpeed,
      setEqualizer,
      setSleepTimer,
      cycleAbLoop,
      clearAbLoop,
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
