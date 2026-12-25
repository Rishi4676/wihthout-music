import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Clock,
  Flame,
  Heart,
  ImagePlus,
  ListMusic,
  Pencil,
  Play,
  Plus,
  Shuffle,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useLibrary } from '@/contexts/LibraryContext';
import { usePlayer } from '@/contexts/PlayerContext';
import { useToast } from '@/contexts/ToastContext';
import {
  addSongToPlaylist,
  createPlaylist,
  deletePlaylist,
  removeSongFromPlaylist,
  reorderPlaylistItems,
  subscribePlaylistItems,
  toggleSongFavorite,
  updatePlaylist,
} from '@/services/firestore/db';
import { uploadArtworkBlob } from '@/services/storage/uploadService';
import { validateArtworkFile } from '@/utils/audioValidation';
import { ArtworkImage } from '@/components/common/ArtworkImage';
import { ConfirmModal } from '@/components/common/ConfirmModal';
import { EmptyState } from '@/components/common/EmptyState';
import { SongRow } from '@/components/music/SongRow';
import { useDeleteSong } from '@/hooks/useDeleteSong';
import type { Playlist, PlaylistItem, Song } from '@/types';

export function PlaylistsPage() {
  const { user, getIdToken } = useAuth();
  const { playlists, songs, songMap, favoriteSongs, recentlyPlayedSongs } = useLibrary();
  const { playSong } = usePlayer();
  const toast = useToast();
  const { requestDelete, deleteModal } = useDeleteSong();

  const [activeId, setActiveId] = useState<string | null>(null);
  const [activeSmart, setActiveSmart] = useState<
    'favorites' | 'recently-added' | 'most-played' | 'recently-played' | null
  >(null);
  const [items, setItems] = useState<PlaylistItem[]>([]);
  const [createOpen, setCreateOpen] = useState(false);
  const [editingPlaylist, setEditingPlaylist] = useState<Playlist | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Playlist | null>(null);
  const [addSongsOpen, setAddSongsOpen] = useState(false);
  const [nameInput, setNameInput] = useState('');
  const [descInput, setDescInput] = useState('');
  const [busy, setBusy] = useState(false);

  const activePlaylist = playlists.find((p) => p.playlistId === activeId) || null;

  useEffect(() => {
    if (!user || !activeId) {
      setItems([]);
      return;
    }
    return subscribePlaylistItems(user.uid, activeId, setItems);
  }, [user, activeId]);

  const orderedEntries = items
    .map((item) => {
      const song = songMap.get(item.songId);
      return song ? { item, song } : null;
    })
    .filter((x): x is { item: PlaylistItem; song: Song } => x !== null);

  const orderedSongs = orderedEntries.map((x) => x.song);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !nameInput.trim()) return;
    setBusy(true);
    try {
      const created = await createPlaylist(user.uid, {
        name: nameInput.trim(),
        description: descInput.trim(),
      });
      setNameInput('');
      setDescInput('');
      setCreateOpen(false);
      setActiveId(created.playlistId);
      toast.success('Playlist created', created.name);
    } catch (err) {
      toast.error('Failed to create playlist', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  };

  const handleRename = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !editingPlaylist || !nameInput.trim()) return;
    setBusy(true);
    try {
      await updatePlaylist(user.uid, editingPlaylist.playlistId, {
        name: nameInput.trim(),
        description: descInput.trim(),
      });
      setEditingPlaylist(null);
      toast.success('Playlist updated');
    } catch (err) {
      toast.error('Failed to update playlist', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  };

  const handleDeletePlaylist = async () => {
    if (!user || !deleteTarget) return;
    setBusy(true);
    try {
      await deletePlaylist(user.uid, deleteTarget.playlistId);
      if (activeId === deleteTarget.playlistId) setActiveId(null);
      setDeleteTarget(null);
      toast.success('Playlist deleted');
    } catch (err) {
      toast.error('Failed to delete playlist', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  };

  const handleMove = async (idx: number, direction: -1 | 1) => {
    if (!user || !activePlaylist) return;
    const target = idx + direction;
    if (target < 0 || target >= items.length) return;
    const next = [...items];
    const [moved] = next.splice(idx, 1);
    next.splice(target, 0, moved);
    await reorderPlaylistItems(
      user.uid,
      activePlaylist.playlistId,
      next.map((i) => i.itemId)
    );
  };

  const handleRemoveItem = async (itemId: string) => {
    if (!user || !activePlaylist) return;
    await removeSongFromPlaylist(user.uid, activePlaylist.playlistId, itemId);
    toast.info('Removed from playlist');
  };

  const handleArtworkChange = async (file: File | undefined) => {
    if (!file || !user || !activePlaylist) return;
    const check = validateArtworkFile(file);
    if (!check.valid) {
      toast.error('Invalid image', check.error);
      return;
    }
    setBusy(true);
    try {
      const objectKey = await uploadArtworkBlob(file, getIdToken);
      await updatePlaylist(user.uid, activePlaylist.playlistId, { artworkObjectKey: objectKey });
      toast.success('Playlist artwork updated');
    } catch (err) {
      toast.error('Artwork upload failed', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  };

  if (activePlaylist) {
    const existingIds = new Set(items.map((i) => i.songId));
    const availableSongs = songs.filter((s) => !existingIds.has(s.songId));

    return (
      <div className="space-y-6">
        <button type="button" onClick={() => setActiveId(null)} className="btn-ghost -ml-2">
          <ArrowLeft className="h-4 w-4" />
          Back to Playlists
        </button>

        <div className="flex flex-col gap-4 rounded-3xl border border-white/[0.08] bg-charcoal/70 p-4 sm:flex-row sm:items-end sm:gap-6 sm:p-6">
          <div className="flex items-center gap-4 sm:block">
            <div className="relative h-24 w-24 shrink-0 overflow-hidden rounded-2xl group sm:h-36 sm:w-36">
              <ArtworkImage
                objectKey={activePlaylist.artworkObjectKey}
                alt={activePlaylist.name}
                fallbackText={activePlaylist.name}
                className="h-full w-full"
                iconClassName="h-10 w-10 sm:h-14 sm:w-14"
              />
              <label className="absolute inset-0 flex cursor-pointer items-center justify-center bg-black/60 opacity-0 transition group-hover:opacity-100">
                <div className="flex flex-col items-center gap-1 text-xs font-medium text-white">
                  <ImagePlus className="h-5 w-5" />
                  Cover
                </div>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="sr-only"
                  onChange={(e) => void handleArtworkChange(e.target.files?.[0])}
                />
              </label>
            </div>
            <div className="min-w-0 flex-1 sm:hidden">
              <p className="text-[10px] uppercase tracking-[0.2em] text-violet-300">Playlist</p>
              <h1 className="mt-0.5 truncate font-display text-2xl font-semibold text-white">
                {activePlaylist.name}
              </h1>
              <p className="mt-0.5 text-xs text-zinc-400">
                {orderedSongs.length} track{orderedSongs.length === 1 ? '' : 's'}
              </p>
            </div>
          </div>

          <div className="min-w-0 flex-1">
            <div className="hidden sm:block">
              <p className="text-xs uppercase tracking-[0.2em] text-violet-300">Playlist</p>
              <h1 className="mt-1 truncate font-display text-3xl font-semibold text-white">
                {activePlaylist.name}
              </h1>
              {activePlaylist.description && (
                <p className="mt-1.5 text-sm text-zinc-400">{activePlaylist.description}</p>
              )}
              <p className="mt-1 text-xs text-zinc-500">
                {orderedSongs.length} track{orderedSongs.length === 1 ? '' : 's'}
              </p>
            </div>

            <div className="mt-1 sm:mt-4 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center sm:gap-2.5">
              {orderedSongs.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => void playSong(orderedSongs[0], orderedSongs)}
                    className="btn-primary py-2 text-xs sm:text-sm"
                  >
                    <Play className="h-4 w-4 fill-current" />
                    Play
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const pick = orderedSongs[Math.floor(Math.random() * orderedSongs.length)];
                      void playSong(pick, orderedSongs);
                    }}
                    className="btn-secondary py-2 text-xs sm:text-sm"
                  >
                    <Shuffle className="h-4 w-4" />
                    Shuffle
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => setAddSongsOpen(true)}
                className="btn-secondary py-2 text-xs sm:text-sm"
              >
                <Plus className="h-4 w-4" />
                Add Songs
              </button>
              <button
                type="button"
                onClick={() => {
                  setNameInput(activePlaylist.name);
                  setDescInput(activePlaylist.description || '');
                  setEditingPlaylist(activePlaylist);
                }}
                className="btn-secondary py-2 text-xs sm:text-sm"
              >
                <Pencil className="h-4 w-4" />
                Rename
              </button>
              <button
                type="button"
                onClick={() => setDeleteTarget(activePlaylist)}
                className="col-span-2 sm:col-span-1 inline-flex items-center justify-center gap-2 rounded-xl border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs sm:text-sm font-medium text-rose-300 transition hover:bg-rose-500/20"
              >
                <Trash2 className="h-4 w-4" />
                Delete Playlist
              </button>
            </div>
          </div>
        </div>

        {orderedEntries.length === 0 ? (
          <EmptyState
            icon={<ListMusic className="h-6 w-6" />}
            title="This playlist is empty"
            description="Add songs from your cloud library to start listening."
            action={
              <button type="button" onClick={() => setAddSongsOpen(true)} className="btn-primary">
                <Plus className="h-4 w-4" />
                Add Songs
              </button>
            }
          />
        ) : (
          <div className="space-y-1 rounded-2xl border border-white/[0.06] bg-charcoal/50 p-2">
            {orderedEntries.map(({ item, song }, idx) => (
              <SongRow
                key={item.itemId}
                song={song}
                index={idx}
                queueContext={orderedSongs}
                onFavorite={(s) => user && void toggleSongFavorite(user.uid, s.songId, !s.isFavorite)}
                onDelete={requestDelete}
                onMoveUp={idx > 0 ? () => void handleMove(idx, -1) : undefined}
                onMoveDown={idx < orderedEntries.length - 1 ? () => void handleMove(idx, 1) : undefined}
                onRemoveFromPlaylist={() => void handleRemoveItem(item.itemId)}
              />
            ))}
          </div>
        )}

        {/* Add Songs Modal */}
        {addSongsOpen && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
            <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={() => setAddSongsOpen(false)} />
            <div className="relative z-10 w-full max-w-lg rounded-2xl border border-white/10 bg-charcoal-elevated p-6 shadow-surface">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-lg font-semibold text-white">Add Songs</h2>
                <button type="button" onClick={() => setAddSongsOpen(false)} className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/5">
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="mt-4 max-h-80 space-y-1.5 overflow-y-auto pr-1">
                {availableSongs.length === 0 ? (
                  <p className="py-8 text-center text-sm text-zinc-500">All library tracks are already in this playlist.</p>
                ) : (
                  availableSongs.map((song) => (
                    <div key={song.songId} className="flex items-center justify-between gap-3 rounded-xl px-2.5 py-2 hover:bg-white/5">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-white">{song.title}</p>
                        <p className="truncate text-xs text-zinc-500">{song.artist}</p>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!user) return;
                          await addSongToPlaylist(user.uid, activePlaylist.playlistId, song.songId);
                          toast.success('Added', song.title);
                        }}
                        className="btn-secondary py-1.5 px-3 text-xs"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Add
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}

        {/* Rename Modal */}
        {editingPlaylist && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
            <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={() => setEditingPlaylist(null)} />
            <form
              onSubmit={handleRename}
              className="relative z-10 w-full max-w-md rounded-2xl border border-white/10 bg-charcoal-elevated p-6 shadow-surface space-y-4"
            >
              <h2 className="font-display text-lg font-semibold text-white">Edit Playlist</h2>
              <div>
                <label className="mb-1 block text-xs text-zinc-400">Name</label>
                <input value={nameInput} onChange={(e) => setNameInput(e.target.value)} className="input-field" required maxLength={150} />
              </div>
              <div>
                <label className="mb-1 block text-xs text-zinc-400">Description</label>
                <input value={descInput} onChange={(e) => setDescInput(e.target.value)} className="input-field" maxLength={500} />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setEditingPlaylist(null)} className="btn-secondary">Cancel</button>
                <button type="submit" disabled={busy} className="btn-primary">Save</button>
              </div>
            </form>
          </div>
        )}

        <ConfirmModal
          open={Boolean(deleteTarget)}
          title="Delete playlist?"
          description={`"${deleteTarget?.name}" will be deleted. The songs inside remain safe in your cloud library.`}
          confirmLabel="Delete Playlist"
          destructive
          busy={busy}
          onConfirm={() => void handleDeletePlaylist()}
          onCancel={() => setDeleteTarget(null)}
        />
        {deleteModal}
      </div>
    );
  }

  const mostPlayedEntries = [...recentlyPlayedSongs]
    .filter(({ entry }) => (entry.playCount || 1) > 0)
    .sort(
      (a, b) =>
        (b.entry.playCount || 1) - (a.entry.playCount || 1) ||
        b.entry.playedAt - a.entry.playedAt
    );

  const recentlyAddedSongs = [...songs].sort((a, b) => b.uploadedAt - a.uploadedAt);

  if (activeSmart) {
    const smartMeta = {
      favorites: {
        title: 'Favourites',
        subtitle: 'Songs you marked with a heart',
        songs: favoriteSongs,
        icon: <Heart className="h-7 w-7 fill-current text-rose-300" />,
        gradient: 'from-rose-600/30 via-violet-900/40 to-charcoal',
      },
      'recently-added': {
        title: 'Recently Added',
        subtitle: 'Newest tracks uploaded to your private cloud',
        songs: recentlyAddedSongs,
        icon: <Sparkles className="h-7 w-7 text-blue-300" />,
        gradient: 'from-blue-600/30 via-indigo-900/40 to-charcoal',
      },
      'most-played': {
        title: 'Most Played',
        subtitle: 'Your top tracks ranked by real play count',
        songs: mostPlayedEntries.map((x) => x.song),
        icon: <Flame className="h-7 w-7 text-amber-300" />,
        gradient: 'from-amber-500/25 via-violet-900/40 to-charcoal',
      },
      'recently-played': {
        title: 'Recently Played',
        subtitle: 'Pick up right where you left off',
        songs: recentlyPlayedSongs.map((x) => x.song),
        icon: <Clock className="h-7 w-7 text-emerald-300" />,
        gradient: 'from-emerald-500/25 via-blue-900/40 to-charcoal',
      },
    }[activeSmart];

    const playCountMap = new Map(
      mostPlayedEntries.map(({ song, entry }) => [song.songId, entry.playCount || 1])
    );

    return (
      <div className="space-y-6">
        <button type="button" onClick={() => setActiveSmart(null)} className="btn-ghost -ml-2">
          <ArrowLeft className="h-4 w-4" />
          Back to Playlists
        </button>

        <div
          className={`flex flex-col gap-5 rounded-3xl border border-white/[0.08] bg-gradient-to-br ${smartMeta.gradient} p-6 sm:flex-row sm:items-end`}
        >
          <div className="flex h-28 w-28 shrink-0 items-center justify-center rounded-2xl border border-white/10 bg-black/30 shadow-surface">
            {smartMeta.icon}
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-xs uppercase tracking-[0.2em] text-violet-300">Smart Playlist</p>
            <h1 className="mt-1 font-display text-3xl font-semibold text-white">
              {smartMeta.title}
            </h1>
            <p className="mt-1 text-sm text-zinc-300">
              {smartMeta.subtitle} · {smartMeta.songs.length} track
              {smartMeta.songs.length === 1 ? '' : 's'}
            </p>
            {smartMeta.songs.length > 0 && (
              <div className="mt-5 flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => void playSong(smartMeta.songs[0], smartMeta.songs)}
                  className="btn-primary py-2"
                >
                  <Play className="h-4 w-4 fill-current" />
                  Play All
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const pick =
                      smartMeta.songs[Math.floor(Math.random() * smartMeta.songs.length)];
                    void playSong(pick, smartMeta.songs);
                  }}
                  className="btn-secondary py-2"
                >
                  <Shuffle className="h-4 w-4" />
                  Shuffle
                </button>
              </div>
            )}
          </div>
        </div>

        {smartMeta.songs.length === 0 ? (
          <EmptyState
            icon={smartMeta.icon}
            title={`No ${smartMeta.title.toLowerCase()} songs yet`}
            description="Play, upload, or favourite songs in your library and this smart playlist updates automatically."
          />
        ) : (
          <div className="space-y-1 rounded-2xl border border-white/[0.06] bg-charcoal/50 p-2">
            {smartMeta.songs.map((song, idx) => (
              <SongRow
                key={song.songId}
                song={song}
                index={idx}
                queueContext={smartMeta.songs}
                onFavorite={(s) =>
                  user && void toggleSongFavorite(user.uid, s.songId, !s.isFavorite)
                }
                onDelete={requestDelete}
                extraActions={
                  activeSmart === 'most-played' ? (
                    <span className="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                      {playCountMap.get(song.songId) || 1} play
                      {(playCountMap.get(song.songId) || 1) === 1 ? '' : 's'}
                    </span>
                  ) : undefined
                }
              />
            ))}
          </div>
        )}
        {deleteModal}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Compact Screenshot-style Toolbar: Σ count | Search, +, Sort */}
      <div className="flex items-center justify-between gap-2">
        <span className="font-display text-lg font-semibold text-white">
          Σ {playlists.length}
        </span>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              setNameInput('');
              setDescInput('');
              setCreateOpen(true);
            }}
            className="rounded-xl p-2 text-zinc-200 transition hover:bg-white/10"
            aria-label="Create playlist"
            title="New playlist"
          >
            <Plus className="h-5 w-5" />
          </button>
        </div>
      </div>

      {/* 4 Horizontal Smart Mini Boxes (scrollable on narrow phones, 4-across on tablet/desktop) */}
      <section className="flex gap-2.5 overflow-x-auto pb-1 no-scrollbar lg:grid lg:grid-cols-4">
        <button
          type="button"
          onClick={() => setActiveSmart('favorites')}
          className="group flex min-w-[126px] shrink-0 flex-col items-center justify-center rounded-xl border border-white/25 bg-charcoal/70 px-3 py-3.5 text-center transition hover:border-violet-400/70 hover:bg-violet-500/10 lg:min-w-0"
        >
          <p className="text-xs font-semibold text-white">Favorites</p>
          <p className="mt-1.5 inline-flex items-center gap-1 text-xs text-zinc-300">
            <Heart className="h-3.5 w-3.5 fill-current text-violet-300" /> ({favoriteSongs.length})
          </p>
        </button>

        <button
          type="button"
          onClick={() => setActiveSmart('recently-added')}
          className="group flex min-w-[126px] shrink-0 flex-col items-center justify-center rounded-xl border border-white/25 bg-charcoal/70 px-3 py-3.5 text-center transition hover:border-blue-400/70 hover:bg-blue-500/10 lg:min-w-0"
        >
          <p className="text-xs font-semibold text-white">Recently added</p>
          <p className="mt-1.5 text-xs text-zinc-300">({recentlyAddedSongs.length})</p>
        </button>

        <button
          type="button"
          onClick={() => setActiveSmart('most-played')}
          className="group flex min-w-[126px] shrink-0 flex-col items-center justify-center rounded-xl border border-white/25 bg-charcoal/70 px-3 py-3.5 text-center transition hover:border-amber-400/70 hover:bg-amber-500/10 lg:min-w-0"
        >
          <p className="text-xs font-semibold text-white">Most played</p>
          <p className="mt-1.5 text-xs text-zinc-300">({mostPlayedEntries.length})</p>
        </button>

        <button
          type="button"
          onClick={() => setActiveSmart('recently-played')}
          className="group flex min-w-[126px] shrink-0 flex-col items-center justify-center rounded-xl border border-white/25 bg-charcoal/70 px-3 py-3.5 text-center transition hover:border-emerald-400/70 hover:bg-emerald-500/10 lg:min-w-0"
        >
          <p className="text-xs font-semibold text-white">Recently played</p>
          <p className="mt-1.5 text-xs text-zinc-300">({recentlyPlayedSongs.length})</p>
        </button>
      </section>

      <div className="space-y-2">
        <h2 className="text-xs font-semibold uppercase tracking-[0.16em] text-zinc-500 px-1">
          Your Playlists
        </h2>

      {playlists.length === 0 ? (
        <EmptyState
          icon={<ListMusic className="h-6 w-6" />}
          title="No playlists yet"
          description="Create custom playlists to organize moods, workouts, or albums from your private library."
          action={
            <button type="button" onClick={() => setCreateOpen(true)} className="btn-primary">
              <Plus className="h-4 w-4" />
              Create Playlist
            </button>
          }
        />
      ) : (
        <div className="divide-y divide-white/[0.06] rounded-2xl border border-white/[0.06] bg-charcoal/50">
          {playlists.map((pl) => (
            <div
              key={pl.playlistId}
              className="flex items-center gap-3 px-3 py-2.5 transition hover:bg-white/[0.04]"
            >
              <button
                type="button"
                onClick={() => setActiveId(pl.playlistId)}
                className="flex min-w-0 flex-1 items-center gap-3 text-left"
              >
                <ArtworkImage
                  objectKey={pl.artworkObjectKey}
                  alt={pl.name}
                  fallbackText={pl.name}
                  className="h-12 w-12 shrink-0 rounded-lg"
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-white">{pl.name}</p>
                  <p className="mt-0.5 truncate text-xs text-zinc-400">
                    {pl.description || 'Personal playlist'}
                  </p>
                </div>
              </button>
              <button
                type="button"
                onClick={() => setActiveId(pl.playlistId)}
                className="rounded-lg p-2 text-zinc-400 hover:bg-white/5 hover:text-white"
                aria-label={`Open ${pl.name}`}
              >
                <Play className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>
      )}
      </div>

      {/* Create Playlist Modal */}
      {createOpen && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={() => setCreateOpen(false)} />
          <form
            onSubmit={handleCreate}
            className="relative z-10 w-full max-w-md rounded-2xl border border-white/10 bg-charcoal-elevated p-6 shadow-surface space-y-4"
          >
            <h2 className="font-display text-lg font-semibold text-white">Create Playlist</h2>
            <div>
              <label className="mb-1 block text-xs text-zinc-400">Name</label>
              <input
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                placeholder="Late Night Drives"
                className="input-field"
                required
                maxLength={150}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-zinc-400">Description (optional)</label>
              <input
                value={descInput}
                onChange={(e) => setDescInput(e.target.value)}
                placeholder="Mood, genre, or notes..."
                className="input-field"
                maxLength={500}
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setCreateOpen(false)} className="btn-secondary">Cancel</button>
              <button type="submit" disabled={busy || !nameInput.trim()} className="btn-primary">
                Create Playlist
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
