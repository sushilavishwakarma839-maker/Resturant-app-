import { ArrowLeft, Loader2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { apiFetch, setAuthToken } from '../lib/api';
import type { AuthSession } from '../types/saas';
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
  const [mode, setMode] = useState<'login' | 'register'>(initialMode);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
      setError('Enter your email or username and password.');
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
      onAuthenticated(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create account.');
    } finally {
      setLoading(false);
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
        <span className="text-sm font-display font-bold tracking-tight text-stone-900">TablePulse</span>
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

          {mode === 'login' && (
            <form onSubmit={handleLogin} className="space-y-4">
              <h1 className="text-xl font-display font-bold text-stone-900 leading-tight">Log in</h1>

              <div>
                <label htmlFor="login-identifier" className="block text-xs font-medium text-stone-700 mb-1.5">
                  Email or Staff Username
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
        </div>
      </main>
    </div>
  );
}
