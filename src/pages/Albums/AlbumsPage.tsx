import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Disc3, Play, Search, Shuffle } from 'lucide-react';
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
import { normalizeAlbumGroupKey, normalizeAlbumName, splitArtistNames } from '@/utils/id3Metadata';
import {
  getResolvedSongMeta,
  queueSongMetadataResolution,
  subscribeResolvedMeta,
} from '@/services/storage/songMetadataResolver';
import type { Song } from '@/types';

interface GroupedAlbum {
  key: string;
  title: string;
  artists: string[];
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
  const [queryText, setQueryText] = useState('');
  const [sortBy, setSortBy] = useState<'title' | 'count'>('count');
  const [editingSong, setEditingSong] = useState<Song | null>(null);
  const [playlistSong, setPlaylistSong] = useState<Song | null>(null);
  const [metaRev, setMetaRev] = useState(0);

  useEffect(() => {
    const unsub = subscribeResolvedMeta(() => setMetaRev((v) => v + 1));
    queueSongMetadataResolution(songs, 400);
    return unsub;
  }, [songs]);

  // Group strictly by canonical Movie / Album key (merges spacing, hyphens, years, OST,
  // and excludes generic "Single" entries so every movie card holds ALL its songs together!)
  const groupedAlbums = useMemo<GroupedAlbum[]>(() => {
    const map = new Map<string, GroupedAlbum & { artistSet: Set<string>; songSet: Set<string> }>();

    for (const song of songs) {
      const resolved = getResolvedSongMeta(song);
      const albumTitle = normalizeAlbumName(resolved.album);
      if (!albumTitle || albumTitle === 'Single') continue;
      const key = normalizeAlbumGroupKey(albumTitle);
      if (!key) continue;
      const artistsList = splitArtistNames(resolved.artist);
      const existing = map.get(key);
      if (existing) {
        if (!existing.songSet.has(song.songId)) {
          existing.songSet.add(song.songId);
          existing.songs.push(song);
          existing.totalDuration += song.duration || 0;
        }
        // Prefer the cleanest human-readable movie title without hyphens
        if (
          existing.title.includes('-') &&
          !albumTitle.includes('-')
        ) {
          existing.title = albumTitle;
        }
        for (const artistName of artistsList) {
          if (artistName !== 'Unknown Artist') existing.artistSet.add(artistName);
        }
        if (!existing.artworkObjectKey && song.artworkObjectKey) {
          existing.artworkObjectKey = song.artworkObjectKey;
        }
      } else {
        const albumDoc = albums.find(
          (a) => normalizeAlbumGroupKey(a.title) === key
        );
        const artistSet = new Set<string>();
        for (const artistName of artistsList) {
          if (artistName !== 'Unknown Artist') artistSet.add(artistName);
        }
        map.set(key, {
          key,
          title: albumTitle,
          artists: [],
          artistSet,
          songSet: new Set([song.songId]),
          artworkObjectKey: albumDoc?.artworkObjectKey || song.artworkObjectKey || null,
          songs: [song],
          totalDuration: song.duration || 0,
        });
      }
    }

    return Array.from(map.values()).map(({ artistSet, songSet: _songSet, ...rest }) => ({
      ...rest,
      artists: Array.from(artistSet).slice(0, 3),
    }));
  }, [songs, albums, metaRev]);

  const filteredAlbums = useMemo(() => {
    const q = queryText.trim().toLowerCase();
    const list = q
      ? groupedAlbums.filter(
          (a) =>
            a.title.toLowerCase().includes(q) ||
            a.artists.some((ar) => ar.toLowerCase().includes(q))
        )
      : groupedAlbums;

    return [...list].sort((a, b) => {
      // Keep placeholder "Single" at the end so real movies/albums always appear first
      if (a.key === 'single' && b.key !== 'single') return 1;
      if (b.key === 'single' && a.key !== 'single') return -1;
      if (sortBy === 'count') {
        return b.songs.length - a.songs.length || a.title.localeCompare(b.title);
      }
      return a.title.localeCompare(b.title);
    });
  }, [groupedAlbums, queryText, sortBy]);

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
    const artistLabel =
      activeAlbum.artists.length > 0 ? activeAlbum.artists.join(', ') : 'Various Artists';

    return (
      <div className="space-y-5">
        <button
          type="button"
          onClick={() => {
            setActiveKey(null);
            setVisibleLimit(60);
          }}
          className="btn-ghost -ml-2"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Albums
        </button>

        <div className="flex flex-col gap-5 rounded-3xl border border-white/[0.08] bg-charcoal/70 p-5 sm:flex-row sm:items-end sm:p-6">
          <ArtworkImage
            objectKey={activeAlbum.artworkObjectKey}
            song={activeAlbum.songs[0]}
            eager
            alt={activeAlbum.title}
            fallbackText={activeAlbum.title}
            className="h-32 w-32 sm:h-40 sm:w-40 shrink-0 rounded-2xl shadow-surface"
            iconClassName="h-12 w-12 sm:h-14 sm:w-14"
          />
          <div className="min-w-0 flex-1">
            <p className="text-[11px] uppercase tracking-[0.2em] text-violet-300">
              Movie / Album
            </p>
            <h1 className="mt-1 truncate font-display text-2xl font-semibold text-white sm:text-3xl">
              {activeAlbum.title}
            </h1>
            <p className="mt-1 text-xs sm:text-sm text-zinc-400">
              {artistLabel} · {activeAlbum.songs.length} track
              {activeAlbum.songs.length === 1 ? '' : 's'}
              {activeAlbum.totalDuration > 0 ? ` · ${formatDuration(activeAlbum.totalDuration)}` : ''}
            </p>
            <div className="mt-4 flex flex-wrap gap-2.5">
              <button
                type="button"
                onClick={() => void playSong(activeAlbum.songs[0], activeAlbum.songs)}
                className="btn-primary py-2"
              >
                <Play className="h-4 w-4 fill-current" />
                Play Album
              </button>
              <button
                type="button"
                onClick={() => {
                  const pick =
                    activeAlbum.songs[Math.floor(Math.random() * activeAlbum.songs.length)];
                  void playSong(pick, activeAlbum.songs);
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
            {activeAlbum.songs.slice(0, visibleLimit).map((song, idx) => (
              <SongRow
                key={song.songId}
                song={song}
                index={idx}
                queueContext={activeAlbum.songs}
                onFavorite={handleFavorite}
                onEdit={setEditingSong}
                onAddToPlaylist={setPlaylistSong}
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
              Show {Math.min(60, activeAlbum.songs.length - visibleLimit)} More (
              {activeAlbum.songs.length - visibleLimit} remaining)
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
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-semibold text-white md:text-3xl">
            Albums &amp; Movies
          </h1>
          <p className="mt-0.5 text-xs sm:text-sm text-zinc-400">
            {filteredAlbums.length} movie{filteredAlbums.length === 1 ? '' : 's'} / album
            {filteredAlbums.length === 1 ? '' : 's'} grouped cleanly from your library
          </p>
        </div>
      </div>

      {groupedAlbums.length > 0 && (
        <div className="flex flex-col gap-2.5 rounded-2xl border border-white/[0.06] bg-charcoal/70 p-3 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
            <input
              type="search"
              value={queryText}
              onChange={(e) => setQueryText(e.target.value)}
              placeholder="Search movie, album, or music director..."
              className="input-field py-2 pl-10 text-xs sm:text-sm"
            />
          </div>
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as 'title' | 'count')}
            className="input-field w-full sm:w-auto py-2 pr-8 text-xs"
            aria-label="Sort albums"
          >
            <option value="count" className="bg-charcoal">Most songs</option>
            <option value="title" className="bg-charcoal">Name (A–Z)</option>
          </select>
        </div>
      )}

      {filteredAlbums.length === 0 ? (
        <EmptyState
          icon={<Disc3 className="h-6 w-6" />}
          title={groupedAlbums.length === 0 ? 'No albums yet' : 'No matching movies or albums'}
          description={
            groupedAlbums.length === 0
              ? 'Upload songs or run Fix Movie & Artist Tags in Cloud Storage to organize by movie.'
              : 'Try a different movie or artist name.'
          }
        />
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
          {filteredAlbums.map((album) => (
            <button
              key={album.key}
              type="button"
              onClick={() => setActiveKey(album.key)}
              className="cv-row surface-card group flex flex-col rounded-2xl p-3 text-left"
            >
              <div className="relative aspect-square w-full overflow-hidden rounded-xl">
                <ArtworkImage
                  objectKey={album.artworkObjectKey}
                  song={album.songs[0]}
                  alt={album.title}
                  fallbackText={album.title}
                  className="h-full w-full transition-transform duration-300 group-hover:scale-105"
                />
              </div>
              <p className="mt-2.5 truncate text-sm font-medium text-white">{album.title}</p>
              <p className="mt-0.5 truncate text-xs text-zinc-400">
                {album.artists[0] || 'Various Artists'} · {album.songs.length} track
                {album.songs.length === 1 ? '' : 's'}
              </p>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
