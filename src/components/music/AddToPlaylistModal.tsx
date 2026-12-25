import { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ListMusic, Plus, X } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useLibrary } from '@/contexts/LibraryContext';
import { useToast } from '@/contexts/ToastContext';
import { addSongToPlaylist, createPlaylist } from '@/services/firestore/db';
import type { Song } from '@/types';

interface AddToPlaylistModalProps {
  song: Song | null;
  onClose: () => void;
}

export function AddToPlaylistModal({ song, onClose }: AddToPlaylistModalProps) {
  const { user } = useAuth();
  const { playlists } = useLibrary();
  const toast = useToast();
  const [newName, setNewName] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const handleAdd = async (playlistId: string, playlistName: string) => {
    if (!user || !song) return;
    setBusyId(playlistId);
    try {
      await addSongToPlaylist(user.uid, playlistId, song.songId);
      toast.success('Added to playlist', `"${song.title}" → ${playlistName}`);
      onClose();
    } catch (err) {
      toast.error('Failed to add song', err instanceof Error ? err.message : undefined);
    } finally {
      setBusyId(null);
    }
  };

  const handleCreateAndAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !song || !newName.trim()) return;
    setBusyId('new');
    try {
      const playlist = await createPlaylist(user.uid, { name: newName.trim() });
      await addSongToPlaylist(user.uid, playlist.playlistId, song.songId);
      setNewName('');
      toast.success('Playlist created', `Added "${song.title}" to ${playlist.name}.`);
      onClose();
    } catch (err) {
      toast.error('Failed to create playlist', err instanceof Error ? err.message : undefined);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <AnimatePresence>
      {song && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="absolute inset-0 bg-black/70 backdrop-blur-sm"
          />
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            className="relative z-10 w-full max-w-md rounded-2xl border border-white/10 bg-charcoal-elevated p-6 shadow-surface"
          >
            <div className="flex items-center justify-between">
              <div className="min-w-0">
                <h2 className="font-display text-lg font-semibold text-white">Add to Playlist</h2>
                <p className="truncate text-xs text-zinc-400">{song.title} — {song.artist}</p>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/5 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 max-h-60 space-y-1.5 overflow-y-auto pr-1">
              {playlists.length === 0 ? (
                <p className="rounded-xl border border-dashed border-white/10 p-4 text-center text-xs text-zinc-500">
                  No playlists yet. Create one below.
                </p>
              ) : (
                playlists.map((pl) => (
                  <button
                    key={pl.playlistId}
                    type="button"
                    disabled={busyId !== null}
                    onClick={() => void handleAdd(pl.playlistId, pl.name)}
                    className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition hover:bg-white/5 disabled:opacity-50"
                  >
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-violet-500/15 text-violet-300">
                      <ListMusic className="h-4 w-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-white">{pl.name}</p>
                      {pl.description && (
                        <p className="truncate text-xs text-zinc-500">{pl.description}</p>
                      )}
                    </div>
                    {busyId === pl.playlistId && (
                      <span className="text-xs text-violet-300">Adding...</span>
                    )}
                  </button>
                ))
              )}
            </div>

            <form onSubmit={handleCreateAndAdd} className="mt-4 flex gap-2 border-t border-white/5 pt-4">
              <input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="New playlist name..."
                className="input-field py-2"
                maxLength={150}
              />
              <button
                type="submit"
                disabled={!newName.trim() || busyId !== null}
                className="btn-primary shrink-0 px-3.5 py-2"
              >
                <Plus className="h-4 w-4" />
                Create
              </button>
            </form>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
