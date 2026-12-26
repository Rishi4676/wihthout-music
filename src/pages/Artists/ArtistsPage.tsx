import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Mic2, Play, Search, Shuffle } from 'lucide-react';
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

interface GroupedArtist {
  key: string;
  name: string;
  artworkObjectKey: string | null;
  songs: Song[];
  albumCount: number;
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
  const [queryText, setQueryText] = useState('');
  const [sortBy, setSortBy] = useState<'name' | 'count'>('count');
  const [metaRev, setMetaRev] = useState(0);

  useEffect(() => {
    const unsub = subscribeResolvedMeta(() => setMetaRev((v) => v + 1));
    queueSongMetadataResolution(songs, 150);
    return unsub;
  }, [songs]);

  // Group by canonical individual music artists (uses Firestore + automatic local metadata resolver
  // so real composers/artists appear even before Firestore quota resets!)
  const grouped = useMemo<GroupedArtist[]>(() => {
    const map = new Map<string, Omit<GroupedArtist, 'albumCount'> & { albumSet: Set<string>; songSet: Set<string> }>();
    for (const song of songs) {
      const resolved = getResolvedSongMeta(song);
      const artists = splitArtistNames(resolved.artist);
      const cleanAlbum = normalizeAlbumName(resolved.album);
      const albumKey = cleanAlbum !== 'Single' ? normalizeAlbumGroupKey(cleanAlbum) : '';

      for (const name of artists) {
        const key = name.toLowerCase().replace(/[^a-z0-9\p{L}\p{N}]+/gu, '') || 'unknownartist';
        const existing = map.get(key);
        if (existing) {
          if (!existing.songSet.has(song.songId)) {
            existing.songSet.add(song.songId);
            existing.songs.push(song);
            existing.totalDuration += song.duration || 0;
          }
          if (albumKey) existing.albumSet.add(albumKey);
          if (!existing.artworkObjectKey && song.artworkObjectKey) {
            existing.artworkObjectKey = song.artworkObjectKey;
          }
        } else {
          const albumSet = new Set<string>();
          if (albumKey) albumSet.add(albumKey);
          map.set(key, {
            key,
            name,
            artworkObjectKey: song.artworkObjectKey || null,
            songs: [song],
            songSet: new Set([song.songId]),
            albumSet,
            totalDuration: song.duration || 0,
          });
        }
      }
    }
    return Array.from(map.values()).map(({ albumSet, songSet: _songSet, ...rest }) => ({
      ...rest,
      albumCount: albumSet.size,
    }));
  }, [songs, metaRev]);

  const filtered = useMemo(() => {
    const q = queryText.trim().toLowerCase();
    const list = q ? grouped.filter((a) => a.name.toLowerCase().includes(q)) : grouped;
    return [...list].sort((a, b) => {
      if (a.key === 'unknownartist' && b.key !== 'unknownartist') return 1;
      if (b.key === 'unknownartist' && a.key !== 'unknownartist') return -1;
      if (sortBy === 'count') {
        return b.songs.length - a.songs.length || a.name.localeCompare(b.name);
      }
      return a.name.localeCompare(b.name);
    });
  }, [grouped, queryText, sortBy]);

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
        <button
          type="button"
          onClick={() => {
            setActiveKey(null);
            setVisibleLimit(60);
          }}
          className="btn-ghost -ml-2"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Artists
        </button>

        <div className="flex flex-col gap-5 rounded-3xl border border-white/[0.08] bg-charcoal/70 p-5 sm:flex-row sm:items-end sm:p-6">
          <ArtworkImage
            objectKey={active.artworkObjectKey}
            song={active.songs[0]}
            eager
            alt={active.name}
            fallbackText={active.name}
            className="h-24 w-24 sm:h-28 sm:w-28 shrink-0 rounded-full border border-white/10 shadow-surface"
          />
          <div className="min-w-0 flex-1">
            <p className="text-[11px] uppercase tracking-[0.2em] text-violet-300">Music Artist</p>
            <h1 className="mt-1 truncate font-display text-2xl font-semibold text-white sm:text-3xl">
              {active.name}
            </h1>
            <p className="mt-1 text-xs sm:text-sm text-zinc-400">
              {active.songs.length} track{active.songs.length === 1 ? '' : 's'}
              {active.albumCount > 0
                ? ` · ${active.albumCount} movie${active.albumCount === 1 ? '' : 's'}`
                : ''}
              {active.totalDuration > 0 ? ` · ${formatDuration(active.totalDuration)}` : ''}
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
              Show {Math.min(60, active.songs.length - visibleLimit)} More (
              {active.songs.length - visibleLimit} remaining)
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
      <div>
        <h1 className="font-display text-2xl font-semibold text-white md:text-3xl">Artists</h1>
        <p className="mt-0.5 text-xs sm:text-sm text-zinc-400">
          {filtered.length} music artist{filtered.length === 1 ? '' : 's'}
        </p>
      </div>

      {grouped.length > 0 && (
        <div className="flex flex-col gap-2.5 rounded-2xl border border-white/[0.06] bg-charcoal/70 p-3 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
            <input
              type="search"
              value={queryText}
              onChange={(e) => setQueryText(e.target.value)}
              placeholder="Search music director or artist..."
              className="input-field py-2 pl-10 text-xs sm:text-sm"
            />
          </div>
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as 'name' | 'count')}
            className="input-field w-full sm:w-auto py-2 pr-8 text-xs"
            aria-label="Sort artists"
          >
            <option value="count" className="bg-charcoal">Most songs</option>
            <option value="name" className="bg-charcoal">Name (A–Z)</option>
          </select>
        </div>
      )}

      {filtered.length === 0 ? (
        <EmptyState
          icon={<Mic2 className="h-6 w-6" />}
          title={grouped.length === 0 ? 'No artists yet' : 'No matching artists'}
          description={
            grouped.length === 0
              ? 'Upload songs or run Fix Movie & Artist Tags in Cloud Storage to organize by artist.'
              : 'Try a different artist name.'
          }
        />
      ) : (
        <div className="divide-y divide-white/[0.05] rounded-2xl border border-white/[0.06] bg-charcoal/50">
          {filtered.map((artist) => (
            <button
              key={artist.key}
              type="button"
              onClick={() => setActiveKey(artist.key)}
              className="cv-row flex w-full items-center gap-3.5 px-3.5 py-3 text-left transition hover:bg-white/[0.04]"
            >
              <ArtworkImage
                objectKey={artist.artworkObjectKey}
                song={artist.songs[0]}
                alt={artist.name}
                fallbackText={artist.name}
                className="h-12 w-12 shrink-0 rounded-full"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-white">{artist.name}</p>
                <p className="mt-0.5 text-xs text-zinc-400">
                  {artist.songs.length} song{artist.songs.length === 1 ? '' : 's'}
                  {artist.albumCount > 0
                    ? ` · ${artist.albumCount} movie${artist.albumCount === 1 ? '' : 's'}`
                    : ''}
                  {artist.totalDuration > 0 ? ` · ${formatDuration(artist.totalDuration)}` : ''}
                </p>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
