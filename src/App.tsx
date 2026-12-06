import { Loader2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { AuthPortal } from './components/AuthPortal';
import { CustomerMenuPage } from './components/CustomerMenuPage';
import { LandingPage } from './components/LandingPage';
import { OwnerStaffWorkspace } from './components/OwnerStaffWorkspace';
import { SuperAdminDashboard } from './components/SuperAdminDashboard';
import { apiFetch, setAuthToken } from './lib/api';
import type { AuthSession } from './types/saas';

function parseRoute(fullPath: string) {
  const [pathname, searchStr] = fullPath.split('?');
  const params = new URLSearchParams(searchStr || '');
  if (pathname === '/r' || pathname.startsWith('/r/')) {
    const strictMatch = pathname.match(/^\/r\/([^/]+)\/t\/([^/]+)$/);
    const paramKeys = Array.from(params.keys());
    const hasOnlyValidKeyParam =
      paramKeys.length === 1 && paramKeys[0] === 'k' && /^[a-f0-9]{16}$/i.test(params.get('k') || '');

    if (!strictMatch) {
      return {
        view: 'nfc_menu' as const,
        slug: '',
        tableNumber: '',
        tableKey: '',
        invalidUrlReason:
          'Invalid or modified table URL. Manual edits to table links are blocked—please scan the official QR code or tap the NFC tag on your table.',
        params,
      };
    }

    let decodedSlug = strictMatch[1];
    let decodedTable = strictMatch[2];
    try {
      decodedSlug = decodeURIComponent(strictMatch[1]);
      decodedTable = decodeURIComponent(strictMatch[2]);
    } catch {
      return {
        view: 'nfc_menu' as const,
        slug: '',
        tableNumber: '',
        tableKey: '',
        invalidUrlReason:
          'Invalid or modified table URL. Please scan the official QR code or tap the NFC tag on your table.',
        params,
      };
    }

    return {
      view: 'nfc_menu' as const,
      slug: decodedSlug,
      tableNumber: decodedTable,
      tableKey: hasOnlyValidKeyParam ? (params.get('k') || '').trim().toLowerCase() : '',
      invalidUrlReason: hasOnlyValidKeyParam
        ? null
        : 'Invalid or modified table URL. Security token is missing or altered—please scan the official QR code or tap the NFC tag on your table.',
      params,
    };
  }
  if (pathname.startsWith('/auth')) {
    const m = params.get('mode');
    return {
      view: 'auth' as const,
      mode: (m === 'register' ? 'register' : 'login') as 'login' | 'register',
      params,
    };
  }
  if (pathname.startsWith('/admin')) {
    return { view: 'admin' as const, params };
  }
  if (pathname.startsWith('/dashboard')) {
    return { view: 'dashboard' as const, params };
  }
  return { view: 'landing' as const, params };
}

export default function App() {
  const [routeStr, setRouteStr] = useState<string>(
    () => `${window.location.pathname}${window.location.search}`,
  );
  const [session, setSession] = useState<AuthSession | null>(null);
  const [restoringSession, setRestoringSession] = useState<boolean>(() => {
    const initial = parseRoute(`${window.location.pathname}${window.location.search}`);
    return initial.view === 'dashboard' || initial.view === 'admin' || initial.view === 'auth';
  });
  const [selectedPlanId, setSelectedPlanId] = useState<string>('');

  const navigate = useCallback((nextPath: string) => {
    window.history.pushState({}, '', nextPath);
    setRouteStr(nextPath);
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setRouteStr(`${window.location.pathname}${window.location.search}`);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Restore session from HttpOnly cookie on page reload so users stay logged in
  useEffect(() => {
    let active = true;
    const restore = async () => {
      try {
        const res = await apiFetch<{ session: AuthSession }>('/api/auth/me');
        if (!active) return;
        setAuthToken(res.session.token);
        setSession(res.session);
      } catch {
        if (!active) return;
        setAuthToken(null);
      } finally {
        if (active) setRestoringSession(false);
      }
    };
    void restore();
    return () => {
      active = false;
    };
  }, []);

  const handleAuthenticated = useCallback(
    (nextSession: AuthSession) => {
      setAuthToken(nextSession.token);
      setSession(nextSession);
      if (nextSession.profile.globalRole === 'super_admin') {
        navigate('/admin');
      } else {
        navigate('/dashboard');
      }
    },
    [navigate],
  );

  const handleLogout = useCallback(() => {
    void apiFetch('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    setAuthToken(null);
    setSession(null);
    navigate('/');
  }, [navigate]);

  const parsed = parseRoute(routeStr);

  if (parsed.view === 'nfc_menu') {
    const backTarget =
      session?.profile.globalRole === 'super_admin'
        ? '/admin'
        : session?.restaurant
          ? '/dashboard'
          : '/';
    return (
      <CustomerMenuPage
        key={`${parsed.slug}:${parsed.tableNumber}:${parsed.tableKey}:${parsed.invalidUrlReason || ''}`}
        slug={parsed.slug}
        tableNumber={parsed.tableNumber}
        tableKey={parsed.tableKey}
        invalidUrlReason={parsed.invalidUrlReason}
        onNavigate={navigate}
        onBack={() => navigate(backTarget)}
      />
    );
  }

  if (
    restoringSession &&
    (parsed.view === 'dashboard' || parsed.view === 'admin' || parsed.view === 'auth')
  ) {
    return (
      <div className="min-h-screen bg-[#F8F7F5] flex items-center justify-center px-4">
        <div className="inline-flex items-center gap-2.5 text-sm font-medium text-stone-600">
          <Loader2 className="w-4 h-4 animate-spin text-[#15803D]" />
          Restoring session...
        </div>
      </div>
    );
  }

  if (parsed.view === 'admin') {
    if (!session || session.profile.globalRole !== 'super_admin') {
      return (
        <AuthPortal
          initialMode="login"
          onAuthenticated={handleAuthenticated}
          onBack={() => navigate('/')}
        />
      );
    }
    return (
      <SuperAdminDashboard
        session={session}
        onLogout={handleLogout}
        onNavigate={navigate}
      />
    );
  }

  if (parsed.view === 'dashboard') {
    if (!session || !session.restaurant) {
      return (
        <AuthPortal
          initialMode="login"
          onAuthenticated={handleAuthenticated}
          onBack={() => navigate('/')}
        />
      );
    }
    return (
      <OwnerStaffWorkspace
        session={session}
        onSessionUpdate={setSession}
        onLogout={handleLogout}
        onNavigate={navigate}
      />
    );
  }

  if (parsed.view === 'auth') {
    if (session && parsed.mode === 'login') {
      if (session.profile.globalRole === 'super_admin') {
        return (
          <SuperAdminDashboard
            session={session}
            onLogout={handleLogout}
            onNavigate={navigate}
          />
        );
      }
      if (session.restaurant) {
        return (
          <OwnerStaffWorkspace
            session={session}
            onSessionUpdate={setSession}
            onLogout={handleLogout}
            onNavigate={navigate}
          />
        );
      }
    }
    return (
      <AuthPortal
        initialMode={parsed.mode}
        initialPlanId={selectedPlanId}
        onAuthenticated={handleAuthenticated}
        onBack={() => navigate('/')}
      />
    );
  }

  return (
    <LandingPage
      onNavigate={navigate}
      onSelectPlanForRegister={(planId) => {
        setSelectedPlanId(planId);
        navigate('/auth?mode=register');
      }}
    />
  );
}
