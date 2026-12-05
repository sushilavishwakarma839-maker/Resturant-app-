import {
  Check,
  ChefHat,
  Copy,
  Download,
  ExternalLink,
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
import { generateQrDataUrl } from '../lib/exporters';
import type { NfcTag, Restaurant, StationLinks, SubscriptionPlan } from '../types/saas';
import { ModalShell } from './ui/DialogShell';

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
  const [busyTableId, setBusyTableId] = useState<string | null>(null);
  const [busyStation, setBusyStation] = useState<'kitchen' | 'counter' | null>(null);
  const [generatingQrId, setGeneratingQrId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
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

  const getFullTableUrl = (tablePath: string) => {
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    return `${origin}${tablePath}`;
  };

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

  const handleCopyUrl = async (table: AdminTableRow) => {
    const fullUrl = getFullTableUrl(table.tablePath);
    try {
      await navigator.clipboard.writeText(fullUrl);
      setCopiedId(table.id);
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedId(null), 1800);
    } catch {
      onNotify(`Table URL: ${fullUrl}`);
    }
  };

  const handleOpenQr = async (table: AdminTableRow) => {
    setGeneratingQrId(table.id);
    try {
      const fullUrl = getFullTableUrl(table.tablePath);
      const qrDataUrl = await generateQrDataUrl(fullUrl);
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
                        <span className="text-stone-500">Email:</span>{' '}
                        <span className="font-mono text-stone-900 break-all">{details.owner.email}</span>
                      </p>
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

              {/* Table URLs & NFC Activation Controls */}
              <div className="space-y-3 min-w-0">
                <div>
                  <h3 className="text-sm sm:text-base font-display font-bold text-stone-900">
                    Table URLs &amp; NFC Activation ({details.tables.length} tables)
                  </h3>
                  <p className="text-xs sm:text-[13px] text-stone-500 mt-0.5 leading-relaxed">
                    Copy each table URL to encode NFC tags and activate or deactivate NFC per table.
                  </p>
                </div>

                {details.tables.length === 0 ? (
                  <p className="text-xs text-stone-500 py-8 text-center border border-[#E5E2DC] rounded-xl">
                    No tables assigned yet. Set a table count above to generate table URLs and NFC tags.
                  </p>
                ) : (
                  <div className="border border-[#E5E2DC] rounded-xl overflow-hidden">
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-[#F2F0EC] border-b border-[#E5E2DC] text-stone-600">
                          <tr>
                            <th className="py-3 px-4 font-medium">Table</th>
                            <th className="py-3 px-4 font-medium">Table URL (for NFC)</th>
                            <th className="py-3 px-4 font-medium">NFC Status &amp; Tag UID</th>
                            <th className="py-3 px-4 font-medium text-right">NFC Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#E5E2DC]/70">
                          {details.tables.map((t) => {
                            const fullUrl = getFullTableUrl(t.tablePath);
                            const isNfcActive = Boolean(t.activeNfcTag?.isActive);
                            const busy = busyTableId === t.id;
                            const qrBusy = generatingQrId === t.id;
                            return (
                              <tr key={t.id} className="hover:bg-[#F8F7F5]/70">
                                <td className="py-3 px-4 whitespace-nowrap">
                                  <p className="font-semibold text-stone-900">Table {t.tableNumber}</p>
                                  <p className="text-[11px] text-stone-500">
                                    {t.label} · {t.capacity} seats
                                  </p>
                                </td>
                                <td className="py-3 px-4 max-w-[300px]">
                                  <div className="flex items-center gap-2">
                                    <span
                                      className="font-mono text-[11px] text-stone-800 truncate block"
                                      title={fullUrl}
                                    >
                                      {fullUrl}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => void handleCopyUrl(t)}
                                      className="h-7 px-2 text-[11px] font-medium border border-stone-300 rounded-lg hover:bg-stone-100 inline-flex items-center gap-1 shrink-0 cursor-pointer"
                                    >
                                      {copiedId === t.id ? (
                                        <>
                                          <Check className="w-3 h-3 text-[#15803D]" strokeWidth={2} /> Copied
                                        </>
                                      ) : (
                                        <>
                                          <Copy className="w-3 h-3" strokeWidth={1.75} /> Copy
                                        </>
                                      )}
                                    </button>
                                  </div>
                                </td>
                                <td className="py-3 px-4 whitespace-nowrap">
                                  <span
                                    className={`font-semibold ${
                                      isNfcActive ? 'text-[#15803D]' : 'text-red-700'
                                    }`}
                                  >
                                    {isNfcActive ? 'NFC Active' : 'NFC Inactive'}
                                  </span>
                                  {t.activeNfcTag && (
                                    <p className="font-mono text-[10px] text-stone-500 mt-0.5">
                                      UID: {t.activeNfcTag.tagUid}
                                    </p>
                                  )}
                                </td>
                                <td className="py-3 px-4 text-right whitespace-nowrap">
                                  <div className="inline-flex items-center gap-1.5">
                                    {isNfcActive ? (
                                      <>
                                        <button
                                          type="button"
                                          disabled={busy}
                                          onClick={() => void handleNfcAction(t.id, 'reissue')}
                                          title="Generate new NFC Tag UID"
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
                                        className="h-8 px-2.5 text-[11px] font-semibold bg-[#15803D] hover:bg-[#166534] text-white rounded-lg inline-flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                                      >
                                        <Power className="w-3 h-3" strokeWidth={1.75} /> Activate NFC
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      disabled={qrBusy}
                                      onClick={() => void handleOpenQr(t)}
                                      aria-label={`View QR code for Table ${t.tableNumber}`}
                                      title="View QR & Printable Stand"
                                      className="w-8 h-8 inline-flex items-center justify-center border border-stone-300 text-stone-700 hover:bg-stone-100 rounded-lg disabled:opacity-50 cursor-pointer"
                                    >
                                      {qrBusy ? (
                                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                      ) : (
                                        <QrCode className="w-3.5 h-3.5" strokeWidth={1.75} />
                                      )}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        onClose();
                                        onNavigate(t.tablePath);
                                      }}
                                      aria-label={`Open live menu for Table ${t.tableNumber}`}
                                      title="Open Table Menu"
                                      className="w-8 h-8 inline-flex items-center justify-center border border-stone-300 text-stone-700 hover:bg-stone-100 rounded-lg cursor-pointer"
                                    >
                                      <ExternalLink className="w-3.5 h-3.5" strokeWidth={1.75} />
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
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
            <div className="flex items-center justify-center gap-2 no-print">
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
