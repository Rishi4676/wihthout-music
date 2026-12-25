import { useState } from 'react';
import { ConfirmModal } from '@/components/common/ConfirmModal';
import { useAuth } from '@/contexts/AuthContext';
import { usePlayer } from '@/contexts/PlayerContext';
import { useToast } from '@/contexts/ToastContext';
import { deleteSongRemote } from '@/services/storage/apiClient';
import { invalidateStreamUrl } from '@/services/music/streamUrlCache';
import type { Song } from '@/types';

/**
 * Reusable delete-song confirmation flow that permanently removes audio + artwork
 * from private cloud storage, deletes the Firestore record, and updates storageUsed.
 */
export function useDeleteSong(onDeleted?: (song: Song) => void) {
  const { getIdToken } = useAuth();
  const { currentSong, stopPlayback } = usePlayer();
  const toast = useToast();
  const [target, setTarget] = useState<Song | null>(null);
  const [deleting, setDeleting] = useState(false);

  const handleConfirm = async () => {
    if (!target) return;
    setDeleting(true);
    try {
      await deleteSongRemote(getIdToken, target.songId);
      invalidateStreamUrl(target.songId);
      if (currentSong?.songId === target.songId) stopPlayback();
      toast.success('Deleted from cloud', `"${target.title}" was removed from your library and cloud storage.`);
      onDeleted?.(target);
      setTarget(null);
    } catch (err) {
      toast.error('Delete failed', err instanceof Error ? err.message : undefined);
    } finally {
      setDeleting(false);
    }
  };

  const deleteModal = (
    <ConfirmModal
      open={Boolean(target)}
      title="Delete this song?"
      description={`"${target?.title}" will be permanently removed from your private cloud storage and library. This cannot be undone.`}
      confirmLabel="Delete Song"
      destructive
      busy={deleting}
      onConfirm={() => void handleConfirm()}
      onCancel={() => setTarget(null)}
    />
  );

  return {
    requestDelete: (song: Song) => setTarget(song),
    deleteModal,
  };
}
