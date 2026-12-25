import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  subscribeAlbums,
  subscribeHistory,
  subscribePlaylists,
  subscribeSongs,
} from '@/services/firestore/db';
import { useAuth } from './AuthContext';
import { clearArtworkUrlCache } from '@/services/storage/artworkCache';
import { clearStreamUrlCache, prefetchStreamUrls } from '@/services/music/streamUrlCache';
import { syncDailyMusicReminders } from '@/services/notifications/musicReminders';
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
        // Pre-sign the first 15 songs in 1 batch request (zero audio bytes downloaded)
        if (data.length > 0) {
          void prefetchStreamUrls(
            data.slice(0, 15).map((s) => s.songId),
            getIdToken
          );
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
        void syncDailyMusicReminders(data, latestSongs, true);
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
