import {
  ArrowLeft,
  BellRing,
  CheckCircle2,
  Clock,
  Loader2,
  Minus,
  Plus,
  Receipt,
  Search,
  ShieldAlert,
  ShoppingBag,
  Star,
  Utensils,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch } from '../lib/api';
import { formatMoney } from '../lib/exporters';
import type { Bill, MenuCategory, MenuItem, Order, PaymentMethod } from '../types/saas';
import { ModalShell } from './ui/DialogShell';

interface PublicMenuResponse {
  restaurant: {
    id: string;
    slug: string;
    name: string;
    restaurantType: string;
    address: string;
    mobile: string;
    logoUrl: string;
    coverImageUrl: string;
    description: string;
    openingHours: string;
    currency: string;
    selfOrderingEnabled: boolean;
  };
  table: {
    id: string;
    tableNumber: string;
    label: string;
    capacity: number;
    status: string;
  };
  taxSummary: {
    taxLabel: string;
    cgstPercent: number;
    sgstPercent: number;
    serviceChargePercent: number;
    enabledPaymentMethods: PaymentMethod[];
  } | null;
  categories: MenuCategory[];
  items: MenuItem[];
  orders: Order[];
  bill: Bill | null;
  runningBillPreview: {
    subtotal: number;
    cgstAmount: number;
    sgstAmount: number;
    taxAmount: number;
    serviceChargeAmount: number;
    roundOff: number;
    grandTotal: number;
  } | null;
}

interface CartEntry {
  key: string;
  menuItem: MenuItem;
  variantId: string | null;
  variantName: string | null;
  addonIds: string[];
  addonNames: string[];
  unitTotal: number;
  quantity: number;
  instructions: string;
}

interface CustomerMenuPageProps {
  slug: string;
  tableNumber: string;
  tableKey: string;
  invalidUrlReason?: string | null;
  onNavigate: (path: string) => void;
  onBack?: () => void;
}

export function CustomerMenuPage({
  slug,
  tableNumber,
  tableKey,
  invalidUrlReason = null,
  onNavigate,
  onBack,
}: CustomerMenuPageProps) {
  const [data, setData] = useState<PublicMenuResponse | null>(null);
  const [error, setError] = useState<string | null>(invalidUrlReason);
  const [loading, setLoading] = useState(!invalidUrlReason);
  const [splashActive, setSplashActive] = useState(!invalidUrlReason);

  const [activeCategory, setActiveCategory] = useState<string>('all');
  const [dietFilter, setDietFilter] = useState<'all' | 'veg' | 'non_veg'>('all');
  const [search, setSearch] = useState('');
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});

  // Customizer Bottom Sheet
  const [customItem, setCustomItem] = useState<MenuItem | null>(null);
  const [selVariantId, setSelVariantId] = useState<string | null>(null);
  const [selAddonIds, setSelAddonIds] = useState<string[]>([]);
  const [itemNote, setItemNote] = useState('');

  // Cart & Order Tracker Drawers
  const [cart, setCart] = useState<CartEntry[]>([]);
  const [drawer, setDrawer] = useState<'cart' | 'orders' | 'bill' | null>(null);
  const [orderSpecialNote, setOrderSpecialNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [callingWaiter, setCallingWaiter] = useState(false);
  const [sendingFeedback, setSendingFeedback] = useState(false);
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);
  const bannerTimerRef = useRef<number | null>(null);

  // Feedback
  const [rating, setRating] = useState(5);
  const [feedbackComment, setFeedbackComment] = useState('');
  const [feedbackSent, setFeedbackSent] = useState(false);

  const showBanner = useCallback((msg: string) => {
    setBannerMsg(msg);
    if (bannerTimerRef.current) window.clearTimeout(bannerTimerRef.current);
    bannerTimerRef.current = window.setTimeout(() => setBannerMsg(null), 4200);
  }, []);

  useEffect(() => {
    return () => {
      if (bannerTimerRef.current) window.clearTimeout(bannerTimerRef.current);
    };
  }, []);

  const hasLoadedRef = useRef(false);

  const signedQuery = tableKey ? `?k=${encodeURIComponent(tableKey)}` : '';

  const loadMenu = useCallback(
    async (silent = false) => {
      if (invalidUrlReason || !slug || !tableNumber || !tableKey) {
        setError(
          invalidUrlReason ||
            'Invalid or modified table URL. Please scan the official QR code or tap the NFC tag on your table.',
        );
        setLoading(false);
        setSplashActive(false);
        return;
      }
      try {
        const res = await apiFetch<PublicMenuResponse>(
          `/api/public/menu/${encodeURIComponent(slug)}/${encodeURIComponent(tableNumber)}${signedQuery}`,
          { auth: false },
        );
        if (!res?.restaurant?.id || !res?.table?.id) {
          throw new Error('Unable to load restaurant menu for this table.');
        }
        const normalizedRes: PublicMenuResponse = {
          ...res,
          categories: Array.isArray(res.categories) ? res.categories : [],
          items: Array.isArray(res.items)
            ? res.items.map((item) => ({
                ...item,
                variants: Array.isArray(item.variants) ? item.variants : [],
                addons: Array.isArray(item.addons) ? item.addons : [],
              }))
            : [],
          orders: Array.isArray(res.orders) ? res.orders : [],
        };
        hasLoadedRef.current = true;
        setData(normalizedRes);
        setError(null);
      } catch (err) {
        if (!silent && !hasLoadedRef.current) {
          setError(err instanceof Error ? err.message : 'This table menu is currently unavailable.');
          setSplashActive(false);
        }
      } finally {
        setLoading(false);
      }
    },
    [slug, tableNumber, tableKey, signedQuery, invalidUrlReason],
  );

  useEffect(() => {
    hasLoadedRef.current = false;
    if (invalidUrlReason || !tableKey) {
      setError(
        invalidUrlReason ||
          'Invalid or modified table URL. Please scan the official QR code or tap the NFC tag on your table.',
      );
      setLoading(false);
      setSplashActive(false);
      return;
    }
    setError(null);
    setLoading(true);
    setSplashActive(true);
    const splashTimer = window.setTimeout(() => {
      setSplashActive(false);
    }, 2000);
    void loadMenu(false);
    return () => {
      window.clearTimeout(splashTimer);
    };
  }, [loadMenu, invalidUrlReason, tableKey]);

  // Update browser tab title to the restaurant & table name while viewing the menu
  useEffect(() => {
    const prevTitle = document.title;
    if (error) {
      document.title = 'Invalid Table URL · Resturant - Hub';
    } else if (data?.restaurant?.name) {
      document.title = `${data.restaurant.name} · Table ${data.table?.tableNumber || tableNumber} Menu`;
    } else {
      document.title = `Table ${tableNumber || ''} Menu`.trim();
    }
    return () => {
      document.title = prevTitle;
    };
  }, [data?.restaurant?.name, data?.table?.tableNumber, tableNumber, error]);

  const restaurantId = data?.restaurant?.id;

  // Live order & bill status updates via public table SSE + resilient fallback polling
  useEffect(() => {
    if (!restaurantId || !tableKey) return;
    let es: EventSource | null = null;
    try {
      es = new EventSource(
        `/api/public/menu/${encodeURIComponent(slug)}/${encodeURIComponent(tableNumber)}/events${signedQuery}`,
      );
      const refreshSilent = () => {
        void loadMenu(true);
      };
      es.addEventListener('order_created', refreshSilent);
      es.addEventListener('order_updated', refreshSilent);
      es.addEventListener('bill_updated', refreshSilent);
      es.addEventListener('payment_received', refreshSilent);
      es.addEventListener('table_updated', refreshSilent);
    } catch {
      // Fallback polling below handles environments without EventSource
    }
    const timer = window.setInterval(() => {
      void loadMenu(true);
    }, 6000);
    return () => {
      es?.close();
      window.clearInterval(timer);
    };
  }, [restaurantId, slug, tableNumber, tableKey, signedQuery, loadMenu]);

  const getHalfFullVariants = (item: MenuItem) => {
    const variants = Array.isArray(item.variants) ? item.variants : [];
    const half = variants.find((v) => v.name.trim().toLowerCase() === 'half');
    const full = variants.find((v) => v.name.trim().toLowerCase() === 'full');
    if (!half || !full) return null;
    return {
      half,
      full,
      halfPrice: Math.max(0, Math.round((item.price + half.priceDelta) * 100) / 100),
      fullPrice: Math.max(0, Math.round((item.price + full.priceDelta) * 100) / 100),
    };
  };

  const openCustomizer = (item: MenuItem, preferredVariantId?: string | null) => {
    const variants = Array.isArray(item.variants) ? item.variants : [];
    setCustomItem(item);
    const defVar =
      (preferredVariantId ? variants.find((v) => v.id === preferredVariantId) : null) ||
      variants.find((v) => v.isDefault) ||
      variants[0] ||
      null;
    setSelVariantId(defVar?.id || null);
    setSelAddonIds([]);
    setItemNote('');
  };

  const quickAddHalfOrFull = (item: MenuItem, variant: MenuItem['variants'][number], unitPrice: number) => {
    if ((item.addons || []).length > 0) {
      openCustomizer(item, variant.id);
      return;
    }
    const key = `${item.id}:${variant.id}::`;
    setCart((prev) => {
      const idx = prev.findIndex((c) => c.key === key);
      if (idx >= 0) {
        return prev.map((c, i) => (i === idx ? { ...c, quantity: c.quantity + 1 } : c));
      }
      return [
        ...prev,
        {
          key,
          menuItem: item,
          variantId: variant.id,
          variantName: variant.name,
          addonIds: [],
          addonNames: [],
          unitTotal: unitPrice,
          quantity: 1,
          instructions: '',
        },
      ];
    });
    showBanner(`Added ${item.name} (${variant.name}) to your table cart.`);
  };

  const customItemUnitTotal = useMemo(() => {
    if (!customItem) return 0;
    const variants = Array.isArray(customItem.variants) ? customItem.variants : [];
    const addonsList = Array.isArray(customItem.addons) ? customItem.addons : [];
    const variant = variants.find((v) => v.id === selVariantId) || null;
    const addons = addonsList.filter((a) => selAddonIds.includes(a.id));
    return Math.max(0, customItem.price + (variant?.priceDelta || 0) + addons.reduce((s, a) => s + a.price, 0));
  }, [customItem, selVariantId, selAddonIds]);

  const addCustomizedToCart = () => {
    if (!customItem) return;
    const variants = Array.isArray(customItem.variants) ? customItem.variants : [];
    const addonsList = Array.isArray(customItem.addons) ? customItem.addons : [];
    const variant = variants.find((v) => v.id === selVariantId) || null;
    const addons = addonsList.filter((a) => selAddonIds.includes(a.id));
    const key = `${customItem.id}:${variant?.id || 'base'}:${[...selAddonIds].sort().join(',')}:${itemNote.trim()}`;

    setCart((prev) => {
      const idx = prev.findIndex((c) => c.key === key);
      if (idx >= 0) {
        return prev.map((c, i) => (i === idx ? { ...c, quantity: c.quantity + 1 } : c));
      }
      return [
        ...prev,
        {
          key,
          menuItem: customItem,
          variantId: variant?.id || null,
          variantName: variant?.name || null,
          addonIds: addons.map((a) => a.id),
          addonNames: addons.map((a) => a.name),
          unitTotal: customItemUnitTotal,
          quantity: 1,
          instructions: itemNote.trim(),
        },
      ];
    });
    setCustomItem(null);
    showBanner(`Added ${customItem.name} to your table cart.`);
  };

  const updateCartQty = (key: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((c) => (c.key === key ? { ...c, quantity: c.quantity + delta } : c))
        .filter((c) => c.quantity > 0),
    );
  };

  const handlePlaceOrder = async () => {
    if (cart.length === 0 || submitting) return;
    setSubmitting(true);
    try {
      const res = await apiFetch<{ order: Order }>(
        `/api/public/menu/${encodeURIComponent(slug)}/${encodeURIComponent(tableNumber)}/orders${signedQuery}`,
        {
          method: 'POST',
          auth: false,
          body: {
            tableKey,
            specialInstructions: orderSpecialNote.trim(),
            items: cart.map((c) => ({
              menuItemId: c.menuItem.id,
              variantId: c.variantId,
              addonIds: c.addonIds,
              quantity: c.quantity,
              instructions: c.instructions,
            })),
          },
        },
      );
      const placedOrder = res?.order;
      setCart([]);
      setOrderSpecialNote('');
      if (placedOrder) {
        setData((prev) => {
          if (!prev) return prev;
          const nextOrders = [
            placedOrder,
            ...(prev.orders || []).filter((o) => o.id !== placedOrder.id),
          ];
          return {
            ...prev,
            table: { ...prev.table, status: 'order_pending' },
            orders: nextOrders,
          };
        });
      }
      setDrawer('orders');
      showBanner(`Order ${placedOrder?.orderNumber || ''} sent to the kitchen.`.trim());
      void loadMenu(true);
    } catch (err) {
      showBanner(err instanceof Error ? err.message : 'Unable to submit order.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCallWaiter = async () => {
    if (callingWaiter) return;
    setCallingWaiter(true);
    try {
      const res = await apiFetch<{ message: string }>(
        `/api/public/menu/${encodeURIComponent(slug)}/${encodeURIComponent(tableNumber)}/assist${signedQuery}`,
        {
          method: 'POST',
          auth: false,
          body: { tableKey, note: 'Guest tapped Call Waiter from digital menu.' },
        },
      );
      showBanner(res.message);
    } catch (err) {
      showBanner(err instanceof Error ? err.message : 'Unable to send assistance alert.');
    } finally {
      setCallingWaiter(false);
    }
  };

  const handleSubmitFeedback = async () => {
    if (sendingFeedback) return;
    setSendingFeedback(true);
    try {
      await apiFetch(
        `/api/public/menu/${encodeURIComponent(slug)}/${encodeURIComponent(tableNumber)}/feedback${signedQuery}`,
        {
          method: 'POST',
          auth: false,
          body: { tableKey, rating, comment: feedbackComment.trim() },
        },
      );
      setFeedbackSent(true);
      showBanner('Thank you for your feedback.');
    } catch (err) {
      showBanner(err instanceof Error ? err.message : 'Unable to send feedback.');
    } finally {
      setSendingFeedback(false);
    }
  };

  if (!error && (loading || splashActive)) {
    const displayRestName = data?.restaurant?.name || slug.replace(/-/g, ' ');
    const displayTable = data?.table?.tableNumber || tableNumber;
    return (
      <div className="min-h-screen bg-[#F8F7F5] flex items-center justify-center p-6">
        <div className="w-full max-w-xs bg-white border border-[#E5E2DC] rounded-2xl p-6 text-center space-y-5 shadow-xs tp-dialog">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-[#15803D] text-white flex items-center justify-center shadow-sm">
            <UtensilsCrossed className="w-7 h-7" strokeWidth={1.75} />
          </div>
          <div className="space-y-1 min-w-0">
            <p className="text-[11px] font-mono font-semibold uppercase tracking-wider text-[#15803D]">
              Table {displayTable}
            </p>
            <h1 className="text-lg font-display font-bold text-stone-900 capitalize break-words leading-snug">
              {displayRestName}
            </h1>
            <p className="text-xs text-stone-500">Opening fresh digital menu...</p>
          </div>
          <div className="w-full h-1.5 bg-[#EAE7E1] rounded-full overflow-hidden">
            <div className="h-full bg-[#15803D] rounded-full tp-splash-bar" />
          </div>
        </div>
      </div>
    );
  }

  if (error || !data?.restaurant || !data?.table) {
    const isTamperError =
      Boolean(invalidUrlReason) ||
      /invalid or modified|manual edits|security token/i.test(error || '');
    return (
      <div className="min-h-screen bg-[#F8F7F5] flex items-center justify-center p-4 sm:p-6">
        <div className="max-w-md w-full bg-white border border-[#E5E2DC] rounded-xl p-6 text-center space-y-4">
          <div className="w-12 h-12 mx-auto rounded-xl bg-red-50 border border-red-200 text-red-700 flex items-center justify-center">
            <ShieldAlert className="w-6 h-6" strokeWidth={1.75} />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-lg font-display font-bold text-stone-900">
              {isTamperError ? 'Invalid or Modified Table URL' : 'Table Menu Unavailable'}
            </h1>
            <p className="text-sm text-stone-600 leading-relaxed">
              {error || 'Please scan the table stand again or ask your server for help.'}
            </p>
          </div>
          {isTamperError && (
            <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-left text-xs text-amber-900 leading-relaxed">
              Every table URL is cryptographically verified. Editing the restaurant code, table number,
              or security key in the address bar blocks access. Please scan the table QR code or tap
              the NFC stand again.
            </div>
          )}
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            {!invalidUrlReason && (
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setLoading(true);
                  void loadMenu(false);
                }}
                className="h-10 px-4 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-lg cursor-pointer"
              >
                Try Again
              </button>
            )}
            <button
              type="button"
              onClick={() => (onBack ? onBack() : onNavigate('/'))}
              className="h-10 px-4 text-xs font-semibold text-stone-900 border border-stone-300 bg-white hover:bg-stone-50 rounded-lg cursor-pointer"
            >
              Return Home
            </button>
          </div>
        </div>
      </div>
    );
  }

  const {
    restaurant,
    table,
    categories = [],
    items = [],
    orders = [],
    bill = null,
    runningBillPreview = null,
  } = data;
  const cartCount = cart.reduce((s, c) => s + c.quantity, 0);
  const cartSubtotal = cart.reduce((s, c) => s + c.unitTotal * c.quantity, 0);

  const visibleItems = items.filter((item) => {
    const matchCat = activeCategory === 'all' || item.categoryId === activeCategory;
    const matchDiet =
      dietFilter === 'all' ||
      (dietFilter === 'veg' ? item.dietaryType === 'veg' : item.dietaryType !== 'veg');
    const q = search.trim().toLowerCase();
    const matchSearch =
      !q ||
      (item.name || '').toLowerCase().includes(q) ||
      (item.description || '').toLowerCase().includes(q);
    return matchCat && matchDiet && matchSearch;
  });

  const hasActiveFilters = activeCategory !== 'all' || dietFilter !== 'all' || search.trim().length > 0;

  return (
    <div className="min-h-screen bg-[#F8F7F5] pb-24">
      {/* Compact Sticky Header (56px) */}
      <header className="sticky top-0 z-30 h-14 bg-white/95 backdrop-blur border-b border-[#E5E2DC] px-3 sm:px-4 flex items-center justify-between gap-2.5">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <button
            type="button"
            onClick={() => (onBack ? onBack() : onNavigate('/'))}
            className="w-9 h-9 -ml-1 inline-flex items-center justify-center text-stone-600 hover:text-stone-900 hover:bg-stone-100 rounded-lg cursor-pointer shrink-0"
            aria-label="Go back"
          >
            <ArrowLeft className="w-4 h-4" strokeWidth={1.75} />
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="text-sm sm:text-base font-display font-bold text-stone-900 truncate leading-tight">
              {restaurant.name}
            </h1>
            <p className="text-xs text-stone-500 font-mono truncate leading-tight mt-0.5">
              Table {table.tableNumber} · {table.label}
            </p>
          </div>
        </div>

        <button
          type="button"
          disabled={callingWaiter}
          onClick={() => void handleCallWaiter()}
          className="h-9 px-2.5 sm:px-3 text-xs font-semibold text-stone-900 border border-stone-300 bg-white hover:bg-stone-50 disabled:opacity-60 rounded-lg inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap cursor-pointer"
        >
          {callingWaiter ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin text-[#15803D]" />
          ) : (
            <BellRing className="w-3.5 h-3.5 text-[#15803D]" strokeWidth={1.75} />
          )}
          {callingWaiter ? 'Calling...' : 'Call Waiter'}
        </button>
      </header>

      <div className="max-w-5xl mx-auto px-3.5 sm:px-4 pt-4 space-y-4">
        {/* Restaurant Cover Header */}
        <div className="relative min-h-40 sm:h-52 rounded-xl overflow-hidden bg-stone-900 border border-[#E5E2DC]">
          {restaurant.coverImageUrl && !failedImages['cover'] ? (
            <img
              src={restaurant.coverImageUrl}
              alt={restaurant.name}
              referrerPolicy="no-referrer"
              onError={() => setFailedImages((p) => ({ ...p, cover: true }))}
              className="absolute inset-0 w-full h-full object-cover"
            />
          ) : (
            <div className="absolute inset-0 w-full h-full flex items-center justify-center text-stone-600">
              <Utensils className="w-10 h-10" strokeWidth={1.5} />
            </div>
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-stone-950/90 via-stone-950/45 to-transparent" />
          <div className="relative z-10 min-h-40 sm:h-full flex flex-col justify-end p-4 sm:p-5 text-white">
            <p className="text-xs text-green-300 font-medium break-words">
              Table {table.tableNumber} · {restaurant.openingHours}
            </p>
            <h2 className="text-lg sm:text-2xl font-display font-bold mt-0.5 leading-snug line-clamp-2 break-words">
              {restaurant.name}
            </h2>
            {restaurant.description && (
              <p className="text-xs sm:text-sm text-stone-200 mt-1 line-clamp-2 max-w-2xl leading-relaxed break-words">
                {restaurant.description}
              </p>
            )}
          </div>
        </div>

        {!restaurant.selfOrderingEnabled && (
          <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950">
            Menu browse mode is active. Tap <strong>Call Waiter</strong> whenever you are ready to order.
          </div>
        )}

        {bannerMsg && (
          <div
            role="status"
            className="px-4 py-3 rounded-xl bg-stone-900 text-white text-xs sm:text-[13px] font-medium flex items-center justify-between gap-3"
          >
            <span className="min-w-0 break-words leading-relaxed">{bannerMsg}</span>
            <button
              type="button"
              onClick={() => setBannerMsg(null)}
              aria-label="Dismiss notification"
              className="p-1 text-stone-400 hover:text-white rounded cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" strokeWidth={1.75} />
            </button>
          </div>
        )}

        {/* Active Table Session Bar */}
        {orders.length > 0 && (
          <div className="bg-white border border-[#E5E2DC] rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs sm:text-[13px] min-w-0">
              <p className="font-semibold text-stone-900">
                Active Session · {orders.length} order{orders.length > 1 ? 's' : ''}
              </p>
              <p className="text-stone-600 mt-0.5 break-words">
                Latest:{' '}
                <span className="font-mono font-semibold text-[#15803D] uppercase">
                  {orders[0]?.status || 'new'}
                </span>{' '}
                · Running Est:{' '}
                <span className="font-mono font-semibold tabular-nums text-stone-900">
                  {formatMoney(
                    bill?.grandTotal ??
                      runningBillPreview?.grandTotal ??
                      orders.reduce((s, o) => s + (o.subtotal || 0), 0),
                    restaurant.currency,
                  )}
                </span>
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setDrawer('orders')}
                className="h-10 px-3.5 text-xs font-semibold border border-stone-300 rounded-lg text-stone-800 bg-white hover:bg-stone-50 whitespace-nowrap cursor-pointer"
              >
                Track Orders
              </button>
              <button
                type="button"
                onClick={() => setDrawer('bill')}
                className="h-10 px-3.5 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Receipt className="w-3.5 h-3.5" strokeWidth={1.75} />
                View Bill
              </button>
            </div>
          </div>
        )}

        {/* Search & Dietary Filters */}
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1 min-w-0">
            <Search
              className="w-4 h-4 text-stone-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              strokeWidth={1.75}
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search dishes..."
              aria-label="Search dishes"
              className="w-full h-11 pl-10 pr-4 text-sm text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
            />
          </div>
          <div className="grid grid-cols-3 sm:flex items-center gap-1 p-1 bg-[#EAE7E1] rounded-lg shrink-0">
            {(['all', 'veg', 'non_veg'] as const).map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setDietFilter(d)}
                className={`h-9 px-2 sm:px-3 text-xs font-semibold rounded-md truncate cursor-pointer ${
                  dietFilter === d
                    ? 'bg-white text-stone-900 shadow-xs'
                    : 'text-stone-600 hover:text-stone-900'
                }`}
              >
                {d === 'all' ? 'All' : d === 'veg' ? 'Veg' : 'Non-Veg'}
              </button>
            ))}
          </div>
        </div>

        {/* Category Tabs */}
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          <button
            type="button"
            onClick={() => setActiveCategory('all')}
            className={`h-9 px-3.5 text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 cursor-pointer ${
              activeCategory === 'all'
                ? 'bg-stone-900 text-white'
                : 'bg-white border border-[#E5E2DC] text-stone-700 hover:bg-stone-50'
            }`}
          >
            All Categories
          </button>
          {categories.map((cat) => (
            <button
              key={cat.id}
              type="button"
              onClick={() => setActiveCategory(cat.id)}
              className={`h-9 px-3.5 text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 cursor-pointer ${
                activeCategory === cat.id
                  ? 'bg-stone-900 text-white'
                  : 'bg-white border border-[#E5E2DC] text-stone-700 hover:bg-stone-50'
              }`}
            >
              {cat.name}
            </button>
          ))}
        </div>

        {/* Menu Dish Grid */}
        {visibleItems.length === 0 ? (
          <div className="bg-white border border-[#E5E2DC] rounded-xl p-8 text-center space-y-3">
            <p className="text-sm font-semibold text-stone-900">No dishes match your filter</p>
            <p className="text-xs text-stone-500">
              Try a different keyword or reset the dietary and category filters.
            </p>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={() => {
                  setActiveCategory('all');
                  setDietFilter('all');
                  setSearch('');
                }}
                className="h-9 px-4 text-xs font-semibold text-stone-900 bg-white border border-stone-300 hover:bg-stone-50 rounded-lg cursor-pointer"
              >
                Clear Filters
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {visibleItems.map((item) => {
              const hf = getHalfFullVariants(item);
              return (
                <div
                  key={item.id}
                  className="bg-white border border-[#E5E2DC] rounded-xl p-3.5 sm:p-4 flex gap-3 sm:gap-4 justify-between min-w-0"
                >
                  <div className="flex-1 min-w-0 flex flex-col justify-between">
                    <div className="min-w-0">
                      <p className="text-xs text-stone-500">
                        <span
                          className={
                            item.dietaryType === 'veg'
                              ? 'text-[#15803D] font-semibold'
                              : item.dietaryType === 'egg'
                                ? 'text-amber-700 font-semibold'
                                : 'text-red-700 font-semibold'
                          }
                        >
                          {item.dietaryType === 'veg' ? 'Veg' : item.dietaryType === 'egg' ? 'Egg' : 'Non-Veg'}
                        </span>
                        {' · '}
                        <span className="tabular-nums">{item.prepTimeMins} mins</span>
                      </p>
                      <h3 className="text-[15px] sm:text-base font-display font-bold text-stone-900 mt-0.5 leading-snug break-words">
                        {item.name}
                      </h3>
                      {item.description && (
                        <p className="text-xs sm:text-[13px] text-stone-600 mt-1 line-clamp-2 leading-relaxed break-words">
                          {item.description}
                        </p>
                      )}
                    </div>

                    {hf ? (
                      <div className="mt-3 space-y-2">
                        {!restaurant.selfOrderingEnabled || !item.isAvailable ? (
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs font-mono font-bold tabular-nums text-stone-900 break-words">
                              Half {formatMoney(hf.halfPrice, restaurant.currency)} · Full{' '}
                              {formatMoney(hf.fullPrice, restaurant.currency)}
                            </span>
                            {!item.isAvailable && (
                              <span className="text-xs font-semibold text-stone-500">Sold Out</span>
                            )}
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                            <button
                              type="button"
                              onClick={() => quickAddHalfOrFull(item, hf.half, hf.halfPrice)}
                              className="h-9 px-2.5 sm:px-3 text-xs font-semibold rounded-lg border border-stone-300 bg-white hover:border-[#15803D] hover:bg-green-50/50 text-stone-900 inline-flex items-center gap-1 font-mono tabular-nums cursor-pointer"
                            >
                              <Plus className="w-3.5 h-3.5 text-[#15803D] shrink-0" strokeWidth={2} />
                              <span className="font-sans">Half</span>
                              <span>{formatMoney(hf.halfPrice, restaurant.currency)}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => quickAddHalfOrFull(item, hf.full, hf.fullPrice)}
                              className="h-9 px-2.5 sm:px-3 text-xs font-semibold rounded-lg text-white bg-[#15803D] hover:bg-[#166534] inline-flex items-center gap-1 font-mono tabular-nums cursor-pointer"
                            >
                              <Plus className="w-3.5 h-3.5 shrink-0" strokeWidth={2} />
                              <span className="font-sans">Full</span>
                              <span>{formatMoney(hf.fullPrice, restaurant.currency)}</span>
                            </button>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[15px] sm:text-base font-mono font-bold tabular-nums text-stone-900">
                          {formatMoney(item.price, restaurant.currency)}
                        </span>

                        {restaurant.selfOrderingEnabled && (
                          <button
                            type="button"
                            disabled={!item.isAvailable}
                            onClick={() => openCustomizer(item)}
                            className="h-9 sm:h-10 px-3.5 sm:px-4 text-xs font-semibold rounded-lg text-white bg-[#15803D] hover:bg-[#166534] disabled:bg-stone-300 disabled:text-stone-600 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                          >
                            {item.isAvailable ? (
                              <>
                                <Plus className="w-3.5 h-3.5" strokeWidth={2} /> Add
                              </>
                            ) : (
                              'Sold Out'
                            )}
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="w-20 h-20 sm:w-28 sm:h-28 aspect-square rounded-lg overflow-hidden bg-stone-100 border border-[#E5E2DC] shrink-0">
                    {item.imageUrl && !failedImages[item.id] ? (
                      <img
                        src={item.imageUrl}
                        alt={item.name}
                        loading="lazy"
                        decoding="async"
                        referrerPolicy="no-referrer"
                        onError={() => setFailedImages((p) => ({ ...p, [item.id]: true }))}
                        className="w-full h-full object-cover object-center"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-stone-400">
                        <Utensils className="w-5 h-5" strokeWidth={1.75} />
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Compact Sticky Cart Bar */}
      {cartCount > 0 && (
        <div className="fixed bottom-0 left-0 right-0 z-30 p-2 bg-[#F8F7F5]/95 backdrop-blur border-t border-[#E5E2DC]">
          <div className="max-w-3xl mx-auto">
            <button
              type="button"
              onClick={() => setDrawer('cart')}
              className="w-full h-11 px-3.5 sm:px-4 rounded-lg bg-stone-900 hover:bg-stone-800 text-white text-xs sm:text-sm font-semibold flex items-center justify-between gap-2 cursor-pointer"
            >
              <span className="inline-flex items-center gap-2 shrink-0">
                <ShoppingBag className="w-4 h-4 text-green-400 shrink-0" strokeWidth={1.75} />
                {cartCount} item{cartCount > 1 ? 's' : ''}
              </span>
              <span className="font-mono tabular-nums text-xs sm:text-sm truncate min-w-0">
                {formatMoney(cartSubtotal, restaurant.currency)} · View Cart →
              </span>
            </button>
          </div>
        </div>
      )}

      {/* Dish Customizer Sheet */}
      <ModalShell
        open={Boolean(customItem)}
        onClose={() => setCustomItem(null)}
        title={customItem?.name}
        subtitle={customItem?.description}
        maxWidthClass="max-w-lg"
        variant="sheet"
      >
        {customItem && (
          <div className="p-5 space-y-4">
            {customItem.imageUrl && !failedImages[customItem.id] && (
              <div className="w-full h-40 sm:h-48 rounded-xl overflow-hidden bg-stone-100 border border-[#E5E2DC]">
                <img
                  src={customItem.imageUrl}
                  alt={customItem.name}
                  referrerPolicy="no-referrer"
                  onError={() => setFailedImages((p) => ({ ...p, [customItem.id]: true }))}
                  className="w-full h-full object-cover object-center"
                />
              </div>
            )}
            {(customItem.variants || []).length > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-semibold text-stone-900">Size / Portion</p>
                {(customItem.variants || []).map((v) => (
                  <label
                    key={v.id}
                    className={`flex items-center justify-between p-3 rounded-lg border text-xs cursor-pointer ${
                      selVariantId === v.id
                        ? 'border-[#15803D] bg-green-50/50'
                        : 'border-[#E5E2DC] hover:bg-stone-50'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 font-medium text-stone-900">
                      <input
                        type="radio"
                        name="variant"
                        checked={selVariantId === v.id}
                        onChange={() => setSelVariantId(v.id)}
                        className="accent-[#15803D]"
                      />
                      {v.name}
                    </span>
                    <span className="font-mono tabular-nums text-stone-700">
                      {formatMoney(customItem.price + v.priceDelta, restaurant.currency)}
                    </span>
                  </label>
                ))}
              </div>
            )}

            {(customItem.addons || []).length > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-semibold text-stone-900">Optional Add-ons</p>
                {(customItem.addons || []).map((a) => {
                  const checked = selAddonIds.includes(a.id);
                  return (
                    <label
                      key={a.id}
                      className={`flex items-center justify-between p-3 rounded-lg border text-xs cursor-pointer ${
                        checked
                          ? 'border-[#15803D] bg-green-50/50'
                          : 'border-[#E5E2DC] hover:bg-stone-50'
                      }`}
                    >
                      <span className="flex items-center gap-2.5 font-medium text-stone-900">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setSelAddonIds((prev) =>
                              checked ? prev.filter((id) => id !== a.id) : [...prev, a.id],
                            )
                          }
                          className="accent-[#15803D]"
                        />
                        {a.name}
                      </span>
                      <span className="font-mono tabular-nums text-stone-700">
                        +{formatMoney(a.price, restaurant.currency)}
                      </span>
                    </label>
                  );
                })}
              </div>
            )}

            <div>
              <label htmlFor="dish-note" className="block text-xs font-medium text-stone-700 mb-1.5">
                Special Instructions {customItem.customizationOptions ? `(${customItem.customizationOptions})` : ''}
              </label>
              <input
                id="dish-note"
                value={itemNote}
                onChange={(e) => setItemNote(e.target.value)}
                placeholder="No onions, less spicy, extra crisp..."
                className="w-full h-10 px-3 text-sm text-stone-900 border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>

            <button
              type="button"
              onClick={addCustomizedToCart}
              className="w-full h-11 rounded-lg bg-[#15803D] hover:bg-[#166534] text-white text-sm font-semibold font-mono tabular-nums cursor-pointer"
            >
              Add to Cart · {formatMoney(customItemUnitTotal, restaurant.currency)}
            </button>
          </div>
        )}
      </ModalShell>

      {/* Cart / Orders / Bill Sheet */}
      <ModalShell
        open={Boolean(drawer)}
        onClose={() => setDrawer(null)}
        maxWidthClass="max-w-lg"
        variant="sheet"
      >
        <div className="p-4 sm:p-5 space-y-4">
          <div className="flex items-center justify-between gap-2 border-b border-[#E5E2DC] pb-3 min-w-0">
            <div className="flex items-center gap-1 p-1 bg-[#F2F0EC] rounded-lg overflow-x-auto max-w-full min-w-0">
              {(['cart', 'orders', 'bill'] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setDrawer(d)}
                  className={`h-8 px-2.5 sm:px-3 text-xs font-semibold rounded-md whitespace-nowrap shrink-0 cursor-pointer ${
                    drawer === d
                      ? 'bg-white text-stone-900 shadow-xs'
                      : 'text-stone-600 hover:text-stone-900'
                  }`}
                >
                  {d === 'cart' ? `Cart (${cartCount})` : d === 'orders' ? `Orders (${orders.length})` : 'Bill'}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setDrawer(null)}
              aria-label="Close panel"
              className="w-8 h-8 inline-flex items-center justify-center rounded-lg text-stone-500 hover:text-stone-900 hover:bg-stone-100 cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" strokeWidth={1.75} />
            </button>
          </div>

          {drawer === 'cart' && (
            <div className="space-y-4">
              {cart.length === 0 ? (
                <div className="py-10 text-center space-y-2">
                  <p className="text-sm font-medium text-stone-900">Your table cart is empty</p>
                  <p className="text-xs text-stone-500">Select dishes from the menu to place an order.</p>
                </div>
              ) : (
                <>
                  <div className="divide-y divide-[#E5E2DC]/70">
                    {cart.map((c) => (
                      <div key={c.key} className="py-3 flex items-center justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-semibold text-stone-900 break-words leading-snug">
                            {c.menuItem.name}
                          </p>
                          {(c.variantName || c.addonNames.length > 0 || c.instructions) && (
                            <p className="text-xs text-stone-500 mt-0.5 break-words leading-relaxed">
                              {[c.variantName, c.addonNames.join(', '), c.instructions].filter(Boolean).join(' · ')}
                            </p>
                          )}
                          <p className="text-xs font-mono font-semibold tabular-nums text-stone-800 mt-1">
                            {formatMoney(c.unitTotal * c.quantity, restaurant.currency)}
                          </p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => updateCartQty(c.key, -1)}
                            aria-label={`Decrease quantity of ${c.menuItem.name}`}
                            className="w-9 h-9 rounded-lg border border-stone-300 bg-white hover:bg-stone-50 flex items-center justify-center cursor-pointer"
                          >
                            <Minus className="w-3.5 h-3.5" strokeWidth={2} />
                          </button>
                          <span className="w-6 text-center font-mono tabular-nums text-sm font-bold text-stone-900">
                            {c.quantity}
                          </span>
                          <button
                            type="button"
                            onClick={() => updateCartQty(c.key, 1)}
                            aria-label={`Increase quantity of ${c.menuItem.name}`}
                            className="w-9 h-9 rounded-lg bg-stone-900 hover:bg-stone-800 text-white flex items-center justify-center cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5" strokeWidth={2} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>

                  <div>
                    <label htmlFor="order-kitchen-note" className="block text-xs font-medium text-stone-700 mb-1.5">
                      Order Note for Kitchen
                    </label>
                    <input
                      id="order-kitchen-note"
                      value={orderSpecialNote}
                      onChange={(e) => setOrderSpecialNote(e.target.value)}
                      placeholder="Serve starters first, bring extra plates..."
                      className="w-full h-10 px-3 text-sm text-stone-900 border border-stone-300 rounded-lg focus:border-[#15803D]"
                    />
                  </div>

                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handlePlaceOrder()}
                    className="w-full h-11 rounded-lg bg-[#15803D] hover:bg-[#166534] disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                    {submitting
                      ? 'Sending to Kitchen...'
                      : `Place Order · ${formatMoney(cartSubtotal, restaurant.currency)}`}
                  </button>
                </>
              )}
            </div>
          )}

          {drawer === 'orders' && (
            <div className="space-y-3">
              {orders.length === 0 ? (
                <p className="py-10 text-center text-sm text-stone-500">No orders placed at this table yet.</p>
              ) : (
                orders.map((ord) => (
                  <div key={ord.id} className="border border-[#E5E2DC] rounded-xl p-4 space-y-2.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-mono font-bold text-stone-900">{ord.orderNumber}</span>
                      <span className="font-semibold uppercase text-[#15803D] inline-flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5" strokeWidth={1.75} />
                        {ord.status}
                      </span>
                    </div>
                    <ul className="space-y-1.5 text-xs text-stone-700">
                      {(ord.items || []).map((it) => (
                        <li key={it.id} className="flex justify-between gap-2">
                          <span className="min-w-0 break-words">
                            {it.quantity}x {it.itemName} {it.variantName ? `(${it.variantName})` : ''}
                          </span>
                          <span className="font-mono tabular-nums shrink-0">
                            {formatMoney(it.lineTotal, restaurant.currency)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))
              )}
            </div>
          )}

          {drawer === 'bill' && (
            <div className="space-y-4">
              {!bill && !runningBillPreview ? (
                <p className="py-10 text-center text-sm text-stone-500">
                  Place an order to view your table bill.
                </p>
              ) : (
                <>
                  <div className="bg-[#F8F7F5] border border-[#E5E2DC] rounded-xl p-4 space-y-2 text-xs font-mono tabular-nums">
                    <div className="flex justify-between">
                      <span className="font-sans text-stone-600">Subtotal</span>
                      <span className="text-stone-900">
                        {formatMoney(bill?.subtotal ?? runningBillPreview?.subtotal ?? 0, restaurant.currency)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="font-sans text-stone-600">
                        {data.taxSummary?.taxLabel || 'GST'} (
                        {(data.taxSummary?.cgstPercent ?? 2.5) + (data.taxSummary?.sgstPercent ?? 2.5)}%)
                      </span>
                      <span className="text-stone-900">
                        {formatMoney(bill?.taxAmount ?? runningBillPreview?.taxAmount ?? 0, restaurant.currency)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="font-sans text-stone-600">Service Charge</span>
                      <span className="text-stone-900">
                        {formatMoney(
                          bill?.serviceChargeAmount ?? runningBillPreview?.serviceChargeAmount ?? 0,
                          restaurant.currency,
                        )}
                      </span>
                    </div>
                    <div className="pt-2.5 border-t border-[#E5E2DC] flex justify-between text-sm font-bold text-stone-900">
                      <span className="font-sans">Total Payable</span>
                      <span>
                        {formatMoney(bill?.grandTotal ?? runningBillPreview?.grandTotal ?? 0, restaurant.currency)}
                      </span>
                    </div>
                  </div>

                  {bill?.paymentStatus === 'paid' ? (
                    <div className="p-4 rounded-xl bg-green-50 border border-green-200 text-xs font-medium text-green-900 flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-[#15803D] shrink-0" strokeWidth={1.75} />
                      Invoice {bill.invoiceNumber} Paid in Full
                    </div>
                  ) : (
                    <div className="p-4 rounded-xl bg-[#F8F7F5] border border-[#E5E2DC] space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-display font-bold text-stone-900">
                          Online Payment
                        </span>
                        <span className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                          Coming Soon
                        </span>
                      </div>
                      <p className="text-xs text-stone-600 leading-relaxed">
                        Online menu payment is coming soon. Please settle your bill at the Bill Counter when you are ready.
                      </p>
                    </div>
                  )}

                  {!feedbackSent && (
                    <div className="pt-4 border-t border-[#E5E2DC] space-y-2.5">
                      <p className="text-xs font-semibold text-stone-900">Rate your dining experience</p>
                      <div className="flex items-center gap-1">
                        {[1, 2, 3, 4, 5].map((star) => (
                          <button
                            key={star}
                            type="button"
                            onClick={() => setRating(star)}
                            className="w-9 h-9 inline-flex items-center justify-center rounded-lg hover:bg-stone-100 cursor-pointer"
                            aria-label={`Rate ${star} out of 5 stars`}
                            aria-pressed={star <= rating}
                          >
                            <Star
                              className={`w-5 h-5 ${
                                star <= rating ? 'fill-amber-400 text-amber-500' : 'text-stone-300'
                              }`}
                              strokeWidth={1.75}
                            />
                          </button>
                        ))}
                      </div>
                      <div className="flex gap-2">
                        <input
                          value={feedbackComment}
                          onChange={(e) => setFeedbackComment(e.target.value)}
                          placeholder="Share a quick note..."
                          aria-label="Feedback comment"
                          className="flex-1 h-10 px-3 text-xs text-stone-900 border border-stone-300 rounded-lg focus:border-[#15803D]"
                        />
                        <button
                          type="button"
                          disabled={sendingFeedback}
                          onClick={() => void handleSubmitFeedback()}
                          className="h-10 px-4 text-xs font-semibold text-white bg-stone-900 hover:bg-stone-800 disabled:opacity-50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          {sendingFeedback && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          Send
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </ModalShell>
    </div>
  );
}
