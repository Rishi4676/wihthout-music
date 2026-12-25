import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { REQUIRE_EMAIL_VERIFICATION } from '@/utils/constants';
import { BrandLoader } from './BrandLoader';

export function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { user, loading, configured, emailVerified } = useAuth();
  const location = useLocation();

  if (loading) {
    return <BrandLoader message="Syncing your cloud library..." />;
  }

  if (!configured) {
    return <Navigate to="/setup" replace />;
  }

  if (!user) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  if (REQUIRE_EMAIL_VERIFICATION && !emailVerified && location.pathname !== '/verify-email') {
    return <Navigate to="/verify-email" replace />;
  }

  return <>{children}</>;
}
