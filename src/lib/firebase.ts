import { initializeApp } from 'firebase/app';
import { getAnalytics, isSupported as isAnalyticsSupported, type Analytics } from 'firebase/analytics';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  getFirestore,
  initializeFirestore,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Firestore,
  type Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

// Initialize Firebase using the provisioned project config
export const firebaseApp = initializeApp(firebaseConfig);

function initFirestore(): Firestore {
  try {
    return initializeFirestore(
      firebaseApp,
      {
        experimentalAutoDetectLongPolling: true,
        ignoreUndefinedProperties: true,
      },
      firebaseConfig.firestoreDatabaseId,
    );
  } catch {
    return getFirestore(firebaseApp, firebaseConfig.firestoreDatabaseId);
  }
}

export const firestoreDb = initFirestore();
export const firebaseAuth = getAuth(firebaseApp);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export let firebaseAnalytics: Analytics | null = null;
if (typeof window !== 'undefined' && firebaseConfig.measurementId) {
  void isAnalyticsSupported()
    .then((supported) => {
      if (supported) {
        firebaseAnalytics = getAnalytics(firebaseApp);
      }
    })
    .catch(() => {
      // Analytics is optional in restricted/iframe environments
    });
}

export const FIREBASE_META = {
  projectId: firebaseConfig.projectId,
  firestoreDatabaseId: firebaseConfig.firestoreDatabaseId,
  databaseURL: firebaseConfig.databaseURL,
  authDomain: firebaseConfig.authDomain,
  storageBucket: firebaseConfig.storageBucket,
  measurementId: firebaseConfig.measurementId,
};

// Structured Firestore Error Handling (Mandatory)
export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: firebaseAuth.currentUser?.uid ?? null,
      email: firebaseAuth.currentUser?.email ?? null,
      emailVerified: firebaseAuth.currentUser?.emailVerified ?? null,
      isAnonymous: firebaseAuth.currentUser?.isAnonymous ?? null,
      tenantId: firebaseAuth.currentUser?.tenantId ?? null,
      providerInfo:
        firebaseAuth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// Blueprint-synchronized sanitization helpers (matching firebase-blueprint.json & firestore.rules)
const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]+$/;
const SAFE_SLUG_REGEX = /^[a-z0-9-]+$/;

function sanitizeId(raw: string, fallback = 'doc'): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
  return SAFE_ID_REGEX.test(cleaned) && cleaned.length > 0 ? cleaned : fallback;
}

function sanitizeSlug(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);
  return SAFE_SLUG_REGEX.test(cleaned) && cleaned.length >= 2 ? cleaned : 'restaurant-hq';
}

function clampString(raw: string | null | undefined, max: number, fallback = ''): string {
  const val = (raw ?? '').trim();
  if (!val) return fallback;
  return val.slice(0, max);
}

// Startup Firestore connection verification
export type FirebaseConnectionState = 'checking' | 'connected' | 'offline';

export async function testConnection(): Promise<FirebaseConnectionState> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6000);
  try {
    const endpoint = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      firebaseConfig.projectId,
    )}/databases/${encodeURIComponent(
      firebaseConfig.firestoreDatabaseId,
    )}/documents/test/connection?key=${encodeURIComponent(firebaseConfig.apiKey)}`;
    const response = await fetch(endpoint, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    // 200 (doc exists), 404 (not found), or 403 (rules evaluated) all confirm live Firestore reachability
    if (response.status === 200 || response.status === 404 || response.status === 403) {
      return 'connected';
    }
    return 'offline';
  } catch {
    return 'offline';
  } finally {
    clearTimeout(timeout);
  }
}

export async function signInWithGooglePopup(): Promise<User> {
  const cred = await signInWithPopup(firebaseAuth, googleProvider);
  await syncUserProfileToFirestore(cred.user);
  return cred.user;
}

export async function signOutFirebaseUser(): Promise<void> {
  await signOut(firebaseAuth);
}

export function subscribeToFirebaseAuth(callback: (user: User | null) => void): Unsubscribe {
  return onAuthStateChanged(firebaseAuth, callback);
}

/**
 * Syncs verified Firebase user's public profile (/users/{uid})
 * and strictly isolated private PII (/users/{uid}/private/info).
 */
export async function syncUserProfileToFirestore(
  user: User,
  activeRestaurantId?: string,
): Promise<void> {
  if (!user.uid || !user.emailVerified) return;

  const uid = sanitizeId(user.uid);
  const publicPath = `users/${uid}`;
  const publicRef = doc(firestoreDb, 'users', uid);
  const displayName = clampString(user.displayName || user.email?.split('@')[0], 100, 'Resturant - Hub User');
  const photoURL = clampString(user.photoURL, 500, '');
  const safeRestId = activeRestaurantId ? sanitizeId(activeRestaurantId, '') : '';

  try {
    const existingSnap = await getDoc(publicRef);
    if (existingSnap.exists()) {
      await updateDoc(publicRef, {
        displayName,
        photoURL,
        activeRestaurantId: safeRestId,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(publicRef, {
        uid,
        displayName,
        photoURL,
        activeRestaurantId: safeRestId,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, publicPath);
  }

  const email = clampString(user.email, 200, '');
  if (email.length >= 3) {
    const privatePath = `users/${uid}/private/info`;
    const privateRef = doc(firestoreDb, 'users', uid, 'private', 'info');
    try {
      const privSnap = await getDoc(privateRef);
      if (privSnap.exists()) {
        await updateDoc(privateRef, {
          email,
          mobile: clampString(user.phoneNumber, 30, ''),
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(privateRef, {
          uid,
          email,
          mobile: clampString(user.phoneNumber, 30, ''),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, privatePath);
    }
  }
}

export interface RestaurantCloudSnapshot {
  restaurantId: string;
  slug: string;
  name: string;
  restaurantType: string;
  currency: string;
  accountStatus: 'active' | 'suspended' | 'deactivated';
  tableCount: number;
  menuItemCount: number;
  todaySales: number;
  lastSyncedBy: string;
}

/**
 * Syncs a restaurant workspace summary document to Firestore (/restaurants/{restaurantId}).
 */
export async function syncRestaurantWorkspaceToFirestore(
  snapshot: RestaurantCloudSnapshot,
): Promise<void> {
  const user = firebaseAuth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error('Sign in with Google first to sync this workspace to Firebase Firestore.');
  }

  const restaurantId = sanitizeId(snapshot.restaurantId, 'rest-default');
  const ownerUid = sanitizeId(user.uid);
  const docPath = `restaurants/${restaurantId}`;
  const docRef = doc(firestoreDb, 'restaurants', restaurantId);

  const safeName = clampString(snapshot.name, 120, 'Restaurant');
  const safeType = clampString(snapshot.restaurantType, 80, 'Dining');
  const safeCurrency = clampString(snapshot.currency, 5, 'INR');
  const safeSyncedBy = clampString(snapshot.lastSyncedBy || user.displayName || user.email, 100, 'Owner');
  const safeTableCount = Math.max(0, Math.min(5000, Math.round(snapshot.tableCount || 0)));
  const safeMenuCount = Math.max(0, Math.min(10000, Math.round(snapshot.menuItemCount || 0)));
  const safeSales = Math.max(0, Math.round((snapshot.todaySales || 0) * 100) / 100);

  try {
    const existingSnap = await getDoc(docRef);
    if (existingSnap.exists()) {
      await updateDoc(docRef, {
        name: safeName,
        restaurantType: safeType,
        currency: safeCurrency,
        tableCount: safeTableCount,
        menuItemCount: safeMenuCount,
        todaySales: safeSales,
        lastSyncedBy: safeSyncedBy,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(docRef, {
        restaurantId,
        ownerUid,
        slug: sanitizeSlug(snapshot.slug),
        name: safeName,
        restaurantType: safeType,
        currency: safeCurrency,
        accountStatus: 'active',
        tableCount: safeTableCount,
        menuItemCount: safeMenuCount,
        todaySales: safeSales,
        lastSyncedBy: safeSyncedBy,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, docPath);
  }
}

export interface CloudRestaurantRecord {
  restaurantId: string;
  ownerUid: string;
  slug: string;
  name: string;
  restaurantType: string;
  currency: string;
  accountStatus: string;
  tableCount: number;
  menuItemCount: number;
  todaySales: number;
  lastSyncedBy: string;
}

/**
 * Loads cloud-synced restaurants belonging to the authenticated Firebase user (bounded with limit).
 */
export async function loadMyCloudRestaurants(): Promise<CloudRestaurantRecord[]> {
  const uid = firebaseAuth.currentUser?.uid;
  if (!uid) return [];
  const path = 'restaurants';
  try {
    const q = query(
      collection(firestoreDb, path),
      where('ownerUid', '==', uid),
      limit(25),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as CloudRestaurantRecord);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export interface CloudTableInput {
  tableId: string;
  tableNumber: string;
  label: string;
  capacity: number;
  isActive: boolean;
}

export interface CloudMenuItemInput {
  itemId: string;
  categoryName: string;
  name: string;
  description?: string;
  price: number;
  halfPrice?: number;
  dietaryType: 'veg' | 'non_veg' | 'vegan' | 'egg';
  isAvailable: boolean;
  prepTimeMins: number;
  imageUrl?: string;
}

export interface CloudRestaurantFullBundle {
  restaurantId: string;
  ownerUid: string;
  slug: string;
  name: string;
  restaurantType: string;
  currency: string;
  accountStatus: 'active' | 'suspended' | 'deactivated';
  ownerName: string;
  ownerEmail: string;
  mobile: string;
  address: string;
  gstin: string;
  openingHours: string;
  description: string;
  tables: CloudTableInput[];
  menuItems: CloudMenuItemInput[];
}

const syncedFingerprints = new Map<string, string>();

export async function getFirebaseIdToken(forceRefresh = false): Promise<string | null> {
  const user = firebaseAuth.currentUser;
  if (!user || !user.emailVerified) return null;
  try {
    return await user.getIdToken(forceRefresh);
  } catch {
    return null;
  }
}

/**
 * Persists a restaurant account, its owner/contact details, tables, and menu items
 * to Firestore so it survives server container restarts permanently.
 */
export async function syncFullRestaurantToFirestore(
  input: Omit<CloudRestaurantFullBundle, 'ownerUid'> & {
    todaySales?: number;
    lastSyncedBy?: string;
  },
): Promise<boolean> {
  const user = firebaseAuth.currentUser;
  if (!user || !user.emailVerified) return false;

  const restaurantId = sanitizeId(input.restaurantId, 'rest-default');
  const fingerprint = JSON.stringify({
    name: input.name,
    slug: input.slug,
    ownerEmail: input.ownerEmail,
    address: input.address,
    mobile: input.mobile,
    tables: input.tables.map((t) => `${t.tableId}:${t.tableNumber}:${t.label}:${t.capacity}:${t.isActive}`),
    menu: input.menuItems.map((m) => `${m.itemId}:${m.name}:${m.price}:${m.halfPrice ?? ''}:${m.isAvailable}`),
  });
  if (syncedFingerprints.get(restaurantId) === fingerprint) {
    return false;
  }

  const ownerUid = sanitizeId(user.uid);
  const safeSlug = sanitizeSlug(input.slug || input.name);
  const safeName = clampString(input.name, 120, 'Restaurant');
  const safeType = clampString(input.restaurantType, 80, 'Casual Dining');
  const safeCurrency = clampString(input.currency, 5, 'INR');
  const safeSyncedBy = clampString(input.lastSyncedBy || user.displayName || user.email, 100, 'Owner');
  const safeTables = input.tables.slice(0, 100);
  const safeItems = input.menuItems.slice(0, 150);

  // 1. Upsert parent /restaurants/{restaurantId}
  const restPath = `restaurants/${restaurantId}`;
  const restRef = doc(firestoreDb, 'restaurants', restaurantId);
  let effectiveOwnerUid = ownerUid;
  try {
    const existingSnap = await getDoc(restRef);
    if (existingSnap.exists()) {
      const existingData = existingSnap.data() as { ownerUid?: string };
      if (existingData.ownerUid) {
        effectiveOwnerUid = sanitizeId(existingData.ownerUid, ownerUid);
      }
      await updateDoc(restRef, {
        name: safeName,
        restaurantType: safeType,
        currency: safeCurrency,
        tableCount: Math.max(0, Math.min(5000, safeTables.length)),
        menuItemCount: Math.max(0, Math.min(10000, safeItems.length)),
        todaySales: Math.max(0, Math.round((input.todaySales || 0) * 100) / 100),
        lastSyncedBy: safeSyncedBy,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(restRef, {
        restaurantId,
        ownerUid,
        slug: safeSlug,
        name: safeName,
        restaurantType: safeType,
        currency: safeCurrency,
        accountStatus: 'active',
        tableCount: Math.max(0, Math.min(5000, safeTables.length)),
        menuItemCount: Math.max(0, Math.min(10000, safeItems.length)),
        todaySales: Math.max(0, Math.round((input.todaySales || 0) * 100) / 100),
        lastSyncedBy: safeSyncedBy,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, restPath);
  }

  // 2. Upsert owner/admin-only private details (/restaurants/{restaurantId}/private/details)
  const detailsPath = `restaurants/${restaurantId}/private/details`;
  const detailsRef = doc(firestoreDb, 'restaurants', restaurantId, 'private', 'details');
  const safeOwnerEmail = clampString(input.ownerEmail || user.email, 200, 'owner@restaurant.local');
  const safeOwnerName = clampString(input.ownerName || user.displayName, 100, 'Owner');
  try {
    const detailsSnap = await getDoc(detailsRef);
    if (detailsSnap.exists()) {
      await updateDoc(detailsRef, {
        ownerName: safeOwnerName,
        ownerEmail: safeOwnerEmail,
        mobile: clampString(input.mobile, 30, ''),
        address: clampString(input.address, 240, ''),
        gstin: clampString(input.gstin, 30, ''),
        openingHours: clampString(input.openingHours, 80, ''),
        description: clampString(input.description, 500, ''),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(detailsRef, {
        restaurantId,
        ownerUid: effectiveOwnerUid,
        ownerName: safeOwnerName,
        ownerEmail: safeOwnerEmail,
        mobile: clampString(input.mobile, 30, ''),
        address: clampString(input.address, 240, ''),
        gstin: clampString(input.gstin, 30, ''),
        openingHours: clampString(input.openingHours, 80, ''),
        description: clampString(input.description, 500, ''),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, detailsPath);
  }

  // 3. Upsert tables subcollection
  for (const tbl of safeTables) {
    const tableId = sanitizeId(tbl.tableId, `tbl-${tbl.tableNumber}`);
    const tablePath = `restaurants/${restaurantId}/tables/${tableId}`;
    const tableRef = doc(firestoreDb, 'restaurants', restaurantId, 'tables', tableId);
    const safeCapacity = Math.max(1, Math.min(100, Math.round(tbl.capacity || 4)));
    try {
      const snap = await getDoc(tableRef);
      if (snap.exists()) {
        await updateDoc(tableRef, {
          tableNumber: clampString(tbl.tableNumber, 20, '01'),
          label: clampString(tbl.label, 80, `Table ${tbl.tableNumber}`),
          capacity: safeCapacity,
          isActive: Boolean(tbl.isActive),
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(tableRef, {
          tableId,
          restaurantId,
          ownerUid: effectiveOwnerUid,
          tableNumber: clampString(tbl.tableNumber, 20, '01'),
          label: clampString(tbl.label, 80, `Table ${tbl.tableNumber}`),
          capacity: safeCapacity,
          isActive: Boolean(tbl.isActive),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, tablePath);
    }
  }

  // 4. Upsert menuItems subcollection
  for (const item of safeItems) {
    const itemId = sanitizeId(item.itemId, 'item');
    const itemPath = `restaurants/${restaurantId}/menuItems/${itemId}`;
    const itemRef = doc(firestoreDb, 'restaurants', restaurantId, 'menuItems', itemId);
    const safePrice = Math.max(0, Math.min(1000000, Math.round((item.price || 0) * 100) / 100));
    const safePrep = Math.max(0, Math.min(240, Math.round(item.prepTimeMins || 15)));
    const safeDietary =
      item.dietaryType === 'non_veg' || item.dietaryType === 'vegan' || item.dietaryType === 'egg'
        ? item.dietaryType
        : 'veg';
    const basePayload: Record<string, unknown> = {
      categoryName: clampString(item.categoryName, 80, 'Menu'),
      name: clampString(item.name, 120, 'Dish'),
      description: clampString(item.description, 500, ''),
      price: safePrice,
      dietaryType: safeDietary,
      isAvailable: Boolean(item.isAvailable),
      prepTimeMins: safePrep,
      imageUrl: clampString(item.imageUrl, 500, ''),
      updatedAt: serverTimestamp(),
    };
    if (typeof item.halfPrice === 'number' && item.halfPrice > 0 && item.halfPrice <= 1000000) {
      basePayload.halfPrice = Math.round(item.halfPrice * 100) / 100;
    }

    try {
      const snap = await getDoc(itemRef);
      if (snap.exists()) {
        await updateDoc(itemRef, basePayload);
      } else {
        await setDoc(itemRef, {
          itemId,
          restaurantId,
          ownerUid: effectiveOwnerUid,
          ...basePayload,
          createdAt: serverTimestamp(),
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, itemPath);
    }
  }

  syncedFingerprints.set(restaurantId, fingerprint);
  return true;
}

/**
 * Loads all cloud-backed restaurants (plus private details, tables, and menu items)
 * that belong to the signed-in Google user (or all platform restaurants for Super Admin).
 */
export async function loadCloudRestaurantsForRestore(): Promise<CloudRestaurantFullBundle[]> {
  const user = firebaseAuth.currentUser;
  if (!user || !user.emailVerified) return [];

  const isSuperAdmin = user.email?.trim().toLowerCase() === 'rkg606008@gmail.com';
  const restPath = 'restaurants';
  let restDocs: CloudRestaurantRecord[] = [];
  try {
    const q = isSuperAdmin
      ? query(collection(firestoreDb, restPath), limit(50))
      : query(collection(firestoreDb, restPath), where('ownerUid', '==', user.uid), limit(25));
    const snap = await getDocs(q);
    restDocs = snap.docs.map((d) => d.data() as CloudRestaurantRecord);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, restPath);
  }

  const bundles: CloudRestaurantFullBundle[] = [];
  for (const rest of restDocs) {
    const rid = sanitizeId(rest.restaurantId, '');
    if (!rid) continue;

    let details: Partial<CloudRestaurantFullBundle> = {};
    try {
      const detailsSnap = await getDoc(doc(firestoreDb, 'restaurants', rid, 'private', 'details'));
      if (detailsSnap.exists()) {
        details = detailsSnap.data() as Partial<CloudRestaurantFullBundle>;
      }
    } catch {
      // Optional details doc for legacy records
    }

    let tables: CloudTableInput[] = [];
    try {
      const tq = isSuperAdmin
        ? query(collection(firestoreDb, 'restaurants', rid, 'tables'), limit(100))
        : query(
            collection(firestoreDb, 'restaurants', rid, 'tables'),
            where('ownerUid', '==', user.uid),
            limit(100),
          );
      const tSnap = await getDocs(tq);
      tables = tSnap.docs.map((d) => d.data() as CloudTableInput);
    } catch {
      // Optional tables subcollection
    }

    let menuItems: CloudMenuItemInput[] = [];
    try {
      const mq = isSuperAdmin
        ? query(collection(firestoreDb, 'restaurants', rid, 'menuItems'), limit(150))
        : query(
            collection(firestoreDb, 'restaurants', rid, 'menuItems'),
            where('ownerUid', '==', user.uid),
            limit(150),
          );
      const mSnap = await getDocs(mq);
      menuItems = mSnap.docs.map((d) => d.data() as CloudMenuItemInput);
    } catch {
      // Optional menu items subcollection
    }

    const status =
      rest.accountStatus === 'suspended' || rest.accountStatus === 'deactivated'
        ? rest.accountStatus
        : 'active';

    bundles.push({
      restaurantId: rid,
      ownerUid: rest.ownerUid,
      slug: rest.slug,
      name: rest.name,
      restaurantType: rest.restaurantType || 'Casual Dining',
      currency: rest.currency || 'INR',
      accountStatus: status,
      ownerName: details.ownerName || user.displayName || 'Owner',
      ownerEmail: details.ownerEmail || user.email || '',
      mobile: details.mobile || '',
      address: details.address || '',
      gstin: details.gstin || '',
      openingHours: details.openingHours || '10:00 AM – 11:00 PM',
      description: details.description || '',
      tables,
      menuItems,
    });
  }

  return bundles;
}

/**
 * Subscribes to live Firestore order pulses for a restaurant workspace.
 * Strictly gated on an authenticated Firebase user and bounded with limit(50).
 */
export function subscribeToFirestoreLiveOrders(
  restaurantId: string,
  authReady: boolean,
  uid: string | null | undefined,
  onChange: (count: number) => void,
): Unsubscribe {
  if (!authReady || !uid || !restaurantId) {
    return () => {};
  }

  const safeRestaurantId = sanitizeId(restaurantId);
  const path = `restaurants/${safeRestaurantId}/liveOrders`;
  const liveQuery = query(
    collection(firestoreDb, 'restaurants', safeRestaurantId, 'liveOrders'),
    where('ownerUid', '==', uid),
    limit(50),
  );

  return onSnapshot(
    liveQuery,
    (snapshot) => {
      onChange(snapshot.size);
    },
    (error) => {
      if (error.code !== 'permission-denied') {
        console.warn(`Firestore liveOrders listener warning (${path}):`, error.code || error.message);
      }
    },
  );
}
