import {
  AlertTriangle,
  BarChart3,
  Bell,
  ChefHat,
  Grid2x2,
  LayoutDashboard,
  Loader2,
  LogOut,
  Menu,
  Receipt,
  Settings,
  Users,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { apiFetch, getAuthToken, setAuthToken } from '../lib/api';
import { formatDateTime, formatMoney } from '../lib/exporters';
import { subscribeToFirestoreLiveOrders, syncFullRestaurantToFirestore } from '../lib/firebase';
import { announceKitchenOrderVoice, unlockKitchenAudio } from '../lib/pwa';
import type {
  AuthSession,
  MenuCategory,
  MenuItem,
  NotificationItem,
  RestaurantTable,
  StationLinks,
  TaxSettings,
} from '../types/saas';
import { useFirebase } from './FirebaseProvider';
import { KitchenDisplayBoard } from './tenant/KitchenDisplayBoard';
import { LiveTableStatusGrid } from './tenant/LiveTableStatusGrid';
import { MenuManager } from './tenant/MenuManager';
import { PosBillingManager } from './tenant/PosBillingManager';
import { ReportsAnalyticsManager } from './tenant/ReportsAnalyticsManager';
import { TableNfcManager } from './tenant/TableNfcManager';
import { TenantSettingsSubscription } from './tenant/TenantSettingsSubscription';

type TenantTab = 'overview' | 'tables' | 'menu' | 'kds' | 'pos' | 'staff' | 'reports' | 'settings';

interface DashboardOverview {
  kpis: {
    todaySales: number;
    totalVerifiedSales: number;
    totalOrders: number;
    activeTables: number;
    totalTables: number;
    totalStaff: number;
    pendingOrders: number;
    completedOrders: number;
    pendingPaymentsCount: number;
    pendingPaymentsAmount: number;
  };
  tables: RestaurantTable[];
  bestSellers: Array<{ name: string; qty: number; revenue: number }>;
  salesChart: Array<{ date: string; sales: number; orders: number }>;
  notifications: NotificationItem[];
  taxSettings: TaxSettings | null;
  stations?: StationLinks;
}

interface OwnerStaffWorkspaceProps {
  session: AuthSession;
  onSessionUpdate: (next: AuthSession) => void;
  onLogout: () => void;
  onNavigate: (path: string) => void;
}

export function OwnerStaffWorkspace({
  session,
  onSessionUpdate,
  onLogout,
  onNavigate,
}: OwnerStaffWorkspaceProps) {
  const restaurant = session.restaurant!;
  const hasPerm = (p: string) => session.permissions.includes(p);
  const isKitchenOnly =
    session.profile.globalRole === 'staff' &&
    hasPerm('orders.view') &&
    !hasPerm('bills.generate') &&
    !hasPerm('menu.edit');

  const [tab, setTab] = useState<TenantTab>(() => {
    if (typeof window !== 'undefined') {
      const requested = new URLSearchParams(window.location.search).get('tab') as TenantTab | null;
      const validTabs: TenantTab[] = [
        'overview',
        'tables',
        'menu',
        'kds',
        'pos',
        'staff',
        'reports',
        'settings',
      ];
      if (requested && validTabs.includes(requested)) {
        return requested;
      }
    }
    return isKitchenOnly ? 'kds' : 'overview';
  });
  const [overview, setOverview] = useState<DashboardOverview | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(true);
  const [notifOpen, setNotifOpen] = useState(false);
  const [markingRead, setMarkingRead] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [switchingBranch, setSwitchingBranch] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [refreshSignal, setRefreshSignal] = useState(0);

  const toastTimerRef = useRef<number | null>(null);
  const notifContainerRef = useRef<HTMLDivElement | null>(null);

  const showNotice = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 4000);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Dismiss notification popover & mobile drawer on Escape / outside click
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setNotifOpen(false);
        setMobileNavOpen(false);
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      if (notifOpen && notifContainerRef.current && !notifContainerRef.current.contains(e.target as Node)) {
        setNotifOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onMouseDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onMouseDown);
    };
  }, [notifOpen]);

  const loadDashboard = useCallback(
    async (silent = false) => {
      try {
        const data = await apiFetch<DashboardOverview>('/api/tenant/dashboard');
        setOverview(data);
      } catch (err) {
        if (!silent) {
          showNotice(err instanceof Error ? err.message : 'Unable to load dashboard.');
        }
      } finally {
        setLoadingOverview(false);
      }
    },
    [showNotice],
  );

  const refreshSession = useCallback(async () => {
    try {
      const res = await apiFetch<{ session: AuthSession }>('/api/auth/me');
      setAuthToken(res.session.token);
      onSessionUpdate(res.session);
      await loadDashboard();
    } catch {
      // ignore
    }
  }, [onSessionUpdate, loadDashboard]);

  useEffect(() => {
    setLoadingOverview(true);
    void loadDashboard(false);
  }, [loadDashboard, restaurant.id]);

  const { authReady, firebaseUser } = useFirebase();

  // Unlock browser Web Audio + SpeechSynthesis on first user tap/click so incoming order voice alerts never get blocked
  useEffect(() => {
    const unlock = () => unlockKitchenAudio();
    window.addEventListener('pointerdown', unlock, { passive: true, once: true });
    window.addEventListener('keydown', unlock, { passive: true, once: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);

  // Real-time SSE + Service Worker Push Bridge + Firebase Firestore + 5s live fallback poll
  const firebaseUid = firebaseUser?.uid ?? null;
  useEffect(() => {
    const token = getAuthToken();
    let es: EventSource | null = null;
    const handleLiveEvent = () => {
      setRefreshSignal((s) => s + 1);
      void loadDashboard(true);
    };

    const handleOrderCreatedEvent = (evt: MessageEvent) => {
      handleLiveEvent();
      try {
        const data = JSON.parse(evt.data) as {
          orderId?: string;
          orderNumber?: string;
          tableNumber?: string;
          items?: Array<{ quantity: number; itemName: string }>;
        };
        const spoke = announceKitchenOrderVoice({
          orderId: data.orderId,
          orderNumber: data.orderNumber,
          tableNumber: data.tableNumber,
          items: data.items,
        });
        if (spoke && data.tableNumber) {
          showNotice(`New Order · Table ${data.tableNumber} (${data.orderNumber || 'Kitchen Alert'})`);
        }
      } catch {
        announceKitchenOrderVoice({});
      }
    };

    const handleSwMessage = (event: MessageEvent) => {
      const msg = event.data as {
        type?: string;
        payload?: { orderId?: string; title?: string; body?: string };
      } | null;
      if (msg?.type === 'KITCHEN_ORDER_PUSH' && msg.payload) {
        handleLiveEvent();
        announceKitchenOrderVoice({
          orderId: msg.payload.orderId || undefined,
          customText: msg.payload.body || msg.payload.title,
        });
      }
    };

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', handleSwMessage);
    }

    if (token) {
      es = new EventSource(`/api/tenant/events?token=${encodeURIComponent(token)}`);
      es.addEventListener('order_created', handleOrderCreatedEvent as EventListener);
      es.addEventListener('order_updated', handleLiveEvent);
      es.addEventListener('bill_updated', handleLiveEvent);
      es.addEventListener('assistance_requested', handleLiveEvent);
      es.addEventListener('payment_received', handleLiveEvent);
      es.addEventListener('table_updated', handleLiveEvent);
      es.addEventListener('kitchen_alert_logged', handleLiveEvent);
    }

    const unsubFirestore = subscribeToFirestoreLiveOrders(
      restaurant.id,
      authReady,
      firebaseUid,
      handleLiveEvent,
    );

    const pollTimer = window.setInterval(() => {
      setRefreshSignal((s) => s + 1);
      void loadDashboard(true);
    }, 5000);

    return () => {
      es?.close();
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', handleSwMessage);
      }
      unsubFirestore();
      window.clearInterval(pollTimer);
    };
  }, [restaurant.id, authReady, firebaseUid, loadDashboard, showNotice]);

  // Automatic Firestore cloud backup whenever the owner has Google Cloud Backup connected
  useEffect(() => {
    if (!authReady || !firebaseUser?.emailVerified || !overview) return;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const menuRes = await apiFetch<{ categories: MenuCategory[]; items: MenuItem[] }>('/api/tenant/menu');
          const catMap = new Map(menuRes.categories.map((c) => [c.id, c.name]));
          await syncFullRestaurantToFirestore({
            restaurantId: restaurant.id,
            slug: restaurant.slug,
            name: restaurant.name,
            restaurantType: restaurant.restaurantType,
            currency: restaurant.currency,
            accountStatus: restaurant.accountStatus,
            ownerName: session.profile.fullName,
            ownerEmail: session.profile.email,
            mobile: restaurant.mobile,
            address: restaurant.address,
            gstin: restaurant.gstin,
            openingHours: restaurant.openingHours,
            description: restaurant.description,
            tables: overview.tables.map((t) => ({
              tableId: t.id,
              tableNumber: t.tableNumber,
              label: t.label,
              capacity: t.capacity,
              isActive: t.isActive,
            })),
            menuItems: menuRes.items.map((item) => {
              const halfVar = item.variants.find((v) => v.name.trim().toLowerCase() === 'half');
              const halfPrice = halfVar ? Math.max(0, Math.round((item.price + halfVar.priceDelta) * 100) / 100) : undefined;
              return {
                itemId: item.id,
                categoryName: catMap.get(item.categoryId) || 'Menu',
                name: item.name,
                description: item.description,
                price: item.price,
                halfPrice,
                dietaryType: item.dietaryType,
                isAvailable: item.isAvailable,
                prepTimeMins: item.prepTimeMins,
                imageUrl: item.imageUrl,
              };
            }),
            todaySales: overview.kpis.todaySales,
            lastSyncedBy: session.profile.fullName,
          });
        } catch {
          // Non-blocking background cloud backup
        }
      })();
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [
    authReady,
    firebaseUser,
    overview,
    restaurant.id,
    restaurant.slug,
    restaurant.name,
    restaurant.restaurantType,
    restaurant.currency,
    restaurant.accountStatus,
    restaurant.mobile,
    restaurant.address,
    restaurant.gstin,
    restaurant.openingHours,
    restaurant.description,
    session.profile.fullName,
    session.profile.email,
  ]);

  const handleSwitchBranch = async (branchId: string) => {
    if (switchingBranch || branchId === restaurant.id) return;
    setSwitchingBranch(true);
    try {
      const { session: nextSession } = await apiFetch<{ session: AuthSession }>('/api/auth/switch-branch', {
        method: 'POST',
        body: { restaurantId: branchId },
      });
      setAuthToken(nextSession.token);
      onSessionUpdate(nextSession);
      setMobileNavOpen(false);
      showNotice(`Switched branch to ${nextSession.restaurant?.name}.`);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Branch switch failed.');
    } finally {
      setSwitchingBranch(false);
    }
  };

  const handleMarkAllRead = async () => {
    if (markingRead) return;
    setMarkingRead(true);
    try {
      await apiFetch('/api/tenant/notifications/read-all', { method: 'POST' });
      await loadDashboard();
    } catch {
      showNotice('Unable to update notifications.');
    } finally {
      setMarkingRead(false);
    }
  };

  const allNavItems: Array<{
    id: TenantTab;
    label: string;
    icon: typeof LayoutDashboard;
    show: boolean;
    soon?: boolean;
  }> = [
    { id: 'overview', label: 'Dashboard', icon: LayoutDashboard, show: true },
    { id: 'tables', label: 'Tables', icon: Grid2x2, show: hasPerm('tables.manage') || hasPerm('orders.view') },
    { id: 'kds', label: 'Kitchen', icon: ChefHat, show: hasPerm('orders.view') },
    {
      id: 'pos',
      label: 'Bill Counter',
      icon: Receipt,
      show: hasPerm('bills.generate') || hasPerm('payments.accept') || hasPerm('orders.create'),
    },
    { id: 'menu', label: 'Menu Manager', icon: UtensilsCrossed, show: hasPerm('menu.view') },
    { id: 'staff', label: 'Staff & Roles', icon: Users, show: hasPerm('staff.manage'), soon: true },
    { id: 'reports', label: 'Reports & Export', icon: BarChart3, show: hasPerm('reports.view') },
    { id: 'settings', label: 'Settings & Plan', icon: Settings, show: session.profile.globalRole === 'owner' },
  ];
  const navItems = allNavItems.filter((item) => item.show);

  const unreadCount = (overview?.notifications || []).filter((n) => !n.isRead).length;
  const subExpired = session.subscription && !session.subscription.isUsable;
  const currentTabLabel = navItems.find((n) => n.id === tab)?.label || 'Dashboard';

  const renderSidebarNav = (closeOnSelect: boolean) => (
    <>
      <nav className="flex-1 p-3 space-y-1 overflow-y-auto" aria-label="Workspace navigation">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setTab(item.id);
                if (closeOnSelect) setMobileNavOpen(false);
              }}
              aria-current={active ? 'page' : undefined}
              className={`w-full h-10 flex items-center justify-between gap-2 px-3 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer ${
                active
                  ? 'bg-stone-900 text-white'
                  : 'text-stone-600 hover:bg-[#F2F0EC] hover:text-stone-900'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <Icon className="w-4 h-4 shrink-0" strokeWidth={1.75} />
                <span className="truncate">{item.label}</span>
              </span>
              {item.soon && (
                <span
                  className={`text-[10px] font-semibold uppercase tracking-wider shrink-0 ${
                    active ? 'text-stone-300' : 'text-stone-400'
                  }`}
                >
                  Soon
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="p-3 border-t border-[#E5E2DC] space-y-2.5">
        {session.branches.length > 1 && closeOnSelect && (
          <div>
            <label htmlFor="mobile-branch-switch" className="block text-[11px] font-medium text-stone-500 mb-1">
              Active Branch
            </label>
            <select
              id="mobile-branch-switch"
              disabled={switchingBranch}
              value={restaurant.id}
              onChange={(e) => void handleSwitchBranch(e.target.value)}
              className="w-full h-9 text-xs border border-stone-300 rounded-lg px-2.5 bg-white text-stone-900"
            >
              {session.branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
        )}
        <div>
          <p className="text-xs font-semibold text-stone-900 truncate">{session.profile.fullName}</p>
          <p className="text-xs text-stone-500 truncate">{session.roleName}</p>
        </div>
        <button
          type="button"
          onClick={() => {
            if (closeOnSelect) setMobileNavOpen(false);
            onLogout();
          }}
          className="w-full h-9 px-3 rounded-lg border border-stone-300 bg-white text-stone-700 hover:bg-stone-50 inline-flex items-center justify-center gap-1.5 text-xs font-medium cursor-pointer"
        >
          <LogOut className="w-3.5 h-3.5" strokeWidth={1.75} />
          Sign Out
        </button>
      </div>
    </>
  );

  return (
    <div className="min-h-screen bg-[#F8F7F5] flex overflow-x-clip">
      {/* Desktop Sidebar (240px) */}
      <aside className="w-60 bg-white border-r border-[#E5E2DC] hidden lg:flex flex-col shrink-0 no-print">
        <div className="h-14 px-4 border-b border-[#E5E2DC] flex items-center justify-between">
          <div className="min-w-0">
            <p className="font-display font-bold text-stone-900 text-sm truncate leading-tight">
              {restaurant.name}
            </p>
            <p className="text-xs text-stone-500 truncate leading-tight">{session.roleName}</p>
          </div>
        </div>
        {renderSidebarNav(false)}
      </aside>

      {/* Mobile Slide-Over Drawer */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden bg-stone-950/55 flex tp-backdrop no-print"
          role="dialog"
          aria-modal="true"
          aria-label="Workspace menu"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setMobileNavOpen(false);
          }}
        >
          <div className="w-72 max-w-[85vw] bg-white h-full border-r border-[#E5E2DC] flex flex-col tp-drawer">
            <div className="h-14 px-4 border-b border-[#E5E2DC] flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="font-display font-bold text-stone-900 text-sm truncate">{restaurant.name}</p>
                <p className="text-xs text-stone-500 truncate">{session.roleName}</p>
              </div>
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                aria-label="Close navigation menu"
                className="w-9 h-9 inline-flex items-center justify-center rounded-lg text-stone-500 hover:text-stone-900 hover:bg-stone-100 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>
            {renderSidebarNav(true)}
          </div>
        </div>
      )}

      {/* Main Viewport */}
      <div className="flex-1 flex flex-col min-w-0 overflow-x-clip">
        <header className="h-14 bg-white border-b border-[#E5E2DC] px-4 sm:px-6 flex items-center justify-between gap-3 no-print">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden w-10 h-10 -ml-1.5 inline-flex items-center justify-center rounded-lg border border-[#E5E2DC] text-stone-700 hover:bg-stone-50 cursor-pointer shrink-0"
            >
              <Menu className="w-4 h-4" strokeWidth={1.75} />
            </button>
            <span className="text-xs text-stone-500 hidden sm:inline truncate max-w-[180px]">
              {restaurant.name}
            </span>
            <span className="text-stone-300 hidden sm:inline">/</span>
            <h1 className="text-base sm:text-lg font-display font-bold text-stone-900 truncate">
              {currentTabLabel}
            </h1>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {session.branches.length > 1 && (
              <select
                aria-label="Switch restaurant branch"
                disabled={switchingBranch}
                value={restaurant.id}
                onChange={(e) => void handleSwitchBranch(e.target.value)}
                className="hidden sm:block h-9 text-xs border border-stone-300 rounded-lg px-2.5 bg-white text-stone-800 max-w-[180px]"
              >
                {session.branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            )}

            <div className="relative" ref={notifContainerRef}>
              <button
                type="button"
                onClick={() => setNotifOpen((prev) => !prev)}
                className="w-10 h-10 inline-flex items-center justify-center rounded-lg border border-[#E5E2DC] bg-white text-stone-700 hover:bg-stone-50 relative cursor-pointer"
                aria-label="Live alerts"
                aria-expanded={notifOpen}
              >
                <Bell className="w-4 h-4" strokeWidth={1.75} />
                {unreadCount > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-[#15803D] text-white text-[10px] font-mono font-semibold tabular-nums flex items-center justify-center">
                    {unreadCount}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div className="absolute right-0 mt-2 w-80 max-w-[calc(100vw-2rem)] bg-white border border-[#E5E2DC] rounded-xl shadow-lg z-50 overflow-hidden tp-dialog">
                  <div className="px-4 py-3 border-b border-[#E5E2DC] flex items-center justify-between gap-2">
                    <span className="text-xs font-display font-bold text-stone-900">Live Alerts</span>
                    <button
                      type="button"
                      disabled={markingRead || unreadCount === 0}
                      onClick={() => void handleMarkAllRead()}
                      className="text-xs text-[#15803D] hover:underline font-medium disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
                    >
                      {markingRead && <Loader2 className="w-3 h-3 animate-spin" />}
                      Mark all read
                    </button>
                  </div>
                  <div className="max-h-72 overflow-y-auto divide-y divide-[#E5E2DC]/70">
                    {(overview?.notifications || []).length === 0 ? (
                      <p className="p-6 text-xs text-stone-500 text-center">No notifications yet.</p>
                    ) : (
                      (overview?.notifications || []).map((n) => (
                        <div key={n.id} className={`p-3.5 text-xs ${n.isRead ? 'bg-white' : 'bg-green-50/40'}`}>
                          <p className="font-semibold text-stone-900">{n.title}</p>
                          <p className="text-stone-600 mt-0.5 leading-relaxed">{n.body}</p>
                          <p className="text-xs text-stone-400 font-mono mt-1">{formatDateTime(n.createdAt)}</p>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 max-w-7xl w-full mx-auto space-y-6 min-w-0">
          {/* Subscription Expiry Banner */}
          {subExpired && (
            <div className="p-4 rounded-xl bg-red-50 border border-red-200 flex flex-wrap items-center justify-between gap-3 no-print">
              <div className="flex items-start gap-2.5 text-xs sm:text-[13px] text-red-900 min-w-0 flex-1">
                <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" strokeWidth={1.75} />
                <div className="min-w-0">
                  <p className="font-semibold break-words">Subscription Expired — Protected Operations Paused</p>
                  <p className="mt-0.5 text-red-800 leading-relaxed break-words">
                    Your menus, tables, staff, and invoices are preserved. Renew your plan to restore ordering and billing.
                  </p>
                </div>
              </div>
              {session.profile.globalRole === 'owner' && (
                <button
                  type="button"
                  onClick={() => setTab('settings')}
                  className="h-9 px-3.5 text-xs font-semibold text-white bg-red-700 hover:bg-red-800 rounded-lg shrink-0 cursor-pointer"
                >
                  Renew Plan
                </button>
              )}
            </div>
          )}

          {/* Global Toast Banner */}
          {toast && (
            <div
              role="status"
              className="px-4 py-3 rounded-xl bg-stone-900 text-white text-xs sm:text-[13px] font-medium flex items-center justify-between gap-3 no-print"
            >
              <span className="min-w-0 break-words leading-relaxed">{toast}</span>
              <button
                type="button"
                onClick={() => setToast(null)}
                aria-label="Dismiss notification"
                className="text-stone-400 hover:text-white cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>
          )}

          {tab === 'overview' && (
            <>
              {loadingOverview || !overview ? (
                <div className="space-y-6">
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                    {[1, 2, 3, 4].map((n) => (
                      <div key={n} className="h-28 bg-white border border-[#E5E2DC] rounded-xl animate-pulse" />
                    ))}
                  </div>
                    <div className="h-56 bg-white border border-[#E5E2DC] rounded-xl animate-pulse" />
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                    <div className="lg:col-span-8 h-72 bg-white border border-[#E5E2DC] rounded-xl animate-pulse" />
                    <div className="lg:col-span-4 h-72 bg-white border border-[#E5E2DC] rounded-xl animate-pulse" />
                  </div>
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                    {[
                      {
                        label: "Today's Verified Sales",
                        value: formatMoney(overview.kpis.todaySales, restaurant.currency),
                        sub: `Lifetime: ${formatMoney(overview.kpis.totalVerifiedSales, restaurant.currency)}`,
                      },
                      {
                        label: 'Orders Queue',
                        value: `${overview.kpis.pendingOrders} pending`,
                        sub: `${overview.kpis.completedOrders} completed · ${overview.kpis.totalOrders} total`,
                      },
                      {
                        label: 'Active Tables',
                        value: `${overview.kpis.activeTables} / ${overview.kpis.totalTables}`,
                        sub: `${overview.kpis.totalStaff} active staff accounts`,
                      },
                      {
                        label: 'Pending Payments',
                        value: formatMoney(overview.kpis.pendingPaymentsAmount, restaurant.currency),
                        sub: `${overview.kpis.pendingPaymentsCount} unpaid invoices`,
                      },
                    ].map((kpi) => (
                      <div key={kpi.label} className="bg-white border border-[#E5E2DC] rounded-xl p-4 sm:p-5 min-w-0">
                        <p className="text-xs font-medium text-stone-500 break-words">{kpi.label}</p>
                        <p className="mt-2 text-xl sm:text-2xl font-display font-bold font-mono tabular-nums text-stone-900 break-words">
                          {kpi.value}
                        </p>
                        <p className="mt-1 text-xs text-stone-500 tabular-nums break-words">{kpi.sub}</p>
                      </div>
                    ))}
                  </div>

                  <LiveTableStatusGrid
                    tables={overview.tables || []}
                    currency={restaurant.currency}
                    canManage={hasPerm('tables.manage')}
                    canOpenKitchen={
                      hasPerm('orders.view') &&
                      !(overview.stations && !overview.stations.kitchenEnabled)
                    }
                    canOpenBillCounter={
                      (hasPerm('bills.generate') || hasPerm('payments.accept')) &&
                      !(overview.stations && !overview.stations.billCounterEnabled)
                    }
                    onStatusUpdated={loadDashboard}
                    onNotify={showNotice}
                    onOpenKitchen={() => setTab('kds')}
                    onOpenBillCounter={() => setTab('pos')}
                    onOpenTables={() => setTab('tables')}
                    onOpenTableMenu={(tablePath) => {
                      if (tablePath) onNavigate(tablePath);
                    }}
                  />

                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                    <div className="lg:col-span-8 bg-white border border-[#E5E2DC] rounded-xl p-4 sm:p-5 min-w-0">
                      <h2 className="text-base font-display font-bold text-stone-900 mb-4">
                        7-Day Verified Revenue
                      </h2>
                      <div className="h-64">
                        <ResponsiveContainer width="100%" height="100%">
                          <AreaChart data={overview.salesChart}>
                            <CartesianGrid strokeDasharray="3 3" stroke="#E5E2DC" />
                            <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#57534E' }} />
                            <YAxis tick={{ fontSize: 11, fill: '#57534E' }} />
                            <Tooltip />
                            <Area
                              type="monotone"
                              dataKey="sales"
                              stroke="#15803D"
                              fill="#DCFCE7"
                              strokeWidth={2}
                            />
                          </AreaChart>
                        </ResponsiveContainer>
                      </div>
                    </div>

                    <div className="lg:col-span-4 bg-white border border-[#E5E2DC] rounded-xl p-4 sm:p-5 min-w-0">
                      <h2 className="text-base font-display font-bold text-stone-900 mb-3">
                        Best-Selling Dishes
                      </h2>
                      {overview.bestSellers.length === 0 ? (
                        <p className="text-xs text-stone-500 py-10 text-center">
                          Top dishes will appear once guests or staff place orders.
                        </p>
                      ) : (
                        <div className="divide-y divide-[#E5E2DC]/70 text-xs">
                          {overview.bestSellers.map((item) => (
                            <div key={item.name} className="py-3 flex items-center justify-between gap-2">
                              <div className="min-w-0">
                                <p className="font-medium text-stone-900 truncate">{item.name}</p>
                                <p className="text-xs text-stone-500 font-mono tabular-nums">{item.qty} sold</p>
                              </div>
                              <span className="font-mono font-semibold tabular-nums text-stone-900 shrink-0">
                                {formatMoney(item.revenue, restaurant.currency)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </>
              )}
            </>
          )}

          {tab === 'tables' && (
            <TableNfcManager
              restaurantSlug={restaurant.slug}
              restaurantName={restaurant.name}
              currency={restaurant.currency}
              canManage={hasPerm('tables.manage')}
              refreshSignal={refreshSignal}
              onNotify={showNotice}
              onNavigate={onNavigate}
            />
          )}

          {tab === 'menu' && (
            <MenuManager
              currency={restaurant.currency}
              canEdit={hasPerm('menu.edit')}
              onNotify={showNotice}
            />
          )}

          {tab === 'kds' &&
            (overview?.stations && !overview.stations.kitchenEnabled ? (
              <div className="bg-white border border-[#E5E2DC] rounded-xl p-8 text-center text-xs text-stone-600">
                Kitchen is currently disabled by Admin for this restaurant.
              </div>
            ) : (
              <KitchenDisplayBoard
                canUpdate={hasPerm('orders.update')}
                refreshSignal={refreshSignal}
                onNotify={showNotice}
              />
            ))}

          {tab === 'pos' &&
            (overview?.stations && !overview.stations.billCounterEnabled ? (
              <div className="bg-white border border-[#E5E2DC] rounded-xl p-8 text-center text-xs text-stone-600">
                Bill Counter is currently disabled by Admin for this restaurant.
              </div>
            ) : (
              <PosBillingManager
                restaurant={restaurant}
                canCreateOrder={hasPerm('orders.create')}
                canGenerateBill={hasPerm('bills.generate')}
                canAcceptPayment={hasPerm('payments.accept')}
                refreshSignal={refreshSignal}
                onNotify={showNotice}
              />
            ))}

          {tab === 'staff' && (
            <div className="bg-white border border-[#E5E2DC] rounded-xl p-8 sm:p-10 max-w-xl mx-auto text-center space-y-4">
              <div className="w-12 h-12 rounded-xl bg-[#F2F0EC] border border-[#E5E2DC] flex items-center justify-center text-stone-700 mx-auto">
                <Users className="w-5 h-5" strokeWidth={1.75} />
              </div>
              <div className="space-y-2">
                <p className="text-xs font-semibold uppercase tracking-widest text-[#15803D]">
                  Coming Soon
                </p>
                <h2 className="text-lg sm:text-xl font-display font-bold text-stone-900">
                  Staff Accounts &amp; Roles
                </h2>
                <p className="text-sm text-stone-600 leading-relaxed max-w-md mx-auto">
                  Individual staff accounts and role controls are coming soon. Kitchen and Bill Counter are already directly connected inside your dashboard.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setTab('kds')}
                  className="h-9 px-4 text-xs font-semibold bg-stone-900 hover:bg-stone-800 text-white rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <ChefHat className="w-3.5 h-3.5" strokeWidth={1.75} />
                  Open Kitchen
                </button>
                <button
                  type="button"
                  onClick={() => setTab('pos')}
                  className="h-9 px-4 text-xs font-semibold bg-[#15803D] hover:bg-[#166534] text-white rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Receipt className="w-3.5 h-3.5" strokeWidth={1.75} />
                  Open Bill Counter
                </button>
              </div>
            </div>
          )}

          {tab === 'reports' && (
            <ReportsAnalyticsManager
              restaurantName={restaurant.name}
              currency={restaurant.currency}
              onNotify={showNotice}
            />
          )}

          {tab === 'settings' && (
            <TenantSettingsSubscription
              session={session}
              taxSettings={overview?.taxSettings || null}
              onSessionRefresh={refreshSession}
              onNotify={showNotice}
            />
          )}
        </main>
      </div>
    </div>
  );
}
