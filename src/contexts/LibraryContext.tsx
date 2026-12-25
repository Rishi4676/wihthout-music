import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import { LocalNotifications } from '@capacitor/local-notifications';
import {
  subscribeAlbums,
  subscribeHistory,
  subscribePlaylists,
  subscribeSongs,
} from '@/services/firestore/db';
import { useAuth } from './AuthContext';
import { clearArtworkUrlCache } from '@/services/storage/artworkCache';
import { clearStreamUrlCache, prefetchStreamUrls } from '@/services/music/streamUrlCache';
import {
  cancelComebackReminder,
  requestNotificationPermissionOnce,
  scheduleComebackReminder,
  syncDailyMusicReminders,
} from '@/services/notifications/musicReminders';
import type { Album, HistoryEntry, Playlist, Song } from '@/types';

interface LibraryContextValue {
  songs: Song[];
  albums: Album[];
  playlists: Playlist[];
  history: HistoryEntry[];
  loading: boolean;
  error: string | null;
  songMap: Map<string, Song>;
  favoriteSongs: Song[];
  genres: string[];
  recentlyPlayedSongs: Array<{ song: Song; entry: HistoryEntry }>;
  removeSongOptimistically: (songId: string) => void;
  restoreSong: (song: Song) => void;
}

const LibraryContext = createContext<LibraryContextValue | null>(null);

export function LibraryProvider({ children }: { children: React.ReactNode }) {
  const { user, configured, getIdToken } = useAuth();
  const [songs, setSongs] = useState<Song[]>([]);
  const [albums, setAlbums] = useState<Album[]>([]);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const songsRef = useRef<Song[]>([]);
  const historyRef = useRef<HistoryEntry[]>([]);
  songsRef.current = songs;
  historyRef.current = history;

  // Schedule closed-app "come back & listen" notification when user leaves/closes the app,
  // and cancel it as soon as they reopen the app.
  useEffect(() => {
    void cancelComebackReminder();

    const handleLeave = () => {
      void scheduleComebackReminder(historyRef.current, songsRef.current);
    };
    const handleEnter = () => {
      void cancelComebackReminder();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') handleLeave();
      else handleEnter();
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', handleLeave);

    let appStateHandle: { remove: () => Promise<void> } | null = null;
    let notifActionHandle: { remove: () => Promise<void> } | null = null;

    if (Capacitor.isNativePlatform()) {
      void CapApp.addListener('appStateChange', ({ isActive }) => {
        if (isActive) handleEnter();
        else handleLeave();
      }).then((h) => {
        appStateHandle = h;
      });
      void LocalNotifications.addListener('localNotificationActionPerformed', () => {
        handleEnter();
      }).then((h) => {
        notifActionHandle = h;
      });
    }

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', handleLeave);
      void appStateHandle?.remove();
      void notifActionHandle?.remove();
    };
  }, []);

  useEffect(() => {
    if (!configured || !user) {
      setSongs([]);
      setAlbums([]);
      setPlaylists([]);
      setHistory([]);
      setLoading(false);
      setError(null);
      clearArtworkUrlCache();
      clearStreamUrlCache();
      return;
    }

    setLoading(true);
    setError(null);
    // Ask notification permission cleanly once after sign-in so closed-app & update alerts work
    void requestNotificationPermissionOnce().then((granted) => {
      if (granted) void syncDailyMusicReminders(historyRef.current, songsRef.current, false, true);
    });
    let loadedCount = 0;
    const markLoaded = () => {
      loadedCount += 1;
      if (loadedCount >= 2) setLoading(false);
    };

    let latestSongs: Song[] = [];
    const unsubSongs = subscribeSongs(
      user.uid,
      (data) => {
        latestSongs = data;
        setSongs(data);
        markLoaded();
        // Pre-sign the first 15 B2 songs in 1 batch request (zero audio bytes downloaded)
        const b2Ids = data
          .filter((s) => s.storageProvider !== 'gdrive' && !s.r2ObjectKey.startsWith('gdrive:'))
          .slice(0, 15)
          .map((s) => s.songId);
        if (b2Ids.length > 0) {
          void prefetchStreamUrls(b2Ids, getIdToken);
        }
      },
      (err) => {
        setError(err.message);
        markLoaded();
      }
    );

    const unsubAlbums = subscribeAlbums(user.uid, setAlbums, (err) => console.warn('Albums error:', err));

    const unsubPlaylists = subscribePlaylists(
      user.uid,
      (data) => {
        setPlaylists(data);
        markLoaded();
      },
      (err) => {
        console.warn('Playlists error:', err);
        markLoaded();
      }
    );

    const unsubHistory = subscribeHistory(
      user.uid,
      (data) => {
        setHistory(data);
        // Throttled internally (every 30 min) so playback updates never cancel pending comeback alarms
        void syncDailyMusicReminders(data, latestSongs, false);
      },
      (err) => console.warn('History error:', err)
    );

    return () => {
      unsubSongs();
      unsubAlbums();
      unsubPlaylists();
      unsubHistory();
    };
  }, [user, configured, getIdToken]);

  const songMap = useMemo(() => {
    const map = new Map<string, Song>();
    songs.forEach((s) => map.set(s.songId, s));
    return map;
  }, [songs]);

  const favoriteSongs = useMemo(() => songs.filter((s) => s.isFavorite), [songs]);

  const genres = useMemo(() => {
    const set = new Set<string>();
    songs.forEach((s) => {
      if (s.genre) set.add(s.genre);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [songs]);

  const recentlyPlayedSongs = useMemo(() => {
    return history
      .map((entry) => {
        const song = songMap.get(entry.songId);
        return song ? { song, entry } : null;
      })
      .filter((x): x is { song: Song; entry: HistoryEntry } => x !== null);
  }, [history, songMap]);

  const removeSongOptimistically = useCallback((songId: string) => {
    setSongs((prev) => prev.filter((s) => s.songId !== songId));
  }, []);

  const restoreSong = useCallback((song: Song) => {
    setSongs((prev) => {
      if (prev.some((s) => s.songId === song.songId)) return prev;
      return [song, ...prev].sort((a, b) => b.uploadedAt - a.uploadedAt);
    });
  }, []);

  return (
    <LibraryContext.Provider
      value={{
        songs,
        albums,
        playlists,
        history,
        loading,
        error,
        songMap,
        favoriteSongs,
        genres,
        recentlyPlayedSongs,
        removeSongOptimistically,
        restoreSong,
      }}
    >
      {children}
    </LibraryContext.Provider>
  );
}

export function useLibrary(): LibraryContextValue {
  const ctx = useContext(LibraryContext);
  if (!ctx) throw new Error('useLibrary must be used inside <LibraryProvider>.');
  return ctx;
}
