import { useEffect, useRef, useState } from 'react';
import { Disc3 } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import {
  resolveArtworkUrl,
  resolveSongArtworkUrl,
  type SongArtworkTarget,
} from '@/services/storage/artworkCache';
import { isGdriveKey, onDriveStateChange } from '@/services/storage/googleDriveService';
import { cn } from '@/utils/cn';

interface ArtworkImageProps {
  objectKey: string | null | undefined;
  src?: string | null;
  alt: string;
  className?: string;
  iconClassName?: string;
  fallbackText?: string;
  /** Optional song metadata used to auto-fetch missing cover art (embedded or online). */
  song?: SongArtworkTarget | null;
  /** Set true for active player / modals to skip viewport lazy-waiting. */
  eager?: boolean;
}

const GRADIENT_PALETTES = [
  'from-violet-600/40 via-indigo-900/70 to-zinc-950',
  'from-blue-600/35 via-violet-900/60 to-zinc-950',
  'from-fuchsia-600/30 via-purple-950/70 to-zinc-950',
  'from-indigo-500/35 via-slate-900/80 to-zinc-950',
  'from-sky-600/30 via-indigo-950/70 to-zinc-950',
];

function hashPalette(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return GRADIENT_PALETTES[Math.abs(hash) % GRADIENT_PALETTES.length];
}

export function ArtworkImage({
  objectKey,
  src,
  alt,
  className,
  iconClassName,
  fallbackText,
  song,
  eager = false,
}: ArtworkImageProps) {
  const { getIdToken, user } = useAuth();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const lastIdentityRef = useRef<string | null>(null);
  const [url, setUrl] = useState<string | null>(src ?? null);
  const [failed, setFailed] = useState(false);
  const [inView, setInView] = useState<boolean>(
    eager || typeof IntersectionObserver === 'undefined'
  );
  const [driveVersion, setDriveVersion] = useState(0);

  const needsDrive =
    isGdriveKey(objectKey) ||
    song?.storageProvider === 'gdrive' ||
    isGdriveKey(song?.r2ObjectKey);

  useEffect(() => {
    if (!needsDrive) return;
    return onDriveStateChange(() => setDriveVersion((v) => v + 1));
  }, [needsDrive]);

  useEffect(() => {
    if (eager || inView || src || typeof IntersectionObserver === 'undefined') return;
    const node = containerRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setInView(true);
          observer.disconnect();
        }
      },
      { rootMargin: '250px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [eager, inView, src]);

  useEffect(() => {
    setFailed(false);
    if (src) {
      lastIdentityRef.current = null;
      setUrl(src);
      return;
    }
    if (!user) {
      lastIdentityRef.current = null;
      setUrl(null);
      return;
    }
    const identity = `${objectKey ?? ''}|${song?.songId ?? ''}|${song?.title ?? ''}|${song?.artist ?? ''}|${song?.album ?? ''}`;
    if (lastIdentityRef.current !== identity) {
      lastIdentityRef.current = identity;
      setUrl(null);
    }
    // Wait until near the viewport before issuing fallback cover fetches for large lists
    if (!inView && !objectKey) {
      return;
    }
    if (!objectKey && !song) {
      setUrl(null);
      return;
    }
    let active = true;
    const promise = song
      ? resolveSongArtworkUrl(
          objectKey && objectKey !== song.artworkObjectKey
            ? { ...song, artworkObjectKey: objectKey }
            : song,
          getIdToken
        )
      : resolveArtworkUrl(objectKey, getIdToken);

    void promise.then((resolved) => {
      if (active) setUrl(resolved);
    });
    return () => {
      active = false;
    };
  }, [objectKey, src, user, getIdToken, inView, driveVersion, song?.songId, song?.artworkObjectKey, song?.title, song?.artist, song?.album, song?.r2ObjectKey, song?.storageProvider]);

  if (url && !failed) {
    return (
      <img
        src={url}
        alt={alt}
        loading={eager ? 'eager' : 'lazy'}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className={cn('object-cover bg-charcoal-elevated', className)}
      />
    );
  }

  return (
    <div
      ref={containerRef}
      className={cn(
        'flex items-center justify-center bg-gradient-to-br border border-white/[0.06]',
        hashPalette(fallbackText || alt || 'without'),
        className
      )}
      aria-label={alt}
    >
      <Disc3 className={cn('h-1/2 w-1/2 text-violet-300/65', iconClassName)} strokeWidth={1.5} />
    </div>
  );
}
