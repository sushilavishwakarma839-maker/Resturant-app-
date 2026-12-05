import { useCallback, useEffect, useState } from 'react';
import { AuthPortal } from './components/AuthPortal';
import { CustomerMenuPage } from './components/CustomerMenuPage';
import { LandingPage } from './components/LandingPage';
import { OwnerStaffWorkspace } from './components/OwnerStaffWorkspace';
import { SuperAdminDashboard } from './components/SuperAdminDashboard';
import { setAuthToken } from './lib/api';
import type { AuthSession } from './types/saas';

function parseRoute(fullPath: string) {
  const [pathname, searchStr] = fullPath.split('?');
  const params = new URLSearchParams(searchStr || '');
  const nfcMatch = pathname.match(/^\/r\/([^/]+)\/t\/([^/]+)\/?$/i);
  if (nfcMatch) {
    return {
      view: 'nfc_menu' as const,
      slug: decodeURIComponent(nfcMatch[1]),
      tableNumber: decodeURIComponent(nfcMatch[2]),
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

  const handleAuthenticated = (nextSession: AuthSession) => {
    setSession(nextSession);
    if (nextSession.profile.globalRole === 'super_admin') {
      navigate('/admin');
    } else {
      navigate('/dashboard');
    }
  };

  const handleLogout = () => {
    setAuthToken(null);
    setSession(null);
    navigate('/');
  };

  const parsed = parseRoute(routeStr);

  if (parsed.view === 'nfc_menu') {
    return (
      <CustomerMenuPage
        slug={parsed.slug}
        tableNumber={parsed.tableNumber}
        onNavigate={navigate}
      />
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
