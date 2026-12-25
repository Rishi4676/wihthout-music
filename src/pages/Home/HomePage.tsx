import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import {
  Clock,
  HardDrive,
  Heart,
  ListMusic,
  Music2,
  Play,
  UploadCloud,
} from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useLibrary } from '@/contexts/LibraryContext';
import { usePlayer } from '@/contexts/PlayerContext';
import { useToast } from '@/contexts/ToastContext';
import { toggleSongFavorite } from '@/services/firestore/db';
import { SongCard } from '@/components/music/SongCard';
import { SongRow } from '@/components/music/SongRow';
import { EmptyState } from '@/components/common/EmptyState';
import { useDeleteSong } from '@/hooks/useDeleteSong';
import { formatBytes } from '@/utils/format';
import { R2_FREE_TIER_TARGET_BYTES } from '@/utils/constants';
import { isGdriveKey } from '@/services/storage/googleDriveService';
import type { Song } from '@/types';

export function HomePage() {
  const { user, profile } = useAuth();
  const { songs, playlists, favoriteSongs, recentlyPlayedSongs, loading } = useLibrary();
  const { playSong } = usePlayer();
  const toast = useToast();
  const { requestDelete, deleteModal } = useDeleteSong();

  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const firstName = (profile?.displayName || user?.displayName || 'Listener').split(' ')[0];

  const used = profile?.storageUsed ?? 0;
  const quota = profile?.storageQuota || R2_FREE_TIER_TARGET_BYTES;
  const pct = Math.min(100, quota > 0 ? (used / quota) * 100 : 0);

  const { driveBytes, driveCount, b2Count } = useMemo(() => {
    let bytes = 0;
    let dCount = 0;
    let bCount = 0;
    for (const s of songs) {
      if (s.storageProvider === 'gdrive' || isGdriveKey(s.r2ObjectKey)) {
        bytes += s.fileSize || 0;
        dCount += 1;
      } else {
        bCount += 1;
      }
    }
    return { driveBytes: bytes, driveCount: dCount, b2Count: bCount };
  }, [songs]);

  const totalCloudBytes = used + driveBytes;

  const handleFavorite = async (song: Song) => {
    if (!user) return;
    try {
      await toggleSongFavorite(user.uid, song.songId, !song.isFavorite);
    } catch (err) {
      toast.error('Update failed', err instanceof Error ? err.message : undefined);
    }
  };

  return (
    <div className="space-y-8">
      {/* Hero header */}
      <section className="relative overflow-hidden rounded-3xl border border-white/[0.08] bg-gradient-to-br from-violet-950/50 via-charcoal to-obsidian p-6 md:p-8">
        <div className="pointer-events-none absolute -right-20 -top-20 h-64 w-64 rounded-full bg-violet-500/20 blur-[90px]" />
        <div className="pointer-events-none absolute -bottom-24 right-20 h-56 w-56 rounded-full bg-blue-500/15 blur-[90px]" />

        <div className="relative z-10 flex flex-col gap-6 md:flex-row md:items-end md:justify-between">
          <div>
            <p className="text-xs font-medium uppercase tracking-[0.2em] text-violet-300">
              Private Cloud Space
            </p>
            <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight text-white md:text-4xl">
              {greeting}, {firstName}
            </h1>
            <p className="mt-2 max-w-lg text-sm text-zinc-400">
              Stream your uploaded library directly from private cloud storage. No permanent offline downloads required.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {songs.length > 0 && (
              <button
                type="button"
                onClick={() => void playSong(songs[0], songs)}
                className="btn-primary"
              >
                <Play className="h-4 w-4 fill-current" />
                Play Library
              </button>
            )}
            <Link to="/upload" className="btn-secondary">
              <UploadCloud className="h-4 w-4 text-violet-300" />
              Upload Music
            </Link>
          </div>
        </div>

        {/* Snapshot stats */}
        <div className="relative z-10 mt-7 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-2xl border border-white/[0.07] bg-black/30 p-3.5">
            <div className="flex items-center gap-2 text-xs text-zinc-400">
              <Music2 className="h-3.5 w-3.5 text-violet-400" />
              Tracks
            </div>
            <p className="mt-1.5 font-display text-xl font-semibold text-white">{songs.length}</p>
          </div>
          <div className="rounded-2xl border border-white/[0.07] bg-black/30 p-3.5">
            <div className="flex items-center gap-2 text-xs text-zinc-400">
              <Heart className="h-3.5 w-3.5 text-violet-400" />
              Favourites
            </div>
            <p className="mt-1.5 font-display text-xl font-semibold text-white">{favoriteSongs.length}</p>
          </div>
          <div className="rounded-2xl border border-white/[0.07] bg-black/30 p-3.5">
            <div className="flex items-center gap-2 text-xs text-zinc-400">
              <ListMusic className="h-3.5 w-3.5 text-blue-400" />
              Playlists
            </div>
            <p className="mt-1.5 font-display text-xl font-semibold text-white">{playlists.length}</p>
          </div>
          <Link
            to="/storage"
            className="rounded-2xl border border-white/[0.07] bg-black/30 p-3.5 transition hover:border-violet-500/35"
          >
            <div className="flex items-center gap-2 text-xs text-zinc-400">
              <HardDrive className="h-3.5 w-3.5 text-blue-400" />
              Cloud Storage
            </div>
            <p className="mt-1.5 font-display text-lg font-semibold text-white truncate">
              {formatBytes(totalCloudBytes, 1)}
            </p>
            <p className="mt-0.5 truncate text-[10px] text-zinc-400">
              Drive: {formatBytes(driveBytes, 1)} ({driveCount}) · B2: {formatBytes(used, 1)} ({b2Count})
            </p>
            {pct > 0 && (
              <p className="mt-0.5 text-[10px] text-zinc-500">B2 quota {pct.toFixed(0)}% used</p>
            )}
          </Link>
        </div>
      </section>

      {loading ? (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="h-56 animate-pulse rounded-2xl bg-charcoal-elevated" />
          ))}
        </div>
      ) : songs.length === 0 ? (
        <EmptyState
          icon={<UploadCloud className="h-6 w-6" />}
          title="Your cloud space is ready"
          description="Upload your own MP3, FLAC, WAV, M4A, AAC, OGG, or OPUS files. They are stored in your private cloud bucket and stream straight to Web and Android."
          action={
            <Link to="/upload" className="btn-primary">
              <UploadCloud className="h-4 w-4" />
              Upload Your First Track
            </Link>
          }
        />
      ) : (
        <>
          {/* Recently Played */}
          {recentlyPlayedSongs.length > 0 && (
            <section className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="flex items-center gap-2 font-display text-xl font-semibold text-white">
                  <Clock className="h-5 w-5 text-violet-400" />
                  Recently Played
                </h2>
                <Link to="/history" className="text-xs font-medium text-violet-400 hover:text-violet-300">
                  View all
                </Link>
              </div>
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                {recentlyPlayedSongs.slice(0, 5).map(({ song }) => (
                  <SongCard
                    key={song.songId}
                    song={song}
                    queueContext={recentlyPlayedSongs.map((r) => r.song)}
                    onFavorite={handleFavorite}
                  />
                ))}
              </div>
            </section>
          )}

          {/* Recently Uploaded */}
          <section className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-xl font-semibold text-white">Recently Added</h2>
              <Link to="/songs" className="text-xs font-medium text-violet-400 hover:text-violet-300">
                All songs
              </Link>
            </div>
            <div className="space-y-1 rounded-2xl border border-white/[0.06] bg-charcoal/50 p-2">
              {songs.slice(0, 8).map((song, idx) => (
                <SongRow
                  key={song.songId}
                  song={song}
                  index={idx}
                  queueContext={songs}
                  onFavorite={handleFavorite}
                  onDelete={requestDelete}
                />
              ))}
            </div>
          </section>
        </>
      )}
      {deleteModal}
    </div>
  );
}
