import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  orderBy,
  query,
  setDoc,
  updateDoc,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { getFirebaseDb } from '@/services/firebase/config';
import { DEFAULT_USER_PREFERENCES, R2_FREE_TIER_TARGET_BYTES } from '@/utils/constants';
import type {
  Album,
  HistoryEntry,
  Playlist,
  PlaylistItem,
  Song,
  SongEditableFields,
  UserPreferences,
  UserProfile,
} from '@/types';

const userDocRef = (uid: string) => doc(getFirebaseDb(), 'users', uid);
const songsColRef = (uid: string) => collection(getFirebaseDb(), 'users', uid, 'songs');
const songDocRef = (uid: string, songId: string) =>
  doc(getFirebaseDb(), 'users', uid, 'songs', songId);
const albumsColRef = (uid: string) => collection(getFirebaseDb(), 'users', uid, 'albums');
const playlistsColRef = (uid: string) => collection(getFirebaseDb(), 'users', uid, 'playlists');
const playlistItemsColRef = (uid: string, playlistId: string) =>
  collection(getFirebaseDb(), 'users', uid, 'playlists', playlistId, 'items');
const historyColRef = (uid: string) => collection(getFirebaseDb(), 'users', uid, 'history');

export async function ensureUserProfile(params: {
  uid: string;
  email: string;
  displayName: string;
  photoURL: string | null;
}): Promise<UserProfile> {
  const ref = userDocRef(params.uid);
  const snap = await getDoc(ref);
  const now = Date.now();

  if (!snap.exists()) {
    const profile: UserProfile = {
      uid: params.uid,
      displayName: params.displayName || params.email.split('@')[0] || 'Listener',
      email: params.email,
      photoURL: params.photoURL,
      createdAt: now,
      lastLoginAt: now,
      storageUsed: 0,
      storageQuota: R2_FREE_TIER_TARGET_BYTES,
      preferences: DEFAULT_USER_PREFERENCES,
    };
    await setDoc(ref, profile);
    return profile;
  }

  const existing = snap.data() as UserProfile;
  await updateDoc(ref, {
    lastLoginAt: now,
    email: params.email || existing.email,
  });
  return {
    ...existing,
    lastLoginAt: now,
    preferences: { ...DEFAULT_USER_PREFERENCES, ...(existing.preferences || {}) },
  };
}

export function subscribeUserProfile(
  uid: string,
  onData: (profile: UserProfile | null) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  return onSnapshot(
    userDocRef(uid),
    (snap) => {
      if (!snap.exists()) {
        onData(null);
        return;
      }
      const data = snap.data() as UserProfile;
      onData({
        ...data,
        preferences: { ...DEFAULT_USER_PREFERENCES, ...(data.preferences || {}) },
      });
    },
    (err) => onError?.(err)
  );
}

export async function updateUserProfile(
  uid: string,
  updates: { displayName?: string; photoURL?: string | null; preferences?: Partial<UserPreferences> }
): Promise<void> {
  const payload: Record<string, unknown> = {};
  if (typeof updates.displayName === 'string') payload.displayName = updates.displayName.trim();
  if (updates.photoURL !== undefined) payload.photoURL = updates.photoURL;
  if (updates.preferences) {
    const snap = await getDoc(userDocRef(uid));
    const currentPrefs = (snap.data()?.preferences as Partial<UserPreferences> | undefined) || {};
    payload.preferences = { ...DEFAULT_USER_PREFERENCES, ...currentPrefs, ...updates.preferences };
  }
  if (Object.keys(payload).length > 0) {
    await updateDoc(userDocRef(uid), payload);
  }
}

// ============================================================
// Songs (reads + safe metadata edits only; create/delete via Worker)
// ============================================================
export function subscribeSongs(
  uid: string,
  onData: (songs: Song[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const q = query(songsColRef(uid), orderBy('uploadedAt', 'desc'));
  return onSnapshot(
    q,
    (snap) => {
      onData(snap.docs.map((d) => ({ ...(d.data() as Song), songId: d.id })));
    },
    (err) => onError?.(err)
  );
}

export async function updateSongMetadata(
  uid: string,
  songId: string,
  updates: SongEditableFields
): Promise<void> {
  const payload: Record<string, unknown> = { updatedAt: Date.now() };
  if (typeof updates.title === 'string') payload.title = updates.title.trim();
  if (typeof updates.artist === 'string') payload.artist = updates.artist.trim() || 'Unknown Artist';
  if (typeof updates.album === 'string') payload.album = updates.album.trim() || 'Single';
  if (typeof updates.genre === 'string') payload.genre = updates.genre.trim() || 'Other';
  if (typeof updates.isFavorite === 'boolean') payload.isFavorite = updates.isFavorite;
  if (typeof updates.duration === 'number' && Number.isFinite(updates.duration) && updates.duration >= 0) {
    payload.duration = Math.round(updates.duration);
  }
  await updateDoc(songDocRef(uid, songId), payload);
}

export async function toggleSongFavorite(
  uid: string,
  songId: string,
  isFavorite: boolean
): Promise<void> {
  await updateDoc(songDocRef(uid, songId), { isFavorite, updatedAt: Date.now() });
}

export function sanitizeSongField(value: string, fallback: string, maxLen: number): string {
  const cleaned = (value || '').trim() || fallback;
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen).trim() || fallback : cleaned;
}

export async function createGdriveSong(uid: string, song: Song): Promise<void> {
  const safeSong: Song = {
    ...song,
    title: sanitizeSongField(song.title, 'Untitled Track', 200),
    artist: sanitizeSongField(song.artist, 'Unknown Artist', 200),
    album: sanitizeSongField(song.album, 'Single', 200),
    genre: sanitizeSongField(song.genre, 'Other', 80),
    fileSize: Math.max(1, Math.round(song.fileSize || 0)),
    duration: Math.max(0, Math.round(song.duration || 0)),
    storageProvider: 'gdrive',
  };
  await setDoc(songDocRef(uid, safeSong.songId), safeSong);
}

export async function createGdriveSongsBatch(uid: string, songs: Song[]): Promise<number> {
  if (songs.length === 0) return 0;
  const CHUNK = 400;
  let written = 0;
  for (let i = 0; i < songs.length; i += CHUNK) {
    const slice = songs.slice(i, i + CHUNK);
    const batch = writeBatch(getFirebaseDb());
    for (const song of slice) {
      const safeSong: Song = {
        ...song,
        title: sanitizeSongField(song.title, 'Untitled Track', 200),
        artist: sanitizeSongField(song.artist, 'Unknown Artist', 200),
        album: sanitizeSongField(song.album, 'Single', 200),
        genre: sanitizeSongField(song.genre, 'Other', 80),
        fileSize: Math.max(1, Math.round(song.fileSize || 0)),
        duration: Math.max(0, Math.round(song.duration || 0)),
        storageProvider: 'gdrive',
      };
      batch.set(songDocRef(uid, safeSong.songId), safeSong);
    }
    await batch.commit();
    written += slice.length;
  }
  return written;
}

export async function deleteGdriveSongDoc(uid: string, songId: string): Promise<void> {
  await deleteDoc(songDocRef(uid, songId));
}

// ============================================================
// Albums
// ============================================================
export function subscribeAlbums(
  uid: string,
  onData: (albums: Album[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const q = query(albumsColRef(uid), orderBy('createdAt', 'desc'));
  return onSnapshot(
    q,
    (snap) => onData(snap.docs.map((d) => ({ ...(d.data() as Album), albumId: d.id }))),
    (err) => onError?.(err)
  );
}

export async function upsertAlbum(
  uid: string,
  album: { title: string; artist: string; artworkObjectKey?: string | null }
): Promise<string> {
  const slug = `${album.title}__${album.artist}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 90) || `album-${Date.now()}`;

  const ref = doc(albumsColRef(uid), slug);
  const existing = await getDoc(ref);
  if (existing.exists()) {
    await updateDoc(ref, {
      title: album.title.trim(),
      artist: album.artist.trim() || 'Unknown Artist',
      ...(album.artworkObjectKey !== undefined ? { artworkObjectKey: album.artworkObjectKey } : {}),
    });
  } else {
    const data: Album = {
      albumId: slug,
      title: album.title.trim(),
      artist: album.artist.trim() || 'Unknown Artist',
      artworkObjectKey: album.artworkObjectKey ?? null,
      createdAt: Date.now(),
    };
    await setDoc(ref, data);
  }
  return slug;
}

// ============================================================
// Playlists
// ============================================================
export function subscribePlaylists(
  uid: string,
  onData: (playlists: Playlist[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const q = query(playlistsColRef(uid), orderBy('updatedAt', 'desc'));
  return onSnapshot(
    q,
    (snap) => onData(snap.docs.map((d) => ({ ...(d.data() as Playlist), playlistId: d.id }))),
    (err) => onError?.(err)
  );
}

export async function createPlaylist(
  uid: string,
  params: { name: string; description?: string; artworkObjectKey?: string | null }
): Promise<Playlist> {
  const ref = doc(playlistsColRef(uid));
  const now = Date.now();
  const playlist: Playlist = {
    playlistId: ref.id,
    name: params.name.trim(),
    description: (params.description || '').trim(),
    artworkObjectKey: params.artworkObjectKey ?? null,
    createdAt: now,
    updatedAt: now,
  };
  await setDoc(ref, playlist);
  return playlist;
}

export async function updatePlaylist(
  uid: string,
  playlistId: string,
  updates: { name?: string; description?: string; artworkObjectKey?: string | null }
): Promise<void> {
  const payload: Record<string, unknown> = { updatedAt: Date.now() };
  if (typeof updates.name === 'string') payload.name = updates.name.trim();
  if (typeof updates.description === 'string') payload.description = updates.description.trim();
  if (updates.artworkObjectKey !== undefined) payload.artworkObjectKey = updates.artworkObjectKey;
  await updateDoc(doc(playlistsColRef(uid), playlistId), payload);
}

export async function deletePlaylist(uid: string, playlistId: string): Promise<void> {
  const itemsSnap = await getDocs(playlistItemsColRef(uid, playlistId));
  const batch = writeBatch(getFirebaseDb());
  itemsSnap.forEach((d) => batch.delete(d.ref));
  batch.delete(doc(playlistsColRef(uid), playlistId));
  await batch.commit();
}

export function subscribePlaylistItems(
  uid: string,
  playlistId: string,
  onData: (items: PlaylistItem[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const q = query(playlistItemsColRef(uid, playlistId), orderBy('position', 'asc'));
  return onSnapshot(
    q,
    (snap) => onData(snap.docs.map((d) => ({ ...(d.data() as PlaylistItem), itemId: d.id }))),
    (err) => onError?.(err)
  );
}

export async function addSongToPlaylist(
  uid: string,
  playlistId: string,
  songId: string
): Promise<void> {
  const itemsSnap = await getDocs(query(playlistItemsColRef(uid, playlistId), orderBy('position', 'asc')));
  const alreadyExists = itemsSnap.docs.some((d) => d.data().songId === songId);
  if (alreadyExists) return;

  const nextPos =
    itemsSnap.docs.length > 0
      ? Number(itemsSnap.docs[itemsSnap.docs.length - 1].data().position ?? itemsSnap.docs.length - 1) + 1
      : 0;
  const itemRef = doc(playlistItemsColRef(uid, playlistId));
  await setDoc(itemRef, {
    songId,
    position: nextPos,
    addedAt: Date.now(),
  });
  await updateDoc(doc(playlistsColRef(uid), playlistId), { updatedAt: Date.now() });
}

export async function removeSongFromPlaylist(
  uid: string,
  playlistId: string,
  itemId: string
): Promise<void> {
  await deleteDoc(doc(playlistItemsColRef(uid, playlistId), itemId));
  await updateDoc(doc(playlistsColRef(uid), playlistId), { updatedAt: Date.now() });
}

export async function reorderPlaylistItems(
  uid: string,
  playlistId: string,
  orderedItemIds: string[]
): Promise<void> {
  const batch = writeBatch(getFirebaseDb());
  orderedItemIds.forEach((itemId, index) => {
    batch.update(doc(playlistItemsColRef(uid, playlistId), itemId), { position: index });
  });
  batch.update(doc(playlistsColRef(uid), playlistId), { updatedAt: Date.now() });
  await batch.commit();
}

// ============================================================
// Listening History
// ============================================================
export function subscribeHistory(
  uid: string,
  onData: (entries: HistoryEntry[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const q = query(historyColRef(uid), orderBy('playedAt', 'desc'));
  return onSnapshot(
    q,
    (snap) => onData(snap.docs.map((d) => ({ ...(d.data() as HistoryEntry), historyId: d.id }))),
    (err) => onError?.(err)
  );
}

export async function recordPlaybackHistory(
  uid: string,
  songId: string,
  lastPosition: number,
  incrementPlay = false
): Promise<void> {
  // Use songId as historyId so each song keeps its latest entry cleanly without unbounded writes
  const ref = doc(historyColRef(uid), songId);
  if (incrementPlay) {
    const snap = await getDoc(ref);
    const prevCount = snap.exists() ? Number(snap.data()?.playCount || 0) : 0;
    await setDoc(ref, {
      songId,
      playedAt: Date.now(),
      lastPosition: Math.max(0, Math.round(lastPosition)),
      playCount: prevCount + 1,
    });
    return;
  }
  await setDoc(
    ref,
    {
      songId,
      playedAt: Date.now(),
      lastPosition: Math.max(0, Math.round(lastPosition)),
    },
    { merge: true }
  );
}

export async function clearHistory(uid: string): Promise<void> {
  const snap = await getDocs(historyColRef(uid));
  const batch = writeBatch(getFirebaseDb());
  snap.forEach((d) => batch.delete(d.ref));
  await batch.commit();
}
