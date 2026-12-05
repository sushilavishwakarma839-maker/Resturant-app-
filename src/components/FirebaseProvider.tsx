import type { User } from 'firebase/auth';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import {
  FIREBASE_META,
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
  signInWithGoogle: () => Promise<User | null>;
  signOutFirebase: () => Promise<void>;
  recheckConnection: () => Promise<void>;
}

const FirebaseContext = createContext<FirebaseContextValue | null>(null);

export function FirebaseProvider({ children }: { children: ReactNode }) {
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [connectionState, setConnectionState] = useState<FirebaseConnectionState>('checking');
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const recheckConnection = useCallback(async () => {
    setConnectionState('checking');
    const result = await testConnection();
    setConnectionState(result);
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
      }
    });
    return unsub;
  }, []);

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
        signInWithGoogle,
        signOutFirebase,
        recheckConnection,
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
