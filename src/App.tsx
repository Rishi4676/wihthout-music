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
import { DownloadPage } from '@/pages/Download/DownloadPage';
import { AppShell } from '@/components/layout/AppShell';
import { LoginPage } from '@/pages/Login/LoginPage';
import { SignupPage } from '@/pages/Signup/SignupPage';
import { ForgotPasswordPage } from '@/pages/Login/ForgotPasswordPage';
import { VerifyEmailPage } from '@/pages/Login/VerifyEmailPage';
import { SetupRequiredPage } from '@/pages/Login/SetupRequiredPage';
import { HomePage } from '@/pages/Home/HomePage';
import { LibraryPage } from '@/pages/Library/LibraryPage';
import { AlbumsPage } from '@/pages/Albums/AlbumsPage';
import { ArtistsPage } from '@/pages/Artists/ArtistsPage';
import { GenresPage } from '@/pages/Genres/GenresPage';
import { PlaylistsPage } from '@/pages/Playlists/PlaylistsPage';
import { FavoritesPage } from '@/pages/Favorites/FavoritesPage';
import { HistoryPage } from '@/pages/History/HistoryPage';
import { UploadPage } from '@/pages/Upload/UploadPage';
import { StoragePage } from '@/pages/Storage/StoragePage';
import { SettingsPage } from '@/pages/Settings/SettingsPage';
import { ProfilePage } from '@/pages/Profile/ProfilePage';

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
