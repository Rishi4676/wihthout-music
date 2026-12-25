import { Heart, Play, Shuffle } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useLibrary } from '@/contexts/LibraryContext';
import { usePlayer } from '@/contexts/PlayerContext';
import { useToast } from '@/contexts/ToastContext';
import { toggleSongFavorite } from '@/services/firestore/db';
import { SongRow } from '@/components/music/SongRow';
import { EmptyState } from '@/components/common/EmptyState';
import { useDeleteSong } from '@/hooks/useDeleteSong';
import type { Song } from '@/types';

export function FavoritesPage() {
  const { user } = useAuth();
  const { favoriteSongs } = useLibrary();
  const { playSong } = usePlayer();
  const toast = useToast();
  const { requestDelete, deleteModal } = useDeleteSong();

  const handleFavorite = async (song: Song) => {
    if (!user) return;
    try {
      await toggleSongFavorite(user.uid, song.songId, !song.isFavorite);
    } catch (err) {
      toast.error('Failed to update favourite', err instanceof Error ? err.message : undefined);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-3xl font-semibold text-white">Favourites</h1>
          <p className="mt-1 text-sm text-zinc-400">
            {favoriteSongs.length} loved track{favoriteSongs.length === 1 ? '' : 's'}
          </p>
        </div>

        {favoriteSongs.length > 0 && (
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => void playSong(favoriteSongs[0], favoriteSongs)}
              className="btn-primary py-2"
            >
              <Play className="h-4 w-4 fill-current" />
              Play Favourites
            </button>
            <button
              type="button"
              onClick={() => {
                const pick = favoriteSongs[Math.floor(Math.random() * favoriteSongs.length)];
                void playSong(pick, favoriteSongs);
              }}
              className="btn-secondary py-2"
            >
              <Shuffle className="h-4 w-4" />
              Shuffle
            </button>
          </div>
        )}
      </div>

      {favoriteSongs.length === 0 ? (
        <EmptyState
          icon={<Heart className="h-6 w-6" />}
          title="No favourites yet"
          description="Tap the heart icon on any song in your library or player to collect your favourites here."
        />
      ) : (
        <div className="space-y-1 rounded-2xl border border-white/[0.06] bg-charcoal/50 p-2">
          {favoriteSongs.map((song, idx) => (
            <SongRow
              key={song.songId}
              song={song}
              index={idx}
              queueContext={favoriteSongs}
              onFavorite={handleFavorite}
              onDelete={requestDelete}
            />
          ))}
        </div>
      )}
      {deleteModal}
    </div>
  );
}
