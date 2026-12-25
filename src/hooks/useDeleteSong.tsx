import { useState } from 'react';
import { ConfirmModal } from '@/components/common/ConfirmModal';
import { useAuth } from '@/contexts/AuthContext';
import { useLibrary } from '@/contexts/LibraryContext';
import { usePlayer } from '@/contexts/PlayerContext';
import { useToast } from '@/contexts/ToastContext';
import { deleteSongRemote } from '@/services/storage/apiClient';
import { deleteFileFromGoogleDrive, isGdriveKey } from '@/services/storage/googleDriveService';
import { deleteGdriveSongDoc } from '@/services/firestore/db';
import { invalidateStreamUrl } from '@/services/music/streamUrlCache';
import type { Song } from '@/types';

/**
 * Optimistic instant-delete confirmation flow:
 * Removes the song from the UI immediately (0 ms perceived wait), then deletes
 * audio + artwork + Firestore record in the background (restoring cleanly if it fails).
 */
export function useDeleteSong(onDeleted?: (song: Song) => void) {
  const { user, getIdToken } = useAuth();
  const { removeSongOptimistically, restoreSong } = useLibrary();
  const { currentSong, stopPlayback } = usePlayer();
  const toast = useToast();
  const [target, setTarget] = useState<Song | null>(null);

  const handleConfirm = () => {
    if (!target) return;
    const songToDelete = target;
    setTarget(null);

    // 1. Instant UI feedback (0 ms wait!)
    invalidateStreamUrl(songToDelete.songId);
    if (currentSong?.songId === songToDelete.songId) stopPlayback();
    removeSongOptimistically(songToDelete.songId);
    onDeleted?.(songToDelete);

    const isDrive =
      songToDelete.storageProvider === 'gdrive' || isGdriveKey(songToDelete.r2ObjectKey);
    toast.success(
      isDrive ? 'Deleted from Google Drive' : 'Deleted from cloud',
      `"${songToDelete.title}" removed instantly.`
    );

    // 2. Delete from cloud storage & Firestore in the background
    void (async () => {
      try {
        if (isDrive) {
          const ops: Array<Promise<unknown>> = [deleteFileFromGoogleDrive(songToDelete.r2ObjectKey)];
          if (songToDelete.artworkObjectKey && isGdriveKey(songToDelete.artworkObjectKey)) {
            ops.push(deleteFileFromGoogleDrive(songToDelete.artworkObjectKey).catch(() => undefined));
          }
          if (user) ops.push(deleteGdriveSongDoc(user.uid, songToDelete.songId));
          await Promise.allSettled(ops);
        } else {
          await deleteSongRemote(getIdToken, songToDelete.songId);
        }
      } catch (err) {
        restoreSong(songToDelete);
        toast.error(
          'Could not finish deleting',
          err instanceof Error ? err.message : `"${songToDelete.title}" was restored — check your internet.`
        );
      }
    })();
  };

  const deleteModal = (
    <ConfirmModal
      open={Boolean(target)}
      title="Delete this song?"
      description={`"${target?.title}" will be permanently removed from your storage and library. This cannot be undone.`}
      confirmLabel="Delete Song"
      destructive
      onConfirm={handleConfirm}
      onCancel={() => setTarget(null)}
    />
  );

  return {
    requestDelete: (song: Song) => setTarget(song),
    deleteModal,
  };
}
