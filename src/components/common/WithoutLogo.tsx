import { cn } from '@/utils/cn';

interface WithoutLogoProps {
  className?: string;
  showWordmark?: boolean;
  size?: 'sm' | 'md' | 'lg';
}

export function WithoutLogo({ className, showWordmark = true, size = 'md' }: WithoutLogoProps) {
  const dimensions = {
    sm: { box: 'h-7 w-7', text: 'text-base tracking-[0.22em]' },
    md: { box: 'h-9 w-9', text: 'text-lg tracking-[0.26em]' },
    lg: { box: 'h-12 w-12', text: 'text-2xl tracking-[0.3em]' },
  }[size];

  return (
    <div className={cn('inline-flex items-center gap-3 select-none', className)}>
      <div className={cn('relative shrink-0', dimensions.box)}>
        <svg viewBox="0 0 64 64" fill="none" className="h-full w-full drop-shadow-[0_0_16px_rgba(139,92,246,0.45)]">
          <defs>
            <linearGradient id="withoutLogoGrad" x1="6" y1="6" x2="58" y2="58" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#A78BFA" />
              <stop offset="52%" stopColor="#8B5CF6" />
              <stop offset="100%" stopColor="#3B82F6" />
            </linearGradient>
          </defs>
          <rect width="64" height="64" rx="18" fill="#0B0B12" />
          <rect
            x="1.5"
            y="1.5"
            width="61"
            height="61"
            rx="16.5"
            stroke="url(#withoutLogoGrad)"
            strokeOpacity="0.45"
            strokeWidth="1.5"
          />
          <path
            d="M14 22L22.5 44.5L32 27.5L41.5 44.5L50 22"
            stroke="url(#withoutLogoGrad)"
            strokeWidth="4.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="32" cy="16.5" r="3" fill="#A78BFA" />
        </svg>
      </div>
      {showWordmark && (
        <span className={cn('font-display font-semibold text-white', dimensions.text)}>
          WITHOUT
        </span>
      )}
    </div>
  );
}
