import type { User } from 'firebase/auth';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { apiFetch } from '../lib/api';
import {
  FIREBASE_META,
  getFirebaseIdToken,
  loadCloudRestaurantsForRestore,
  signInWithGooglePopup,
  signOutFirebaseUser,
  subscribeToFirebaseAuth,
  syncUserProfileToFirestore,
  testConnection,
  type FirebaseConnectionState,
} from '../lib/firebase';

interface FirebaseContextValue {
  authReady: boolean;
  firebaseUser: User | null;
  connectionState: FirebaseConnectionState;
  projectId: string;
  firestoreDatabaseId: string;
  signingIn: boolean;
  authError: string | null;
  cloudRestoredCount: number;
  signInWithGoogle: () => Promise<User | null>;
  signOutFirebase: () => Promise<void>;
  recheckConnection: () => Promise<void>;
  restoreCloudAccountsNow: () => Promise<number>;
}

const FirebaseContext = createContext<FirebaseContextValue | null>(null);

export function FirebaseProvider({ children }: { children: ReactNode }) {
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [connectionState, setConnectionState] = useState<FirebaseConnectionState>('checking');
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [cloudRestoredCount, setCloudRestoredCount] = useState(0);
  const restoredUidsRef = useRef<Set<string>>(new Set());

  const recheckConnection = useCallback(async () => {
    setConnectionState('checking');
    const result = await testConnection();
    setConnectionState(result);
  }, []);

  const restoreCloudAccountsNow = useCallback(async (): Promise<number> => {
    try {
      const idToken = await getFirebaseIdToken();
      if (!idToken) return 0;
      const cloudRestaurants = await loadCloudRestaurantsForRestore();
      if (cloudRestaurants.length === 0) return 0;
      const res = await apiFetch<{ restoredCount: number }>('/api/sync/restore-from-cloud', {
        method: 'POST',
        auth: false,
        body: { idToken, cloudRestaurants },
      });
      if (res.restoredCount > 0) {
        setCloudRestoredCount((prev) => prev + res.restoredCount);
      }
      return res.restoredCount;
    } catch {
      return 0;
    }
  }, []);

  useEffect(() => {
    void recheckConnection();
  }, [recheckConnection]);

  useEffect(() => {
    const unsub = subscribeToFirebaseAuth((user) => {
      setFirebaseUser(user);
      setAuthReady(true);
      if (user?.emailVerified) {
        void syncUserProfileToFirestore(user).catch(() => {
          // Non-blocking profile sync on session restore
        });
        if (!restoredUidsRef.current.has(user.uid)) {
          restoredUidsRef.current.add(user.uid);
          void restoreCloudAccountsNow();
        }
      }
    });
    return unsub;
  }, [restoreCloudAccountsNow]);

  const signInWithGoogle = useCallback(async (): Promise<User | null> => {
    setSigningIn(true);
    setAuthError(null);
    try {
      const user = await signInWithGooglePopup();
      return user;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Google sign-in was cancelled or failed.';
      setAuthError(message);
      return null;
    } finally {
      setSigningIn(false);
    }
  }, []);

  const signOutFirebase = useCallback(async () => {
    await signOutFirebaseUser();
  }, []);

  return (
    <FirebaseContext.Provider
      value={{
        authReady,
        firebaseUser,
        connectionState,
        projectId: FIREBASE_META.projectId,
        firestoreDatabaseId: FIREBASE_META.firestoreDatabaseId,
        signingIn,
        authError,
        cloudRestoredCount,
        signInWithGoogle,
        signOutFirebase,
        recheckConnection,
        restoreCloudAccountsNow,
      }}
    >
      {children}
    </FirebaseContext.Provider>
  );
}

export function useFirebase(): FirebaseContextValue {
  const ctx = useContext(FirebaseContext);
  if (!ctx) {
    throw new Error('useFirebase must be used inside FirebaseProvider.');
  }
  return ctx;
}
