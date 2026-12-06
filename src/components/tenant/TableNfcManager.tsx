import {
  BellRing,
  Check,
  Copy,
  Download,
  ExternalLink,
  Link2,
  Loader2,
  Mail,
  MessageSquare,
  Phone,
  Plus,
  Printer,
  QrCode,
  RefreshCw,
  Send,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { apiFetch } from '../../lib/api';
import {
  buildFullTableUrl,
  copyTextToClipboard,
  formatMoney,
  generateQrDataUrl,
} from '../../lib/exporters';
import {
  getTableStatusMeta,
  TABLE_STATUS_META,
  TABLE_STATUS_ORDER,
} from '../../lib/tableStatusMeta';
import type { RestaurantTable, TableStatus } from '../../types/saas';
import { ConfirmDialog, ModalShell } from '../ui/DialogShell';

interface AdminContactInfo {
  email: string;
  phone: string;
}

interface TableNfcManagerProps {
  restaurantSlug: string;
  restaurantName: string;
  currency: string;
  canManage: boolean;
  refreshSignal?: number;
  onNotify: (msg: string) => void;
  onNavigate: (path: string) => void;
}

export function TableNfcManager({
  restaurantSlug,
  restaurantName,
  currency,
  canManage,
  refreshSignal = 0,
  onNotify,
  onNavigate,
}: TableNfcManagerProps) {
  const [tables, setTables] = useState<RestaurantTable[]>([]);
  const [allowTableControl, setAllowTableControl] = useState(false);
  const [adminContact, setAdminContact] = useState<AdminContactInfo>({
    email: 'rkg606008@gmail.com',
    phone: '8962941437',
  });
  const [loading, setLoading] = useState(true);
  const [updatingTableId, setUpdatingTableId] = useState<string | null>(null);
  const [rotatingTableId, setRotatingTableId] = useState<string | null>(null);
  const [downloadingAll, setDownloadingAll] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [generatingQrId, setGeneratingQrId] = useState<string | null>(null);
  const [qrMap, setQrMap] = useState<Record<string, string>>({});
  const [qrPreview, setQrPreview] = useState<{
    table: RestaurantTable;
    tablePath: string;
    fullUrl: string;
    qrDataUrl: string;
  } | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  // Add / Remove Table Controls (enabled when Admin grants self-service table control)
  const [addTableOpen, setAddTableOpen] = useState(false);
  const [newTableNumber, setNewTableNumber] = useState('');
  const [newTableLabel, setNewTableLabel] = useState('');
  const [newTableCapacity, setNewTableCapacity] = useState('4');
  const [creatingTable, setCreatingTable] = useState(false);
  const [tableToDelete, setTableToDelete] = useState<RestaurantTable | null>(null);
  const [deletingTable, setDeletingTable] = useState(false);

  // Request More Tables Modal
  const [requestOpen, setRequestOpen] = useState(false);
  const [requestedCount, setRequestedCount] = useState('5');
  const [requestNote, setRequestNote] = useState('');
  const [submittingRequest, setSubmittingRequest] = useState(false);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const loadTables = useCallback(async () => {
    try {
      const res = await apiFetch<{
        tables: RestaurantTable[];
        allowRestaurantTableControl?: boolean;
        adminContact?: AdminContactInfo;
      }>('/api/tenant/tables');
      setTables(res.tables);
      setAllowTableControl(Boolean(res.allowRestaurantTableControl));
      if (res.adminContact?.email || res.adminContact?.phone) {
        setAdminContact({
          email: res.adminContact.email || 'rkg606008@gmail.com',
          phone: res.adminContact.phone || '8962941437',
        });
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to load tables.');
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void loadTables();
  }, [loadTables, refreshSignal]);

  // Pre-generate scannable inline QR codes for all active signed table URLs
  useEffect(() => {
    let active = true;
    const generateAll = async () => {
      const entries = await Promise.all(
        tables.map(async (table) => {
          const tablePath = table.tablePath || table.activeNfcTag?.nfcUrl || '';
          if (!tablePath) return [table.id, ''] as const;
          try {
            const dataUrl = await generateQrDataUrl(buildFullTableUrl(tablePath));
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
    if (tables.length > 0) {
      void generateAll();
    } else {
      setQrMap({});
    }
    return () => {
      active = false;
    };
  }, [tables]);

  const handleStatusChange = async (tableId: string, status: TableStatus) => {
    setUpdatingTableId(tableId);
    try {
      await apiFetch(`/api/tenant/tables/${tableId}`, { method: 'PATCH', body: { status } });
      await loadTables();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Status update failed.');
    } finally {
      setUpdatingTableId(null);
    }
  };

  const getSignedPath = (table: RestaurantTable) =>
    table.tablePath || table.activeNfcTag?.nfcUrl || '';

  const handleCopyTableUrl = async (table: RestaurantTable) => {
    const tablePath = getSignedPath(table);
    if (!tablePath) {
      onNotify(`Table ${table.tableNumber} link is deactivated. Contact Admin to activate it.`);
      return;
    }
    const fullUrl = buildFullTableUrl(tablePath);
    const copied = await copyTextToClipboard(fullUrl);
    if (copied) {
      setCopiedId(table.id);
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedId(null), 1800);
      onNotify(`Copied verified Table ${table.tableNumber} menu URL.`);
    } else {
      onNotify(`Table ${table.tableNumber} URL: ${fullUrl}`);
    }
  };

  const handleOpenQr = async (table: RestaurantTable) => {
    const tablePath = getSignedPath(table);
    if (!tablePath) {
      onNotify(`Table ${table.tableNumber} link is deactivated.`);
      return;
    }
    const fullUrl = buildFullTableUrl(tablePath);
    if (qrMap[table.id]) {
      setQrPreview({ table, tablePath, fullUrl, qrDataUrl: qrMap[table.id] });
      return;
    }
    setGeneratingQrId(table.id);
    try {
      const qrDataUrl = await generateQrDataUrl(fullUrl);
      setQrMap((prev) => ({ ...prev, [table.id]: qrDataUrl }));
      setQrPreview({ table, tablePath, fullUrl, qrDataUrl });
    } catch {
      onNotify('Unable to generate QR code for this table.');
    } finally {
      setGeneratingQrId(null);
    }
  };

  const buildRequestMessage = () => {
    const extra = requestedCount.trim() || 'more';
    const base = `Hello Admin, ${restaurantName} currently has ${tables.length} ${
      tables.length === 1 ? 'table' : 'tables'
    } and needs ${extra} additional tables.`;
    return requestNote.trim() ? `${base} Note: ${requestNote.trim()}` : base;
  };

  const smsHref = `sms:${adminContact.phone}?body=${encodeURIComponent(buildRequestMessage())}`;
  const emailSubject = `Table Request — ${restaurantName}`;
  const mailtoHref = `mailto:${adminContact.email}?subject=${encodeURIComponent(
    emailSubject,
  )}&body=${encodeURIComponent(buildRequestMessage())}`;

  const handleSendInAppRequest = async (e: FormEvent) => {
    e.preventDefault();
    const countNum = Number(requestedCount);
    if (!Number.isInteger(countNum) || countNum < 1 || countNum > 200) {
      onNotify('Enter how many tables you need (between 1 and 200).');
      return;
    }
    setSubmittingRequest(true);
    try {
      await apiFetch('/api/tenant/support', {
        method: 'POST',
        body: {
          subject: `Request for ${countNum} additional tables`,
          message: buildRequestMessage(),
          priority: 'high',
        },
      });
      onNotify('Table request sent to Admin.');
      setRequestNote('');
      setRequestOpen(false);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to send request.');
    } finally {
      setSubmittingRequest(false);
    }
  };

  const openAddTableModal = () => {
    const numericTables = tables
      .map((t) => Number.parseInt(t.tableNumber, 10))
      .filter((n) => Number.isFinite(n) && n > 0);
    const nextNum = numericTables.length > 0 ? Math.max(...numericTables) + 1 : tables.length + 1;
    setNewTableNumber(String(nextNum));
    setNewTableLabel(`Table ${nextNum}`);
    setNewTableCapacity('4');
    setAddTableOpen(true);
  };

  const handleCreateTable = async (e: FormEvent) => {
    e.preventDefault();
    const num = newTableNumber.trim();
    if (!num) {
      onNotify('Enter a table number.');
      return;
    }
    setCreatingTable(true);
    try {
      await apiFetch('/api/tenant/tables', {
        method: 'POST',
        body: {
          tableNumber: num,
          label: newTableLabel.trim() || `Table ${num}`,
          capacity: Math.max(1, Math.min(30, Number(newTableCapacity) || 4)),
        },
      });
      onNotify(`Table ${num} added with signed QR & URL.`);
      setAddTableOpen(false);
      await loadTables();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to add table.');
    } finally {
      setCreatingTable(false);
    }
  };

  const handleConfirmDeleteTable = async () => {
    if (!tableToDelete) return;
    setDeletingTable(true);
    try {
      await apiFetch(`/api/tenant/tables/${tableToDelete.id}`, { method: 'DELETE' });
      onNotify(`Table ${tableToDelete.tableNumber} removed.`);
      setTableToDelete(null);
      await loadTables();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to remove table.');
    } finally {
      setDeletingTable(false);
    }
  };

  const handleRotateTableUrl = async (table: RestaurantTable) => {
    setRotatingTableId(table.id);
    try {
      await apiFetch(`/api/tenant/tables/${table.id}/reissue-url`, { method: 'POST' });
      onNotify(`Generated fresh signed URL & QR for Table ${table.tableNumber}.`);
      await loadTables();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to rotate table URL.');
    } finally {
      setRotatingTableId(null);
    }
  };

  const handleDownloadAllQrAndUrls = async () => {
    const activeTables = tables.filter((t) => Boolean(getSignedPath(t)));
    if (activeTables.length === 0) {
      onNotify('No active table QR codes available to download.');
      return;
    }
    setDownloadingAll(true);
    try {
      const escapeHtml = (s: string) =>
        s
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;');

      const cards = await Promise.all(
        activeTables.map(async (t) => {
          const fullUrl = buildFullTableUrl(getSignedPath(t));
          const qrSrc = qrMap[t.id] || (await generateQrDataUrl(fullUrl));
          return `
            <div class="card">
              <div class="hdr">
                <strong>Table ${escapeHtml(t.tableNumber)}</strong>
                <span>${escapeHtml(t.label)} · ${t.capacity} seats</span>
              </div>
              <img src="${qrSrc}" alt="QR Table ${escapeHtml(t.tableNumber)}" />
              <div class="url">${escapeHtml(fullUrl)}</div>
            </div>`;
        }),
      );

      const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(restaurantName)} — All Table QR Codes &amp; Signed URLs</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; background: #F8F7F5; color: #1C1917; margin: 0; padding: 24px; }
  h1 { margin: 0 0 4px; font-size: 20px; }
  p.sub { margin: 0 0 20px; font-size: 13px; color: #57534E; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 16px; }
  .card { background: #FFF; border: 1px solid #E5E2DC; border-radius: 12px; padding: 14px; text-align: center; page-break-inside: avoid; }
  .hdr { display: flex; flex-direction: column; gap: 2px; margin-bottom: 10px; }
  .hdr strong { font-size: 16px; }
  .hdr span { font-size: 11px; color: #57534E; }
  .card img { width: 170px; height: 170px; display: block; margin: 0 auto 10px; }
  .url { font-family: ui-monospace, monospace; font-size: 9px; color: #44403C; word-break: break-all; background: #F8F7F5; border: 1px solid #E5E2DC; border-radius: 6px; padding: 6px; }
  @media print { body { background: #FFF; padding: 10px; } }
</style>
</head>
<body>
  <h1>${escapeHtml(restaurantName)} — Table QR Codes &amp; Signed URLs</h1>
  <p class="sub">${activeTables.length} active tables · Generated by Resturant - Hub · Open this file in any browser and press Ctrl/Cmd+P to print.</p>
  <div class="grid">${cards.join('')}</div>
</body>
</html>`;

      const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${restaurantSlug}-all-table-qr-urls.html`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      onNotify(`Downloaded QR & URL pack for ${activeTables.length} tables.`);
    } catch {
      onNotify('Unable to generate QR & URL download pack.');
    } finally {
      setDownloadingAll(false);
    }
  };

  if (loading) {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {[1, 2, 3, 4].map((n) => (
          <div key={n} className="h-40 bg-white border border-[#E5E2DC] rounded-xl animate-pulse" />
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base sm:text-lg font-display font-bold text-stone-900">
            Tables ({tables.length})
          </h2>
          <p className="text-xs sm:text-[13px] text-stone-500 mt-0.5 leading-relaxed">
            {allowTableControl && canManage
              ? 'Admin enabled self-service control: add/remove tables, rotate signed URLs, or download all QR codes.'
              : 'Your assigned dining tables with verified QR codes & URLs. Need more tables? Contact Admin via SMS or Email.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {tables.length > 0 && (
            <button
              type="button"
              disabled={downloadingAll}
              onClick={() => void handleDownloadAllQrAndUrls()}
              className="h-10 px-3.5 text-xs font-semibold text-stone-900 bg-white hover:bg-stone-50 border border-stone-300 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50 cursor-pointer"
            >
              {downloadingAll ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" strokeWidth={1.75} />
              )}
              {downloadingAll ? 'Preparing...' : 'Download All QR & URLs'}
            </button>
          )}

          {allowTableControl && canManage ? (
            <button
              type="button"
              onClick={openAddTableModal}
              className="h-10 px-4 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-4 h-4" strokeWidth={2} />
              Add Table
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setRequestOpen(true)}
              className="h-10 px-4 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-lg inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
            >
              <MessageSquare className="w-4 h-4" strokeWidth={1.75} />
              Request More Tables
            </button>
          )}
        </div>
      </div>

      {tables.length === 0 ? (
        <div className="bg-white border border-[#E5E2DC] rounded-xl p-6 sm:p-8 text-center space-y-3">
          <p className="text-base font-display font-bold text-stone-900">No tables assigned yet</p>
          <p className="text-xs sm:text-sm text-stone-500 max-w-md mx-auto leading-relaxed break-words">
            {allowTableControl && canManage
              ? 'Admin enabled self-service table management for your restaurant. Click below to add your first dining table with a signed QR code & URL.'
              : `Contact Admin by SMS (${adminContact.phone}) or Email (${adminContact.email}) to activate tables for your restaurant.`}
          </p>
          {allowTableControl && canManage ? (
            <button
              type="button"
              onClick={openAddTableModal}
              className="h-10 px-4 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" strokeWidth={2} />
              Add First Table
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setRequestOpen(true)}
              className="h-10 px-4 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-lg inline-flex items-center gap-2 cursor-pointer"
            >
              <MessageSquare className="w-4 h-4" strokeWidth={1.75} />
              Request Tables from Admin
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {tables.map((table) => {
            const meta = getTableStatusMeta(table.status);
            const StatusIcon = meta.icon;
            const isUpdating = updatingTableId === table.id;
            const borderClass = table.needsWaiterAssistance
              ? 'border-red-300'
              : meta.cardBorderClass;
            return (
              <div
                key={table.id}
                className={`bg-white border ${borderClass} rounded-xl p-5 flex flex-col justify-between gap-4 min-w-0`}
              >
                <div className="space-y-3">
                  <div className="flex items-start gap-2.5">
                    <div
                      className={`w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 ${meta.iconTileClass}`}
                      aria-hidden="true"
                    >
                      <StatusIcon className="w-4 h-4" strokeWidth={2} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs text-stone-500 tabular-nums">
                        Table <span className="font-mono font-semibold text-stone-900">{table.tableNumber}</span> ·{' '}
                        {table.capacity} seats
                      </p>
                      <h3 className="text-base font-display font-bold text-stone-900 mt-0.5 truncate">
                        {table.label}
                      </h3>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className={`inline-flex items-center gap-1.5 font-semibold ${meta.textClass}`}>
                      <StatusIcon className="w-3.5 h-3.5 shrink-0" strokeWidth={2} />
                      {meta.label}
                    </span>
                    <span className="text-stone-500 truncate">{meta.shortHint}</span>
                  </div>

                  {table.needsWaiterAssistance && (
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-red-700 bg-red-50 border border-red-200 rounded-lg px-2.5 py-1.5">
                      <BellRing className="w-3.5 h-3.5 shrink-0" strokeWidth={2} />
                      <span className="truncate">Waiter assistance requested</span>
                    </div>
                  )}

                  {table.activeOrders && table.activeOrders.length > 0 && (
                    <div className="rounded-lg bg-[#F8F7F5] border border-[#E5E2DC] p-2.5 space-y-1.5">
                      {table.activeOrders.slice(0, 2).map((ord) => (
                        <div key={ord.id} className="space-y-0.5 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono font-semibold text-stone-900 truncate">
                              {ord.orderNumber}
                            </span>
                            <span className="font-mono text-[10px] font-semibold uppercase text-amber-700 shrink-0">
                              {ord.status}
                            </span>
                          </div>
                          <ul className="space-y-0.5 text-[11px] text-stone-600">
                            {(ord.items || []).slice(0, 3).map((it) => (
                              <li key={it.id} className="truncate">
                                <span className="font-mono font-semibold text-stone-800">{it.quantity}×</span>{' '}
                                {it.itemName}
                                {it.variantName ? ` (${it.variantName})` : ''}
                              </li>
                            ))}
                            {(ord.items || []).length > 3 && (
                              <li className="text-stone-400">
                                +{(ord.items || []).length - 3} more items
                              </li>
                            )}
                          </ul>
                        </div>
                      ))}
                      {table.activeOrders.length > 2 && (
                        <p className="text-[11px] text-stone-500 font-medium">
                          +{table.activeOrders.length - 2} more active order
                          {table.activeOrders.length - 2 > 1 ? 's' : ''}
                        </p>
                      )}
                    </div>
                  )}

                  <div className="pt-3 border-t border-[#E5E2DC]/70 flex items-center justify-between text-xs font-mono tabular-nums">
                    <span className="font-sans text-stone-500">
                      {table.openOrdersCount || 0} active orders
                    </span>
                    <span className="font-semibold text-stone-900">
                      {formatMoney(table.runningTotal || 0, currency)}
                    </span>
                  </div>

                  {/* Verified Table QR Code & Tamper-Protected URL */}
                  {(() => {
                    const tablePath = getSignedPath(table);
                    const fullUrl = tablePath ? buildFullTableUrl(tablePath) : '';
                    const qrSrc = qrMap[table.id] || '';
                    const isCopied = copiedId === table.id;
                    const isQrBusy = generatingQrId === table.id;
                    const isLinkActive = Boolean(tablePath && (table.activeNfcTag ? table.activeNfcTag.isActive : true));
                    return (
                      <div className="pt-3 border-t border-[#E5E2DC]/70 space-y-2.5">
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="inline-flex items-center gap-1 font-semibold text-stone-700">
                            <Link2 className="w-3 h-3 text-[#15803D]" strokeWidth={2} />
                            QR &amp; Protected URL
                          </span>
                          <span
                            className={`font-semibold ${
                              isLinkActive ? 'text-[#15803D]' : 'text-red-700'
                            }`}
                          >
                            {isLinkActive ? 'Verified' : 'Deactivated'}
                          </span>
                        </div>

                        {isLinkActive ? (
                          <div className="flex items-start gap-2.5">
                            <button
                              type="button"
                              onClick={() => void handleOpenQr(table)}
                              title={`Enlarge QR code for Table ${table.tableNumber}`}
                              className="w-[74px] h-[74px] p-1 bg-white border border-[#E5E2DC] hover:border-[#15803D] rounded-lg shrink-0 flex items-center justify-center cursor-pointer transition-colors"
                            >
                              {qrSrc ? (
                                <img
                                  src={qrSrc}
                                  alt={`QR code for Table ${table.tableNumber}`}
                                  className="w-full h-full object-contain"
                                />
                              ) : (
                                <QrCode className="w-6 h-6 text-stone-400" strokeWidth={1.5} />
                              )}
                            </button>

                            <div className="min-w-0 flex-1 space-y-1.5">
                              <p
                                className="px-2 py-1.5 rounded-lg bg-[#F8F7F5] border border-[#E5E2DC] font-mono text-[10px] leading-snug text-stone-700 break-all line-clamp-2"
                                title={fullUrl}
                              >
                                {tablePath}
                              </p>
                              <p className="text-[10px] text-stone-500 leading-tight">
                                Signed link — manual URL edits are blocked.
                              </p>
                            </div>
                          </div>
                        ) : (
                          <p className="px-2.5 py-2 rounded-lg bg-red-50 border border-red-200 text-[11px] text-red-700">
                            Table QR &amp; link deactivated by Admin.
                          </p>
                        )}

                        <div className="grid grid-cols-3 gap-1.5">
                          <button
                            type="button"
                            disabled={!isLinkActive}
                            onClick={() => void handleCopyTableUrl(table)}
                            className="h-8 px-2 text-[11px] font-medium text-stone-800 bg-white hover:bg-stone-50 border border-stone-300 rounded-lg inline-flex items-center justify-center gap-1 whitespace-nowrap disabled:opacity-40 cursor-pointer"
                          >
                            {isCopied ? (
                              <>
                                <Check className="w-3 h-3 text-[#15803D] shrink-0" strokeWidth={2} />
                                Copied
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3 shrink-0" strokeWidth={1.75} />
                                Copy
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            disabled={!isLinkActive || isQrBusy}
                            onClick={() => void handleOpenQr(table)}
                            className="h-8 px-2 text-[11px] font-medium text-stone-800 bg-white hover:bg-stone-50 border border-stone-300 rounded-lg inline-flex items-center justify-center gap-1 whitespace-nowrap disabled:opacity-40 cursor-pointer"
                          >
                            {isQrBusy ? (
                              <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                            ) : (
                              <QrCode className="w-3 h-3 shrink-0" strokeWidth={1.75} />
                            )}
                            Print QR
                          </button>
                          <button
                            type="button"
                            disabled={!isLinkActive}
                            onClick={() => onNavigate(tablePath)}
                            className="h-8 px-2 text-[11px] font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-lg inline-flex items-center justify-center gap-1 whitespace-nowrap disabled:opacity-40 cursor-pointer"
                          >
                            <ExternalLink className="w-3 h-3 shrink-0" strokeWidth={1.75} />
                            Open
                          </button>
                        </div>
                      </div>
                    );
                  })()}
                </div>

                {canManage && (
                  <div className="pt-2 border-t border-[#E5E2DC]/70 space-y-2">
                    <select
                      aria-label={`Change status for table ${table.tableNumber}`}
                      disabled={isUpdating}
                      value={table.status}
                      onChange={(e) => void handleStatusChange(table.id, e.target.value as TableStatus)}
                      className="w-full h-9 text-xs border border-stone-300 rounded-lg px-2.5 bg-white text-stone-800 disabled:opacity-50"
                    >
                      {TABLE_STATUS_ORDER.map((statusKey) => (
                        <option key={statusKey} value={statusKey}>
                          {TABLE_STATUS_META[statusKey].label}
                        </option>
                      ))}
                    </select>

                    {allowTableControl && (
                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          disabled={rotatingTableId === table.id}
                          onClick={() => void handleRotateTableUrl(table)}
                          className="h-8 px-2 text-[11px] font-medium text-stone-800 bg-white hover:bg-stone-50 border border-stone-300 rounded-lg inline-flex items-center justify-center gap-1 disabled:opacity-50 cursor-pointer"
                        >
                          <RefreshCw
                            className={`w-3 h-3 ${rotatingTableId === table.id ? 'animate-spin' : ''}`}
                            strokeWidth={1.75}
                          />
                          Rotate URL
                        </button>
                        <button
                          type="button"
                          onClick={() => setTableToDelete(table)}
                          className="h-8 px-2 text-[11px] font-medium text-red-700 bg-white hover:bg-red-50 border border-red-200 rounded-lg inline-flex items-center justify-center gap-1 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" strokeWidth={1.75} />
                          Remove
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Table QR & Link Preview Modal */}
      <ModalShell
        open={Boolean(qrPreview)}
        onClose={() => setQrPreview(null)}
        title={qrPreview ? `Table ${qrPreview.table.tableNumber} · Menu Link & QR` : undefined}
        subtitle={restaurantName}
        maxWidthClass="max-w-sm"
      >
        {qrPreview && (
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
              Tamper-protected link: changing the table number or security key shows an error.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2 no-print">
              <button
                type="button"
                onClick={() => void handleCopyTableUrl(qrPreview.table)}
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
                download={`${restaurantSlug}-table-${qrPreview.table.tableNumber}-qr.png`}
                className="h-9 px-3.5 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-lg inline-flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" strokeWidth={1.75} /> Download
              </a>
              <button
                type="button"
                onClick={() => window.print()}
                className="h-9 px-3 text-xs font-medium border border-stone-300 text-stone-700 hover:bg-stone-50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" strokeWidth={1.75} /> Print
              </button>
              <button
                type="button"
                onClick={() => {
                  const path = qrPreview.tablePath;
                  setQrPreview(null);
                  onNavigate(path);
                }}
                className="h-9 px-3 text-xs font-semibold text-stone-900 border border-stone-300 bg-white hover:bg-stone-50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" strokeWidth={1.75} /> Open Menu
              </button>
            </div>
          </div>
        )}
      </ModalShell>

      <ModalShell
        open={requestOpen}
        onClose={() => setRequestOpen(false)}
        title="Request More Tables"
        subtitle="Send your table requirement directly to Admin via SMS or Email."
        maxWidthClass="max-w-md"
      >
        <div className="p-5 space-y-4">
          <div className="p-3.5 rounded-lg bg-[#F8F7F5] border border-[#E5E2DC] space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-stone-500 inline-flex items-center gap-1.5 shrink-0">
                <Phone className="w-3.5 h-3.5 text-[#15803D]" strokeWidth={1.75} />
                Admin Phone / SMS
              </span>
              <a
                href={`tel:${adminContact.phone}`}
                className="font-mono font-semibold text-stone-900 hover:text-[#15803D] break-all"
              >
                {adminContact.phone}
              </a>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-stone-500 inline-flex items-center gap-1.5 shrink-0">
                <Mail className="w-3.5 h-3.5 text-[#15803D]" strokeWidth={1.75} />
                Admin Email
              </span>
              <a
                href={`mailto:${adminContact.email}`}
                className="font-mono font-semibold text-stone-900 hover:text-[#15803D] break-all"
              >
                {adminContact.email}
              </a>
            </div>
          </div>

          <form onSubmit={handleSendInAppRequest} className="space-y-4">
            <div>
              <label htmlFor="req-table-count" className="block text-xs font-medium text-stone-700 mb-1.5">
                Additional Tables Needed
              </label>
              <input
                id="req-table-count"
                type="number"
                min={1}
                max={200}
                required
                value={requestedCount}
                onChange={(e) => setRequestedCount(e.target.value)}
                className="w-full h-10 px-3 text-sm font-mono tabular-nums text-stone-900 border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>

            <div>
              <label htmlFor="req-table-note" className="block text-xs font-medium text-stone-700 mb-1.5">
                Note for Admin <span className="text-stone-400">(optional)</span>
              </label>
              <textarea
                id="req-table-note"
                rows={3}
                value={requestNote}
                onChange={(e) => setRequestNote(e.target.value)}
                className="w-full px-3 py-2 text-sm text-stone-900 border border-stone-300 rounded-lg focus:border-[#15803D] resize-none"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <a
                href={smsHref}
                className="h-11 px-4 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-lg inline-flex items-center justify-center gap-2 whitespace-nowrap"
              >
                <MessageSquare className="w-4 h-4" strokeWidth={1.75} />
                Send Direct SMS
              </a>
              <a
                href={mailtoHref}
                className="h-11 px-4 text-xs font-semibold text-stone-900 bg-white hover:bg-stone-50 border border-stone-300 rounded-lg inline-flex items-center justify-center gap-2 whitespace-nowrap"
              >
                <Mail className="w-4 h-4" strokeWidth={1.75} />
                Send Direct Email
              </a>
            </div>

            <button
              type="submit"
              disabled={submittingRequest}
              className="w-full h-11 px-4 text-xs font-semibold text-white bg-stone-900 hover:bg-stone-800 rounded-lg inline-flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
            >
              {submittingRequest ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5" strokeWidth={1.75} />
              )}
              {submittingRequest ? 'Sending...' : 'Also Log Request in Admin Panel'}
            </button>
          </form>
        </div>
      </ModalShell>

      {/* Self-Service Add Table Modal (visible when Admin enables Table Control) */}
      <ModalShell
        open={addTableOpen}
        onClose={() => setAddTableOpen(false)}
        title="Add New Dining Table"
        subtitle="Automatically generates a tamper-proof signed URL and scannable QR code."
        maxWidthClass="max-w-md"
      >
        <form onSubmit={handleCreateTable} className="p-5 space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="new-table-number" className="block text-xs font-medium text-stone-700 mb-1.5">
                Table Number
              </label>
              <input
                id="new-table-number"
                type="text"
                required
                value={newTableNumber}
                onChange={(e) => setNewTableNumber(e.target.value)}
                placeholder="e.g. 11 or VIP-1"
                className="w-full h-10 px-3 text-sm font-mono text-stone-900 border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>
            <div>
              <label htmlFor="new-table-seats" className="block text-xs font-medium text-stone-700 mb-1.5">
                Seats
              </label>
              <input
                id="new-table-seats"
                type="number"
                min={1}
                max={30}
                required
                value={newTableCapacity}
                onChange={(e) => setNewTableCapacity(e.target.value)}
                className="w-full h-10 px-3 text-sm font-mono tabular-nums text-stone-900 border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>
          </div>

          <div>
            <label htmlFor="new-table-label" className="block text-xs font-medium text-stone-700 mb-1.5">
              Table Label
            </label>
            <input
              id="new-table-label"
              type="text"
              value={newTableLabel}
              onChange={(e) => setNewTableLabel(e.target.value)}
              placeholder="e.g. Window Booth, Garden Table"
              className="w-full h-10 px-3 text-sm text-stone-900 border border-stone-300 rounded-lg focus:border-[#15803D]"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setAddTableOpen(false)}
              className="h-10 px-4 text-xs font-medium text-stone-700 bg-white border border-stone-300 hover:bg-stone-50 rounded-lg cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creatingTable}
              className="h-10 px-4 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-lg inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              {creatingTable ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Plus className="w-3.5 h-3.5" strokeWidth={2} />
              )}
              {creatingTable ? 'Creating...' : 'Create Table & QR'}
            </button>
          </div>
        </form>
      </ModalShell>

      <ConfirmDialog
        open={Boolean(tableToDelete)}
        onCancel={() => setTableToDelete(null)}
        onConfirm={() => void handleConfirmDeleteTable()}
        title={tableToDelete ? `Remove Table ${tableToDelete.tableNumber}?` : 'Remove Table'}
        description={
          tableToDelete
            ? `This will deactivate Table ${tableToDelete.tableNumber} (${tableToDelete.label}) and block its current QR code & URL immediately.`
            : ''
        }
        confirmLabel="Remove Table"
        destructive
        loading={deletingTable}
      />
    </div>
  );
}
