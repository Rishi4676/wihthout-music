import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ImagePlus, X } from 'lucide-react';
import { GENRE_OPTIONS } from '@/utils/constants';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/contexts/ToastContext';
import { updateSongMetadata } from '@/services/firestore/db';
import { uploadArtworkBlob } from '@/services/storage/uploadService';
import { attachSongArtwork } from '@/services/storage/apiClient';
import { compressArtworkToJpeg } from '@/utils/extractArtwork';
import { validateArtworkFile } from '@/utils/audioValidation';
import { ArtworkImage } from '@/components/common/ArtworkImage';
import type { Song } from '@/types';

interface EditSongModalProps {
  song: Song | null;
  onClose: () => void;
}

export function EditSongModal({ song, onClose }: EditSongModalProps) {
  const { user, getIdToken } = useAuth();
  const toast = useToast();
  const [title, setTitle] = useState('');
  const [artist, setArtist] = useState('');
  const [album, setAlbum] = useState('');
  const [genre, setGenre] = useState('Other');
  const [artworkFile, setArtworkFile] = useState<File | null>(null);
  const [artworkPreview, setArtworkPreview] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (song) {
      setTitle(song.title);
      setArtist(song.artist);
      setAlbum(song.album);
      setGenre(song.genre || 'Other');
      setArtworkFile(null);
      setArtworkPreview(null);
    }
  }, [song]);

  useEffect(() => {
    if (!artworkFile) {
      setArtworkPreview(null);
      return;
    }
    const url = URL.createObjectURL(artworkFile);
    setArtworkPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [artworkFile]);

  const handlePickArtwork = async (file: File | undefined) => {
    if (!file) return;
    const check = validateArtworkFile(file);
    if (!check.valid) {
      toast.error('Invalid artwork', check.error);
      return;
    }
    const compressed = await compressArtworkToJpeg(file, 512, 0.84);
    setArtworkFile(compressed);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!song || !user) return;
    if (!title.trim()) {
      toast.error('Title required', 'Please enter a song title.');
      return;
    }
    setSaving(true);
    try {
      await updateSongMetadata(user.uid, song.songId, {
        title: title.trim(),
        artist: artist.trim() || 'Unknown Artist',
        album: album.trim() || 'Single',
        genre: genre.trim() || 'Other',
      });
      if (artworkFile) {
        const objectKey = await uploadArtworkBlob(artworkFile, getIdToken);
        await attachSongArtwork(getIdToken, song.songId, objectKey);
      }
      toast.success('Song updated', `Saved changes for "${title.trim()}".`);
      onClose();
    } catch (err) {
      toast.error('Update failed', err instanceof Error ? err.message : 'Unable to save metadata.');
    } finally {
      setSaving(false);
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
            onClick={saving ? undefined : onClose}
            className="absolute inset-0 bg-black/70 backdrop-blur-sm"
          />
          <motion.form
            onSubmit={handleSave}
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            className="relative z-10 w-full max-w-lg rounded-2xl border border-white/10 bg-charcoal-elevated p-6 shadow-surface"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold text-white">Edit Song Info</h2>
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/5 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-5 space-y-4">
              {/* Cover Art Picker */}
              <div className="flex items-center gap-4">
                <div className="h-20 w-20 shrink-0 overflow-hidden rounded-2xl border border-white/10">
                  <ArtworkImage
                    objectKey={artworkPreview ? null : song.artworkObjectKey}
                    src={artworkPreview}
                    song={artworkPreview ? null : song}
                    eager
                    alt={song.title}
                    fallbackText={song.album || song.title}
                    className="h-20 w-20"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="btn-secondary cursor-pointer py-2 px-3 text-xs inline-flex">
                    <ImagePlus className="h-4 w-4 text-violet-300" />
                    {artworkFile ? 'Change Selected Cover' : 'Add / Change Cover Art'}
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      className="sr-only"
                      onChange={(e) => void handlePickArtwork(e.target.files?.[0])}
                    />
                  </label>
                  <p className="text-[11px] text-zinc-500">
                    Auto-resized to 512×512 JPEG (~30–50 KB) for crisp lock-screen notifications.
                  </p>
                </div>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-zinc-400">Title</label>
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="input-field"
                  maxLength={200}
                  required
                />
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-zinc-400">Artist</label>
                  <input
                    value={artist}
                    onChange={(e) => setArtist(e.target.value)}
                    className="input-field"
                    maxLength={200}
                  />
                </div>
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-zinc-400">Album</label>
                  <input
                    value={album}
                    onChange={(e) => setAlbum(e.target.value)}
                    className="input-field"
                    maxLength={200}
                  />
                </div>
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-medium text-zinc-400">Genre</label>
                <select
                  value={genre}
                  onChange={(e) => setGenre(e.target.value)}
                  className="input-field"
                >
                  {GENRE_OPTIONS.map((g) => (
                    <option key={g} value={g} className="bg-charcoal">
                      {g}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="mt-6 flex items-center justify-end gap-2.5">
              <button type="button" onClick={onClose} disabled={saving} className="btn-secondary">
                Cancel
              </button>
              <button type="submit" disabled={saving} className="btn-primary">
                {saving ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </motion.form>
        </div>
      )}
    </AnimatePresence>
  );
}
