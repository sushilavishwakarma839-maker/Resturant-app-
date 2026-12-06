import {
  Check,
  ChefHat,
  Copy,
  Download,
  ExternalLink,
  KeyRound,
  Loader2,
  Mail,
  MapPin,
  Phone,
  Power,
  Printer,
  QrCode,
  Receipt,
  RefreshCw,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '../lib/api';
import { buildFullTableUrl, copyTextToClipboard, generateQrDataUrl } from '../lib/exporters';
import type { NfcTag, Restaurant, StationLinks, SubscriptionPlan } from '../types/saas';
import { ModalShell, PasswordInput } from './ui/DialogShell';

interface AdminTableRow {
  id: string;
  tableNumber: string;
  label: string;
  capacity: number;
  status: string;
  tablePath: string;
  activeNfcTag: NfcTag | null;
}

interface AdminRestaurantDetailsResponse {
  restaurant: Restaurant;
  owner: {
    id: string;
    fullName: string;
    email: string;
    mobile: string;
    isActive: boolean;
    hasPassword?: boolean;
    createdAt: string;
  } | null;
  subscription: {
    id: string;
    planId: string;
    status: string;
    startsAt: string;
    endsAt: string;
    graceUntil: string | null;
    daysRemaining: number;
    plan: SubscriptionPlan | null;
  } | null;
  stations: StationLinks;
  tables: AdminTableRow[];
}

interface AdminRestaurantDetailModalProps {
  restaurantId: string;
  onClose: () => void;
  onNavigate: (path: string) => void;
  onUpdated: () => Promise<void>;
  onNotify: (msg: string) => void;
}

export function AdminRestaurantDetailModal({
  restaurantId,
  onClose,
  onNavigate,
  onUpdated,
  onNotify,
}: AdminRestaurantDetailModalProps) {
  const [details, setDetails] = useState<AdminRestaurantDetailsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [tableCountInput, setTableCountInput] = useState('');
  const [savingTables, setSavingTables] = useState(false);
  const [newOwnerPassword, setNewOwnerPassword] = useState('');
  const [savingOwnerPassword, setSavingOwnerPassword] = useState(false);
  const [busyTableId, setBusyTableId] = useState<string | null>(null);
  const [busyStation, setBusyStation] = useState<'kitchen' | 'counter' | null>(null);
  const [busyControl, setBusyControl] = useState<'table' | 'subscription' | null>(null);
  const [generatingQrId, setGeneratingQrId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [qrMap, setQrMap] = useState<Record<string, string>>({});
  const [qrPreview, setQrPreview] = useState<{
    table: AdminTableRow;
    fullUrl: string;
    qrDataUrl: string;
  } | null>(null);

  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const loadDetails = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<AdminRestaurantDetailsResponse>(
        `/api/admin/restaurants/${restaurantId}/details`,
      );
      setDetails(res);
      setTableCountInput(String(res.tables.length));
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to load restaurant details.');
      onClose();
    } finally {
      setLoading(false);
    }
  }, [restaurantId, onNotify, onClose]);

  useEffect(() => {
    void loadDetails();
  }, [loadDetails]);

  useEffect(() => {
    if (!details?.tables?.length) {
      setQrMap({});
      return;
    }
    let active = true;
    const generateAll = async () => {
      const entries = await Promise.all(
        details.tables.map(async (table) => {
          if (!table.tablePath) return [table.id, ''] as const;
          try {
            const dataUrl = await generateQrDataUrl(buildFullTableUrl(table.tablePath));
            return [table.id, dataUrl] as const;
          } catch {
            return [table.id, ''] as const;
          }
        }),
      );
      if (!active) return;
      const next: Record<string, string> = {};
      for (const [id, url] of entries) {
        if (url) next[id] = url;
      }
      setQrMap(next);
    };
    void generateAll();
    return () => {
      active = false;
    };
  }, [details]);

  const getFullTableUrl = (tablePath: string) => (tablePath ? buildFullTableUrl(tablePath) : '');

  const handleUpdateTables = async () => {
    if (!details) return;
    const count = Number(tableCountInput);
    if (!Number.isInteger(count) || count < 0 || count > 200) {
      onNotify('Enter a whole number of tables between 0 and 200.');
      return;
    }
    setSavingTables(true);
    try {
      await apiFetch(`/api/admin/restaurants/${restaurantId}/tables`, {
        method: 'PUT',
        body: { tableCount: count },
      });
      onNotify(`Updated ${details.restaurant.name} to ${count} active tables.`);
      await Promise.all([loadDetails(), onUpdated()]);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to update tables.');
    } finally {
      setSavingTables(false);
    }
  };

  const handleSetOwnerPassword = async () => {
    if (!details?.owner) return;
    if (newOwnerPassword.length < 6) {
      onNotify('Enter a password with at least 6 characters.');
      return;
    }
    setSavingOwnerPassword(true);
    try {
      await apiFetch(`/api/admin/restaurants/${restaurantId}/owner-password`, {
        method: 'POST',
        body: { newPassword: newOwnerPassword },
      });
      setNewOwnerPassword('');
      onNotify(`Owner login password updated for ${details.owner.email}.`);
      await loadDetails();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to update owner password.');
    } finally {
      setSavingOwnerPassword(false);
    }
  };

  const handleNfcAction = async (tableId: string, action: 'activate' | 'deactivate' | 'reissue') => {
    setBusyTableId(tableId);
    try {
      await apiFetch(`/api/admin/restaurants/${restaurantId}/tables/${tableId}/nfc`, {
        method: 'POST',
        body: { action },
      });
      onNotify(
        action === 'deactivate'
          ? 'Table NFC deactivated.'
          : action === 'reissue'
            ? 'New NFC Tag UID generated.'
            : 'Table NFC activated.',
      );
      await Promise.all([loadDetails(), onUpdated()]);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'NFC update failed.');
    } finally {
      setBusyTableId(null);
    }
  };

  const handleStationUpdate = async (
    station: 'kitchen' | 'counter',
    payload: { kitchenEnabled?: boolean; billCounterEnabled?: boolean },
  ) => {
    if (busyStation) return;
    setBusyStation(station);
    try {
      const res = await apiFetch<{ stations: StationLinks }>(
        `/api/admin/restaurants/${restaurantId}/stations`,
        {
          method: 'POST',
          body: payload,
        },
      );
      setDetails((prev) => (prev ? { ...prev, stations: res.stations } : prev));
      if (typeof payload.kitchenEnabled === 'boolean') {
        onNotify(payload.kitchenEnabled ? 'Kitchen enabled for this restaurant.' : 'Kitchen disabled.');
      } else if (typeof payload.billCounterEnabled === 'boolean') {
        onNotify(payload.billCounterEnabled ? 'Bill Counter enabled for this restaurant.' : 'Bill Counter disabled.');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Update failed.');
    } finally {
      setBusyStation(null);
    }
  };

  const handleControlUpdate = async (
    kind: 'table' | 'subscription',
    payload: { allowRestaurantTableControl?: boolean; subscriptionRequired?: boolean },
  ) => {
    if (busyControl || !details) return;
    setBusyControl(kind);
    try {
      const res = await apiFetch<{
        restaurant: {
          allowRestaurantTableControl: boolean;
          subscriptionRequired: boolean;
        };
      }>(`/api/admin/restaurants/${restaurantId}/controls`, {
        method: 'PATCH',
        body: payload,
      });
      setDetails((prev) =>
        prev
          ? {
              ...prev,
              restaurant: {
                ...prev.restaurant,
                allowRestaurantTableControl: res.restaurant.allowRestaurantTableControl,
                subscriptionRequired: res.restaurant.subscriptionRequired,
              },
            }
          : prev,
      );
      if (kind === 'table') {
        onNotify(
          res.restaurant.allowRestaurantTableControl
            ? 'Restaurant can now add/remove tables and rotate signed URLs.'
            : 'Table & URL management restricted to Admin only.',
        );
      } else {
        onNotify(
          res.restaurant.subscriptionRequired
            ? 'Subscription check enabled for this restaurant.'
            : 'Subscription check disabled (free-pass access enabled).',
        );
      }
      await onUpdated();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to update control.');
    } finally {
      setBusyControl(null);
    }
  };

  const handleCopyUrl = async (table: AdminTableRow) => {
    if (!table.tablePath) {
      onNotify(`Activate NFC/QR for Table ${table.tableNumber} first.`);
      return;
    }
    const fullUrl = getFullTableUrl(table.tablePath);
    const copied = await copyTextToClipboard(fullUrl);
    if (copied) {
      setCopiedId(table.id);
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedId(null), 1800);
      onNotify(`Copied verified Table ${table.tableNumber} URL.`);
    } else {
      onNotify(`Table URL: ${fullUrl}`);
    }
  };

  const handleOpenQr = async (table: AdminTableRow) => {
    if (!table.tablePath) {
      onNotify(`Activate NFC/QR for Table ${table.tableNumber} first.`);
      return;
    }
    const fullUrl = getFullTableUrl(table.tablePath);
    if (qrMap[table.id]) {
      setQrPreview({ table, fullUrl, qrDataUrl: qrMap[table.id] });
      return;
    }
    setGeneratingQrId(table.id);
    try {
      const qrDataUrl = await generateQrDataUrl(fullUrl);
      setQrMap((prev) => ({ ...prev, [table.id]: qrDataUrl }));
      setQrPreview({ table, fullUrl, qrDataUrl });
    } catch {
      onNotify('Unable to generate QR code for this table.');
    } finally {
      setGeneratingQrId(null);
    }
  };

  return (
    <>
      <ModalShell
        open
        onClose={onClose}
        title={details ? details.restaurant.name : 'Loading restaurant information...'}
        subtitle={
          details
            ? `${details.restaurant.restaurantType} · ${details.restaurant.accountStatus} · Registered ${new Date(details.restaurant.createdAt).toLocaleDateString()}`
            : undefined
        }
        maxWidthClass="max-w-5xl"
      >
        <div className="p-5 space-y-6">
          {loading || !details ? (
            <div className="space-y-3">
              <div className="h-32 bg-[#F2F0EC] rounded-xl animate-pulse" />
              <div className="h-52 bg-[#F2F0EC] rounded-xl animate-pulse" />
            </div>
          ) : (
            <>
              {/* Restaurant Information, Address & Owner Details */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="p-4 rounded-xl border border-[#E5E2DC] bg-[#F8F7F5]/60 space-y-2.5 text-xs sm:text-[13px] min-w-0">
                  <h3 className="text-sm sm:text-base font-display font-bold text-stone-900">
                    Restaurant Information &amp; Address
                  </h3>
                  <div className="space-y-2 text-stone-700">
                    <p className="flex items-start gap-2">
                      <MapPin className="w-4 h-4 text-[#15803D] shrink-0 mt-0.5" strokeWidth={1.75} />
                      <span className="min-w-0 break-words leading-relaxed">
                        {details.restaurant.address || 'Address not provided'}
                      </span>
                    </p>
                    <p className="flex items-center gap-2">
                      <Phone className="w-4 h-4 text-[#15803D] shrink-0" strokeWidth={1.75} />
                      <span className="font-mono break-all">{details.restaurant.mobile || '—'}</span>
                    </p>
                    <p className="flex items-center gap-2">
                      <Mail className="w-4 h-4 text-[#15803D] shrink-0" strokeWidth={1.75} />
                      <span className="font-mono break-all">{details.restaurant.email || '—'}</span>
                    </p>
                  </div>
                  <div className="pt-2.5 border-t border-[#E5E2DC] grid grid-cols-2 gap-2 text-xs">
                    <div className="min-w-0">
                      <span className="text-stone-500 block">GSTIN</span>
                      <span className="font-mono font-semibold text-stone-900 break-all">
                        {details.restaurant.gstin || '—'}
                      </span>
                    </div>
                    <div className="min-w-0">
                      <span className="text-stone-500 block">Opening Hours</span>
                      <span className="font-medium text-stone-900 break-words">
                        {details.restaurant.openingHours || '—'}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="p-4 rounded-xl border border-[#E5E2DC] bg-[#F8F7F5]/60 space-y-3 text-xs sm:text-[13px] min-w-0">
                  <h3 className="text-sm sm:text-base font-display font-bold text-stone-900">
                    Owner Contact &amp; Table Allocation
                  </h3>
                  {details.owner && (
                    <div className="space-y-1 text-stone-700">
                      <p>
                        <span className="text-stone-500">Owner:</span>{' '}
                        <strong className="text-stone-900">{details.owner.fullName}</strong>
                      </p>
                      <p>
                        <span className="text-stone-500">Phone:</span>{' '}
                        <span className="font-mono text-stone-900">{details.owner.mobile || '—'}</span>
                      </p>
                      <p>
                        <span className="text-stone-500">Login Email:</span>{' '}
                        <span className="font-mono text-stone-900 break-all">{details.owner.email}</span>
                      </p>
                      <p>
                        <span className="text-stone-500">Restaurant Code:</span>{' '}
                        <span className="font-mono text-stone-900">{details.restaurant.slug}</span>
                      </p>
                    </div>
                  )}

                  {details.owner && (
                    <div className="pt-2.5 border-t border-[#E5E2DC] space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label
                          htmlFor="admin-owner-password"
                          className="text-[11px] font-semibold text-stone-700 inline-flex items-center gap-1"
                        >
                          <KeyRound className="w-3.5 h-3.5 text-[#15803D]" strokeWidth={1.75} />
                          Owner Login Password
                        </label>
                        <span
                          className={`text-[11px] font-semibold ${
                            details.owner.hasPassword ? 'text-[#15803D]' : 'text-amber-700'
                          }`}
                        >
                          {details.owner.hasPassword ? 'Password set' : 'Not set yet'}
                        </span>
                      </div>
                      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                        <div className="flex-1 min-w-0">
                          <PasswordInput
                            id="admin-owner-password"
                            value={newOwnerPassword}
                            onChange={(e) => setNewOwnerPassword(e.target.value)}
                            placeholder="New password (min 6 chars)"
                            autoComplete="new-password"
                            inputClassName="h-9 text-xs"
                          />
                        </div>
                        <button
                          type="button"
                          disabled={savingOwnerPassword || newOwnerPassword.length < 6}
                          onClick={() => void handleSetOwnerPassword()}
                          className="h-9 px-3.5 text-xs font-semibold text-white bg-stone-900 hover:bg-stone-800 rounded-lg inline-flex items-center justify-center gap-1.5 disabled:opacity-50 shrink-0 cursor-pointer"
                        >
                          {savingOwnerPassword && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          {details.owner.hasPassword ? 'Reset Password' : 'Set Password'}
                        </button>
                      </div>
                    </div>
                  )}

                  {details.subscription && (
                    <div className="pt-2 border-t border-[#E5E2DC] text-[11px] text-stone-600 font-mono tabular-nums">
                      Plan: <strong className="text-stone-900 font-sans">{details.subscription.plan?.name || 'Custom'}</strong>{' '}
                      ({details.subscription.status}) · Exp:{' '}
                      {new Date(details.subscription.endsAt).toLocaleDateString()}
                    </div>
                  )}

                  <div className="pt-2.5 border-t border-[#E5E2DC]">
                    <label
                      htmlFor="admin-table-count"
                      className="block text-[11px] font-semibold text-stone-700 mb-1.5"
                    >
                      Set Total Assigned Tables
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        id="admin-table-count"
                        type="number"
                        min={0}
                        max={200}
                        value={tableCountInput}
                        onChange={(e) => setTableCountInput(e.target.value)}
                        className="w-24 h-9 px-3 text-xs font-mono tabular-nums bg-white text-stone-900 border border-stone-300 rounded-lg focus:border-[#15803D]"
                      />
                      <button
                        type="button"
                        disabled={savingTables}
                        onClick={() => void handleUpdateTables()}
                        className="h-9 px-4 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-lg inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                      >
                        {savingTables && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        {savingTables ? 'Saving...' : 'Update Tables'}
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* Per-Restaurant Admin ON/OFF Controls */}
              <div className="space-y-3 min-w-0">
                <div>
                  <h3 className="text-sm sm:text-base font-display font-bold text-stone-900">
                    Table Control &amp; Subscription Access
                  </h3>
                  <p className="text-xs sm:text-[13px] text-stone-500 mt-0.5 leading-relaxed">
                    Grant or revoke this restaurant&apos;s ability to add/remove tables &amp; URLs, and toggle subscription enforcement independently.
                  </p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {(() => {
                    const tableCtrlOn = Boolean(details.restaurant.allowRestaurantTableControl);
                    const subReqOn = details.restaurant.subscriptionRequired !== false;
                    return (
                      <>
                        <div className="p-4 rounded-xl border border-[#E5E2DC] bg-[#F8F7F5]/60 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 min-w-0">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <p className="text-sm font-display font-bold text-stone-900">
                                Restaurant Table &amp; URL Control
                              </p>
                              <span
                                className={`text-xs font-semibold ${
                                  tableCtrlOn ? 'text-[#15803D]' : 'text-stone-500'
                                }`}
                              >
                                {tableCtrlOn ? 'ON' : 'OFF'}
                              </span>
                            </div>
                            <p className="text-xs text-stone-500 leading-relaxed mt-0.5">
                              {tableCtrlOn
                                ? 'This restaurant can add/remove tables, rotate signed URLs, and download QR packs.'
                                : 'Only Super Admin can add or remove tables for this restaurant.'}
                            </p>
                          </div>
                          <button
                            type="button"
                            disabled={busyControl === 'table'}
                            onClick={() =>
                              void handleControlUpdate('table', {
                                allowRestaurantTableControl: !tableCtrlOn,
                              })
                            }
                            className={`h-9 px-3.5 text-xs font-bold rounded-lg border shrink-0 disabled:opacity-50 cursor-pointer ${
                              tableCtrlOn
                                ? 'bg-[#15803D] border-[#15803D] text-white hover:bg-[#166534]'
                                : 'bg-white border-stone-300 text-stone-800 hover:bg-stone-50'
                            }`}
                          >
                            {busyControl === 'table'
                              ? 'Saving...'
                              : tableCtrlOn
                                ? 'Turn OFF'
                                : 'Turn ON'}
                          </button>
                        </div>

                        <div className="p-4 rounded-xl border border-[#E5E2DC] bg-[#F8F7F5]/60 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 min-w-0">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <p className="text-sm font-display font-bold text-stone-900">
                                Subscription Enforcement
                              </p>
                              <span
                                className={`text-xs font-semibold ${
                                  subReqOn ? 'text-stone-900' : 'text-amber-700'
                                }`}
                              >
                                {subReqOn ? 'ON' : 'OFF (Free Access)'}
                              </span>
                            </div>
                            <p className="text-xs text-stone-500 leading-relaxed mt-0.5">
                              {subReqOn
                                ? 'Restaurant must keep an active or trial subscription plan.'
                                : 'Bypassed — restaurant stays active even without a paid plan.'}
                            </p>
                          </div>
                          <button
                            type="button"
                            disabled={busyControl === 'subscription'}
                            onClick={() =>
                              void handleControlUpdate('subscription', {
                                subscriptionRequired: !subReqOn,
                              })
                            }
                            className={`h-9 px-3.5 text-xs font-bold rounded-lg border shrink-0 disabled:opacity-50 cursor-pointer ${
                              subReqOn
                                ? 'bg-stone-900 border-stone-900 text-white hover:bg-stone-800'
                                : 'bg-amber-50 border-amber-300 text-amber-900 hover:bg-amber-100'
                            }`}
                          >
                            {busyControl === 'subscription'
                              ? 'Saving...'
                              : subReqOn
                                ? 'Turn OFF'
                                : 'Turn ON'}
                          </button>
                        </div>
                      </>
                    );
                  })()}
                </div>
              </div>

              {/* Connected Kitchen & Bill Counter Options (No external URLs) */}
              <div className="space-y-3 min-w-0">
                <div>
                  <h3 className="text-sm sm:text-base font-display font-bold text-stone-900">
                    Kitchen &amp; Bill Counter
                  </h3>
                  <p className="text-xs sm:text-[13px] text-stone-500 mt-0.5 leading-relaxed">
                    Connected directly inside this restaurant&apos;s workspace. Table orders go to Kitchen; marking an order complete updates Bill Counter automatically.
                  </p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {[
                    {
                      key: 'kitchen' as const,
                      title: 'Kitchen',
                      desc: 'Receives live table orders. Clicking Complete sends order details to Bill Counter.',
                      icon: ChefHat,
                      enabled: details.stations.kitchenEnabled,
                    },
                    {
                      key: 'counter' as const,
                      title: 'Bill Counter',
                      desc: 'Shows completed order items, GST bills, and payment collection.',
                      icon: Receipt,
                      enabled: details.stations.billCounterEnabled,
                    },
                  ].map((st) => {
                    const Icon = st.icon;
                    const isBusy = busyStation === st.key;
                    return (
                      <div
                        key={st.key}
                        className="p-4 rounded-xl border border-[#E5E2DC] bg-[#F8F7F5]/60 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 min-w-0"
                      >
                        <div className="flex items-start gap-2.5 min-w-0 flex-1">
                          <div className="w-8 h-8 rounded-lg bg-white border border-[#E5E2DC] flex items-center justify-center text-stone-800 shrink-0">
                            <Icon className="w-4 h-4" strokeWidth={1.75} />
                          </div>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <p className="text-sm font-display font-bold text-stone-900">{st.title}</p>
                              <span
                                className={`text-xs font-semibold ${
                                  st.enabled ? 'text-[#15803D]' : 'text-red-700'
                                }`}
                              >
                                {st.enabled ? 'Connected' : 'Disabled'}
                              </span>
                            </div>
                            <p className="text-xs text-stone-500 leading-relaxed mt-0.5 break-words">{st.desc}</p>
                          </div>
                        </div>

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() =>
                            void handleStationUpdate(
                              st.key,
                              st.key === 'kitchen'
                                ? { kitchenEnabled: !st.enabled }
                                : { billCounterEnabled: !st.enabled },
                            )
                          }
                          className={`h-8 px-3 text-xs font-medium border rounded-lg inline-flex items-center gap-1 shrink-0 disabled:opacity-50 cursor-pointer ${
                            st.enabled
                              ? 'border-red-200 text-red-700 hover:bg-red-50 bg-white'
                              : 'border-[#15803D]/30 text-[#15803D] hover:bg-green-50 bg-white'
                          }`}
                        >
                          <Power className="w-3 h-3" strokeWidth={1.75} />
                          {st.enabled ? 'Disable' : 'Enable'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Table QR Codes, Tamper-Proof URLs & NFC Activation Controls */}
              <div className="space-y-3 min-w-0">
                <div>
                  <h3 className="text-sm sm:text-base font-display font-bold text-stone-900">
                    Table QR Codes, Signed URLs &amp; NFC ({details.tables.length} tables)
                  </h3>
                  <p className="text-xs sm:text-[13px] text-stone-500 mt-0.5 leading-relaxed">
                    Every table has both a scannable QR code and a tamper-proof signed URL. Reissuing NFC automatically rotates the link and invalidates old URLs.
                  </p>
                </div>

                {details.tables.length === 0 ? (
                  <p className="text-xs text-stone-500 py-8 text-center border border-[#E5E2DC] rounded-xl">
                    No tables assigned yet. Set a table count above to generate table QR codes, signed URLs, and NFC tags.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                    {details.tables.map((t) => {
                      const fullUrl = getFullTableUrl(t.tablePath);
                      const qrSrc = qrMap[t.id] || '';
                      const isNfcActive = Boolean(t.activeNfcTag?.isActive && t.tablePath);
                      const busy = busyTableId === t.id;
                      const qrBusy = generatingQrId === t.id;
                      return (
                        <div
                          key={t.id}
                          className="p-4 rounded-xl border border-[#E5E2DC] bg-white flex flex-col gap-3 min-w-0"
                        >
                          <div className="flex items-start gap-3.5 min-w-0">
                            {/* Live Inline Scannable QR Code */}
                            <div className="shrink-0 flex flex-col items-center gap-1.5">
                              {isNfcActive ? (
                                <button
                                  type="button"
                                  onClick={() => void handleOpenQr(t)}
                                  title={`Enlarge QR code for Table ${t.tableNumber}`}
                                  className="w-20 h-20 p-1 bg-white border border-[#E5E2DC] hover:border-[#15803D] rounded-lg flex items-center justify-center cursor-pointer transition-colors"
                                >
                                  {qrSrc ? (
                                    <img
                                      src={qrSrc}
                                      alt={`QR Code for Table ${t.tableNumber}`}
                                      className="w-full h-full object-contain"
                                    />
                                  ) : (
                                    <QrCode className="w-7 h-7 text-stone-400" strokeWidth={1.5} />
                                  )}
                                </button>
                              ) : (
                                <div className="w-20 h-20 p-1 bg-stone-50 border border-dashed border-stone-300 rounded-lg flex flex-col items-center justify-center text-stone-400 gap-1">
                                  <QrCode className="w-5 h-5" strokeWidth={1.5} />
                                  <span className="text-[9px] font-medium uppercase">Inactive</span>
                                </div>
                              )}
                              {isNfcActive && qrSrc && (
                                <a
                                  href={qrSrc}
                                  download={`${details.restaurant.slug}-table-${t.tableNumber}-qr.png`}
                                  className="text-[10px] font-semibold text-[#15803D] hover:underline inline-flex items-center gap-0.5"
                                >
                                  <Download className="w-2.5 h-2.5" strokeWidth={2} />
                                  Save QR
                                </a>
                              )}
                            </div>

                            {/* Table Metadata + Signed URL */}
                            <div className="min-w-0 flex-1 space-y-2">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="min-w-0">
                                  <p className="text-sm font-display font-bold text-stone-900">
                                    Table {t.tableNumber}
                                    <span className="ml-1.5 text-xs font-sans font-normal text-stone-500">
                                      ({t.label} · {t.capacity} seats)
                                    </span>
                                  </p>
                                  {t.activeNfcTag && (
                                    <p className="font-mono text-[10px] text-stone-500 truncate mt-0.5">
                                      NFC UID: {t.activeNfcTag.tagUid}
                                    </p>
                                  )}
                                </div>
                                <span
                                  className={`text-xs font-semibold shrink-0 ${
                                    isNfcActive ? 'text-[#15803D]' : 'text-red-700'
                                  }`}
                                >
                                  {isNfcActive ? 'Active & Signed' : 'Deactivated'}
                                </span>
                              </div>

                              {isNfcActive ? (
                                <div
                                  className="p-2 rounded-lg bg-[#F8F7F5] border border-[#E5E2DC] font-mono text-[10px] leading-relaxed text-stone-800 break-all"
                                  title={fullUrl}
                                >
                                  {fullUrl}
                                </div>
                              ) : (
                                <div className="p-2 rounded-lg bg-red-50 border border-red-200 text-[11px] text-red-700">
                                  Link disabled — activate NFC to generate a verified QR &amp; URL.
                                </div>
                              )}
                            </div>
                          </div>

                          {/* Unified Action Bar */}
                          <div className="pt-2.5 border-t border-[#E5E2DC]/80 flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <button
                                type="button"
                                disabled={!isNfcActive}
                                onClick={() => void handleCopyUrl(t)}
                                className="h-8 px-2.5 text-[11px] font-medium border border-stone-300 text-stone-800 bg-white hover:bg-stone-50 rounded-lg inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer"
                              >
                                {copiedId === t.id ? (
                                  <>
                                    <Check className="w-3 h-3 text-[#15803D]" strokeWidth={2} /> Copied
                                  </>
                                ) : (
                                  <>
                                    <Copy className="w-3 h-3" strokeWidth={1.75} /> Copy URL
                                  </>
                                )}
                              </button>
                              <button
                                type="button"
                                disabled={!isNfcActive || qrBusy}
                                onClick={() => void handleOpenQr(t)}
                                className="h-8 px-2.5 text-[11px] font-medium border border-stone-300 text-stone-800 bg-white hover:bg-stone-50 rounded-lg inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer"
                              >
                                {qrBusy ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : (
                                  <QrCode className="w-3 h-3" strokeWidth={1.75} />
                                )}
                                Print QR
                              </button>
                              <button
                                type="button"
                                disabled={!isNfcActive}
                                onClick={() => {
                                  onClose();
                                  onNavigate(t.tablePath);
                                }}
                                className="h-8 px-2.5 text-[11px] font-semibold bg-[#15803D] hover:bg-[#166534] text-white rounded-lg inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer"
                              >
                                <ExternalLink className="w-3 h-3" strokeWidth={1.75} /> Open
                              </button>
                            </div>

                            <div className="flex items-center gap-1.5">
                              {isNfcActive ? (
                                <>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void handleNfcAction(t.id, 'reissue')}
                                    title="Generate new NFC Tag UID & rotate signed URL"
                                    className="h-8 px-2.5 text-[11px] font-medium border border-stone-300 text-stone-700 hover:bg-stone-100 rounded-lg inline-flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                                  >
                                    <RefreshCw className="w-3 h-3" strokeWidth={1.75} /> Reissue
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void handleNfcAction(t.id, 'deactivate')}
                                    className="h-8 px-2.5 text-[11px] font-medium border border-red-200 text-red-700 hover:bg-red-50 rounded-lg inline-flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                                  >
                                    <Power className="w-3 h-3" strokeWidth={1.75} /> Deactivate
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleNfcAction(t.id, 'activate')}
                                  className="h-8 px-3 text-[11px] font-semibold bg-stone-900 hover:bg-stone-800 text-white rounded-lg inline-flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                                >
                                  <Power className="w-3 h-3" strokeWidth={1.75} /> Activate NFC
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </ModalShell>

      {/* Admin QR & NFC Encode Preview Modal */}
      <ModalShell
        open={Boolean(qrPreview && details)}
        onClose={() => setQrPreview(null)}
        title={qrPreview ? `Table ${qrPreview.table.tableNumber} · NFC & QR Link` : undefined}
        subtitle={details?.restaurant.name}
        maxWidthClass="max-w-sm"
        zIndexClass="z-[60]"
      >
        {qrPreview && details && (
          <div className="p-5 text-center space-y-4">
            <div className="p-3 bg-white border border-[#E5E2DC] rounded-xl inline-block">
              <img
                src={qrPreview.qrDataUrl}
                alt={`QR Code for Table ${qrPreview.table.tableNumber}`}
                className="w-48 h-48 mx-auto"
              />
            </div>
            <div className="p-2.5 bg-[#F8F7F5] border border-[#E5E2DC] rounded-lg text-[11px] font-mono text-stone-800 break-all">
              {qrPreview.fullUrl}
            </div>
            <p className="text-[11px] text-stone-500">
              Tamper-protected link: editing the restaurant code, table number, or security key blocks access.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2 no-print">
              <button
                type="button"
                onClick={() => void handleCopyUrl(qrPreview.table)}
                className="h-9 px-3 text-xs font-medium border border-stone-300 text-stone-800 bg-white hover:bg-stone-50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
              >
                {copiedId === qrPreview.table.id ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-[#15803D]" strokeWidth={2} /> Copied
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" strokeWidth={1.75} /> Copy Link
                  </>
                )}
              </button>
              <a
                href={qrPreview.qrDataUrl}
                download={`${details.restaurant.slug}-table-${qrPreview.table.tableNumber}-qr.png`}
                className="h-9 px-3.5 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-lg inline-flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" strokeWidth={1.75} /> Download
              </a>
              <button
                type="button"
                onClick={() => window.print()}
                className="h-9 px-3.5 text-xs font-medium border border-stone-300 text-stone-700 hover:bg-stone-50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" strokeWidth={1.75} /> Print
              </button>
            </div>
          </div>
        )}
      </ModalShell>
    </>
  );
}
