import { useEffect, useState } from 'react';
import { Disc3 } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { resolveArtworkUrl } from '@/services/storage/artworkCache';
import { cn } from '@/utils/cn';

interface ArtworkImageProps {
  objectKey: string | null | undefined;
  src?: string | null;
  alt: string;
  className?: string;
  iconClassName?: string;
  fallbackText?: string;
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
}: ArtworkImageProps) {
  const { getIdToken, user } = useAuth();
  const [url, setUrl] = useState<string | null>(src ?? null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
    if (src) {
      setUrl(src);
      return;
    }
    if (!objectKey || !user) {
      setUrl(null);
      return;
    }
    let active = true;
    void resolveArtworkUrl(objectKey, getIdToken).then((resolved) => {
      if (active) setUrl(resolved);
    });
    return () => {
      active = false;
    };
  }, [objectKey, src, user, getIdToken]);

  if (url && !failed) {
    return (
      <img
        src={url}
        alt={alt}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className={cn('object-cover bg-charcoal-elevated', className)}
      />
    );
  }

  return (
    <div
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
