import { APP_TAGLINE } from '@/utils/constants';

export function AuthShell({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
}) {
  return (
    <div className="relative flex min-h-screen w-full items-center justify-center overflow-hidden bg-void px-4 py-10 ambient-mesh">
      {/* Decorative subtle glowing orbs */}
      <div className="pointer-events-none fixed left-1/4 top-1/4 h-[380px] w-[380px] rounded-full bg-violet-600/15 blur-[130px]" />
      <div className="pointer-events-none fixed bottom-1/4 right-1/4 h-[320px] w-[320px] rounded-full bg-blue-600/12 blur-[120px]" />

      <div className="relative z-10 w-full max-w-md">
        <div className="mb-6 flex flex-col items-center text-center">
          <img
            src="/without-logo.jpg"
            alt="WITHOUT"
            className="h-auto w-60 max-w-[78vw] rounded-2xl object-contain"
          />
          <p className="mt-1 text-xs uppercase tracking-[0.22em] text-zinc-500">
            {APP_TAGLINE}
          </p>
        </div>

        <div className="glass-panel rounded-3xl p-6 shadow-surface sm:p-8">
          <div className="mb-6">
            <h1 className="font-display text-2xl font-semibold text-white">{title}</h1>
            <p className="mt-1.5 text-sm text-zinc-400">{subtitle}</p>
          </div>
          {children}
        </div>

        <p className="mt-6 text-center text-[11px] text-zinc-600">
          Private personal cloud library · Powered by Firebase Auth & S3-compatible Cloud Storage
        </p>
      </div>
    </div>
  );
}
