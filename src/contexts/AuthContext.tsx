import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  reload,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithCredential,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut as firebaseSignOut,
  updateProfile as firebaseUpdateProfile,
  type User,
} from 'firebase/auth';
import { FirebaseAuthentication } from '@capacitor-firebase/authentication';
import {
  getFirebaseAuth,
  googleProvider,
  isFirebaseConfigured,
} from '@/services/firebase/config';
import { mapFirebaseAuthError } from '@/services/firebase/errors';
import {
  clearDriveActiveToken,
  flushPendingDriveDeletes,
  hydrateDriveConnectionFromProfile,
} from '@/services/storage/googleDriveService';
import {
  ensureUserProfile,
  subscribeUserProfile,
  updateUserProfile as updateFirestoreUserProfile,
} from '@/services/firestore/db';
import type { UserPreferences, UserProfile } from '@/types';

interface AuthContextValue {
  user: User | null;
  profile: UserProfile | null;
  loading: boolean;
  configured: boolean;
  emailVerified: boolean;
  signUp: (fullName: string, email: string, password: string) => Promise<void>;
  signIn: (email: string, password: string) => Promise<void>;
  signInWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
  sendPasswordReset: (email: string) => Promise<void>;
  resendVerificationEmail: () => Promise<void>;
  refreshEmailVerification: () => Promise<boolean>;
  getIdToken: (forceRefresh?: boolean) => Promise<string>;
  updateDisplayName: (displayName: string) => Promise<void>;
  updatePreferences: (preferences: Partial<UserPreferences>) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const configured = isFirebaseConfigured();
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(configured);

  useEffect(() => {
    if (!configured) {
      setLoading(false);
      return;
    }

    const auth = getFirebaseAuth();
    let unsubscribeProfile: (() => void) | null = null;

    const unsubscribeAuth = onAuthStateChanged(auth, (nextUser) => {
      if (unsubscribeProfile) {
        unsubscribeProfile();
        unsubscribeProfile = null;
      }

      setUser(nextUser);

      if (!nextUser) {
        setProfile(null);
        setLoading(false);
        return;
      }

      // Open the app IMMEDIATELY using auth metadata — never block startup waiting on Firestore writes!
      const fallbackDisplayName =
        nextUser.displayName || nextUser.email?.split('@')[0] || 'Listener';
      setProfile((prev) =>
        prev && prev.uid === nextUser.uid
          ? prev
          : {
              uid: nextUser.uid,
              displayName: fallbackDisplayName,
              email: nextUser.email || '',
              photoURL: nextUser.photoURL,
              createdAt: Date.now(),
              lastLoginAt: Date.now(),
              storageUsed: 0,
              storageQuota: 10_000_000_000,
              preferences: {
                defaultVolume: 0.85,
                autoplay: true,
                rememberPosition: true,
                defaultView: 'list',
              },
            }
      );
      setLoading(false);

      // Subscribe & ensure Firestore profile in parallel in the background
      hydrateDriveConnectionFromProfile(nextUser.uid);
      unsubscribeProfile = subscribeUserProfile(
        nextUser.uid,
        (nextProfile) => {
          if (nextProfile) {
            setProfile(nextProfile);
            hydrateDriveConnectionFromProfile(nextUser.uid, nextProfile.preferences);
            void flushPendingDriveDeletes(nextUser.uid);
          }
        },
        (err) => console.error('Profile subscription error:', err)
      );

      void ensureUserProfile({
        uid: nextUser.uid,
        email: nextUser.email || '',
        displayName: fallbackDisplayName,
        photoURL: nextUser.photoURL,
      }).catch((err) => console.error('Failed to ensure Firestore user profile:', err));
    });

    return () => {
      unsubscribeAuth();
      unsubscribeProfile?.();
    };
  }, [configured]);

  const signUp = useCallback(async (fullName: string, email: string, password: string) => {
    try {
      const auth = getFirebaseAuth();
      const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
      await firebaseUpdateProfile(cred.user, { displayName: fullName.trim() });
      await sendEmailVerification(cred.user);
      await ensureUserProfile({
        uid: cred.user.uid,
        email: cred.user.email || email.trim(),
        displayName: fullName.trim(),
        photoURL: cred.user.photoURL,
      });
    } catch (error) {
      throw new Error(mapFirebaseAuthError(error));
    }
  }, []);

  const signIn = useCallback(async (email: string, password: string) => {
    try {
      const auth = getFirebaseAuth();
      await signInWithEmailAndPassword(auth, email.trim(), password);
    } catch (error) {
      throw new Error(mapFirebaseAuthError(error));
    }
  }, []);

  const signInWithGoogle = useCallback(async () => {
    const auth = getFirebaseAuth();
    if (Capacitor.isNativePlatform()) {
      try {
        // Clear any cached Google account selection so Android ALWAYS shows the account picker.
        await FirebaseAuthentication.signOut().catch(() => undefined);
        const result = await FirebaseAuthentication.signInWithGoogle({
          useCredentialManager: false,
        });
        const idToken = result.credential?.idToken;
        if (!idToken) {
          throw new Error('Google sign-in did not return an ID token. Please try again.');
        }
        const credential = GoogleAuthProvider.credential(idToken);
        await signInWithCredential(auth, credential);
        return;
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error || '');
        if (/cancel/i.test(msg) || /12501/.test(msg)) {
          throw new Error('Google sign-in was cancelled.');
        }
        throw new Error(mapFirebaseAuthError(error));
      }
    }
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (error) {
      throw new Error(mapFirebaseAuthError(error));
    }
  }, []);

  const logout = useCallback(async () => {
    try {
      const auth = getFirebaseAuth();
      if (Capacitor.isNativePlatform()) {
        await FirebaseAuthentication.signOut().catch(() => undefined);
      }
      clearDriveActiveToken();
      await firebaseSignOut(auth);
      setProfile(null);
    } catch (error) {
      throw new Error(mapFirebaseAuthError(error));
    }
  }, []);

  const sendPasswordReset = useCallback(async (email: string) => {
    try {
      const auth = getFirebaseAuth();
      await sendPasswordResetEmail(auth, email.trim());
    } catch (error) {
      throw new Error(mapFirebaseAuthError(error));
    }
  }, []);

  const resendVerificationEmail = useCallback(async () => {
    const auth = getFirebaseAuth();
    if (!auth.currentUser) throw new Error('You must be signed in to verify your email.');
    try {
      await sendEmailVerification(auth.currentUser);
    } catch (error) {
      throw new Error(mapFirebaseAuthError(error));
    }
  }, []);

  const refreshEmailVerification = useCallback(async () => {
    const auth = getFirebaseAuth();
    if (!auth.currentUser) return false;
    await reload(auth.currentUser);
    // Force a fresh ID token so email_verified claim is reflected in Firestore rules & Worker
    await auth.currentUser.getIdToken(true);
    setUser(auth.currentUser ? Object.assign(Object.create(Object.getPrototypeOf(auth.currentUser)), auth.currentUser) : null);
    return auth.currentUser.emailVerified;
  }, []);

  const getIdToken = useCallback(async (forceRefresh = false) => {
    const auth = getFirebaseAuth();
    if (!auth.currentUser) {
      throw new Error('Session expired. Please sign in again.');
    }
    return auth.currentUser.getIdToken(forceRefresh);
  }, []);

  const updateDisplayName = useCallback(async (displayName: string) => {
    const auth = getFirebaseAuth();
    if (!auth.currentUser) throw new Error('Not authenticated.');
    const trimmed = displayName.trim();
    if (!trimmed) throw new Error('Display name cannot be empty.');
    await firebaseUpdateProfile(auth.currentUser, { displayName: trimmed });
    await updateFirestoreUserProfile(auth.currentUser.uid, { displayName: trimmed });
  }, []);

  const updatePreferences = useCallback(async (preferences: Partial<UserPreferences>) => {
    const auth = getFirebaseAuth();
    if (!auth.currentUser) throw new Error('Not authenticated.');
    await updateFirestoreUserProfile(auth.currentUser.uid, { preferences });
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        profile,
        loading,
        configured,
        emailVerified: Boolean(user?.emailVerified),
        signUp,
        signIn,
        signInWithGoogle,
        logout,
        sendPasswordReset,
        resendVerificationEmail,
        refreshEmailVerification,
        getIdToken,
        updateDisplayName,
        updatePreferences,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside <AuthProvider>.');
  }
  return ctx;
}
