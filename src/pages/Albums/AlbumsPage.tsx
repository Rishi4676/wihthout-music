import { useMemo, useState } from 'react';
import { ArrowLeft, Disc3, Play } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useLibrary } from '@/contexts/LibraryContext';
import { usePlayer } from '@/contexts/PlayerContext';
import { useToast } from '@/contexts/ToastContext';
import { toggleSongFavorite } from '@/services/firestore/db';
import { ArtworkImage } from '@/components/common/ArtworkImage';
import { SongRow } from '@/components/music/SongRow';
import { EmptyState } from '@/components/common/EmptyState';
import { useDeleteSong } from '@/hooks/useDeleteSong';
import { formatDuration } from '@/utils/format';
import type { Song } from '@/types';

interface GroupedAlbum {
  key: string;
  title: string;
  artist: string;
  artworkObjectKey: string | null;
  songs: Song[];
  totalDuration: number;
}

export function AlbumsPage() {
  const { user } = useAuth();
  const { songs, albums } = useLibrary();
  const { playSong } = usePlayer();
  const toast = useToast();
  const { requestDelete, deleteModal } = useDeleteSong();
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [visibleLimit, setVisibleLimit] = useState(60);

  const groupedAlbums = useMemo<GroupedAlbum[]>(() => {
    const map = new Map<string, GroupedAlbum>();

    for (const song of songs) {
      const albumTitle = (song.album || 'Single').trim();
      const artistName = (song.artist || 'Unknown Artist').trim();
      const key = `${albumTitle.toLowerCase()}::${artistName.toLowerCase()}`;
      const existing = map.get(key);
      if (existing) {
        existing.songs.push(song);
        existing.totalDuration += song.duration || 0;
        if (!existing.artworkObjectKey && song.artworkObjectKey) {
          existing.artworkObjectKey = song.artworkObjectKey;
        }
      } else {
        const albumDoc = albums.find(
          (a) => a.title.toLowerCase() === albumTitle.toLowerCase()
        );
        map.set(key, {
          key,
          title: albumTitle,
          artist: artistName,
          artworkObjectKey: albumDoc?.artworkObjectKey || song.artworkObjectKey || null,
          songs: [song],
          totalDuration: song.duration || 0,
        });
      }
    }

    return Array.from(map.values()).sort((a, b) => a.title.localeCompare(b.title));
  }, [songs, albums]);

  const activeAlbum = groupedAlbums.find((a) => a.key === activeKey) || null;

  const handleFavorite = async (song: Song) => {
    if (!user) return;
    try {
      await toggleSongFavorite(user.uid, song.songId, !song.isFavorite);
    } catch (err) {
      toast.error('Update failed', err instanceof Error ? err.message : undefined);
    }
  };

  if (activeAlbum) {
    return (
      <div className="space-y-6">
        <button type="button" onClick={() => { setActiveKey(null); setVisibleLimit(60); }} className="btn-ghost -ml-2">
          <ArrowLeft className="h-4 w-4" />
          Back to Albums
        </button>

        <div className="flex flex-col gap-6 rounded-3xl border border-white/[0.08] bg-charcoal/70 p-6 sm:flex-row sm:items-end">
          <ArtworkImage
            objectKey={activeAlbum.artworkObjectKey}
            alt={activeAlbum.title}
            fallbackText={activeAlbum.title}
            className="h-40 w-40 shrink-0 rounded-2xl shadow-surface"
            iconClassName="h-14 w-14"
          />
          <div className="min-w-0 flex-1">
            <p className="text-xs uppercase tracking-[0.2em] text-violet-300">Album</p>
            <h1 className="mt-1 truncate font-display text-3xl font-semibold text-white">
              {activeAlbum.title}
            </h1>
            <p className="mt-1 text-sm text-zinc-400">
              {activeAlbum.artist} · {activeAlbum.songs.length} track
              {activeAlbum.songs.length === 1 ? '' : 's'} · {formatDuration(activeAlbum.totalDuration)}
            </p>
            <button
              type="button"
              onClick={() => void playSong(activeAlbum.songs[0], activeAlbum.songs)}
              className="btn-primary mt-5"
            >
              <Play className="h-4 w-4 fill-current" />
              Play Album
            </button>
          </div>
        </div>

        <div className="space-y-3">
          <div className="space-y-1 rounded-2xl border border-white/[0.06] bg-charcoal/50 p-2">
            {activeAlbum.songs.slice(0, visibleLimit).map((song, idx) => (
              <SongRow
                key={song.songId}
                song={song}
                index={idx}
                queueContext={activeAlbum.songs}
                onFavorite={handleFavorite}
                onDelete={requestDelete}
              />
            ))}
          </div>
          {activeAlbum.songs.length > visibleLimit && (
            <button
              type="button"
              onClick={() => setVisibleLimit((prev) => prev + 60)}
              className="btn-secondary w-full py-2.5 text-xs"
            >
              Show {Math.min(60, activeAlbum.songs.length - visibleLimit)} More ({activeAlbum.songs.length - visibleLimit} remaining)
            </button>
          )}
        </div>
        {deleteModal}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-3xl font-semibold text-white">Albums</h1>
        <p className="mt-1 text-sm text-zinc-400">
          {groupedAlbums.length} album{groupedAlbums.length === 1 ? '' : 's'} grouped from your library
        </p>
      </div>

      {groupedAlbums.length === 0 ? (
        <EmptyState
          icon={<Disc3 className="h-6 w-6" />}
          title="No albums yet"
          description="Upload songs and set their album metadata to organize them here automatically."
        />
      ) : (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
          {groupedAlbums.map((album) => (
            <button
              key={album.key}
              type="button"
              onClick={() => setActiveKey(album.key)}
              className="surface-card group flex flex-col rounded-2xl p-3 text-left"
            >
              <div className="relative aspect-square w-full overflow-hidden rounded-xl">
                <ArtworkImage
                  objectKey={album.artworkObjectKey}
                  alt={album.title}
                  fallbackText={album.title}
                  className="h-full w-full transition-transform duration-300 group-hover:scale-105"
                />
              </div>
              <p className="mt-3 truncate text-sm font-medium text-white">{album.title}</p>
              <p className="mt-0.5 truncate text-xs text-zinc-400">
                {album.artist} · {album.songs.length} track{album.songs.length === 1 ? '' : 's'}
              </p>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
