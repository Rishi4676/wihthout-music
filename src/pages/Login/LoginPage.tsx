import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { Capacitor } from '@capacitor/core';
import { Eye, EyeOff, Loader2, LogIn } from 'lucide-react';
import { AuthShell } from './AuthShell';
import { useAuth } from '@/contexts/AuthContext';

export function LoginPage() {
  const { user, signIn, signInWithGoogle, configured } = useAuth();
  const isNativeApp = Capacitor.isNativePlatform();
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: { pathname?: string } } | null)?.from?.pathname || '/';

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!configured) return <Navigate to="/setup" replace />;
  if (user) return <Navigate to={from} replace />;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!email.trim() || !password) {
      setError('Please enter both email and password.');
      return;
    }
    setBusy(true);
    try {
      await signIn(email, password);
      navigate(from, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in.');
    } finally {
      setBusy(false);
    }
  };

  const handleGoogle = async () => {
    setError(null);
    setBusy(true);
    try {
      await signInWithGoogle();
      navigate(from, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google sign-in failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell
      title="Welcome back"
      subtitle="Sign in to access your private cloud music library."
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">
            {error}
          </div>
        )}

        <div>
          <label htmlFor="login-email" className="mb-1.5 block text-xs font-medium text-zinc-400">
            Email address
          </label>
          <input
            id="login-email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            className="input-field"
            required
          />
        </div>

        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <label htmlFor="login-password" className="text-xs font-medium text-zinc-400">
              Password
            </label>
            <Link
              to="/forgot-password"
              className="text-xs text-violet-400 hover:text-violet-300 transition-colors"
            >
              Forgot password?
            </Link>
          </div>
          <div className="relative">
            <input
              id="login-password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter your password"
              className="input-field pr-10"
              required
            />
            <button
              type="button"
              onClick={() => setShowPassword((p) => !p)}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
              aria-label={showPassword ? 'Hide password' : 'Show password'}
            >
              {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </div>

        <button type="submit" disabled={busy} className="btn-primary w-full py-3">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <LogIn className="h-4 w-4" />}
          Sign In
        </button>
      </form>

      {isNativeApp ? (
        <div className="mt-5 rounded-xl border border-white/[0.08] bg-white/[0.03] px-3.5 py-2.5 text-center text-[11px] leading-relaxed text-zinc-400">
          Created your account with Google on the web? Tap{' '}
          <Link to="/forgot-password" className="font-medium text-violet-400 hover:text-violet-300">
            Forgot password?
          </Link>{' '}
          once to set a password — all your songs and playlists stay synced.
        </div>
      ) : (
        <>
          <div className="my-5 flex items-center gap-3 text-[11px] uppercase tracking-wider text-zinc-600">
            <div className="h-px flex-1 bg-white/10" />
            <span>or</span>
            <div className="h-px flex-1 bg-white/10" />
          </div>

          <button
            type="button"
            onClick={() => void handleGoogle()}
            disabled={busy}
            className="btn-secondary w-full py-2.5"
          >
            <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="#EA4335"
                d="M12 5.04c1.73 0 3.28.6 4.5 1.76l3.38-3.38C17.83 1.48 15.17.4 12 .4 7.36.4 3.35 3.06 1.4 6.94l3.94 3.06C6.28 7.13 8.91 5.04 12 5.04z"
              />
              <path
                fill="#4285F4"
                d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.45c-.28 1.48-1.12 2.74-2.39 3.58l3.7 2.87c2.16-1.99 3.73-4.93 3.73-8.48z"
              />
              <path
                fill="#FBBC05"
                d="M5.34 14.01c-.25-.74-.39-1.53-.39-2.35 0-.82.14-1.61.39-2.35L1.4 6.25C.51 8.01 0 9.99 0 11.66c0 1.67.51 3.65 1.4 5.41l3.94-3.06z"
              />
              <path
                fill="#34A853"
                d="M12 23.6c3.17 0 5.83-1.05 7.77-2.85l-3.7-2.87c-1.05.71-2.4 1.13-4.07 1.13-3.09 0-5.72-2.09-6.66-4.91L1.4 17.16C3.35 21.04 7.36 23.6 12 23.6z"
              />
            </svg>
            Continue with Google
          </button>
        </>
      )}

      <p className="mt-6 text-center text-xs text-zinc-400">
        Don&apos;t have a space yet?{' '}
        <Link to="/signup" className="font-medium text-violet-400 hover:text-violet-300">
          Create an account
        </Link>
      </p>
    </AuthShell>
  );
}
