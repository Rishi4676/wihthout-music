import { useMemo, useState } from 'react';
import { ArrowLeft, Mic2, Play, Shuffle } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useLibrary } from '@/contexts/LibraryContext';
import { usePlayer } from '@/contexts/PlayerContext';
import { useToast } from '@/contexts/ToastContext';
import { toggleSongFavorite } from '@/services/firestore/db';
import { ArtworkImage } from '@/components/common/ArtworkImage';
import { SongRow } from '@/components/music/SongRow';
import { EditSongModal } from '@/components/music/EditSongModal';
import { AddToPlaylistModal } from '@/components/music/AddToPlaylistModal';
import { EmptyState } from '@/components/common/EmptyState';
import { useDeleteSong } from '@/hooks/useDeleteSong';
import { formatDuration } from '@/utils/format';
import type { Song } from '@/types';

interface GroupedArtist {
  key: string;
  name: string;
  artworkObjectKey: string | null;
  songs: Song[];
  totalDuration: number;
}

export function ArtistsPage() {
  const { user } = useAuth();
  const { songs } = useLibrary();
  const { playSong } = usePlayer();
  const toast = useToast();
  const { requestDelete, deleteModal } = useDeleteSong();
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [editingSong, setEditingSong] = useState<Song | null>(null);
  const [playlistSong, setPlaylistSong] = useState<Song | null>(null);
  const [visibleLimit, setVisibleLimit] = useState(60);

  const grouped = useMemo<GroupedArtist[]>(() => {
    const map = new Map<string, GroupedArtist>();
    for (const song of songs) {
      const name = (song.artist || 'Unknown Artist').trim();
      const key = name.toLowerCase();
      const existing = map.get(key);
      if (existing) {
        existing.songs.push(song);
        existing.totalDuration += song.duration || 0;
        if (!existing.artworkObjectKey && song.artworkObjectKey) {
          existing.artworkObjectKey = song.artworkObjectKey;
        }
      } else {
        map.set(key, {
          key,
          name,
          artworkObjectKey: song.artworkObjectKey || null,
          songs: [song],
          totalDuration: song.duration || 0,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [songs]);

  const active = grouped.find((a) => a.key === activeKey) || null;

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
        <button type="button" onClick={() => { setActiveKey(null); setVisibleLimit(60); }} className="btn-ghost -ml-2">
          <ArrowLeft className="h-4 w-4" />
          Back to Artists
        </button>

        <div className="flex flex-col gap-5 rounded-3xl border border-white/[0.08] bg-charcoal/70 p-6 sm:flex-row sm:items-end">
          <ArtworkImage
            objectKey={active.artworkObjectKey}
            alt={active.name}
            fallbackText={active.name}
            className="h-28 w-28 shrink-0 rounded-full border border-white/10 shadow-surface"
          />
          <div className="min-w-0 flex-1">
            <p className="text-xs uppercase tracking-[0.2em] text-violet-300">Artist</p>
            <h1 className="mt-1 truncate font-display text-3xl font-semibold text-white">
              {active.name}
            </h1>
            <p className="mt-1 text-sm text-zinc-400">
              {active.songs.length} track{active.songs.length === 1 ? '' : 's'} ·{' '}
              {formatDuration(active.totalDuration)}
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
        </div>

        <div className="space-y-3">
          <div className="space-y-1 rounded-2xl border border-white/[0.06] bg-charcoal/50 p-2">
            {active.songs.slice(0, visibleLimit).map((song, idx) => (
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
          {active.songs.length > visibleLimit && (
            <button
              type="button"
              onClick={() => setVisibleLimit((prev) => prev + 60)}
              className="btn-secondary w-full py-2.5 text-xs"
            >
              Show {Math.min(60, active.songs.length - visibleLimit)} More ({active.songs.length - visibleLimit} remaining)
            </button>
          )}
        </div>

        <EditSongModal song={editingSong} onClose={() => setEditingSong(null)} />
        <AddToPlaylistModal song={playlistSong} onClose={() => setPlaylistSong(null)} />
        {deleteModal}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="font-display text-2xl font-semibold text-white md:text-3xl">Artists</h1>
          <p className="mt-0.5 text-xs text-zinc-400">Σ {grouped.length} artist{grouped.length === 1 ? '' : 's'}</p>
        </div>
      </div>

      {grouped.length === 0 ? (
        <EmptyState
          icon={<Mic2 className="h-6 w-6" />}
          title="No artists yet"
          description="Upload songs and set their artist names to browse them neatly here."
        />
      ) : (
        <div className="divide-y divide-white/[0.05] rounded-2xl border border-white/[0.06] bg-charcoal/50">
          {grouped.map((artist) => (
            <button
              key={artist.key}
              type="button"
              onClick={() => setActiveKey(artist.key)}
              className="flex w-full items-center gap-3.5 px-3.5 py-3 text-left transition hover:bg-white/[0.04]"
            >
              <ArtworkImage
                objectKey={artist.artworkObjectKey}
                alt={artist.name}
                fallbackText={artist.name}
                className="h-12 w-12 shrink-0 rounded-full"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-white">{artist.name}</p>
                <p className="mt-0.5 text-xs text-zinc-400">
                  {artist.songs.length} song{artist.songs.length === 1 ? '' : 's'} [{formatDuration(artist.totalDuration)}]
                </p>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
