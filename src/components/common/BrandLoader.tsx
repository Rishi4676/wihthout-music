import { motion } from 'framer-motion';

interface BrandLoaderProps {
  message?: string;
}

const BARS = [0.35, 0.72, 1, 0.58, 0.88, 0.42, 0.78];

export function BrandLoader({ message = 'Opening your space...' }: BrandLoaderProps) {
  return (
    <div className="relative flex min-h-screen w-full flex-col items-center justify-center overflow-hidden bg-black px-6">
      {/* Subtle neon ambient glow matching the new WITHOUT logo */}
      <motion.div
        animate={{ scale: [1, 1.15, 1], opacity: [0.22, 0.4, 0.22] }}
        transition={{ duration: 2.8, repeat: Infinity, ease: 'easeInOut' }}
        className="pointer-events-none absolute h-64 w-64 -translate-x-12 rounded-full bg-fuchsia-600/30 blur-[100px]"
      />
      <motion.div
        animate={{ scale: [1.1, 0.95, 1.1], opacity: [0.2, 0.36, 0.2] }}
        transition={{ duration: 3.2, repeat: Infinity, ease: 'easeInOut' }}
        className="pointer-events-none absolute h-64 w-64 translate-x-12 rounded-full bg-cyan-500/25 blur-[100px]"
      />

      <motion.div
        initial={{ opacity: 0, scale: 0.92 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
        className="relative z-10 flex flex-col items-center"
      >
        <img
          src="/without-logo.jpg"
          alt="WITHOUT"
          className="h-auto w-72 max-w-[82vw] select-none object-contain"
        />

        {/* Animated equalizer bar */}
        <div className="mt-4 flex h-6 items-center gap-1.5" aria-hidden="true">
          {BARS.map((peak, i) => (
            <motion.span
              key={i}
              animate={{
                height: [
                  `${Math.round(peak * 35)}%`,
                  `${Math.round(peak * 100)}%`,
                  `${Math.round(peak * 28)}%`,
                ],
              }}
              transition={{
                duration: 0.8 + (i % 3) * 0.14,
                repeat: Infinity,
                ease: 'easeInOut',
                delay: i * 0.08,
              }}
              className="w-1 rounded-full bg-gradient-to-t from-fuchsia-500 via-violet-500 to-cyan-400"
            />
          ))}
        </div>

        <p className="mt-4 text-[11px] uppercase tracking-[0.2em] text-zinc-500">{message}</p>
      </motion.div>
    </div>
  );
}
