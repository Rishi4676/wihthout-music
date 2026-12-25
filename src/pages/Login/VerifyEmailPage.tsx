import { useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { Loader2, LogOut, MailCheck, RefreshCw, Send } from 'lucide-react';
import { AuthShell } from './AuthShell';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/contexts/ToastContext';

export function VerifyEmailPage() {
  const { user, emailVerified, resendVerificationEmail, refreshEmailVerification, logout } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const [busy, setBusy] = useState<'check' | 'resend' | null>(null);

  if (!user) return <Navigate to="/login" replace />;
  if (emailVerified) return <Navigate to="/" replace />;

  const handleCheck = async () => {
    setBusy('check');
    try {
      const verified = await refreshEmailVerification();
      if (verified) {
        toast.success('Email verified', 'Welcome to WITHOUT.');
        navigate('/', { replace: true });
      } else {
        toast.warning('Not verified yet', 'Click the link in your inbox, then check again.');
      }
    } catch (err) {
      toast.error('Could not check status', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(null);
    }
  };

  const handleResend = async () => {
    setBusy('resend');
    try {
      await resendVerificationEmail();
      toast.success('Verification email sent', `Sent to ${user.email}.`);
    } catch (err) {
      toast.error('Could not resend email', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy(null);
    }
  };

  return (
    <AuthShell
      title="Verify your email"
      subtitle="To protect your private cloud library, please verify your email address before uploading or streaming."
    >
      <div className="space-y-5">
        <div className="flex items-center gap-3 rounded-2xl border border-violet-500/25 bg-violet-500/10 p-4">
          <MailCheck className="h-6 w-6 shrink-0 text-violet-300" />
          <div className="min-w-0 text-xs leading-relaxed text-zinc-300">
            A verification link was sent to{' '}
            <span className="font-semibold text-white break-all">{user.email}</span>.
          </div>
        </div>

        <button
          type="button"
          onClick={() => void handleCheck()}
          disabled={busy !== null}
          className="btn-primary w-full py-3"
        >
          {busy === 'check' ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          I&apos;ve Verified — Continue
        </button>

        <button
          type="button"
          onClick={() => void handleResend()}
          disabled={busy !== null}
          className="btn-secondary w-full"
        >
          {busy === 'resend' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          Resend Verification Email
        </button>

        <button
          type="button"
          onClick={() => void logout()}
          className="btn-ghost w-full text-zinc-400"
        >
          <LogOut className="h-4 w-4" />
          Sign Out
        </button>
      </div>
    </AuthShell>
  );
}
