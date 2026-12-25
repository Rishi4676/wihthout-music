import { useState } from 'react';
import { Clock, Play, Trash2 } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useLibrary } from '@/contexts/LibraryContext';
import { usePlayer } from '@/contexts/PlayerContext';
import { useToast } from '@/contexts/ToastContext';
import { clearHistory, toggleSongFavorite } from '@/services/firestore/db';
import { SongRow } from '@/components/music/SongRow';
import { EmptyState } from '@/components/common/EmptyState';
import { ConfirmModal } from '@/components/common/ConfirmModal';
import { useDeleteSong } from '@/hooks/useDeleteSong';
import { formatDuration, formatRelativeDate } from '@/utils/format';
import type { Song } from '@/types';

export function HistoryPage() {
  const { user } = useAuth();
  const { recentlyPlayedSongs } = useLibrary();
  const { playSong } = usePlayer();
  const toast = useToast();
  const { requestDelete, deleteModal } = useDeleteSong();
  const [confirmClear, setConfirmClear] = useState(false);

  const handleFavorite = async (song: Song) => {
    if (!user) return;
    try {
      await toggleSongFavorite(user.uid, song.songId, !song.isFavorite);
    } catch (err) {
      toast.error('Failed to update favourite', err instanceof Error ? err.message : undefined);
    }
  };

  const handleClear = async () => {
    if (!user) return;
    try {
      await clearHistory(user.uid);
      toast.success('History cleared');
      setConfirmClear(false);
    } catch (err) {
      toast.error('Could not clear history', err instanceof Error ? err.message : undefined);
    }
  };

  const queue = recentlyPlayedSongs.map((x) => x.song);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-3xl font-semibold text-white">Recently Played</h1>
          <p className="mt-1 text-sm text-zinc-400">
            Jump back in where you left off across devices.
          </p>
        </div>

        {recentlyPlayedSongs.length > 0 && (
          <button
            type="button"
            onClick={() => setConfirmClear(true)}
            className="btn-secondary py-2 text-zinc-300"
          >
            <Trash2 className="h-4 w-4" />
            Clear History
          </button>
        )}
      </div>

      {recentlyPlayedSongs.length === 0 ? (
        <EmptyState
          icon={<Clock className="h-6 w-6" />}
          title="No listening history yet"
          description="Play any song from your cloud library and it will appear here with resume positions."
        />
      ) : (
        <div className="space-y-1 rounded-2xl border border-white/[0.06] bg-charcoal/50 p-2">
          {recentlyPlayedSongs.map(({ song, entry }, idx) => (
            <SongRow
              key={entry.historyId}
              song={song}
              index={idx}
              queueContext={queue}
              onFavorite={handleFavorite}
              onDelete={requestDelete}
              extraActions={
                <div className="hidden sm:flex items-center gap-2 shrink-0">
                  <span className="text-[11px] text-zinc-500">
                    {formatRelativeDate(entry.playedAt)}
                  </span>
                  {entry.lastPosition > 5 && (
                    <button
                      type="button"
                      onClick={() => void playSong(song, queue, entry.lastPosition)}
                      className="inline-flex items-center gap-1 rounded-lg border border-violet-500/25 bg-violet-500/10 px-2 py-1 text-[11px] font-medium text-violet-300 hover:bg-violet-500/20"
                      title="Resume from saved position"
                    >
                      <Play className="h-3 w-3 fill-current" />
                      {formatDuration(entry.lastPosition)}
                    </button>
                  )}
                </div>
              }
            />
          ))}
        </div>
      )}

      <ConfirmModal
        open={confirmClear}
        title="Clear listening history?"
        description="This removes your recently played timestamps and resume positions. Your uploaded songs are untouched."
        confirmLabel="Clear History"
        destructive
        onConfirm={() => void handleClear()}
        onCancel={() => setConfirmClear(false)}
      />
      {deleteModal}
    </div>
  );
}
