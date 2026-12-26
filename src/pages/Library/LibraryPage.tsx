import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Grid2X2,
  List,
  Music2,
  Play,
  Search,
  Shuffle,
  Trash2,
  UploadCloud,
} from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useLibrary } from '@/contexts/LibraryContext';
import { usePlayer } from '@/contexts/PlayerContext';
import { useToast } from '@/contexts/ToastContext';
import { toggleSongFavorite } from '@/services/firestore/db';
import { deleteSongRemote } from '@/services/storage/apiClient';
import { deleteFileFromGoogleDrive, isGdriveKey } from '@/services/storage/googleDriveService';
import { deleteGdriveSongDoc } from '@/services/firestore/db';
import { invalidateStreamUrl } from '@/services/music/streamUrlCache';
import { SongCard } from '@/components/music/SongCard';
import { SongRow } from '@/components/music/SongRow';
import { EditSongModal } from '@/components/music/EditSongModal';
import { AddToPlaylistModal } from '@/components/music/AddToPlaylistModal';
import { ConfirmModal } from '@/components/common/ConfirmModal';
import { EmptyState } from '@/components/common/EmptyState';
import { useDeleteSong } from '@/hooks/useDeleteSong';
import type { Song, SortOption } from '@/types';

interface LibraryPageProps {
  mode?: 'library' | 'songs' | 'search';
}

const LIBRARY_PAGE_SIZE = 60;

export function LibraryPage({ mode = 'library' }: LibraryPageProps) {
  const { user, getIdToken } = useAuth();
  const { songs, genres, history, loading, removeSongOptimistically, restoreSong } = useLibrary();
  const { playSong, currentSong, stopPlayback } = usePlayer();
  const toast = useToast();
  const { requestDelete, deleteModal } = useDeleteSong();

  const [queryText, setQueryText] = useState('');
  const [selectedGenre, setSelectedGenre] = useState<string>('all');
  const [sortBy, setSortBy] = useState<SortOption>(mode === 'songs' ? 'title' : 'uploadedAt');
  const [view, setView] = useState<'list' | 'grid'>('list');
  const [editingSong, setEditingSong] = useState<Song | null>(null);
  const [playlistSong, setPlaylistSong] = useState<Song | null>(null);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(LIBRARY_PAGE_SIZE);

  useEffect(() => {
    setSortBy(mode === 'songs' ? 'title' : 'uploadedAt');
    setSelectionMode(false);
    setSelectedIds(new Set());
  }, [mode]);

  useEffect(() => {
    setVisibleLimit(LIBRARY_PAGE_SIZE);
  }, [queryText, selectedGenre, sortBy, mode]);

  const historyMap = useMemo(() => {
    const m = new Map<string, number>();
    history.forEach((h) => m.set(h.songId, h.playedAt));
    return m;
  }, [history]);

  const filteredSongs = useMemo(() => {
    const q = queryText.trim().toLowerCase();
    const list = songs.filter((song) => {
      if (selectedGenre !== 'all' && song.genre !== selectedGenre) return false;
      if (!q) return true;
      return (
        song.title.toLowerCase().includes(q) ||
        song.artist.toLowerCase().includes(q) ||
        song.album.toLowerCase().includes(q) ||
        song.genre.toLowerCase().includes(q)
      );
    });

    return [...list].sort((a, b) => {
      switch (sortBy) {
        case 'title':
          return a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true });
        case 'artist':
          return (
            a.artist.localeCompare(b.artist, undefined, { sensitivity: 'base', numeric: true }) ||
            a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true })
          );
        case 'recentlyPlayed':
          return (historyMap.get(b.songId) || 0) - (historyMap.get(a.songId) || 0);
        case 'uploadedAt':
        default:
          return b.uploadedAt - a.uploadedAt;
      }
    });
  }, [songs, queryText, selectedGenre, sortBy, historyMap]);

  const showAllSongs = mode === 'songs';
  const visibleSongs = useMemo(
    () => (showAllSongs ? filteredSongs : filteredSongs.slice(0, visibleLimit)),
    [showAllSongs, filteredSongs, visibleLimit]
  );
  const remainingSongsCount = showAllSongs ? 0 : Math.max(0, filteredSongs.length - visibleSongs.length);

  const handleFavorite = async (song: Song) => {
    if (!user) return;
    try {
      await toggleSongFavorite(user.uid, song.songId, !song.isFavorite);
    } catch (err) {
      toast.error('Failed to update favourite', err instanceof Error ? err.message : undefined);
    }
  };

  const handleBulkDelete = async () => {
    if (selectedIds.size === 0) return;
    setDeleting(true);
    const targets = Array.from(selectedIds)
      .map((id) => songs.find((s) => s.songId === id))
      .filter((s): s is Song => Boolean(s));

    // Optimistically remove all selected songs immediately
    for (const song of targets) {
      invalidateStreamUrl(song.songId);
      if (currentSong?.songId === song.songId) stopPlayback();
      removeSongOptimistically(song.songId);
    }

    setBulkDeleteOpen(false);
    setSelectedIds(new Set());
    setSelectionMode(false);
    setDeleting(false);

    // Execute remote deletions in parallel silently (never prompts login!)
    const results = await Promise.allSettled(
      targets.map(async (song) => {
        const isDrive = song.storageProvider === 'gdrive' || isGdriveKey(song.r2ObjectKey);
        if (isDrive) {
          const driveOps: Array<Promise<unknown>> = [
            deleteFileFromGoogleDrive(song.r2ObjectKey, user?.uid),
          ];
          if (song.artworkObjectKey && isGdriveKey(song.artworkObjectKey)) {
            driveOps.push(
              deleteFileFromGoogleDrive(song.artworkObjectKey, user?.uid).catch(() => undefined)
            );
          }
          if (user) await deleteGdriveSongDoc(user.uid, song.songId);
          await Promise.allSettled(driveOps);
        } else {
          await deleteSongRemote(getIdToken, song.songId);
        }
      })
    );

    let ok = 0;
    let fail = 0;
    results.forEach((res, idx) => {
      if (res.status === 'fulfilled') ok += 1;
      else {
        fail += 1;
        restoreSong(targets[idx]);
      }
    });

    if (fail === 0) toast.success(`Deleted ${ok} track${ok === 1 ? '' : 's'}`);
    else toast.warning(`Deleted ${ok}, restored ${fail} failed`);
  };

  const toggleSelect = (songId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(songId)) next.delete(songId);
      else next.add(songId);
      return next;
    });
  };

  const handleMarkSong = (song: Song) => {
    setSelectionMode(true);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.add(song.songId);
      return next;
    });
  };

  const allFilteredSelected =
    filteredSongs.length > 0 && filteredSongs.every((s) => selectedIds.has(s.songId));

  const toggleSelectAll = () => {
    if (allFilteredSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredSongs.map((s) => s.songId)));
    }
  };

  const exitSelectionMode = () => {
    setSelectionMode(false);
    setSelectedIds(new Set());
  };

  const handleShufflePlay = () => {
    if (filteredSongs.length === 0) return;
    const pick = filteredSongs[Math.floor(Math.random() * filteredSongs.length)];
    void playSong(pick, filteredSongs);
  };

  const heading = mode === 'search' ? 'Search Library' : mode === 'songs' ? 'All Songs' : 'My Library';

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-3xl font-semibold text-white">{heading}</h1>
          <p className="mt-1 text-sm text-zinc-400">
            {filteredSongs.length} of {songs.length} track{songs.length === 1 ? '' : 's'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {filteredSongs.length > 0 && (
            <>
              <button
                type="button"
                onClick={() => void playSong(filteredSongs[0], filteredSongs)}
                className="btn-primary py-2"
              >
                <Play className="h-4 w-4 fill-current" />
                Play All
              </button>
              <button type="button" onClick={handleShufflePlay} className="btn-secondary py-2">
                <Shuffle className="h-4 w-4" />
                Shuffle
              </button>
            </>
          )}
          <Link to="/upload" className="btn-secondary py-2">
            <UploadCloud className="h-4 w-4 text-violet-300" />
            Upload
          </Link>
        </div>
      </div>

      {/* Filters & Search Toolbar */}
      <div className="flex flex-col gap-3 rounded-2xl border border-white/[0.06] bg-charcoal/70 p-3 md:flex-row md:items-center">
        <div className="relative flex-1">
          <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
          <input
            type="search"
            autoFocus={mode === 'search'}
            value={queryText}
            onChange={(e) => setQueryText(e.target.value)}
            placeholder="Search by title, artist, album, or genre..."
            className="input-field pl-10 py-2"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={selectedGenre}
            onChange={(e) => setSelectedGenre(e.target.value)}
            className="input-field w-auto py-2 pr-8 text-xs"
            aria-label="Filter by genre"
          >
            <option value="all" className="bg-charcoal">All genres</option>
            {genres.map((g) => (
              <option key={g} value={g} className="bg-charcoal">{g}</option>
            ))}
          </select>

          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortOption)}
            className="input-field w-auto py-2 pr-8 text-xs"
            aria-label="Sort songs"
          >
            <option value="uploadedAt" className="bg-charcoal">Recently uploaded</option>
            <option value="recentlyPlayed" className="bg-charcoal">Recently played</option>
            <option value="title" className="bg-charcoal">Title (A–Z)</option>
            <option value="artist" className="bg-charcoal">Artist (A–Z)</option>
          </select>

          <div className="inline-flex rounded-xl border border-white/10 bg-obsidian p-0.5">
            <button
              type="button"
              onClick={() => setView('list')}
              className={`rounded-lg p-1.5 transition ${
                view === 'list' ? 'bg-violet-500/20 text-violet-300' : 'text-zinc-500 hover:text-white'
              }`}
              aria-label="List view"
            >
              <List className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setView('grid')}
              className={`rounded-lg p-1.5 transition ${
                view === 'grid' ? 'bg-violet-500/20 text-violet-300' : 'text-zinc-500 hover:text-white'
              }`}
              aria-label="Grid view"
            >
              <Grid2X2 className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Bulk action bar (shown only after tapping Mark inside a song's ... menu) */}
      {(selectionMode || selectedIds.size > 0) && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-violet-500/30 bg-violet-500/10 px-4 py-2.5 text-sm">
          <span className="text-violet-200">{selectedIds.size} selected</span>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={toggleSelectAll}
              className="rounded-lg border border-violet-400/35 bg-violet-500/15 px-3 py-1.5 text-xs font-medium text-violet-100 transition hover:bg-violet-500/25"
            >
              {allFilteredSelected ? 'Deselect All' : 'Select All'}
            </button>
            <button type="button" onClick={exitSelectionMode} className="btn-ghost text-xs">
              Cancel
            </button>
            <button
              type="button"
              disabled={selectedIds.size === 0}
              onClick={() => setBulkDeleteOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600/90 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-40"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Delete Selected
            </button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="space-y-2">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="h-14 animate-pulse rounded-xl bg-charcoal-elevated" />
          ))}
        </div>
      ) : filteredSongs.length === 0 ? (
        <EmptyState
          icon={<Music2 className="h-6 w-6" />}
          title={songs.length === 0 ? 'No tracks uploaded yet' : 'No matching tracks'}
          description={
            songs.length === 0
              ? 'Upload your music to build your private cloud library.'
              : 'Try adjusting your search query or genre filter.'
          }
          action={
            songs.length === 0 ? (
              <Link to="/upload" className="btn-primary">
                <UploadCloud className="h-4 w-4" />
                Upload Music
              </Link>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setQueryText('');
                  setSelectedGenre('all');
                }}
                className="btn-secondary"
              >
                Reset Filters
              </button>
            )
          }
        />
      ) : view === 'grid' ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
            {visibleSongs.map((song) => (
              <SongCard
                key={song.songId}
                song={song}
                queueContext={filteredSongs}
                onFavorite={handleFavorite}
              />
            ))}
          </div>
          {remainingSongsCount > 0 && (
            <button
              type="button"
              onClick={() => setVisibleLimit((prev) => prev + LIBRARY_PAGE_SIZE)}
              className="btn-secondary w-full py-2.5 text-xs"
            >
              Show {Math.min(LIBRARY_PAGE_SIZE, remainingSongsCount)} More ({remainingSongsCount} remaining)
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <div className="space-y-1 rounded-2xl border border-white/[0.06] bg-charcoal/50 p-2">
            {visibleSongs.map((song, idx) => (
              <SongRow
                key={song.songId}
                song={song}
                index={idx}
                queueContext={filteredSongs}
                showSize={mode === 'songs'}
                onFavorite={handleFavorite}
                onEdit={setEditingSong}
                onAddToPlaylist={setPlaylistSong}
                onDelete={requestDelete}
                onMark={mode === 'songs' ? handleMarkSong : undefined}
                selected={selectedIds.has(song.songId)}
                onToggleSelect={mode === 'songs' && selectionMode ? toggleSelect : undefined}
              />
            ))}
          </div>
          {remainingSongsCount > 0 && (
            <button
              type="button"
              onClick={() => setVisibleLimit((prev) => prev + LIBRARY_PAGE_SIZE)}
              className="btn-secondary w-full py-2.5 text-xs"
            >
              Show {Math.min(LIBRARY_PAGE_SIZE, remainingSongsCount)} More ({remainingSongsCount} remaining)
            </button>
          )}
        </div>
      )}

      <EditSongModal song={editingSong} onClose={() => setEditingSong(null)} />
      <AddToPlaylistModal song={playlistSong} onClose={() => setPlaylistSong(null)} />

      {deleteModal}

      <ConfirmModal
        open={bulkDeleteOpen}
        title={`Delete ${selectedIds.size} selected tracks?`}
        description="These audio files and their metadata will be permanently deleted from private cloud storage."
        confirmLabel="Delete All Selected"
        destructive
        busy={deleting}
        onConfirm={() => void handleBulkDelete()}
        onCancel={() => setBulkDeleteOpen(false)}
      />
    </div>
  );
}
