import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider } from '@/contexts/AuthContext';
import { ToastProvider } from '@/contexts/ToastContext';
import { LibraryProvider } from '@/contexts/LibraryContext';
import { UploadProvider } from '@/contexts/UploadContext';
import { PlayerProvider } from '@/contexts/PlayerContext';
import { ProtectedRoute } from '@/components/common/ProtectedRoute';
import { MaintenanceGate } from '@/components/common/MaintenanceGate';
import { NetworkBanner } from '@/components/common/NetworkBanner';
import { UpdateChecker } from '@/components/common/UpdateChecker';
import { BrandLoader } from '@/components/common/BrandLoader';
import { AppShell } from '@/components/layout/AppShell';
import { HomePage } from '@/pages/Home/HomePage';

// Lazy-load secondary routes so initial startup & mobile WebView load are significantly faster
const DownloadPage = lazy(() => import('@/pages/Download/DownloadPage').then((m) => ({ default: m.DownloadPage })));
const LoginPage = lazy(() => import('@/pages/Login/LoginPage').then((m) => ({ default: m.LoginPage })));
const SignupPage = lazy(() => import('@/pages/Signup/SignupPage').then((m) => ({ default: m.SignupPage })));
const ForgotPasswordPage = lazy(() => import('@/pages/Login/ForgotPasswordPage').then((m) => ({ default: m.ForgotPasswordPage })));
const VerifyEmailPage = lazy(() => import('@/pages/Login/VerifyEmailPage').then((m) => ({ default: m.VerifyEmailPage })));
const SetupRequiredPage = lazy(() => import('@/pages/Login/SetupRequiredPage').then((m) => ({ default: m.SetupRequiredPage })));
const LibraryPage = lazy(() => import('@/pages/Library/LibraryPage').then((m) => ({ default: m.LibraryPage })));
const AlbumsPage = lazy(() => import('@/pages/Albums/AlbumsPage').then((m) => ({ default: m.AlbumsPage })));
const ArtistsPage = lazy(() => import('@/pages/Artists/ArtistsPage').then((m) => ({ default: m.ArtistsPage })));
const GenresPage = lazy(() => import('@/pages/Genres/GenresPage').then((m) => ({ default: m.GenresPage })));
const PlaylistsPage = lazy(() => import('@/pages/Playlists/PlaylistsPage').then((m) => ({ default: m.PlaylistsPage })));
const FavoritesPage = lazy(() => import('@/pages/Favorites/FavoritesPage').then((m) => ({ default: m.FavoritesPage })));
const HistoryPage = lazy(() => import('@/pages/History/HistoryPage').then((m) => ({ default: m.HistoryPage })));
const UploadPage = lazy(() => import('@/pages/Upload/UploadPage').then((m) => ({ default: m.UploadPage })));
const StoragePage = lazy(() => import('@/pages/Storage/StoragePage').then((m) => ({ default: m.StoragePage })));
const SettingsPage = lazy(() => import('@/pages/Settings/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const ProfilePage = lazy(() => import('@/pages/Profile/ProfilePage').then((m) => ({ default: m.ProfilePage })));

export function App() {
  return (
    <BrowserRouter>
      <ToastProvider>
        <AuthProvider>
          <LibraryProvider>
            <UploadProvider>
              <PlayerProvider>
                <NetworkBanner />
                <MaintenanceGate>
                <UpdateChecker />
                <Suspense fallback={<BrandLoader message="Loading..." />}>
                <Routes>
                  {/* Public / Auth Routes */}
                  <Route path="/download" element={<DownloadPage />} />
                  <Route path="/setup" element={<SetupRequiredPage />} />
                  <Route path="/login" element={<LoginPage />} />
                  <Route path="/signup" element={<SignupPage />} />
                  <Route path="/forgot-password" element={<ForgotPasswordPage />} />
                  <Route path="/verify-email" element={<VerifyEmailPage />} />

                  {/* Protected App Shell */}
                  <Route
                    element={
                      <ProtectedRoute>
                        <AppShell />
                      </ProtectedRoute>
                    }
                  >
                    <Route path="/" element={<HomePage />} />
                    <Route path="/library" element={<LibraryPage mode="library" />} />
                    <Route path="/songs" element={<LibraryPage mode="songs" />} />
                    <Route path="/search" element={<LibraryPage mode="search" />} />
                    <Route path="/albums" element={<AlbumsPage />} />
                    <Route path="/artists" element={<ArtistsPage />} />
                    <Route path="/genres" element={<GenresPage />} />
                    <Route path="/playlists" element={<PlaylistsPage />} />
                    <Route path="/favorites" element={<FavoritesPage />} />
                    <Route path="/history" element={<HistoryPage />} />
                    <Route path="/upload" element={<UploadPage />} />
                    <Route path="/storage" element={<StoragePage />} />
                    <Route path="/settings" element={<SettingsPage />} />
                    <Route path="/profile" element={<ProfilePage />} />
                  </Route>

                  <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
                </Suspense>
                </MaintenanceGate>
              </PlayerProvider>
            </UploadProvider>
          </LibraryProvider>
        </AuthProvider>
      </ToastProvider>
    </BrowserRouter>
  );
}

export default App;
