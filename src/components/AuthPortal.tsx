import { ArrowLeft, Loader2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { apiFetch, setAuthToken } from '../lib/api';
import {
  getFirebaseIdToken,
  loadCloudRestaurantsForRestore,
  syncFullRestaurantToFirestore,
} from '../lib/firebase';
import type { AuthSession } from '../types/saas';
import { useFirebase } from './FirebaseProvider';
import { PasswordInput } from './ui/DialogShell';

interface AuthPortalProps {
  initialMode?: 'login' | 'register';
  initialPlanId?: string;
  onAuthenticated: (session: AuthSession) => void;
  onBack: () => void;
}

export function AuthPortal({
  initialMode = 'login',
  initialPlanId = '',
  onAuthenticated,
  onBack,
}: AuthPortalProps) {
  const { firebaseUser, signInWithGoogle, signingIn } = useFirebase();
  const [mode, setMode] = useState<'login' | 'register'>(initialMode);

  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoNotice, setInfoNotice] = useState<string | null>(null);

  // Log In fields
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [restaurantSlug, setRestaurantSlug] = useState('');

  // Sign Up (Register Restaurant) fields
  const [ownerName, setOwnerName] = useState('');
  const [restaurantName, setRestaurantName] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [mobile, setMobile] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [address, setAddress] = useState('');
  const [restaurantType, setRestaurantType] = useState('Fine Dining');
  const [currency, setCurrency] = useState('INR');
  const [seedStarterMenu, setSeedStarterMenu] = useState(true);

  useEffect(() => {
    setMode(initialMode);
  }, [initialMode]);

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    if (!identifier.trim() || !password) {
      setError('Enter your email, mobile, restaurant name, or code and password.');
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const { session } = await apiFetch<{ session: AuthSession }>('/api/auth/login', {
        method: 'POST',
        auth: false,
        body: {
          identifier: identifier.trim(),
          password,
          restaurantSlug: restaurantSlug.trim() || undefined,
        },
      });
      setAuthToken(session.token);
      onAuthenticated(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to log in.');
    } finally {
      setLoading(false);
    }
  };

  const handleRegister = async (e: FormEvent) => {
    e.preventDefault();
    if (regPassword.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const { session } = await apiFetch<{ session: AuthSession }>('/api/auth/register-owner', {
        method: 'POST',
        auth: false,
        body: {
          ownerName: ownerName.trim(),
          restaurantName: restaurantName.trim(),
          email: regEmail.trim(),
          mobile: mobile.trim(),
          password: regPassword,
          address: address.trim(),
          restaurantType,
          currency,
          planId: initialPlanId || undefined,
          seedStarterMenu,
        },
      });
      setAuthToken(session.token);
      if (session.restaurant && firebaseUser?.emailVerified) {
        const rest = session.restaurant;
        void syncFullRestaurantToFirestore({
          restaurantId: rest.id,
          slug: rest.slug,
          name: rest.name,
          restaurantType: rest.restaurantType,
          currency: rest.currency,
          accountStatus: rest.accountStatus,
          ownerName: session.profile.fullName,
          ownerEmail: session.profile.email,
          mobile: rest.mobile,
          address: rest.address,
          gstin: rest.gstin,
          openingHours: rest.openingHours,
          description: rest.description,
          tables: [1, 2, 3, 4].map((i) => ({
            tableId: `tbl-${rest.slug}-${String(i).padStart(2, '0')}`,
            tableNumber: String(i).padStart(2, '0'),
            label: `Table ${String(i).padStart(2, '0')}`,
            capacity: i % 2 === 0 ? 4 : 2,
            isActive: true,
          })),
          menuItems: [],
          lastSyncedBy: session.profile.fullName,
        }).catch(() => {
          // Non-blocking immediate cloud backup
        });
      }
      onAuthenticated(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create account.');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleContinue = async () => {
    setError(null);
    setInfoNotice(null);
    setGoogleLoading(true);
    try {
      const user = await signInWithGoogle();
      if (!user) {
        setGoogleLoading(false);
        return;
      }
      const idToken = await getFirebaseIdToken(true);
      if (!idToken) {
        setError('Please sign in with a verified Google account.');
        return;
      }
      const cloudRestaurants = await loadCloudRestaurantsForRestore().catch(() => []);
      const res = await apiFetch<{
        session?: AuthSession;
        needsOnboarding?: boolean;
        googleProfile?: { email: string; name: string };
      }>('/api/auth/google-session', {
        method: 'POST',
        auth: false,
        body: { idToken, cloudRestaurants },
      });

      if (res.session) {
        setAuthToken(res.session.token);
        onAuthenticated(res.session);
        return;
      }

      if (res.needsOnboarding && res.googleProfile) {
        setMode('register');
        if (!ownerName) setOwnerName(res.googleProfile.name || '');
        if (!regEmail) setRegEmail(res.googleProfile.email || '');
        setInfoNotice('Google connected. Complete your restaurant details below to save your account permanently to the cloud.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in with Google.');
    } finally {
      setGoogleLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F8F7F5] flex flex-col">
      <header className="bg-white border-b border-[#E5E2DC] px-4 sm:px-6 h-14 flex items-center justify-between">
        <button
          type="button"
          onClick={onBack}
          className="h-10 px-2 -ml-2 inline-flex items-center gap-1.5 text-xs font-medium text-stone-600 hover:text-stone-900 rounded-lg cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" strokeWidth={1.75} />
          Back
        </button>
        <span className="text-sm font-display font-bold tracking-tight text-stone-900">Resturant - Hub</span>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-6 sm:py-8">
        <div
          className={`w-full min-w-0 ${
            mode === 'login' ? 'max-w-sm' : 'max-w-lg'
          } bg-white border border-[#E5E2DC] rounded-xl p-5 sm:p-6`}
        >
          {/* 2-Option Switcher */}
          <div className="grid grid-cols-2 gap-1 p-1 bg-[#F2F0EC] rounded-lg mb-6" role="tablist" aria-label="Account access mode">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'login'}
              onClick={() => {
                setMode('login');
                setError(null);
              }}
              className={`h-9 px-3 text-xs font-semibold rounded-md whitespace-nowrap cursor-pointer ${
                mode === 'login'
                  ? 'bg-white text-stone-900 shadow-xs'
                  : 'text-stone-600 hover:text-stone-900'
              }`}
            >
              Log In
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'register'}
              onClick={() => {
                setMode('register');
                setError(null);
              }}
              className={`h-9 px-3 text-xs font-semibold rounded-md whitespace-nowrap cursor-pointer ${
                mode === 'register'
                  ? 'bg-white text-stone-900 shadow-xs'
                  : 'text-stone-600 hover:text-stone-900'
              }`}
            >
              Sign Up
            </button>
          </div>

          {error && (
            <div
              role="alert"
              className="mb-4 px-3.5 py-2.5 rounded-lg bg-red-50 border border-red-200 text-xs sm:text-[13px] font-medium text-red-800 leading-relaxed break-words"
            >
              {error}
            </div>
          )}

          {infoNotice && (
            <div className="mb-4 px-3.5 py-2.5 rounded-lg bg-[#F0FDF4] border border-[#BBF7D0] text-xs sm:text-[13px] font-medium text-[#166534] leading-relaxed break-words">
              {infoNotice}
            </div>
          )}

          {mode === 'login' && (
            <form onSubmit={handleLogin} className="space-y-4">
              <h1 className="text-xl font-display font-bold text-stone-900 leading-tight">Log in</h1>

              <div>
                <label htmlFor="login-identifier" className="block text-xs font-medium text-stone-700 mb-1.5">
                  Email, Mobile, Restaurant Name, or Code
                </label>
                <input
                  id="login-identifier"
                  type="text"
                  required
                  autoComplete="username"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  className="w-full h-10 px-3 text-sm text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
                />
              </div>

              <div>
                <label htmlFor="login-password" className="block text-xs font-medium text-stone-700 mb-1.5">
                  Password
                </label>
                <PasswordInput
                  id="login-password"
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>

              <div>
                <label htmlFor="login-code" className="block text-xs font-medium text-stone-700 mb-1.5">
                  Restaurant Code <span className="text-stone-400">(optional)</span>
                </label>
                <input
                  id="login-code"
                  type="text"
                  value={restaurantSlug}
                  onChange={(e) => setRestaurantSlug(e.target.value)}
                  className="w-full h-10 px-3 text-sm font-mono text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full h-11 px-4 text-sm font-semibold text-white bg-[#15803D] hover:bg-[#166534] disabled:opacity-50 rounded-lg inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                {loading && <Loader2 className="w-4 h-4 animate-spin" />}
                {loading ? 'Logging in...' : 'Log In'}
              </button>
            </form>
          )}

          {mode === 'register' && (
            <form onSubmit={handleRegister} className="space-y-4">
              <h1 className="text-xl font-display font-bold text-stone-900 leading-tight">
                Sign up your restaurant
              </h1>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="reg-owner" className="block text-xs font-medium text-stone-700 mb-1.5">
                    Owner Name
                  </label>
                  <input
                    id="reg-owner"
                    type="text"
                    required
                    autoComplete="name"
                    value={ownerName}
                    onChange={(e) => setOwnerName(e.target.value)}
                    className="w-full h-10 px-3 text-sm text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
                  />
                </div>
                <div>
                  <label htmlFor="reg-rest" className="block text-xs font-medium text-stone-700 mb-1.5">
                    Restaurant Name
                  </label>
                  <input
                    id="reg-rest"
                    type="text"
                    required
                    autoComplete="organization"
                    value={restaurantName}
                    onChange={(e) => setRestaurantName(e.target.value)}
                    className="w-full h-10 px-3 text-sm text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="reg-email" className="block text-xs font-medium text-stone-700 mb-1.5">
                    Owner Email
                  </label>
                  <input
                    id="reg-email"
                    type="email"
                    required
                    autoComplete="email"
                    value={regEmail}
                    onChange={(e) => setRegEmail(e.target.value)}
                    className="w-full h-10 px-3 text-sm text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
                  />
                </div>
                <div>
                  <label htmlFor="reg-mobile" className="block text-xs font-medium text-stone-700 mb-1.5">
                    Mobile Number
                  </label>
                  <input
                    id="reg-mobile"
                    type="tel"
                    required
                    autoComplete="tel"
                    value={mobile}
                    onChange={(e) => setMobile(e.target.value)}
                    className="w-full h-10 px-3 text-sm text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="reg-password" className="block text-xs font-medium text-stone-700 mb-1.5">
                    Password <span className="text-stone-400">(min 6)</span>
                  </label>
                  <PasswordInput
                    id="reg-password"
                    required
                    minLength={6}
                    autoComplete="new-password"
                    value={regPassword}
                    onChange={(e) => setRegPassword(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="reg-type" className="block text-xs font-medium text-stone-700 mb-1.5">
                    Restaurant Type
                  </label>
                  <select
                    id="reg-type"
                    value={restaurantType}
                    onChange={(e) => setRestaurantType(e.target.value)}
                    className="w-full h-10 px-3 text-sm text-stone-900 border border-stone-300 rounded-lg bg-white focus:border-[#15803D]"
                  >
                    <option>Fine Dining</option>
                    <option>Casual Bistro</option>
                    <option>Specialty Cafe</option>
                    <option>Quick Service (QSR)</option>
                    <option>Lounge &amp; Bar</option>
                    <option>Cloud Kitchen</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label htmlFor="reg-address" className="block text-xs font-medium text-stone-700 mb-1.5">
                    Address
                  </label>
                  <input
                    id="reg-address"
                    type="text"
                    required
                    autoComplete="street-address"
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    className="w-full h-10 px-3 text-sm text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
                  />
                </div>
                <div>
                  <label htmlFor="reg-currency" className="block text-xs font-medium text-stone-700 mb-1.5">
                    Currency
                  </label>
                  <select
                    id="reg-currency"
                    value={currency}
                    onChange={(e) => setCurrency(e.target.value)}
                    className="w-full h-10 px-2.5 text-sm text-stone-900 border border-stone-300 rounded-lg bg-white focus:border-[#15803D]"
                  >
                    <option value="INR">INR (₹)</option>
                    <option value="USD">USD ($)</option>
                    <option value="EUR">EUR (€)</option>
                    <option value="GBP">GBP (£)</option>
                    <option value="AED">AED</option>
                  </select>
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs text-stone-600 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={seedStarterMenu}
                  onChange={(e) => setSeedStarterMenu(e.target.checked)}
                  className="w-4 h-4 rounded border-stone-300 accent-[#15803D]"
                />
                <span>Start with a sample menu item</span>
              </label>

              <button
                type="submit"
                disabled={loading}
                className="w-full h-11 px-4 text-sm font-semibold text-white bg-[#15803D] hover:bg-[#166534] disabled:opacity-50 rounded-lg inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                {loading && <Loader2 className="w-4 h-4 animate-spin" />}
                {loading ? 'Creating account...' : 'Sign Up'}
              </button>
            </form>
          )}

          <div className="mt-5 pt-4 border-t border-[#ECE9E3]">
            <button
              type="button"
              onClick={handleGoogleContinue}
              disabled={googleLoading || signingIn || loading}
              className="w-full h-10 px-4 text-xs sm:text-sm font-semibold text-stone-800 bg-white hover:bg-stone-50 border border-stone-300 disabled:opacity-50 rounded-lg inline-flex items-center justify-center gap-2 cursor-pointer"
            >
              {googleLoading || signingIn ? (
                <Loader2 className="w-4 h-4 animate-spin text-[#15803D]" />
              ) : (
                <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="#4285F4"
                    d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.45a5.52 5.52 0 0 1-2.39 3.62v3h3.87c2.26-2.08 3.56-5.15 3.56-8.65z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 24c3.24 0 5.95-1.07 7.93-2.9l-3.87-3a7.17 7.17 0 0 1-10.68-3.77H1.38v3.1A12 12 0 0 0 12 24z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.38 14.33a7.2 7.2 0 0 1 0-4.66V6.57H1.38a12 12 0 0 0 0 10.86l4-3.1z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 4.75c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.38 6.57l4 3.1A7.16 7.16 0 0 1 12 4.75z"
                  />
                </svg>
              )}
              <span>{googleLoading || signingIn ? 'Connecting Google...' : 'Continue with Google (Cloud Backup)'}</span>
            </button>
          </div>
        </div>
      </main>
    </div>
  );
}
