import { motion } from 'framer-motion';
import { WithoutLogo } from './WithoutLogo';

interface BrandLoaderProps {
  message?: string;
}

const BARS = [0.35, 0.72, 1, 0.58, 0.88, 0.42, 0.78];

export function BrandLoader({ message = 'Opening your space...' }: BrandLoaderProps) {
  return (
    <div className="relative flex min-h-screen w-full flex-col items-center justify-center overflow-hidden bg-void ambient-mesh px-6">
      {/* Ambient pulsing glow orbs */}
      <motion.div
        animate={{ scale: [1, 1.18, 1], opacity: [0.35, 0.6, 0.35] }}
        transition={{ duration: 2.8, repeat: Infinity, ease: 'easeInOut' }}
        className="pointer-events-none absolute h-72 w-72 rounded-full bg-violet-600/25 blur-[95px]"
      />
      <motion.div
        animate={{ scale: [1.1, 0.95, 1.1], opacity: [0.22, 0.42, 0.22] }}
        transition={{ duration: 3.4, repeat: Infinity, ease: 'easeInOut' }}
        className="pointer-events-none absolute h-64 w-64 translate-x-12 translate-y-10 rounded-full bg-blue-600/20 blur-[90px]"
      />

      <motion.div
        initial={{ opacity: 0, scale: 0.92 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
        className="relative z-10 flex flex-col items-center"
      >
        {/* Glowing rotating ring around logo */}
        <div className="relative flex h-24 w-24 items-center justify-center">
          <motion.div
            animate={{ rotate: 360 }}
            transition={{ duration: 4.5, repeat: Infinity, ease: 'linear' }}
            className="absolute inset-0 rounded-full border border-transparent border-t-violet-400/80 border-r-blue-400/40"
          />
          <motion.div
            animate={{ scale: [1, 1.06, 1] }}
            transition={{ duration: 1.8, repeat: Infinity, ease: 'easeInOut' }}
          >
            <WithoutLogo size="lg" showWordmark={false} />
          </motion.div>
        </div>

        <span className="mt-5 font-display text-2xl font-semibold tracking-[0.34em] text-white">
          WITHOUT
        </span>

        {/* Live animated equalizer waveform */}
        <div className="mt-6 flex h-7 items-center gap-1.5" aria-hidden="true">
          {BARS.map((peak, i) => (
            <motion.span
              key={i}
              animate={{
                height: [`${Math.round(peak * 35)}%`, `${Math.round(peak * 100)}%`, `${Math.round(peak * 30)}%`],
              }}
              transition={{
                duration: 0.85 + (i % 3) * 0.16,
                repeat: Infinity,
                ease: 'easeInOut',
                delay: i * 0.08,
              }}
              className="w-1 rounded-full bg-gradient-to-t from-blue-500 via-violet-500 to-violet-300"
            />
          ))}
        </div>

        <p className="mt-4 text-xs tracking-[0.14em] uppercase text-zinc-500">{message}</p>
      </motion.div>
    </div>
  );
}
