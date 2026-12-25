import { useMemo, useState } from 'react';
import { ArrowLeft, Play, Shuffle, Tag } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useLibrary } from '@/contexts/LibraryContext';
import { usePlayer } from '@/contexts/PlayerContext';
import { useToast } from '@/contexts/ToastContext';
import { toggleSongFavorite } from '@/services/firestore/db';
import { SongRow } from '@/components/music/SongRow';
import { EditSongModal } from '@/components/music/EditSongModal';
import { AddToPlaylistModal } from '@/components/music/AddToPlaylistModal';
import { EmptyState } from '@/components/common/EmptyState';
import { useDeleteSong } from '@/hooks/useDeleteSong';
import { formatDuration } from '@/utils/format';
import type { Song } from '@/types';

const GENRE_GRADIENTS = [
  'from-violet-600/30 via-indigo-900/50 to-obsidian border-violet-500/25',
  'from-blue-600/30 via-slate-900/60 to-obsidian border-blue-500/25',
  'from-fuchsia-600/25 via-purple-950/55 to-obsidian border-fuchsia-500/25',
  'from-emerald-600/25 via-teal-950/55 to-obsidian border-emerald-500/25',
  'from-amber-500/25 via-zinc-900/65 to-obsidian border-amber-500/25',
  'from-rose-600/25 via-indigo-950/55 to-obsidian border-rose-500/25',
];

export function GenresPage() {
  const { user } = useAuth();
  const { songs } = useLibrary();
  const { playSong } = usePlayer();
  const toast = useToast();
  const { requestDelete, deleteModal } = useDeleteSong();
  const [activeGenre, setActiveGenre] = useState<string | null>(null);
  const [editingSong, setEditingSong] = useState<Song | null>(null);
  const [playlistSong, setPlaylistSong] = useState<Song | null>(null);

  const grouped = useMemo(() => {
    const map = new Map<string, { name: string; songs: Song[]; duration: number }>();
    for (const song of songs) {
      const name = (song.genre || 'Other').trim();
      const existing = map.get(name);
      if (existing) {
        existing.songs.push(song);
        existing.duration += song.duration || 0;
      } else {
        map.set(name, { name, songs: [song], duration: song.duration || 0 });
      }
    }
    return Array.from(map.values()).sort((a, b) => b.songs.length - a.songs.length);
  }, [songs]);

  const active = grouped.find((g) => g.name === activeGenre) || null;

  const handleFavorite = async (song: Song) => {
    if (!user) return;
    try {
      await toggleSongFavorite(user.uid, song.songId, !song.isFavorite);
    } catch (err) {
      toast.error('Update failed', err instanceof Error ? err.message : undefined);
    }
  };

  if (active) {
    return (
      <div className="space-y-5">
        <button type="button" onClick={() => setActiveGenre(null)} className="btn-ghost -ml-2">
          <ArrowLeft className="h-4 w-4" />
          Back to Genres
        </button>

        <div className="rounded-3xl border border-white/[0.08] bg-gradient-to-br from-violet-950/50 via-charcoal to-obsidian p-6">
          <p className="text-xs uppercase tracking-[0.2em] text-violet-300">Genre</p>
          <h1 className="mt-1 font-display text-3xl font-semibold text-white">{active.name}</h1>
          <p className="mt-1 text-sm text-zinc-400">
            {active.songs.length} track{active.songs.length === 1 ? '' : 's'} ·{' '}
            {formatDuration(active.duration)}
          </p>
          <div className="mt-4 flex flex-wrap gap-2.5">
            <button
              type="button"
              onClick={() => void playSong(active.songs[0], active.songs)}
              className="btn-primary py-2"
            >
              <Play className="h-4 w-4 fill-current" />
              Play All
            </button>
            <button
              type="button"
              onClick={() => {
                const pick = active.songs[Math.floor(Math.random() * active.songs.length)];
                void playSong(pick, active.songs);
              }}
              className="btn-secondary py-2"
            >
              <Shuffle className="h-4 w-4" />
              Shuffle
            </button>
          </div>
        </div>

        <div className="space-y-1 rounded-2xl border border-white/[0.06] bg-charcoal/50 p-2">
          {active.songs.map((song, idx) => (
            <SongRow
              key={song.songId}
              song={song}
              index={idx}
              queueContext={active.songs}
              onFavorite={handleFavorite}
              onEdit={setEditingSong}
              onAddToPlaylist={setPlaylistSong}
              onDelete={requestDelete}
            />
          ))}
        </div>

        <EditSongModal song={editingSong} onClose={() => setEditingSong(null)} />
        <AddToPlaylistModal song={playlistSong} onClose={() => setPlaylistSong(null)} />
        {deleteModal}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-2xl font-semibold text-white md:text-3xl">Genres</h1>
        <p className="mt-0.5 text-xs text-zinc-400">Σ {grouped.length} genre{grouped.length === 1 ? '' : 's'}</p>
      </div>

      {grouped.length === 0 ? (
        <EmptyState
          icon={<Tag className="h-6 w-6" />}
          title="No genres yet"
          description="Upload songs and assign a genre to explore your library by mood and style."
        />
      ) : (
        <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 lg:grid-cols-4">
          {grouped.map((genre, idx) => (
            <button
              key={genre.name}
              type="button"
              onClick={() => setActiveGenre(genre.name)}
              className={`rounded-2xl border bg-gradient-to-br p-4 text-left transition hover:-translate-y-0.5 hover:brightness-110 ${
                GENRE_GRADIENTS[idx % GENRE_GRADIENTS.length]
              }`}
            >
              <Tag className="h-5 w-5 text-white/80" />
              <p className="mt-4 truncate font-display text-base font-semibold text-white">
                {genre.name}
              </p>
              <p className="mt-0.5 text-xs text-zinc-300/80">
                {genre.songs.length} song{genre.songs.length === 1 ? '' : 's'} [{formatDuration(genre.duration)}]
              </p>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
