import {
  Activity,
  Building2,
  CreditCard,
  Database,
  Headphones,
  LayoutDashboard,
  Loader2,
  LogOut,
  Mail,
  MapPin,
  Menu,
  Phone,
  Plus,
  QrCode,
  RefreshCw,
  Settings,
  Shield,
  Users,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { apiFetch } from '../lib/api';
import { formatDateTime, formatMoney } from '../lib/exporters';
import { syncFullRestaurantToFirestore } from '../lib/firebase';
import type {
  AuditLog,
  AuthSession,
  BillingCycle,
  PlatformSettings,
  SubscriptionPayment,
  SubscriptionPlan,
  SupportTicket,
} from '../types/saas';
import { AdminRestaurantDetailModal } from './AdminRestaurantDetailModal';
import { useFirebase } from './FirebaseProvider';
import { ConfirmDialog, ModalShell } from './ui/DialogShell';

interface AdminRestaurantRow {
  id: string;
  slug: string;
  name: string;
  restaurantType: string;
  address: string;
  email: string;
  mobile: string;
  gstin?: string;
  openingHours?: string;
  currency: string;
  ownerName: string;
  ownerEmail?: string;
  ownerMobile?: string;
  accountStatus: 'active' | 'suspended' | 'deactivated';
  createdAt: string;
  tablesCount: number;
  activeNfcCount: number;
  allowRestaurantTableControl?: boolean;
  subscriptionRequired?: boolean;
  kitchenSmsEnabled?: boolean;
  kitchenAlertPhone?: string;
  subscription: {
    id: string;
    planId: string;
    status: string;
    endsAt: string;
    graceUntil: string | null;
    daysRemaining: number;
    plan: SubscriptionPlan | null;
  } | null;
}

interface AdminUserRow {
  id: string;
  fullName: string;
  email: string;
  mobile: string;
  globalRole: 'super_admin' | 'owner' | 'staff';
  roleLabel: string;
  isActive: boolean;
  hasPassword: boolean;
  createdAt: string;
  restaurants: Array<{
    id: string;
    name: string;
    slug: string;
    roleLabel: string;
  }>;
}

interface AdminOverviewData {
  metrics: {
    totalRestaurants: number;
    totalUsers?: number;
    activeSubscriptions: number;
    expiredSubscriptions: number;
    totalRevenue: number;
    totalActiveTables: number;
    totalActiveNfcTags: number;
    openSupportTickets: number;
  };
  restaurants: AdminRestaurantRow[];
  users?: AdminUserRow[];
  plans: SubscriptionPlan[];
  payments: SubscriptionPayment[];
  supportTickets: SupportTicket[];
  auditLogs: AuditLog[];
  platformSettings: PlatformSettings;
  revenueSeries: Array<{
    month: string;
    label?: string;
    revenue: number;
    paymentsCount?: number;
  }>;
}

type AdminTab =
  | 'overview'
  | 'restaurants'
  | 'users'
  | 'plans'
  | 'payments'
  | 'support'
  | 'settings'
  | 'audit';

interface SuperAdminDashboardProps {
  session: AuthSession;
  onLogout: () => void;
  onNavigate: (path: string) => void;
}

export function SuperAdminDashboard({ session, onLogout, onNavigate }: SuperAdminDashboardProps) {
  const [tab, setTab] = useState<AdminTab>('overview');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [data, setData] = useState<AdminOverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [restaurantFilter, setRestaurantFilter] = useState<'all' | 'active' | 'suspended' | 'expiring'>('all');
  const [userSearch, setUserSearch] = useState('');
  const [userRoleFilter, setUserRoleFilter] = useState<'all' | 'owner' | 'staff' | 'super_admin'>('all');

  // New Plan Form
  const [showPlanModal, setShowPlanModal] = useState(false);
  const [planName, setPlanName] = useState('');
  const [planCycle, setPlanCycle] = useState<BillingCycle>('monthly');
  const [planPrice, setPlanPrice] = useState('2499');
  const [planDuration, setPlanDuration] = useState('30');
  const [planTrial, setPlanTrial] = useState('14');
  const [planMaxTables, setPlanMaxTables] = useState('25');
  const [planMaxStaff, setPlanMaxStaff] = useState('15');
  const [planMaxItems, setPlanMaxItems] = useState('150');
  const [planFeatures, setPlanFeatures] = useState('Digital Table Menus, Live Kitchen Display, Sales Reports');
  const [creatingPlan, setCreatingPlan] = useState(false);

  // Platform settings & operational drafts
  const [settingsDraft, setSettingsDraft] = useState<PlatformSettings | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [resolvingTicketId, setResolvingTicketId] = useState<string | null>(null);
  const [tableCountDrafts, setTableCountDrafts] = useState<Record<string, string>>({});
  const [updatingTablesId, setUpdatingTablesId] = useState<string | null>(null);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const [inspectRestaurantId, setInspectRestaurantId] = useState<string | null>(null);
  const [checkingFirebase, setCheckingFirebase] = useState(false);
  const [revenueChartType, setRevenueChartType] = useState<'area' | 'bar'>('area');

  // Confirmation dialogs for destructive admin actions
  const [confirmAction, setConfirmAction] = useState<
    | { type: 'suspend'; restaurant: AdminRestaurantRow }
    | { type: 'expire'; restaurant: AdminRestaurantRow }
    | null
  >(null);

  const toastTimerRef = useRef<number | null>(null);

  const {
    firebaseUser,
    connectionState,
    signingIn,
    cloudRestoredCount,
    signInWithGoogle,
    signOutFirebase,
    recheckConnection,
  } = useFirebase();

  const [firebaseHealth, setFirebaseHealth] = useState<{
    projectId: string;
    firestoreDatabaseId: string;
    configured: boolean;
    rulesDeployed: boolean;
    message: string;
  } | null>(null);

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

  useEffect(() => {
    if (!mobileNavOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileNavOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [mobileNavOpen]);

  const loadData = useCallback(
    async (manual = false) => {
      if (manual) setRefreshing(true);
      try {
        const overview = await apiFetch<AdminOverviewData>('/api/admin/overview');
        setData(overview);
        setSettingsDraft(overview.platformSettings);
        setTableCountDrafts((prev) => {
          const next: Record<string, string> = { ...prev };
          for (const r of overview.restaurants) {
            next[r.id] = String(r.tablesCount);
          }
          return next;
        });
      } catch (err) {
        showNotice(err instanceof Error ? err.message : 'Failed to load platform data.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [showNotice],
  );

  const loadFirebaseDiagnostics = useCallback(async () => {
    setCheckingFirebase(true);
    try {
      const h = await apiFetch<{
        firebase: {
          projectId: string;
          firestoreDatabaseId: string;
          configured: boolean;
          rulesDeployed: boolean;
          message: string;
        };
      }>('/api/health', { auth: false });
      setFirebaseHealth(h.firebase);
      await recheckConnection();
    } catch {
      // keep existing health state if offline
    } finally {
      setCheckingFirebase(false);
    }
  }, [recheckConnection]);

  useEffect(() => {
    void loadData();
    void loadFirebaseDiagnostics();
  }, [loadData, loadFirebaseDiagnostics, cloudRestoredCount]);

  // Automatic Firestore backup of all platform restaurants when Super Admin is signed in with Google
  useEffect(() => {
    if (!firebaseUser?.emailVerified || !data?.restaurants?.length) return;
    if (firebaseUser.email?.trim().toLowerCase() !== 'rkg606008@gmail.com') return;
    const timer = window.setTimeout(() => {
      void (async () => {
        for (const r of data.restaurants) {
          try {
            const detail = await apiFetch<{
              tables: Array<{ id: string; tableNumber: string; label: string; capacity: number }>;
            }>(`/api/admin/restaurants/${r.id}/details`);
            await syncFullRestaurantToFirestore({
              restaurantId: r.id,
              slug: r.slug,
              name: r.name,
              restaurantType: r.restaurantType,
              currency: r.currency,
              accountStatus: r.accountStatus,
              ownerName: r.ownerName || 'Owner',
              ownerEmail: r.ownerEmail || r.email || '',
              mobile: r.mobile || r.ownerMobile || '',
              address: r.address || '',
              gstin: r.gstin || '',
              openingHours: r.openingHours || '10:00 AM – 11:00 PM',
              description: '',
              tables: detail.tables.map((t) => ({
                tableId: t.id,
                tableNumber: t.tableNumber,
                label: t.label,
                capacity: t.capacity,
                isActive: true,
              })),
              menuItems: [],
              lastSyncedBy: 'Super Admin',
            });
          } catch {
            // Non-blocking background backup per restaurant
          }
        }
      })();
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [firebaseUser, data?.restaurants]);

  const handleRestaurantStatus = async (id: string, accountStatus: 'active' | 'suspended' | 'deactivated') => {
    setBusyActionId(`status:${id}`);
    try {
      await apiFetch(`/api/admin/restaurants/${id}/status`, {
        method: 'PATCH',
        body: { accountStatus },
      });
      showNotice(`Restaurant account updated to ${accountStatus}.`);
      setConfirmAction(null);
      await loadData();
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Update failed.');
    } finally {
      setBusyActionId(null);
    }
  };

  const handleSetRestaurantTables = async (restaurantId: string, restaurantName: string) => {
    const raw = tableCountDrafts[restaurantId];
    const tableCount = Number(raw);
    if (!Number.isInteger(tableCount) || tableCount < 0 || tableCount > 200) {
      showNotice('Enter a whole number of tables between 0 and 200.');
      return;
    }
    setUpdatingTablesId(restaurantId);
    try {
      await apiFetch(`/api/admin/restaurants/${restaurantId}/tables`, {
        method: 'PUT',
        body: { tableCount },
      });
      showNotice(`${restaurantName} now has ${tableCount} assigned ${tableCount === 1 ? 'table' : 'tables'}.`);
      await loadData();
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Failed to update tables.');
    } finally {
      setUpdatingTablesId(null);
    }
  };

  const handleSubscriptionAction = async (
    subId: string,
    payload: { status?: string; extendDays?: number; graceDays?: number },
  ) => {
    setBusyActionId(`sub:${subId}`);
    try {
      await apiFetch(`/api/admin/subscriptions/${subId}`, {
        method: 'PATCH',
        body: payload,
      });
      showNotice('Subscription updated.');
      setConfirmAction(null);
      await loadData();
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Subscription update failed.');
    } finally {
      setBusyActionId(null);
    }
  };

  const handleCreatePlan = async (e: FormEvent) => {
    e.preventDefault();
    setCreatingPlan(true);
    try {
      await apiFetch('/api/admin/plans', {
        method: 'POST',
        body: {
          name: planName.trim(),
          billingCycle: planCycle,
          price: Number(planPrice),
          currency: 'INR',
          durationDays: Number(planDuration),
          trialDays: Number(planTrial),
          maxTables: Number(planMaxTables),
          maxStaff: Number(planMaxStaff),
          maxMenuItems: Number(planMaxItems),
          features: planFeatures
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          isActive: true,
        },
      });
      setShowPlanModal(false);
      setPlanName('');
      showNotice('Subscription plan created.');
      await loadData();
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Failed to create plan.');
    } finally {
      setCreatingPlan(false);
    }
  };

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    if (!settingsDraft) return;
    setSavingSettings(true);
    try {
      await apiFetch('/api/admin/settings', { method: 'PATCH', body: settingsDraft });
      showNotice('Platform settings saved.');
      await loadData();
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleResolveTicket = async (ticketId: string, status: 'in_progress' | 'resolved') => {
    setResolvingTicketId(ticketId);
    try {
      await apiFetch(`/api/admin/support/${ticketId}`, {
        method: 'PATCH',
        body: { status, adminReply: replyDrafts[ticketId]?.trim() || undefined },
      });
      showNotice(`Support ticket marked ${status}.`);
      await loadData();
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Unable to update ticket.');
    } finally {
      setResolvingTicketId(null);
    }
  };

  const handleToggleUserStatus = async (userRow: AdminUserRow, nextActive: boolean) => {
    setBusyActionId(`user:${userRow.id}`);
    try {
      await apiFetch(`/api/admin/users/${userRow.id}/status`, {
        method: 'PATCH',
        body: { isActive: nextActive },
      });
      showNotice(
        nextActive
          ? `${userRow.fullName} account activated.`
          : `${userRow.fullName} account deactivated.`,
      );
      await loadData();
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Unable to update user status.');
    } finally {
      setBusyActionId(null);
    }
  };

  const handleToggleRestaurantControl = async (
    r: AdminRestaurantRow,
    patch: { allowRestaurantTableControl?: boolean; subscriptionRequired?: boolean },
  ) => {
    const key =
      typeof patch.allowRestaurantTableControl === 'boolean'
        ? `ctrl-table:${r.id}`
        : `ctrl-sub:${r.id}`;
    setBusyActionId(key);
    try {
      await apiFetch(`/api/admin/restaurants/${r.id}/controls`, {
        method: 'PATCH',
        body: patch,
      });
      if (typeof patch.allowRestaurantTableControl === 'boolean') {
        showNotice(
          patch.allowRestaurantTableControl
            ? `${r.name} can now add/remove tables and manage table URLs.`
            : `${r.name} table & URL management locked back to Admin only.`,
        );
      } else if (typeof patch.subscriptionRequired === 'boolean') {
        showNotice(
          patch.subscriptionRequired
            ? `Subscription enforcement turned ON for ${r.name}.`
            : `Subscription check turned OFF (free access) for ${r.name}.`,
        );
      }
      await loadData();
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Unable to update restaurant control.');
    } finally {
      setBusyActionId(null);
    }
  };

  const allUsers = data?.users || [];
  const filteredUsers = allUsers.filter((u) => {
    const q = userSearch.trim().toLowerCase();
    const matchesSearch =
      !q ||
      u.fullName.toLowerCase().includes(q) ||
      u.email.toLowerCase().includes(q) ||
      (u.mobile || '').toLowerCase().includes(q) ||
      u.roleLabel.toLowerCase().includes(q) ||
      u.restaurants.some(
        (r) => r.name.toLowerCase().includes(q) || r.slug.toLowerCase().includes(q),
      );
    if (!matchesSearch) return false;
    if (userRoleFilter !== 'all' && u.globalRole !== userRoleFilter) return false;
    return true;
  });

  const navItems: Array<{ id: AdminTab; label: string; icon: typeof LayoutDashboard; badge?: number }> = [
    { id: 'overview', label: 'Platform Overview', icon: LayoutDashboard },
    {
      id: 'restaurants',
      label: 'Restaurants',
      icon: Building2,
      badge: data?.metrics.totalRestaurants || undefined,
    },
    {
      id: 'users',
      label: 'All Users',
      icon: Users,
      badge: allUsers.length || data?.metrics.totalUsers || undefined,
    },
    { id: 'plans', label: 'Subscription Plans', icon: CreditCard },
    { id: 'payments', label: 'Revenue Ledger', icon: Activity },
    {
      id: 'support',
      label: 'Support Requests',
      icon: Headphones,
      badge: data?.metrics.openSupportTickets || undefined,
    },
    { id: 'settings', label: 'Platform Settings', icon: Settings },
    { id: 'audit', label: 'Audit Logs', icon: Shield },
  ];

  const allRestaurants = data?.restaurants || [];
  const filteredRestaurants = allRestaurants.filter((r) => {
    const q = search.trim().toLowerCase();
    const matchesSearch =
      !q ||
      r.name.toLowerCase().includes(q) ||
      r.slug.toLowerCase().includes(q) ||
      r.ownerName.toLowerCase().includes(q) ||
      (r.ownerEmail || '').toLowerCase().includes(q) ||
      r.email.toLowerCase().includes(q) ||
      r.mobile.toLowerCase().includes(q) ||
      r.address.toLowerCase().includes(q);
    if (!matchesSearch) return false;
    if (restaurantFilter === 'active') return r.accountStatus === 'active';
    if (restaurantFilter === 'suspended') return r.accountStatus !== 'active';
    if (restaurantFilter === 'expiring') {
      return (
        !r.subscription ||
        r.subscription.status === 'expired' ||
        r.subscription.status === 'grace_period' ||
        r.subscription.daysRemaining <= 7
      );
    }
    return true;
  });

  const selectTab = (next: AdminTab) => {
    setTab(next);
    setMobileNavOpen(false);
  };

  const renderSidebarNav = () => (
    <>
      <nav className="flex-1 p-2.5 space-y-0.5 overflow-y-auto">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => selectTab(item.id)}
              className={`w-full flex items-center justify-between gap-2 px-3 h-9 rounded-lg text-xs font-medium cursor-pointer ${
                active
                  ? 'bg-[#15803D] text-white'
                  : 'text-stone-300 hover:bg-stone-800/80 hover:text-white'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <Icon className="w-4 h-4 shrink-0" strokeWidth={1.75} />
                <span className="truncate">{item.label}</span>
              </span>
              {item.badge ? (
                <span
                  className={`text-[11px] font-mono tabular-nums font-semibold px-1.5 py-0.5 rounded ${
                    active ? 'bg-white/20 text-white' : 'bg-stone-800 text-stone-200'
                  }`}
                >
                  {item.badge}
                </span>
              ) : null}
            </button>
          );
        })}
      </nav>

      <div className="p-3 border-t border-stone-800 text-xs shrink-0">
        <p className="font-medium text-white truncate">{session.profile.fullName}</p>
        <p className="text-stone-400 text-[11px] truncate mt-0.5">{session.profile.email}</p>
        <button
          type="button"
          onClick={onLogout}
          className="mt-2.5 w-full h-9 px-3 rounded-lg bg-stone-800/90 hover:bg-stone-800 text-stone-100 inline-flex items-center justify-center gap-1.5 text-xs font-medium cursor-pointer"
        >
          <LogOut className="w-3.5 h-3.5" strokeWidth={1.75} />
          Sign Out
        </button>
      </div>
    </>
  );

  return (
    <div className="min-h-screen bg-[#F8F7F5] flex overflow-x-clip">
      {/* Desktop Sidebar */}
      <aside className="w-60 bg-[#141413] text-stone-200 hidden lg:flex flex-col shrink-0 border-r border-stone-800">
        <div className="h-14 px-4 flex items-center justify-between border-b border-stone-800 shrink-0">
          <span className="font-display font-bold text-white text-sm tracking-tight">
            Resturant - Hub Admin
          </span>
        </div>
        {renderSidebarNav()}
      </aside>

      {/* Mobile / Tablet Slide-Over Drawer */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden bg-stone-950/55 flex tp-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Admin navigation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setMobileNavOpen(false);
          }}
        >
          <aside className="w-72 max-w-[82vw] bg-[#141413] text-stone-200 flex flex-col h-full shadow-xl tp-drawer">
            <div className="h-14 px-4 flex items-center justify-between border-b border-stone-800 shrink-0">
              <span className="font-display font-bold text-white text-sm tracking-tight">
                Resturant - Hub Admin
              </span>
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                aria-label="Close menu"
                className="w-9 h-9 inline-flex items-center justify-center rounded-lg text-stone-400 hover:text-white hover:bg-stone-800 cursor-pointer"
              >
                <X className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>
            {renderSidebarNav()}
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0 overflow-x-clip">
        <header className="h-14 bg-white border-b border-[#E5E2DC] px-4 sm:px-6 flex items-center justify-between gap-3 sticky top-0 z-20">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden w-9 h-9 -ml-1 inline-flex items-center justify-center rounded-lg text-stone-700 hover:bg-stone-100 cursor-pointer shrink-0"
            >
              <Menu className="w-5 h-5" strokeWidth={1.75} />
            </button>
            <span className="text-xs text-stone-500 hidden sm:inline">Super Admin</span>
            <span className="text-stone-300 hidden sm:inline">/</span>
            <h1 className="text-base sm:text-lg font-display font-bold text-stone-900 truncate">
              {navItems.find((n) => n.id === tab)?.label}
            </h1>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void loadData(true)}
              className="h-9 px-3 text-xs font-medium text-stone-700 bg-white border border-stone-300 rounded-lg hover:bg-stone-50 inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`}
                strokeWidth={1.75}
              />
              <span className="hidden sm:inline">Refresh</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 max-w-7xl w-full mx-auto space-y-5 min-w-0">
          {toast && (
            <div
              role="status"
              className="px-4 py-3 rounded-xl bg-stone-900 text-white text-xs sm:text-[13px] font-medium flex items-center justify-between gap-3"
            >
              <span className="min-w-0 break-words leading-relaxed">{toast}</span>
              <button
                type="button"
                onClick={() => setToast(null)}
                className="text-stone-400 hover:text-white cursor-pointer shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {loading || !data ? (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {[1, 2, 3, 4].map((i) => (
                  <div key={i} className="h-24 bg-white border border-[#E5E2DC] rounded-xl animate-pulse" />
                ))}
              </div>
              <div className="h-64 bg-white border border-[#E5E2DC] rounded-xl animate-pulse" />
            </div>
          ) : (
            <>
              {tab === 'overview' && (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                    {[
                      {
                        label: 'Registered Restaurants',
                        value: String(data.metrics.totalRestaurants),
                        sub: 'Total onboarded venues',
                      },
                      {
                        label: 'Active Subscriptions',
                        value: String(data.metrics.activeSubscriptions),
                        sub: 'Active accounts',
                      },
                      {
                        label: 'Expired / Suspended',
                        value: String(data.metrics.expiredSubscriptions),
                        sub: 'Paused accounts',
                      },
                      {
                        label: 'Subscription Revenue',
                        value: formatMoney(data.metrics.totalRevenue, 'INR'),
                        sub: `${data.metrics.openSupportTickets} open requests`,
                      },
                    ].map((kpi) => (
                      <div key={kpi.label} className="bg-white border border-[#E5E2DC] rounded-xl p-4 min-w-0">
                        <p className="text-xs font-medium text-stone-500 break-words">{kpi.label}</p>
                        <p className="mt-1.5 text-xl sm:text-2xl font-display font-bold text-stone-900 font-mono tabular-nums break-words">
                          {kpi.value}
                        </p>
                        <p className="mt-1 text-xs text-stone-500 break-words">{kpi.sub}</p>
                      </div>
                    ))}
                  </div>

                  {/* Prominent Registered Restaurants Showcase (Visible Immediately on Overview) */}
                  <section className="bg-white border border-[#E5E2DC] rounded-xl overflow-hidden min-w-0">
                    <div className="px-4 sm:px-5 py-4 border-b border-[#E5E2DC] flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0">
                        <h2 className="text-base sm:text-lg font-display font-bold text-stone-900">
                          Registered Restaurants ({data.restaurants.length})
                        </h2>
                        <p className="text-xs text-stone-500 mt-0.5">
                          Inspect owner contact, full address, table counts, QR codes, and signed table URLs.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setTab('restaurants')}
                        className="h-9 px-3.5 text-xs font-semibold text-stone-900 bg-white border border-stone-300 hover:bg-stone-50 rounded-lg shrink-0 cursor-pointer"
                      >
                        Manage All Restaurants
                      </button>
                    </div>

                    {data.restaurants.length === 0 ? (
                      <div className="p-10 text-center text-xs text-stone-500">
                        No restaurants registered yet.
                      </div>
                    ) : (
                      <div className="p-4 sm:p-5 grid grid-cols-1 md:grid-cols-2 gap-4">
                        {data.restaurants.map((r) => (
                          <div
                            key={r.id}
                            className="p-4 rounded-xl border border-[#E5E2DC] bg-[#F8F7F5]/55 hover:border-stone-400 transition-colors flex flex-col justify-between gap-3.5 min-w-0"
                          >
                            <div className="space-y-2.5 min-w-0">
                              <div className="flex items-start justify-between gap-3">
                                <div className="min-w-0">
                                  <button
                                    type="button"
                                    onClick={() => setInspectRestaurantId(r.id)}
                                    className="text-base font-display font-bold text-stone-900 hover:text-[#15803D] text-left break-words leading-snug cursor-pointer"
                                  >
                                    {r.name}
                                  </button>
                                  <p className="text-xs text-stone-500 mt-0.5 break-words">
                                    {r.restaurantType} · Code:{' '}
                                    <span className="font-mono font-semibold text-stone-700">{r.slug}</span>
                                  </p>
                                </div>
                                <span
                                  className={`text-xs font-semibold capitalize shrink-0 ${
                                    r.accountStatus === 'active'
                                      ? 'text-[#15803D]'
                                      : r.accountStatus === 'suspended'
                                        ? 'text-amber-700'
                                        : 'text-red-700'
                                  }`}
                                >
                                  {r.accountStatus}
                                </span>
                              </div>

                              <div className="space-y-1 text-xs text-stone-700">
                                <p className="flex items-center gap-1.5 min-w-0">
                                  <Users className="w-3.5 h-3.5 text-stone-400 shrink-0" strokeWidth={1.75} />
                                  <span className="font-medium text-stone-900 truncate">{r.ownerName}</span>
                                  <span className="text-stone-300">·</span>
                                  <span className="font-mono text-stone-700 truncate">
                                    {r.mobile || r.ownerMobile || '—'}
                                  </span>
                                </p>
                                <p className="flex items-center gap-1.5 min-w-0">
                                  <Mail className="w-3.5 h-3.5 text-stone-400 shrink-0" strokeWidth={1.75} />
                                  <span className="font-mono text-[11px] text-stone-600 truncate">
                                    {r.ownerEmail || r.email}
                                  </span>
                                </p>
                                {r.address && (
                                  <p className="flex items-start gap-1.5 min-w-0">
                                    <MapPin className="w-3.5 h-3.5 text-stone-400 shrink-0 mt-0.5" strokeWidth={1.75} />
                                    <span className="text-stone-600 leading-snug break-words line-clamp-2">
                                      {r.address}
                                    </span>
                                  </p>
                                )}
                              </div>
                            </div>

                            <div className="pt-3 border-t border-[#E5E2DC] flex flex-wrap items-center justify-between gap-2.5">
                              <div className="flex flex-wrap items-center gap-3 text-xs font-mono tabular-nums">
                                <span className="font-semibold text-stone-900">
                                  {r.tablesCount} tables
                                </span>
                                <span className="text-[#15803D] font-semibold">
                                  {r.activeNfcCount} QR/NFC
                                </span>
                                {r.subscription && (
                                  <span className="font-sans text-stone-500">
                                    {r.subscription.plan?.name || 'Plan'} ({r.subscription.daysRemaining}d)
                                  </span>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={() => setInspectRestaurantId(r.id)}
                                className="h-9 px-3.5 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-lg inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                              >
                                <QrCode className="w-3.5 h-3.5" strokeWidth={1.75} />
                                QR, Table URLs &amp; Manage
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>

                  <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                    <div className="lg:col-span-2 bg-white border border-[#E5E2DC] rounded-xl p-4 sm:p-5 min-w-0 flex flex-col">
                      {(() => {
                        const series = (data.revenueSeries || []).map((pt) => ({
                          ...pt,
                          displayLabel: pt.label || pt.month,
                          paymentsCount: pt.paymentsCount ?? (pt.revenue > 0 ? 1 : 0),
                        }));
                        const totalSixMonth = series.reduce((sum, pt) => sum + pt.revenue, 0);
                        const peakPoint = series.reduce(
                          (best, pt) => (pt.revenue > best.revenue ? pt : best),
                          series[0] || { displayLabel: '—', revenue: 0, paymentsCount: 0 },
                        );
                        const totalPaymentsCount = series.reduce((sum, pt) => sum + pt.paymentsCount, 0);
                        const formatCompactInr = (val: number) => {
                          if (val >= 100000) return `₹${(val / 100000).toFixed(1)}L`;
                          if (val >= 1000) return `₹${(val / 1000).toFixed(val % 1000 === 0 ? 0 : 1)}k`;
                          return `₹${val}`;
                        };

                        return (
                          <>
                            <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
                              <div className="min-w-0">
                                <h2 className="text-base font-display font-bold text-stone-900">
                                  Subscription Revenue Trend
                                </h2>
                                <p className="text-xs text-stone-500 mt-0.5">
                                  Last 6 months of verified subscription collections
                                </p>
                              </div>

                              <div className="inline-flex items-center p-0.5 bg-[#F2F0EC] rounded-lg border border-[#E5E2DC] shrink-0">
                                <button
                                  type="button"
                                  onClick={() => setRevenueChartType('area')}
                                  className={`h-7 px-2.5 text-[11px] font-semibold rounded-md cursor-pointer ${
                                    revenueChartType === 'area'
                                      ? 'bg-white text-stone-900 shadow-xs'
                                      : 'text-stone-600 hover:text-stone-900'
                                  }`}
                                >
                                  Trend
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setRevenueChartType('bar')}
                                  className={`h-7 px-2.5 text-[11px] font-semibold rounded-md cursor-pointer ${
                                    revenueChartType === 'bar'
                                      ? 'bg-white text-stone-900 shadow-xs'
                                      : 'text-stone-600 hover:text-stone-900'
                                  }`}
                                >
                                  Bars
                                </button>
                              </div>
                            </div>

                            <div className="grid grid-cols-3 gap-2.5 mb-4 p-3 rounded-lg bg-[#F8F7F5] border border-[#E5E2DC]/80">
                              <div className="min-w-0">
                                <p className="text-[11px] text-stone-500 truncate">6-Month Total</p>
                                <p className="text-xs sm:text-sm font-mono font-bold tabular-nums text-stone-900 mt-0.5 truncate">
                                  {formatMoney(totalSixMonth, 'INR')}
                                </p>
                              </div>
                              <div className="min-w-0 border-l border-[#E5E2DC] pl-2.5">
                                <p className="text-[11px] text-stone-500 truncate">Peak Month</p>
                                <p className="text-xs sm:text-sm font-mono font-bold tabular-nums text-[#15803D] mt-0.5 truncate">
                                  {peakPoint.revenue > 0 ? peakPoint.displayLabel : '—'}
                                </p>
                              </div>
                              <div className="min-w-0 border-l border-[#E5E2DC] pl-2.5">
                                <p className="text-[11px] text-stone-500 truncate">Verified Invoices</p>
                                <p className="text-xs sm:text-sm font-mono font-bold tabular-nums text-stone-900 mt-0.5">
                                  {totalPaymentsCount}
                                </p>
                              </div>
                            </div>

                            {series.length === 0 ? (
                              <p className="text-xs text-stone-500 py-14 text-center">
                                No verified subscription payments recorded yet.
                              </p>
                            ) : (
                              <div className="h-64 w-full min-w-0">
                                <ResponsiveContainer width="100%" height="100%">
                                  {revenueChartType === 'area' ? (
                                    <AreaChart
                                      data={series}
                                      margin={{ top: 10, right: 12, left: 0, bottom: 2 }}
                                    >
                                      <defs>
                                        <linearGradient id="tpSubRevenueGrad" x1="0" y1="0" x2="0" y2="1">
                                          <stop offset="5%" stopColor="#15803D" stopOpacity={0.28} />
                                          <stop offset="95%" stopColor="#15803D" stopOpacity={0.02} />
                                        </linearGradient>
                                      </defs>
                                      <CartesianGrid
                                        strokeDasharray="3 3"
                                        vertical={false}
                                        stroke="#E5E2DC"
                                      />
                                      <XAxis
                                        dataKey="displayLabel"
                                        axisLine={false}
                                        tickLine={false}
                                        tick={{ fontSize: 11, fill: '#57534E' }}
                                        dy={6}
                                      />
                                      <YAxis
                                        axisLine={false}
                                        tickLine={false}
                                        width={54}
                                        tickFormatter={formatCompactInr}
                                        tick={{ fontSize: 11, fill: '#57534E' }}
                                      />
                                      <Tooltip
                                        cursor={{ stroke: '#15803D', strokeWidth: 1, strokeDasharray: '4 4' }}
                                        content={({ active, payload }) => {
                                          if (!active || !payload?.length) return null;
                                          const row = payload[0].payload as {
                                            displayLabel: string;
                                            revenue: number;
                                            paymentsCount: number;
                                          };
                                          return (
                                            <div className="rounded-lg bg-stone-900 text-white px-3 py-2 text-xs shadow-lg border border-stone-800 space-y-0.5">
                                              <p className="text-stone-300 font-medium">{row.displayLabel}</p>
                                              <p className="font-mono font-bold text-sm text-green-400 tabular-nums">
                                                {formatMoney(row.revenue, 'INR')}
                                              </p>
                                              <p className="text-[11px] text-stone-400">
                                                {row.paymentsCount} verified{' '}
                                                {row.paymentsCount === 1 ? 'payment' : 'payments'}
                                              </p>
                                            </div>
                                          );
                                        }}
                                      />
                                      <Area
                                        type="monotone"
                                        dataKey="revenue"
                                        stroke="#15803D"
                                        strokeWidth={2.5}
                                        fill="url(#tpSubRevenueGrad)"
                                        dot={{ r: 3.5, fill: '#FFFFFF', stroke: '#15803D', strokeWidth: 2 }}
                                        activeDot={{ r: 5.5, fill: '#15803D', stroke: '#FFFFFF', strokeWidth: 2 }}
                                      />
                                    </AreaChart>
                                  ) : (
                                    <BarChart
                                      data={series}
                                      margin={{ top: 10, right: 12, left: 0, bottom: 2 }}
                                    >
                                      <CartesianGrid
                                        strokeDasharray="3 3"
                                        vertical={false}
                                        stroke="#E5E2DC"
                                      />
                                      <XAxis
                                        dataKey="displayLabel"
                                        axisLine={false}
                                        tickLine={false}
                                        tick={{ fontSize: 11, fill: '#57534E' }}
                                        dy={6}
                                      />
                                      <YAxis
                                        axisLine={false}
                                        tickLine={false}
                                        width={54}
                                        tickFormatter={formatCompactInr}
                                        tick={{ fontSize: 11, fill: '#57534E' }}
                                      />
                                      <Tooltip
                                        cursor={{ fill: '#F2F0EC' }}
                                        content={({ active, payload }) => {
                                          if (!active || !payload?.length) return null;
                                          const row = payload[0].payload as {
                                            displayLabel: string;
                                            revenue: number;
                                            paymentsCount: number;
                                          };
                                          return (
                                            <div className="rounded-lg bg-stone-900 text-white px-3 py-2 text-xs shadow-lg border border-stone-800 space-y-0.5">
                                              <p className="text-stone-300 font-medium">{row.displayLabel}</p>
                                              <p className="font-mono font-bold text-sm text-green-400 tabular-nums">
                                                {formatMoney(row.revenue, 'INR')}
                                              </p>
                                              <p className="text-[11px] text-stone-400">
                                                {row.paymentsCount} verified{' '}
                                                {row.paymentsCount === 1 ? 'payment' : 'payments'}
                                              </p>
                                            </div>
                                          );
                                        }}
                                      />
                                      <Bar
                                        dataKey="revenue"
                                        fill="#15803D"
                                        radius={[6, 6, 0, 0]}
                                        maxBarSize={36}
                                      />
                                    </BarChart>
                                  )}
                                </ResponsiveContainer>
                              </div>
                            )}
                          </>
                        );
                      })()}
                    </div>

                    <div className="bg-white border border-[#E5E2DC] rounded-xl p-4 sm:p-5 min-w-0">
                      <h2 className="text-base font-display font-bold text-stone-900 mb-2.5">
                        Platform &amp; NFC Summary
                      </h2>
                      <p className="text-xs sm:text-[13px] text-stone-600 leading-relaxed">
                        Manage restaurant profiles, addresses, table allocations, and NFC table URLs.
                        Private restaurant orders and sales remain strictly isolated.
                      </p>
                      <div className="mt-5 pt-4 border-t border-[#E5E2DC] space-y-2.5 text-xs">
                        <div className="flex justify-between gap-2">
                          <span className="text-stone-500">Total Active Tables</span>
                          <span className="font-mono tabular-nums font-semibold text-stone-900">
                            {data.metrics.totalActiveTables}
                          </span>
                        </div>
                        <div className="flex justify-between gap-2">
                          <span className="text-stone-500">Active NFC Tags</span>
                          <span className="font-mono tabular-nums font-semibold text-[#15803D]">
                            {data.metrics.totalActiveNfcTags}
                          </span>
                        </div>
                        <div className="flex justify-between gap-2">
                          <span className="text-stone-500">Admin Contact Phone</span>
                          <span className="font-mono tabular-nums font-semibold text-stone-900">
                            {data.platformSettings.supportPhone || '8962941437'}
                          </span>
                        </div>
                        <div className="flex justify-between gap-2 min-w-0">
                          <span className="text-stone-500 shrink-0">Admin Email</span>
                          <span className="font-mono font-semibold text-stone-900 truncate min-w-0">
                            {data.platformSettings.supportEmail}
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>
                </>
              )}

              {tab === 'restaurants' && (
                <div className="space-y-4 min-w-0 max-w-full">
                  <div className="bg-white border border-[#E5E2DC] rounded-xl p-4 sm:p-5 space-y-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0">
                        <h2 className="text-base sm:text-lg font-display font-bold text-stone-900">
                          Registered Restaurants ({filteredRestaurants.length} of {allRestaurants.length})
                        </h2>
                        <p className="text-xs text-stone-500 mt-0.5">
                          Full directory with owner contact, address, table allocation, subscription controls, and table QR/URLs.
                        </p>
                      </div>
                      <input
                        type="search"
                        aria-label="Search restaurants"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder="Search restaurant, code, owner, phone, address..."
                        className="h-10 px-3 text-xs border border-stone-300 rounded-lg w-full sm:w-80 bg-white text-stone-900 focus:border-[#15803D]"
                      />
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-[#E5E2DC]/70">
                      {(
                        [
                          { id: 'all', label: `All (${allRestaurants.length})` },
                          {
                            id: 'active',
                            label: `Active (${allRestaurants.filter((r) => r.accountStatus === 'active').length})`,
                          },
                          {
                            id: 'suspended',
                            label: `Suspended / Inactive (${allRestaurants.filter((r) => r.accountStatus !== 'active').length})`,
                          },
                          {
                            id: 'expiring',
                            label: `Expiring / Expired (${
                              allRestaurants.filter(
                                (r) =>
                                  !r.subscription ||
                                  r.subscription.status === 'expired' ||
                                  r.subscription.status === 'grace_period' ||
                                  r.subscription.daysRemaining <= 7,
                              ).length
                            })`,
                          },
                        ] as const
                      ).map((flt) => (
                        <button
                          key={flt.id}
                          type="button"
                          onClick={() => setRestaurantFilter(flt.id)}
                          className={`h-8 px-3 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                            restaurantFilter === flt.id
                              ? 'bg-stone-900 text-white border-stone-900'
                              : 'bg-white text-stone-700 border-stone-300 hover:bg-stone-50'
                          }`}
                        >
                          {flt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {filteredRestaurants.length === 0 ? (
                    <div className="bg-white border border-[#E5E2DC] rounded-xl p-10 text-center space-y-2">
                      <p className="text-sm font-medium text-stone-700">
                        {search || restaurantFilter !== 'all'
                          ? 'No restaurants match the selected filter or search query.'
                          : 'No restaurants registered yet.'}
                      </p>
                      {(search || restaurantFilter !== 'all') && (
                        <button
                          type="button"
                          onClick={() => {
                            setSearch('');
                            setRestaurantFilter('all');
                          }}
                          className="text-xs font-semibold text-[#15803D] hover:underline cursor-pointer"
                        >
                          Reset filters
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                      {filteredRestaurants.map((r) => {
                        const statusBusy = busyActionId === `status:${r.id}`;
                        const subBusy = Boolean(r.subscription && busyActionId === `sub:${r.subscription.id}`);
                        return (
                          <article
                            key={r.id}
                            className="bg-white border border-[#E5E2DC] rounded-xl p-5 flex flex-col justify-between gap-4 min-w-0"
                          >
                            <div className="space-y-4 min-w-0">
                              {/* Restaurant Header */}
                              <div className="flex items-start justify-between gap-3">
                                <div className="min-w-0">
                                  <button
                                    type="button"
                                    onClick={() => setInspectRestaurantId(r.id)}
                                    className="text-lg font-display font-bold text-stone-900 hover:text-[#15803D] text-left break-words leading-snug cursor-pointer"
                                  >
                                    {r.name}
                                  </button>
                                  <p className="text-xs text-stone-500 mt-0.5 break-words">
                                    {r.restaurantType} · Code:{' '}
                                    <span className="font-mono font-semibold text-stone-800">{r.slug}</span> · Joined{' '}
                                    {new Date(r.createdAt).toLocaleDateString()}
                                  </p>
                                </div>
                                <span
                                  className={`text-xs font-semibold capitalize shrink-0 ${
                                    r.accountStatus === 'active'
                                      ? 'text-[#15803D]'
                                      : r.accountStatus === 'suspended'
                                        ? 'text-amber-700'
                                        : 'text-red-700'
                                  }`}
                                >
                                  {r.accountStatus}
                                </span>
                              </div>

                              {/* Owner & Location Details */}
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs text-stone-700">
                                <div className="space-y-1 min-w-0">
                                  <p className="flex items-center gap-1.5 min-w-0">
                                    <Users className="w-3.5 h-3.5 text-[#15803D] shrink-0" strokeWidth={1.75} />
                                    <span className="font-semibold text-stone-900 truncate">{r.ownerName}</span>
                                  </p>
                                  <p className="flex items-center gap-1.5 min-w-0">
                                    <Phone className="w-3.5 h-3.5 text-[#15803D] shrink-0" strokeWidth={1.75} />
                                    <span className="font-mono text-stone-800 break-all">
                                      {r.mobile || r.ownerMobile || '—'}
                                    </span>
                                  </p>
                                  <p className="flex items-center gap-1.5 min-w-0">
                                    <Mail className="w-3.5 h-3.5 text-[#15803D] shrink-0" strokeWidth={1.75} />
                                    <span
                                      className="font-mono text-[11px] text-stone-600 truncate"
                                      title={r.ownerEmail || r.email}
                                    >
                                      {r.ownerEmail || r.email}
                                    </span>
                                  </p>
                                </div>
                                <div className="space-y-1 min-w-0">
                                  <p className="flex items-start gap-1.5 min-w-0">
                                    <MapPin className="w-3.5 h-3.5 text-[#15803D] shrink-0 mt-0.5" strokeWidth={1.75} />
                                    <span className="text-stone-700 leading-relaxed break-words">
                                      {r.address || 'Address not provided'}
                                    </span>
                                  </p>
                                  {r.gstin && (
                                    <p className="text-[11px] font-mono text-stone-500 pl-5 break-all">
                                      GSTIN: {r.gstin}
                                    </p>
                                  )}
                                </div>
                              </div>

                              {/* Tables & Subscription Controls Grid */}
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <div className="p-3 rounded-lg bg-[#F8F7F5] border border-[#E5E2DC] space-y-2">
                                  <div className="flex items-center justify-between gap-2 text-xs">
                                    <span className="font-semibold text-stone-700">Assigned Tables</span>
                                    <span className="font-mono tabular-nums font-semibold text-[#15803D]">
                                      {r.activeNfcCount}/{r.tablesCount} QR &amp; NFC
                                    </span>
                                  </div>
                                  <div className="flex items-center gap-1.5">
                                    <input
                                      type="number"
                                      min={0}
                                      max={200}
                                      aria-label={`Assigned tables for ${r.name}`}
                                      value={tableCountDrafts[r.id] ?? String(r.tablesCount)}
                                      onChange={(e) =>
                                        setTableCountDrafts((prev) => ({
                                          ...prev,
                                          [r.id]: e.target.value,
                                        }))
                                      }
                                      className="w-20 h-8 px-2.5 text-xs font-mono tabular-nums border border-stone-300 rounded-lg focus:border-[#15803D] bg-white text-stone-900"
                                    />
                                    <button
                                      type="button"
                                      disabled={updatingTablesId === r.id}
                                      onClick={() => void handleSetRestaurantTables(r.id, r.name)}
                                      className="h-8 px-3 text-[11px] font-semibold bg-stone-900 hover:bg-stone-800 text-white rounded-lg disabled:opacity-50 cursor-pointer whitespace-nowrap"
                                    >
                                      {updatingTablesId === r.id ? 'Saving...' : 'Update Tables'}
                                    </button>
                                  </div>
                                </div>

                                <div className="p-3 rounded-lg bg-[#F8F7F5] border border-[#E5E2DC] space-y-2">
                                  <div className="flex items-center justify-between gap-2 text-xs">
                                    <span className="font-semibold text-stone-700">Subscription</span>
                                    {r.subscription ? (
                                      <span
                                        className={`font-semibold capitalize ${
                                          r.subscription.status === 'expired'
                                            ? 'text-red-700'
                                            : 'text-[#15803D]'
                                        }`}
                                      >
                                        {r.subscription.status}
                                      </span>
                                    ) : (
                                      <span className="text-stone-400">None</span>
                                    )}
                                  </div>
                                  {r.subscription ? (
                                    <div className="space-y-1.5">
                                      <p className="text-[11px] text-stone-600 font-mono tabular-nums">
                                        <span className="font-sans font-medium text-stone-900">
                                          {r.subscription.plan?.name || 'Custom'}
                                        </span>{' '}
                                        · Exp {new Date(r.subscription.endsAt).toLocaleDateString()} (
                                        {r.subscription.daysRemaining}d)
                                      </p>
                                      <div className="flex items-center gap-1.5">
                                        <button
                                          type="button"
                                          disabled={subBusy}
                                          onClick={() =>
                                            void handleSubscriptionAction(r.subscription!.id, {
                                              extendDays: 30,
                                              status: 'active',
                                            })
                                          }
                                          className="h-7 px-2.5 text-[11px] font-medium bg-white border border-stone-300 text-stone-800 rounded-lg hover:bg-stone-50 disabled:opacity-50 cursor-pointer"
                                        >
                                          +30 Days
                                        </button>
                                        <button
                                          type="button"
                                          disabled={subBusy}
                                          onClick={() => setConfirmAction({ type: 'expire', restaurant: r })}
                                          className="h-7 px-2.5 text-[11px] font-medium bg-white border border-red-200 text-red-700 rounded-lg hover:bg-red-50 disabled:opacity-50 cursor-pointer"
                                        >
                                          Expire
                                        </button>
                                      </div>
                                    </div>
                                  ) : (
                                    <p className="text-[11px] text-stone-400">No active subscription plan.</p>
                                  )}
                                </div>
                              </div>

                              {/* Admin Feature Toggles: Restaurant Table/URL Control & Subscription Check */}
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                {(() => {
                                  const tableCtrlOn = Boolean(r.allowRestaurantTableControl);
                                  const subReqOn = r.subscriptionRequired !== false;
                                  const tableCtrlBusy = busyActionId === `ctrl-table:${r.id}`;
                                  const subCtrlBusy = busyActionId === `ctrl-sub:${r.id}`;
                                  return (
                                    <>
                                      <div className="px-3 py-2.5 rounded-lg bg-[#F8F7F5] border border-[#E5E2DC] flex items-center justify-between gap-2">
                                        <div className="min-w-0">
                                          <p className="text-[11px] font-semibold text-stone-900 truncate">
                                            Table &amp; URL Control
                                          </p>
                                          <p className="text-[10px] text-stone-500 truncate">
                                            {tableCtrlOn ? 'Restaurant can add/remove' : 'Admin only'}
                                          </p>
                                        </div>
                                        <button
                                          type="button"
                                          disabled={tableCtrlBusy}
                                          onClick={() =>
                                            void handleToggleRestaurantControl(r, {
                                              allowRestaurantTableControl: !tableCtrlOn,
                                            })
                                          }
                                          className={`h-7 px-2.5 text-[11px] font-bold rounded-md border shrink-0 disabled:opacity-50 cursor-pointer transition-colors ${
                                            tableCtrlOn
                                              ? 'bg-[#15803D] border-[#15803D] text-white hover:bg-[#166534]'
                                              : 'bg-white border-stone-300 text-stone-700 hover:bg-stone-100'
                                          }`}
                                        >
                                          {tableCtrlBusy ? '...' : tableCtrlOn ? 'ON' : 'OFF'}
                                        </button>
                                      </div>

                                      <div className="px-3 py-2.5 rounded-lg bg-[#F8F7F5] border border-[#E5E2DC] flex items-center justify-between gap-2">
                                        <div className="min-w-0">
                                          <p className="text-[11px] font-semibold text-stone-900 truncate">
                                            Subscription Check
                                          </p>
                                          <p className="text-[10px] text-stone-500 truncate">
                                            {subReqOn ? 'Plan expiry enforced' : 'Bypassed (Free Access)'}
                                          </p>
                                        </div>
                                        <button
                                          type="button"
                                          disabled={subCtrlBusy}
                                          onClick={() =>
                                            void handleToggleRestaurantControl(r, {
                                              subscriptionRequired: !subReqOn,
                                            })
                                          }
                                          className={`h-7 px-2.5 text-[11px] font-bold rounded-md border shrink-0 disabled:opacity-50 cursor-pointer transition-colors ${
                                            subReqOn
                                              ? 'bg-stone-900 border-stone-900 text-white hover:bg-stone-800'
                                              : 'bg-amber-50 border-amber-300 text-amber-800 hover:bg-amber-100'
                                          }`}
                                        >
                                          {subCtrlBusy ? '...' : subReqOn ? 'ON' : 'OFF'}
                                        </button>
                                      </div>
                                    </>
                                  );
                                })()}
                              </div>
                            </div>

                            {/* Primary Footer Actions */}
                            <div className="pt-3 border-t border-[#E5E2DC] flex flex-wrap items-center justify-between gap-2">
                              <button
                                type="button"
                                onClick={() => setInspectRestaurantId(r.id)}
                                className="h-9 px-4 text-xs font-semibold bg-[#15803D] text-white rounded-lg hover:bg-[#166534] inline-flex items-center gap-1.5 cursor-pointer"
                              >
                                <QrCode className="w-3.5 h-3.5" strokeWidth={1.75} />
                                QR Codes, Table URLs &amp; Info
                              </button>

                              {r.accountStatus !== 'active' ? (
                                <button
                                  type="button"
                                  disabled={statusBusy}
                                  onClick={() => void handleRestaurantStatus(r.id, 'active')}
                                  className="h-9 px-3.5 text-xs font-semibold bg-stone-900 text-white rounded-lg hover:bg-stone-800 disabled:opacity-50 cursor-pointer"
                                >
                                  {statusBusy ? 'Saving...' : 'Activate Account'}
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  disabled={statusBusy}
                                  onClick={() => setConfirmAction({ type: 'suspend', restaurant: r })}
                                  className="h-9 px-3.5 text-xs font-medium border border-amber-300 text-amber-800 bg-white rounded-lg hover:bg-amber-50 disabled:opacity-50 cursor-pointer"
                                >
                                  Suspend Account
                                </button>
                              )}
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {tab === 'users' && (
                <div className="space-y-4 min-w-0 max-w-full">
                  <div className="bg-white border border-[#E5E2DC] rounded-xl p-4 sm:p-5 space-y-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0">
                        <h2 className="text-base sm:text-lg font-display font-bold text-stone-900">
                          All Registered Users ({filteredUsers.length} of {allUsers.length})
                        </h2>
                        <p className="text-xs text-stone-500 mt-0.5">
                          Complete list of every Super Admin, Restaurant Owner, and Staff account across Resturant - Hub.
                        </p>
                      </div>
                      <input
                        type="search"
                        aria-label="Search users"
                        value={userSearch}
                        onChange={(e) => setUserSearch(e.target.value)}
                        placeholder="Search name, email, phone, role, restaurant..."
                        className="h-10 px-3 text-xs border border-stone-300 rounded-lg w-full sm:w-80 bg-white text-stone-900 focus:border-[#15803D]"
                      />
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-[#E5E2DC]/70">
                      {(
                        [
                          { id: 'all', label: `All Users (${allUsers.length})` },
                          {
                            id: 'owner',
                            label: `Owners (${allUsers.filter((u) => u.globalRole === 'owner').length})`,
                          },
                          {
                            id: 'staff',
                            label: `Staff (${allUsers.filter((u) => u.globalRole === 'staff').length})`,
                          },
                          {
                            id: 'super_admin',
                            label: `Admins (${allUsers.filter((u) => u.globalRole === 'super_admin').length})`,
                          },
                        ] as const
                      ).map((flt) => (
                        <button
                          key={flt.id}
                          type="button"
                          onClick={() => setUserRoleFilter(flt.id)}
                          className={`h-8 px-3 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                            userRoleFilter === flt.id
                              ? 'bg-stone-900 text-white border-stone-900'
                              : 'bg-white text-stone-700 border-stone-300 hover:bg-stone-50'
                          }`}
                        >
                          {flt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {filteredUsers.length === 0 ? (
                    <div className="bg-white border border-[#E5E2DC] rounded-xl p-10 text-center space-y-2">
                      <p className="text-sm font-medium text-stone-700">
                        {userSearch || userRoleFilter !== 'all'
                          ? 'No users match the selected filter or search query.'
                          : 'No users registered yet.'}
                      </p>
                      {(userSearch || userRoleFilter !== 'all') && (
                        <button
                          type="button"
                          onClick={() => {
                            setUserSearch('');
                            setUserRoleFilter('all');
                          }}
                          className="text-xs font-semibold text-[#15803D] hover:underline cursor-pointer"
                        >
                          Reset filters
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                      {filteredUsers.map((u) => {
                        const userBusy = busyActionId === `user:${u.id}`;
                        return (
                          <article
                            key={u.id}
                            className="bg-white border border-[#E5E2DC] rounded-xl p-4 sm:p-5 flex flex-col justify-between gap-4 min-w-0"
                          >
                            <div className="space-y-3 min-w-0">
                              <div className="flex items-start justify-between gap-2.5">
                                <div className="min-w-0">
                                  <h3 className="text-base font-display font-bold text-stone-900 break-words leading-snug">
                                    {u.fullName}
                                  </h3>
                                  <p className="text-xs font-semibold text-[#15803D] mt-0.5">
                                    {u.roleLabel}
                                  </p>
                                </div>
                                <span
                                  className={`text-xs font-semibold shrink-0 ${
                                    u.isActive ? 'text-[#15803D]' : 'text-red-700'
                                  }`}
                                >
                                  {u.isActive ? 'Active' : 'Disabled'}
                                </span>
                              </div>

                              <div className="space-y-1.5 text-xs text-stone-700">
                                <p className="flex items-center gap-1.5 min-w-0">
                                  <Mail className="w-3.5 h-3.5 text-stone-400 shrink-0" strokeWidth={1.75} />
                                  <span className="font-mono text-[11px] text-stone-800 truncate" title={u.email}>
                                    {u.email}
                                  </span>
                                </p>
                                <p className="flex items-center gap-1.5 min-w-0">
                                  <Phone className="w-3.5 h-3.5 text-stone-400 shrink-0" strokeWidth={1.75} />
                                  <span className="font-mono text-stone-700 break-all">
                                    {u.mobile || '—'}
                                  </span>
                                </p>
                              </div>

                              <div className="p-3 rounded-lg bg-[#F8F7F5] border border-[#E5E2DC] space-y-1.5 text-xs">
                                <p className="text-[11px] font-semibold text-stone-600">
                                  Linked Restaurant{u.restaurants.length === 1 ? '' : 's'}
                                </p>
                                {u.restaurants.length === 0 ? (
                                  <p className="text-[11px] text-stone-500">
                                    {u.globalRole === 'super_admin'
                                      ? 'Platform-wide Super Admin access'
                                      : 'No restaurant linked'}
                                  </p>
                                ) : (
                                  <div className="space-y-1">
                                    {u.restaurants.map((rest) => (
                                      <button
                                        key={`${u.id}-${rest.id}`}
                                        type="button"
                                        onClick={() => setInspectRestaurantId(rest.id)}
                                        className="w-full text-left flex items-center justify-between gap-2 text-xs text-stone-900 hover:text-[#15803D] cursor-pointer"
                                      >
                                        <span className="font-medium truncate">{rest.name}</span>
                                        <span className="font-mono text-[10px] text-stone-500 shrink-0">
                                          {rest.roleLabel}
                                        </span>
                                      </button>
                                    ))}
                                  </div>
                                )}
                              </div>
                            </div>

                            <div className="pt-3 border-t border-[#E5E2DC] flex items-center justify-between gap-2 text-[11px] text-stone-500">
                              <div className="font-mono tabular-nums min-w-0 truncate">
                                Joined {new Date(u.createdAt).toLocaleDateString()} ·{' '}
                                {u.hasPassword ? 'Password' : 'Google'}
                              </div>
                              {u.globalRole !== 'super_admin' && (
                                <button
                                  type="button"
                                  disabled={userBusy}
                                  onClick={() => void handleToggleUserStatus(u, !u.isActive)}
                                  className={`h-8 px-3 text-[11px] font-semibold rounded-lg border shrink-0 disabled:opacity-50 cursor-pointer ${
                                    u.isActive
                                      ? 'border-red-200 text-red-700 bg-white hover:bg-red-50'
                                      : 'border-[#15803D] text-white bg-[#15803D] hover:bg-[#166534]'
                                  }`}
                                >
                                  {userBusy ? 'Saving...' : u.isActive ? 'Disable' : 'Activate'}
                                </button>
                              )}
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {tab === 'plans' && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <h2 className="text-sm font-display font-bold text-stone-900">
                      Subscription Plans ({data.plans.length})
                    </h2>
                    <button
                      type="button"
                      onClick={() => setShowPlanModal(true)}
                      className="h-9 px-3.5 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" strokeWidth={2} />
                      Create Plan
                    </button>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                    {data.plans.map((p) => (
                      <div key={p.id} className="bg-white border border-[#E5E2DC] rounded-xl p-5">
                        <p className="text-xs text-stone-500 capitalize font-mono tabular-nums">
                          {p.billingCycle.replace('_', '-')} · {p.durationDays} days
                        </p>
                        <h3 className="mt-1 text-base font-display font-bold text-stone-900">{p.name}</h3>
                        <p className="mt-2 text-2xl font-mono font-bold tabular-nums text-stone-900">
                          {formatMoney(p.price, p.currency)}
                        </p>
                        <div className="mt-4 pt-3 border-t border-[#E5E2DC] space-y-1.5 text-xs text-stone-600 font-mono tabular-nums">
                          <p>Trial: {p.trialDays} days</p>
                          <p>Tables limit: {p.maxTables}</p>
                          <p>Staff limit: {p.maxStaff}</p>
                          <p>Menu items limit: {p.maxMenuItems}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {tab === 'payments' && (
                <div className="bg-white border border-[#E5E2DC] rounded-xl overflow-hidden">
                  <div className="p-4 border-b border-[#E5E2DC]">
                    <h2 className="text-sm font-display font-bold text-stone-900">
                      Verified Subscription Payments ({data.payments.length})
                    </h2>
                  </div>
                  {data.payments.length === 0 ? (
                    <div className="p-10 text-center text-xs text-stone-500">
                      No subscription payments recorded yet.
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-[#F2F0EC] border-b border-[#E5E2DC] text-stone-600">
                          <tr>
                            <th className="py-3 px-4 font-medium">Reference</th>
                            <th className="py-3 px-4 font-medium">Restaurant</th>
                            <th className="py-3 px-4 font-medium">Plan</th>
                            <th className="py-3 px-4 font-medium">Gateway</th>
                            <th className="py-3 px-4 font-medium text-right">Amount</th>
                            <th className="py-3 px-4 font-medium">Status</th>
                            <th className="py-3 px-4 font-medium">Date</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#E5E2DC]/70">
                          {data.payments.map((pay) => (
                            <tr key={pay.id} className="hover:bg-[#F8F7F5]/60">
                              <td className="py-3 px-4 font-mono text-stone-800">{pay.gatewayPaymentId}</td>
                              <td className="py-3 px-4 font-medium text-stone-900">{pay.restaurantName}</td>
                              <td className="py-3 px-4 text-stone-600">{pay.planName}</td>
                              <td className="py-3 px-4 uppercase text-stone-600">{pay.gateway}</td>
                              <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-stone-900">
                                {formatMoney(pay.amount, pay.currency)}
                              </td>
                              <td className="py-3 px-4 font-semibold text-[#15803D] capitalize">
                                {pay.status}
                              </td>
                              <td className="py-3 px-4 text-stone-500 whitespace-nowrap">
                                {formatDateTime(pay.createdAt)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              {tab === 'support' && (
                <div className="space-y-4">
                  <h2 className="text-sm font-display font-bold text-stone-900">
                    Restaurant Support Requests ({data.supportTickets.length})
                  </h2>
                  {data.supportTickets.length === 0 ? (
                    <div className="bg-white border border-[#E5E2DC] rounded-xl p-10 text-center text-xs text-stone-500">
                      No support requests at this time.
                    </div>
                  ) : (
                    data.supportTickets.map((t) => {
                      const resolving = resolvingTicketId === t.id;
                      return (
                        <div key={t.id} className="bg-white border border-[#E5E2DC] rounded-xl p-5 space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <p className="text-xs text-stone-500">
                                {t.restaurantName} · Priority: {t.priority} · {formatDateTime(t.createdAt)}
                              </p>
                              <h3 className="text-sm font-display font-bold text-stone-900 mt-0.5">
                                {t.subject}
                              </h3>
                            </div>
                            <span
                              className={`text-xs font-semibold capitalize ${
                                t.status === 'resolved' ? 'text-[#15803D]' : 'text-amber-700'
                              }`}
                            >
                              {t.status.replace('_', ' ')}
                            </span>
                          </div>
                          <p className="text-sm text-stone-600">{t.message}</p>
                          {t.adminReply && (
                            <div className="p-3 rounded-lg bg-[#F8F7F5] border border-[#E5E2DC] text-xs text-stone-700">
                              <span className="font-semibold text-stone-900">Reply: </span>
                              {t.adminReply}
                            </div>
                          )}
                          {t.status !== 'resolved' && (
                            <div className="flex flex-col sm:flex-row gap-2 pt-2">
                              <input
                                type="text"
                                aria-label={`Reply to ${t.restaurantName}`}
                                value={replyDrafts[t.id] || ''}
                                onChange={(e) =>
                                  setReplyDrafts((prev) => ({ ...prev, [t.id]: e.target.value }))
                                }
                                placeholder="Write response to restaurant owner..."
                                className="flex-1 h-9 px-3 text-xs text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
                              />
                              <button
                                type="button"
                                disabled={resolving}
                                onClick={() => void handleResolveTicket(t.id, 'resolved')}
                                className="h-9 px-4 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-lg inline-flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer shrink-0"
                              >
                                {resolving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                                Reply &amp; Resolve
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              )}

              {tab === 'settings' && settingsDraft && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  <form
                    onSubmit={handleSaveSettings}
                    className="bg-white border border-[#E5E2DC] rounded-xl p-5 sm:p-6 space-y-4"
                  >
                    <h2 className="text-sm font-display font-bold text-stone-900">
                      Platform Configuration
                    </h2>
                    <div>
                      <label htmlFor="set-platform-name" className="block text-xs font-medium text-stone-700 mb-1">
                        Platform Name
                      </label>
                      <input
                        id="set-platform-name"
                        required
                        value={settingsDraft.platformName}
                        onChange={(e) =>
                          setSettingsDraft({ ...settingsDraft, platformName: e.target.value })
                        }
                        className="w-full h-10 px-3 text-sm text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="set-trial-days" className="block text-xs font-medium text-stone-700 mb-1">
                          Default Trial (days)
                        </label>
                        <input
                          id="set-trial-days"
                          type="number"
                          min={0}
                          value={settingsDraft.defaultTrialDays}
                          onChange={(e) =>
                            setSettingsDraft({
                              ...settingsDraft,
                              defaultTrialDays: Number(e.target.value),
                            })
                          }
                          className="w-full h-10 px-3 text-sm font-mono tabular-nums text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
                        />
                      </div>
                      <div>
                        <label htmlFor="set-grace-days" className="block text-xs font-medium text-stone-700 mb-1">
                          Grace Period (days)
                        </label>
                        <input
                          id="set-grace-days"
                          type="number"
                          min={0}
                          value={settingsDraft.defaultGraceDays}
                          onChange={(e) =>
                            setSettingsDraft({
                              ...settingsDraft,
                              defaultGraceDays: Number(e.target.value),
                            })
                          }
                          className="w-full h-10 px-3 text-sm font-mono tabular-nums text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
                        />
                      </div>
                    </div>
                    <div>
                      <label htmlFor="set-admin-email" className="block text-xs font-medium text-stone-700 mb-1">
                        Admin Email (Table Requests)
                      </label>
                      <input
                        id="set-admin-email"
                        type="email"
                        required
                        value={settingsDraft.supportEmail}
                        onChange={(e) =>
                          setSettingsDraft({ ...settingsDraft, supportEmail: e.target.value })
                        }
                        className="w-full h-10 px-3 text-sm text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
                      />
                    </div>
                    <div>
                      <label htmlFor="set-admin-phone" className="block text-xs font-medium text-stone-700 mb-1">
                        Admin Phone / SMS Number
                      </label>
                      <input
                        id="set-admin-phone"
                        type="tel"
                        value={settingsDraft.supportPhone || ''}
                        onChange={(e) =>
                          setSettingsDraft({ ...settingsDraft, supportPhone: e.target.value })
                        }
                        className="w-full h-10 px-3 text-sm text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
                      />
                    </div>
                    <label className="flex items-center gap-2 text-xs text-stone-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={settingsDraft.allowSelfRegistration}
                        onChange={(e) =>
                          setSettingsDraft({
                            ...settingsDraft,
                            allowSelfRegistration: e.target.checked,
                          })
                        }
                        className="w-4 h-4 rounded border-stone-300 accent-[#15803D]"
                      />
                      Allow new restaurant self-registration
                    </label>
                    <button
                      type="submit"
                      disabled={savingSettings}
                      className="h-9 px-4 text-xs font-semibold text-white bg-stone-900 hover:bg-stone-800 rounded-lg inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                    >
                      {savingSettings && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      Save Settings
                    </button>
                  </form>

                  <div className="bg-white border border-[#E5E2DC] rounded-xl p-5 sm:p-6 space-y-4">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-sm font-display font-bold text-stone-900 inline-flex items-center gap-2">
                        <Database className="w-4 h-4 text-[#15803D]" strokeWidth={1.75} />
                        Cloud Sync &amp; Account
                      </h2>
                      <button
                        type="button"
                        disabled={checkingFirebase}
                        onClick={() => void loadFirebaseDiagnostics()}
                        className="text-xs font-semibold text-[#15803D] hover:underline disabled:opacity-50 cursor-pointer"
                      >
                        {checkingFirebase ? 'Checking...' : 'Refresh'}
                      </button>
                    </div>
                    <div className="space-y-2 text-xs text-stone-600">
                      <p>
                        Sync Status:{' '}
                        <span className="font-semibold text-[#15803D] capitalize">
                          {connectionState === 'connected' ? 'Connected' : connectionState}
                        </span>
                      </p>
                      <p>
                        Data Protection:{' '}
                        <span className="font-semibold text-stone-900">
                          {firebaseHealth?.rulesDeployed ? 'Active' : 'Enabled'}
                        </span>
                      </p>
                    </div>
                    <p className="text-xs text-stone-600 bg-[#F8F7F5] border border-[#E5E2DC] rounded-lg p-3 leading-relaxed">
                      Cloud backup keeps restaurant settings and activity safely synced across devices.
                    </p>

                    <div className="pt-3 border-t border-[#E5E2DC] flex flex-wrap items-center justify-between gap-2">
                      {firebaseUser ? (
                        <>
                          <span className="text-xs text-stone-700">
                            Connected as <strong>{firebaseUser.email}</strong>
                          </span>
                          <button
                            type="button"
                            onClick={() => void signOutFirebase()}
                            className="h-9 px-3 text-xs font-semibold text-stone-800 border border-stone-300 rounded-lg hover:bg-stone-50 cursor-pointer"
                          >
                            Disconnect
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          disabled={signingIn}
                          onClick={() => void signInWithGoogle()}
                          className="h-9 px-4 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] disabled:opacity-50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          {signingIn && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          {signingIn ? 'Connecting...' : 'Connect Google Account'}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {tab === 'audit' && (
                <div className="bg-white border border-[#E5E2DC] rounded-xl overflow-hidden">
                  <div className="p-4 border-b border-[#E5E2DC]">
                    <h2 className="text-sm font-display font-bold text-stone-900">
                      Platform Security &amp; Audit Trail ({data.auditLogs.length})
                    </h2>
                  </div>
                  {data.auditLogs.length === 0 ? (
                    <div className="p-10 text-center text-xs text-stone-500">
                      No audit events recorded yet.
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-[#F2F0EC] border-b border-[#E5E2DC] text-stone-600">
                          <tr>
                            <th className="py-3 px-4 font-medium">Timestamp</th>
                            <th className="py-3 px-4 font-medium">Actor</th>
                            <th className="py-3 px-4 font-medium">Action</th>
                            <th className="py-3 px-4 font-medium">Entity</th>
                            <th className="py-3 px-4 font-medium">Details</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#E5E2DC]/70">
                          {data.auditLogs.map((log) => (
                            <tr key={log.id} className="hover:bg-[#F8F7F5]/60">
                              <td className="py-2.5 px-4 font-mono text-stone-500 whitespace-nowrap">
                                {formatDateTime(log.createdAt)}
                              </td>
                              <td className="py-2.5 px-4 font-medium text-stone-900">{log.actorLabel}</td>
                              <td className="py-2.5 px-4 font-mono text-stone-800">{log.action}</td>
                              <td className="py-2.5 px-4 text-stone-600">{log.entityType}</td>
                              <td className="py-2.5 px-4 font-mono text-[11px] text-stone-500 max-w-md truncate">
                                {JSON.stringify(log.details)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </main>
      </div>

      {/* Create Subscription Plan Modal */}
      <ModalShell
        open={showPlanModal}
        onClose={() => !creatingPlan && setShowPlanModal(false)}
        title="Create Subscription Plan"
        subtitle="Define billing cycle, duration, and venue limits"
        maxWidthClass="max-w-lg"
      >
        <form onSubmit={handleCreatePlan} className="p-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2">
              <label htmlFor="plan-name" className="block text-xs font-medium text-stone-700 mb-1">
                Plan Name
              </label>
              <input
                id="plan-name"
                required
                value={planName}
                onChange={(e) => setPlanName(e.target.value)}
                className="w-full h-10 px-3 text-sm text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>
            <div>
              <label htmlFor="plan-cycle" className="block text-xs font-medium text-stone-700 mb-1">
                Billing Cycle
              </label>
              <select
                id="plan-cycle"
                value={planCycle}
                onChange={(e) => setPlanCycle(e.target.value as BillingCycle)}
                className="w-full h-10 px-3 text-sm text-stone-900 border border-stone-300 rounded-lg bg-white"
              >
                <option value="monthly">Monthly</option>
                <option value="quarterly">Quarterly</option>
                <option value="half_yearly">Half-Yearly</option>
                <option value="yearly">Yearly</option>
                <option value="custom">Custom</option>
              </select>
            </div>
            <div>
              <label htmlFor="plan-price" className="block text-xs font-medium text-stone-700 mb-1">
                Price (INR)
              </label>
              <input
                id="plan-price"
                type="number"
                min={0}
                required
                value={planPrice}
                onChange={(e) => setPlanPrice(e.target.value)}
                className="w-full h-10 px-3 text-sm font-mono tabular-nums text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>
            <div>
              <label htmlFor="plan-duration" className="block text-xs font-medium text-stone-700 mb-1">
                Duration (days)
              </label>
              <input
                id="plan-duration"
                type="number"
                min={1}
                required
                value={planDuration}
                onChange={(e) => setPlanDuration(e.target.value)}
                className="w-full h-10 px-3 text-sm font-mono tabular-nums text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>
            <div>
              <label htmlFor="plan-trial" className="block text-xs font-medium text-stone-700 mb-1">
                Trial (days)
              </label>
              <input
                id="plan-trial"
                type="number"
                min={0}
                required
                value={planTrial}
                onChange={(e) => setPlanTrial(e.target.value)}
                className="w-full h-10 px-3 text-sm font-mono tabular-nums text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>
            <div>
              <label htmlFor="plan-tables" className="block text-xs font-medium text-stone-700 mb-1">
                Max Tables
              </label>
              <input
                id="plan-tables"
                type="number"
                min={1}
                required
                value={planMaxTables}
                onChange={(e) => setPlanMaxTables(e.target.value)}
                className="w-full h-10 px-3 text-sm font-mono tabular-nums text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>
            <div>
              <label htmlFor="plan-staff" className="block text-xs font-medium text-stone-700 mb-1">
                Max Staff
              </label>
              <input
                id="plan-staff"
                type="number"
                min={1}
                required
                value={planMaxStaff}
                onChange={(e) => setPlanMaxStaff(e.target.value)}
                className="w-full h-10 px-3 text-sm font-mono tabular-nums text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="plan-items" className="block text-xs font-medium text-stone-700 mb-1">
                Max Menu Items
              </label>
              <input
                id="plan-items"
                type="number"
                min={1}
                required
                value={planMaxItems}
                onChange={(e) => setPlanMaxItems(e.target.value)}
                className="w-full h-10 px-3 text-sm font-mono tabular-nums text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="plan-features" className="block text-xs font-medium text-stone-700 mb-1">
                Features (comma-separated)
              </label>
              <input
                id="plan-features"
                value={planFeatures}
                onChange={(e) => setPlanFeatures(e.target.value)}
                className="w-full h-10 px-3 text-sm text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-[#E5E2DC]">
            <button
              type="button"
              disabled={creatingPlan}
              onClick={() => setShowPlanModal(false)}
              className="h-9 px-3.5 text-xs font-medium text-stone-700 border border-stone-300 hover:bg-stone-50 rounded-lg disabled:opacity-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creatingPlan}
              className="h-9 px-4 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-lg inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              {creatingPlan && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Save Plan
            </button>
          </div>
        </form>
      </ModalShell>

      {/* Destructive Action Confirmation */}
      <ConfirmDialog
        open={Boolean(confirmAction)}
        title={
          confirmAction?.type === 'suspend'
            ? 'Suspend Restaurant Account?'
            : 'Expire Restaurant Subscription?'
        }
        description={
          confirmAction?.type === 'suspend'
            ? `${confirmAction.restaurant.name} will lose workspace access until you reactivate it.`
            : confirmAction
              ? `Marking ${confirmAction.restaurant.name}'s subscription as expired will immediately lock active ordering until renewed.`
              : ''
        }
        confirmLabel={confirmAction?.type === 'suspend' ? 'Suspend Account' : 'Expire Subscription'}
        loading={Boolean(busyActionId)}
        onConfirm={() => {
          if (!confirmAction) return;
          if (confirmAction.type === 'suspend') {
            return handleRestaurantStatus(confirmAction.restaurant.id, 'suspended');
          }
          if (confirmAction.restaurant.subscription) {
            return handleSubscriptionAction(confirmAction.restaurant.subscription.id, {
              status: 'expired',
            });
          }
        }}
        onCancel={() => setConfirmAction(null)}
      />

      {inspectRestaurantId && (
        <AdminRestaurantDetailModal
          restaurantId={inspectRestaurantId}
          onClose={() => setInspectRestaurantId(null)}
          onNavigate={onNavigate}
          onUpdated={() => loadData()}
          onNotify={showNotice}
        />
      )}
    </div>
  );
}
