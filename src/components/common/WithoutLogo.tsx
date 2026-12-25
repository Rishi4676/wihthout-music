import { cn } from '@/utils/cn';

interface WithoutLogoProps {
  className?: string;
  showWordmark?: boolean;
  size?: 'sm' | 'md' | 'lg';
}

export function WithoutLogo({ className, showWordmark = true, size = 'md' }: WithoutLogoProps) {
  const dims = {
    sm: { box: 'h-7 w-7', text: 'text-[15px] tracking-[0.26em]' },
    md: { box: 'h-9 w-9', text: 'text-lg tracking-[0.28em]' },
    lg: { box: 'h-16 w-16', text: 'text-2xl tracking-[0.32em]' },
  }[size];

  return (
    <div className={cn('inline-flex items-center gap-2.5 select-none', className)}>
      <div className={cn('relative shrink-0', dims.box)}>
        <svg
          viewBox="0 0 64 64"
          fill="none"
          className="h-full w-full drop-shadow-[0_0_12px_rgba(139,92,246,0.55)]"
        >
          <defs>
            <linearGradient id="withoutRingNeon" x1="8" y1="32" x2="56" y2="32" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#E028FB" />
              <stop offset="50%" stopColor="#8B5CF6" />
              <stop offset="100%" stopColor="#00E5FF" />
            </linearGradient>
          </defs>
          <circle
            cx="32"
            cy="32"
            r="24"
            stroke="url(#withoutRingNeon)"
            strokeWidth="2.8"
            strokeDasharray="5.4 2.98"
            strokeLinecap="round"
          />
          <circle cx="24" cy="28.5" r="4.5" fill="#F8F2E4" />
          <circle cx="40" cy="28.5" r="4.5" fill="#F8F2E4" />
          <rect x="24.5" y="37.5" width="15" height="4.2" rx="2.1" fill="#F8F2E4" />
        </svg>
      </div>
      {showWordmark && (
        <span className={cn('inline-flex items-center font-display font-semibold', dims.text)}>
          <span className="bg-gradient-to-r from-fuchsia-500 via-violet-400 to-cyan-400 bg-clip-text text-transparent">
            W
          </span>
          <span className="text-[#F8F2E4]">ITH</span>
          <span className="relative mx-[0.04em] inline-flex h-[0.76em] w-[0.76em] items-center justify-center rounded-full border-[2px] border-cyan-400 border-l-fuchsia-500 border-t-violet-500">
            <span className="absolute -right-[2px] h-[0.22em] w-[0.22em] rounded-full bg-cyan-400" />
          </span>
          <span className="text-[#F8F2E4]">UT</span>
        </span>
      )}
    </div>
  );
}
