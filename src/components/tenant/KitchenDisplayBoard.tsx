import {
  BellOff,
  BellRing,
  CheckCircle2,
  ChefHat,
  Clock,
  Download,
  History,
  Loader2,
  MessageSquare,
  RefreshCw,
  Send,
  Smartphone,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { apiFetch } from '../../lib/api';
import {
  announceKitchenOrderVoice,
  getCurrentPushSubscription,
  getKitchenVoicePrefs,
  isPushSupported,
  setKitchenVoicePrefs,
  subscribeBrowserToKitchenPush,
  unlockKitchenAudio,
  unsubscribeBrowserFromKitchenPush,
  usePWAInstall,
  type KitchenVoiceLang,
} from '../../lib/pwa';
import type { Bill, KitchenAlertLog, Order, OrderStatus } from '../../types/saas';
import { ModalShell } from '../ui/DialogShell';

interface KitchenDisplayBoardProps {
  canUpdate: boolean;
  refreshSignal: number;
  onNotify: (msg: string) => void;
}

interface KitchenAlertsResponse {
  vapidPublicKey: string;
  kitchenSmsEnabled: boolean;
  kitchenAlertPhone: string;
  smsGateway: {
    configured: boolean;
    provider: string;
  };
  pushSubscribersCount: number;
  recentAlerts: KitchenAlertLog[];
}

const NEXT_ACTION: Partial<Record<OrderStatus, { next: OrderStatus; label: string; btnClass: string }>> = {
  new: { next: 'accepted', label: 'Accept', btnClass: 'bg-stone-800 hover:bg-stone-700 text-white border border-stone-700' },
  accepted: { next: 'preparing', label: 'Preparing', btnClass: 'bg-amber-500 hover:bg-amber-400 text-stone-950' },
  preparing: { next: 'ready', label: 'Ready', btnClass: 'bg-sky-400 hover:bg-sky-300 text-stone-950' },
};

export function KitchenDisplayBoard({ canUpdate, refreshSignal, onNotify }: KitchenDisplayBoardProps) {
  const [orders, setOrders] = useState<Order[]>([]);
  const [filter, setFilter] = useState<'active' | 'all' | 'completed'>('active');
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);
  const [nowTs, setNowTs] = useState(() => Date.now());

  // Lock-Screen Push, Voice Alert & Kitchen SMS state
  const [alertsMeta, setAlertsMeta] = useState<KitchenAlertsResponse | null>(null);
  const [devicePushEnabled, setDevicePushEnabled] = useState(false);
  const [togglingPush, setTogglingPush] = useState(false);
  const [voiceEnabled, setVoiceEnabled] = useState<boolean>(() => getKitchenVoicePrefs().enabled);
  const [voiceLang, setVoiceLang] = useState<KitchenVoiceLang>(() => getKitchenVoicePrefs().lang);
  const [smsPhoneDraft, setSmsPhoneDraft] = useState('');
  const [smsEnabledDraft, setSmsEnabledDraft] = useState(true);
  const [savingSms, setSavingSms] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);
  const [showAlertLogs, setShowAlertLogs] = useState(false);
  const [iosGuideOpen, setIosGuideOpen] = useState(false);

  const seenNewOrderIdsRef = useRef<Set<string>>(new Set());
  const initializedOrdersRef = useRef(false);
  const smsFormDirtyRef = useRef(false);

  const { isInstalled, isIOS, canPromptInstall, promptInstall } = usePWAInstall();

  const loadOrders = useCallback(
    async (manual = false) => {
      if (manual) setSyncing(true);
      try {
        const res = await apiFetch<{ orders: Order[] }>('/api/tenant/orders');
        const nextOrders = res.orders;

        // Play loud kitchen bell + spoken voice announcement for any brand-new order
        const newOrders = nextOrders.filter((o) => o.status === 'new');
        if (initializedOrdersRef.current) {
          const unseen = newOrders.filter((o) => !seenNewOrderIdsRef.current.has(o.id));
          if (unseen.length > 0) {
            const latest = unseen[0];
            announceKitchenOrderVoice({
              orderId: latest.id,
              orderNumber: latest.orderNumber,
              tableNumber: latest.tableNumber,
              items: latest.items.map((i) => ({ quantity: i.quantity, itemName: i.itemName })),
            });
          }
        } else {
          initializedOrdersRef.current = true;
        }
        for (const o of newOrders) {
          seenNewOrderIdsRef.current.add(o.id);
        }

        setOrders(nextOrders);
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'Unable to load kitchen queue.');
      } finally {
        setLoading(false);
        if (manual) setSyncing(false);
      }
    },
    [onNotify],
  );

  const loadKitchenAlerts = useCallback(async () => {
    try {
      const res = await apiFetch<KitchenAlertsResponse>('/api/tenant/kitchen-alerts');
      setAlertsMeta(res);
      if (!smsFormDirtyRef.current) {
        setSmsPhoneDraft(res.kitchenAlertPhone || '');
        setSmsEnabledDraft(res.kitchenSmsEnabled !== false);
      }
    } catch {
      // Non-fatal if user lacks alert metadata
    }
  }, []);

  useEffect(() => {
    void loadOrders(false);
    void loadKitchenAlerts();
  }, [loadOrders, loadKitchenAlerts, refreshSignal]);

  // Check whether this browser/device currently has an active Push subscription
  useEffect(() => {
    let active = true;
    void getCurrentPushSubscription().then((sub) => {
      if (active) setDevicePushEnabled(Boolean(sub));
    });
    return () => {
      active = false;
    };
  }, []);

  // Keep elapsed kitchen wait timers fresh every 30s
  useEffect(() => {
    const t = window.setInterval(() => setNowTs(Date.now()), 30000);
    return () => window.clearInterval(t);
  }, []);

  const handleToggleLockScreenPush = async () => {
    if (togglingPush) return;
    setTogglingPush(true);
    try {
      if (devicePushEnabled) {
        const endpoint = await unsubscribeBrowserFromKitchenPush();
        if (endpoint) {
          await apiFetch('/api/tenant/push/unsubscribe', {
            method: 'POST',
            body: { endpoint },
          });
        }
        setDevicePushEnabled(false);
        onNotify('Lock-screen kitchen push alerts disabled on this device.');
      } else {
        let vapidKey = alertsMeta?.vapidPublicKey;
        if (!vapidKey) {
          const fresh = await apiFetch<KitchenAlertsResponse>('/api/tenant/kitchen-alerts');
          setAlertsMeta(fresh);
          vapidKey = fresh.vapidPublicKey;
        }
        if (!vapidKey) {
          throw new Error('Push notification key is unavailable right now.');
        }
        const sub = await subscribeBrowserToKitchenPush(vapidKey);
        await apiFetch('/api/tenant/push/subscribe', {
          method: 'POST',
          body: {
            endpoint: sub.endpoint,
            keys: sub.keys,
            deviceLabel: navigator.userAgent.includes('Mobile') ? 'Kitchen Phone' : 'Kitchen Screen',
          },
        });
        setDevicePushEnabled(true);
        unlockKitchenAudio();
        announceKitchenOrderVoice(
          {
            customText:
              voiceLang === 'hi-IN'
                ? 'Kitchen lock-screen aur voice alert chalu ho gaya hai.'
                : 'Kitchen lock-screen and voice alerts are now active.',
          },
          { force: true, langOverride: voiceLang },
        );
        onNotify('Lock-screen + Voice alerts ON — kitchen phone will ring even when screen is OFF.');
      }
      await loadKitchenAlerts();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to update push alerts.');
    } finally {
      setTogglingPush(false);
    }
  };

  const handleToggleVoice = () => {
    unlockKitchenAudio();
    const next = setKitchenVoicePrefs({ enabled: !voiceEnabled });
    setVoiceEnabled(next.enabled);
    if (next.enabled) {
      announceKitchenOrderVoice(
        {
          customText:
            next.lang === 'hi-IN'
              ? 'Kitchen voice aur sound alert on ho gaya hai.'
              : 'Kitchen voice and sound alert is now on.',
        },
        { force: true, langOverride: next.lang },
      );
      onNotify('Voice & Bell order sound turned ON.');
    } else {
      onNotify('Voice & Bell order sound muted.');
    }
  };

  const handleSwitchVoiceLang = () => {
    unlockKitchenAudio();
    const nextLang: KitchenVoiceLang = voiceLang === 'hi-IN' ? 'en-IN' : 'hi-IN';
    const next = setKitchenVoicePrefs({ lang: nextLang });
    setVoiceLang(next.lang);
    announceKitchenOrderVoice(
      {
        customText:
          next.lang === 'hi-IN'
            ? 'Naya order aaya hai! Table 1. Hindi voice chalu hai.'
            : 'New order received! Table 1. English voice active.',
      },
      { force: true, langOverride: next.lang },
    );
  };

  const handleSaveSmsSettings = async (e: FormEvent) => {
    e.preventDefault();
    setSavingSms(true);
    try {
      await apiFetch('/api/tenant/kitchen-alerts/settings', {
        method: 'PATCH',
        body: {
          kitchenSmsEnabled: smsEnabledDraft,
          kitchenAlertPhone: smsPhoneDraft.trim(),
        },
      });
      smsFormDirtyRef.current = false;
      onNotify(
        smsEnabledDraft
          ? `Kitchen Order SMS saved for ${smsPhoneDraft.trim() || 'restaurant phone'}.`
          : 'Kitchen Order SMS paused.',
      );
      await loadKitchenAlerts();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to save kitchen SMS settings.');
    } finally {
      setSavingSms(false);
    }
  };

  const handleSendTestAlert = async () => {
    if (sendingTest) return;
    unlockKitchenAudio();
    setSendingTest(true);
    // Play bell chime + spoken order immediately on click (guaranteed user gesture unlock)
    announceKitchenOrderVoice(
      {
        tableNumber: '01',
        items: [
          { quantity: 2, itemName: 'Paneer Tikka' },
          { quantity: 1, itemName: 'Garlic Naan' },
        ],
      },
      { force: true, langOverride: voiceLang },
    );
    try {
      const res = await apiFetch<{ alert: KitchenAlertLog; message: string }>(
        '/api/tenant/push/test',
        { method: 'POST' },
      );
      onNotify(res.message);
      setShowAlertLogs(true);
      await loadKitchenAlerts();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to send test alert.');
    } finally {
      setSendingTest(false);
    }
  };

  const handleInstallApp = async () => {
    if (canPromptInstall) {
      const outcome = await promptInstall();
      if (outcome === 'accepted') {
        onNotify('Resturant - Hub installed on your home screen for lock-screen kitchen alerts.');
      }
      return;
    }
    if (isIOS) {
      setIosGuideOpen(true);
      return;
    }
    onNotify('Open your browser menu (⋮) and choose "Install app" or "Add to Home Screen".');
  };

  const updateStatus = async (order: Order, status: OrderStatus) => {
    if (busyOrderId) return;
    setBusyOrderId(order.id);
    try {
      const res = await apiFetch<{ order: Order; bill?: Bill | null }>(
        `/api/tenant/orders/${order.id}/status`,
        {
          method: 'PATCH',
          body: { status },
        },
      );
      if (status === 'completed') {
        const inv = res.bill?.invoiceNumber ? ` (${res.bill.invoiceNumber})` : '';
        onNotify(`Order ${order.orderNumber} completed — Bill Counter updated${inv}.`);
      } else if (status === 'cancelled') {
        onNotify(`Order ${order.orderNumber} cancelled.`);
      }
      await loadOrders(false);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to update order status.');
    } finally {
      setBusyOrderId(null);
    }
  };

  const visibleOrders = orders.filter((o) => {
    if (filter === 'active') return ['new', 'accepted', 'preparing', 'ready', 'served'].includes(o.status);
    if (filter === 'completed') return ['completed', 'cancelled'].includes(o.status);
    return true;
  });

  const elapsedMins = (iso: string) => Math.max(1, Math.round((nowTs - new Date(iso).getTime()) / 60000));
  const pushSupported = isPushSupported();

  return (
    <div className="rounded-xl bg-[#141413] text-stone-100 p-4 sm:p-6 border border-stone-800 space-y-5 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-stone-800 pb-4">
        <div className="flex items-start sm:items-center gap-3 min-w-0 flex-1">
          <div className="w-10 h-10 rounded-lg bg-[#1F1E1C] border border-stone-800 flex items-center justify-center text-green-400 shrink-0">
            <ChefHat className="w-5 h-5" strokeWidth={1.75} />
          </div>
          <div className="min-w-0">
            <h2 className="text-base sm:text-lg font-display font-bold text-white leading-snug">
              Kitchen Orders
            </h2>
            <p className="text-xs sm:text-[13px] text-stone-400 tabular-nums leading-relaxed break-words mt-0.5">
              {orders.filter((o) => ['new', 'accepted', 'preparing'].includes(o.status)).length} in kitchen ·{' '}
              {orders.filter((o) => o.status === 'ready').length} ready · Click Complete to send straight to Bill Counter
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 max-w-full">
          <div className="flex items-center gap-1 p-1 bg-[#1F1E1C] rounded-lg border border-stone-800 overflow-x-auto max-w-full">
            {(['active', 'completed', 'all'] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setFilter(f)}
                className={`h-8 px-3 text-xs font-semibold rounded-md capitalize whitespace-nowrap cursor-pointer ${
                  filter === f ? 'bg-stone-800 text-white' : 'text-stone-400 hover:text-white'
                }`}
              >
                {f}
              </button>
            ))}
          </div>
          <button
            type="button"
            disabled={syncing}
            onClick={() => {
              void loadOrders(true);
              void loadKitchenAlerts();
            }}
            className="h-10 px-3 text-xs font-medium bg-[#1F1E1C] border border-stone-800 text-stone-200 hover:bg-stone-800 disabled:opacity-50 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} strokeWidth={1.75} />
            {syncing ? 'Syncing...' : 'Sync'}
          </button>
        </div>
      </div>

      {/* Voice Announcement, Lock-Screen Push & Automatic Kitchen Order SMS Bar */}
      <div className="rounded-xl bg-[#1D1C1A] border border-stone-800 p-4 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-xs sm:text-sm font-display font-bold text-white flex items-center gap-2">
              <Smartphone className="w-4 h-4 text-green-400 shrink-0" strokeWidth={1.75} />
              Voice Sound, Lock-Screen Push &amp; Kitchen Order SMS
            </p>
            <p className="text-[11px] sm:text-xs text-stone-400 mt-0.5 leading-relaxed">
              Order aate hi bell sound + voice announcement (Table &amp; items bolkar batayega) + SMS &amp; lock-screen push alert.
              {alertsMeta ? (
                <span className="ml-1.5 font-mono text-stone-300">
                  ({alertsMeta.pushSubscribersCount} {alertsMeta.pushSubscribersCount === 1 ? 'device' : 'devices'} subscribed)
                </span>
              ) : null}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleToggleVoice}
              className={`h-9 px-3.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
                voiceEnabled
                  ? 'bg-[#15803D] hover:bg-[#166534] text-white'
                  : 'bg-[#141413] hover:bg-stone-800 text-stone-300 border border-stone-700'
              }`}
            >
              {voiceEnabled ? (
                <Volume2 className="w-3.5 h-3.5" strokeWidth={2} />
              ) : (
                <VolumeX className="w-3.5 h-3.5" strokeWidth={2} />
              )}
              Voice &amp; Sound: {voiceEnabled ? 'ON' : 'OFF'}
            </button>

            <button
              type="button"
              onClick={handleSwitchVoiceLang}
              title="Switch spoken voice language between Hindi and English"
              className="h-9 px-3 rounded-lg text-xs font-semibold bg-[#141413] hover:bg-stone-800 text-stone-200 border border-stone-700 cursor-pointer"
            >
              Voice: {voiceLang === 'hi-IN' ? 'Hindi' : 'English'}
            </button>

            {pushSupported && (
              <button
                type="button"
                disabled={togglingPush}
                onClick={() => void handleToggleLockScreenPush()}
                className={`h-9 px-3.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer ${
                  devicePushEnabled
                    ? 'bg-stone-800 hover:bg-stone-700 text-green-300 border border-green-700/60'
                    : 'bg-stone-800 hover:bg-stone-700 text-white border border-stone-700'
                }`}
              >
                {togglingPush ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : devicePushEnabled ? (
                  <BellRing className="w-3.5 h-3.5" strokeWidth={2} />
                ) : (
                  <BellOff className="w-3.5 h-3.5" strokeWidth={2} />
                )}
                {devicePushEnabled ? 'Lock-Screen: ON' : 'Enable Lock-Screen'}
              </button>
            )}

            {!isInstalled && (
              <button
                type="button"
                onClick={() => void handleInstallApp()}
                className="h-9 px-3 rounded-lg text-xs font-medium bg-[#141413] hover:bg-stone-800 text-stone-200 border border-stone-700 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-green-400" strokeWidth={1.75} />
                Install App
              </button>
            )}

            <button
              type="button"
              disabled={sendingTest}
              onClick={() => void handleSendTestAlert()}
              className="h-9 px-3 rounded-lg text-xs font-medium bg-[#141413] hover:bg-stone-800 text-stone-200 border border-stone-700 inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              {sendingTest ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5 text-amber-400" strokeWidth={1.75} />
              )}
              Test Voice &amp; Alert
            </button>
          </div>
        </div>

        <form
          onSubmit={handleSaveSmsSettings}
          className="pt-3 border-t border-stone-800 flex flex-wrap items-center gap-2.5"
        >
          <div className="flex items-center gap-2 text-xs text-stone-300 shrink-0">
            <MessageSquare className="w-3.5 h-3.5 text-green-400" strokeWidth={1.75} />
            <span className="font-medium">Kitchen SMS Phone:</span>
          </div>
          <input
            type="tel"
            aria-label="Kitchen SMS phone number"
            value={smsPhoneDraft}
            onChange={(e) => {
              smsFormDirtyRef.current = true;
              setSmsPhoneDraft(e.target.value);
            }}
            placeholder="e.g. +919876543210"
            className="h-9 px-3 w-48 sm:w-56 text-xs font-mono bg-[#141413] text-white border border-stone-700 rounded-lg focus:border-green-500"
          />
          <button
            type="button"
            onClick={() => {
              smsFormDirtyRef.current = true;
              setSmsEnabledDraft((prev) => !prev);
            }}
            className={`h-9 px-3 text-xs font-bold rounded-lg border cursor-pointer ${
              smsEnabledDraft
                ? 'bg-green-950/60 border-green-700 text-green-300'
                : 'bg-[#141413] border-stone-700 text-stone-400'
            }`}
          >
            Auto-SMS: {smsEnabledDraft ? 'ON' : 'OFF'}
          </button>
          <button
            type="submit"
            disabled={savingSms}
            className="h-9 px-3.5 text-xs font-semibold bg-white text-stone-950 hover:bg-stone-200 rounded-lg disabled:opacity-50 cursor-pointer"
          >
            {savingSms ? 'Saving...' : 'Save SMS'}
          </button>

          {alertsMeta && alertsMeta.recentAlerts.length > 0 && (
            <button
              type="button"
              onClick={() => setShowAlertLogs((v) => !v)}
              className="ml-auto h-9 px-3 text-xs font-medium text-stone-300 hover:text-white bg-[#141413] border border-stone-800 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
            >
              <History className="w-3.5 h-3.5" strokeWidth={1.75} />
              Alert Log ({alertsMeta.recentAlerts.length})
            </button>
          )}
        </form>

        {showAlertLogs && alertsMeta && alertsMeta.recentAlerts.length > 0 && (
          <div className="pt-3 border-t border-stone-800 space-y-2 max-h-56 overflow-y-auto">
            {alertsMeta.recentAlerts.slice(0, 10).map((log) => (
              <div
                key={log.id}
                className="p-2.5 rounded-lg bg-[#141413] border border-stone-800 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-semibold text-white">
                      {log.orderNumber} · Table {log.tableNumber}
                    </span>
                    <span className="text-[11px] text-green-400 font-mono">
                      Push: {log.pushSentCount} sent
                    </span>
                    <span
                      className={`text-[11px] font-mono ${
                        log.smsStatus === 'sent'
                          ? 'text-green-400'
                          : log.smsStatus === 'failed'
                            ? 'text-red-400'
                            : 'text-amber-300'
                      }`}
                    >
                      SMS:{' '}
                      {log.smsStatus === 'sent'
                        ? `Sent (${log.smsProvider})`
                        : log.smsStatus === 'logged_no_gateway'
                          ? 'Ready (Phone SMS)'
                          : log.smsStatus}
                    </span>
                  </div>
                  <p className="text-[11px] text-stone-400 break-words">{log.message}</p>
                </div>

                {log.recipientPhone && log.smsStatus !== 'sent' && (
                  <a
                    href={`sms:${log.recipientPhone}?body=${encodeURIComponent(log.message)}`}
                    className="h-7 px-2.5 text-[11px] font-semibold bg-stone-800 hover:bg-stone-700 text-stone-100 rounded-md inline-flex items-center gap-1 shrink-0"
                  >
                    <MessageSquare className="w-3 h-3" strokeWidth={1.75} />
                    Send SMS
                  </a>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-52 bg-[#1F1E1C] border border-stone-800 rounded-xl animate-pulse" />
          ))}
        </div>
      ) : visibleOrders.length === 0 ? (
        <div className="py-16 text-center text-stone-400 text-sm">
          Kitchen queue is clear. Incoming table and POS orders appear here automatically.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {visibleOrders.map((order) => {
            const action = NEXT_ACTION[order.status];
            const isBusy = busyOrderId === order.id;
            const canComplete = ['new', 'accepted', 'preparing', 'ready', 'served'].includes(order.status);
            return (
              <div
                key={order.id}
                className="bg-[#1D1C1A] border border-stone-800 rounded-xl p-4 flex flex-col justify-between gap-4 min-w-0"
              >
                <div className="min-w-0">
                  <div className="flex items-start justify-between gap-2 pb-3 border-b border-stone-800">
                    <div className="min-w-0">
                      <p className="text-xs font-mono text-stone-400 break-words">
                        {order.orderNumber} · {order.source === 'nfc_guest' ? 'Table Order' : 'Staff POS'}
                      </p>
                      <h3 className="text-lg font-display font-bold text-white mt-0.5 leading-snug">
                        Table {order.tableNumber}
                      </h3>
                    </div>
                    <div className="text-right shrink-0">
                      <span
                        className={`text-xs font-semibold uppercase tracking-wide ${
                          order.status === 'new'
                            ? 'text-red-400'
                            : order.status === 'preparing'
                              ? 'text-amber-400'
                              : order.status === 'ready'
                                ? 'text-sky-400'
                                : order.status === 'cancelled'
                                  ? 'text-stone-500'
                                  : 'text-green-400'
                        }`}
                      >
                        {order.status}
                      </span>
                      <p className="mt-1 text-xs font-mono tabular-nums text-stone-400 inline-flex items-center gap-1">
                        <Clock className="w-3 h-3" strokeWidth={1.75} />
                        {elapsedMins(order.createdAt)}m
                      </p>
                    </div>
                  </div>

                  <ul className="mt-3 space-y-2.5">
                    {order.items.map((item) => (
                      <li key={item.id} className="text-sm min-w-0">
                        <div className="flex items-start justify-between gap-2">
                          <span className="font-medium text-white break-words min-w-0 leading-snug">
                            <span className="font-mono font-bold tabular-nums text-green-400 mr-1.5">
                              {item.quantity}x
                            </span>
                            {item.itemName}
                          </span>
                        </div>
                        {(item.variantName || item.addons.length > 0 || item.instructions) && (
                          <p className="mt-0.5 pl-6 text-xs text-stone-400 break-words leading-relaxed">
                            {[
                              item.variantName,
                              item.addons.map((a) => `+ ${a.name}`).join(', '),
                              item.instructions ? `Note: ${item.instructions}` : '',
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>

                  {order.specialInstructions && (
                    <div className="mt-3 p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200 break-words leading-relaxed">
                      Kitchen Note: {order.specialInstructions}
                    </div>
                  )}
                </div>

                {canUpdate && (canComplete || action) && (
                  <div className="pt-3 border-t border-stone-800 space-y-2">
                    <div className="flex items-center gap-2">
                      {canComplete && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void updateStatus(order, 'completed')}
                          className="flex-1 h-10 px-3 rounded-lg text-xs font-bold bg-[#15803D] hover:bg-[#166534] text-white inline-flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
                        >
                          {isBusy ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <CheckCircle2 className="w-3.5 h-3.5" strokeWidth={2} />
                          )}
                          Complete → Bill Counter
                        </button>
                      )}
                    </div>
                    {(action || ['new', 'accepted'].includes(order.status)) && (
                      <div className="flex items-center gap-2">
                        {action && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void updateStatus(order, action.next)}
                            className={`flex-1 h-9 px-3 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer ${action.btnClass}`}
                          >
                            {action.label}
                          </button>
                        )}
                        {['new', 'accepted'].includes(order.status) && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void updateStatus(order, 'cancelled')}
                            className="h-9 px-3 rounded-lg text-xs font-medium bg-stone-800 hover:bg-red-950 text-red-300 disabled:opacity-50 cursor-pointer"
                          >
                            Cancel
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {order.status === 'completed' && (
                  <div className="pt-2.5 border-t border-stone-800 text-xs text-green-400 font-medium flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" strokeWidth={2} />
                    Completed · Synced to Bill Counter
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* iOS Safari Add to Home Screen Guide (required for iPhone lock-screen push alerts) */}
      <ModalShell
        open={iosGuideOpen}
        onClose={() => setIosGuideOpen(false)}
        title="Install on iPhone / iPad"
        subtitle="Add Resturant - Hub to your Home Screen to receive lock-screen kitchen alerts on iOS."
        maxWidthClass="max-w-sm"
      >
        <div className="p-5 space-y-3 text-xs text-stone-700 leading-relaxed">
          <ol className="list-decimal pl-5 space-y-2">
            <li>Tap the <strong>Share</strong> icon in Safari&apos;s bottom toolbar.</li>
            <li>Scroll down and tap <strong>Add to Home Screen</strong>, then tap <strong>Add</strong>.</li>
            <li>Open <strong>RestHub</strong> from your Home Screen and tap <strong>Enable Lock-Screen Alerts</strong>.</li>
          </ol>
          <button
            type="button"
            onClick={() => setIosGuideOpen(false)}
            className="w-full h-10 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-lg cursor-pointer"
          >
            Got it
          </button>
        </div>
      </ModalShell>
    </div>
  );
}
