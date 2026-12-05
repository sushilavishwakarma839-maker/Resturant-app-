import { Loader2, Mail, MessageSquare, Phone, Send } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { apiFetch } from '../../lib/api';
import { formatMoney } from '../../lib/exporters';
import type { RestaurantTable, TableStatus } from '../../types/saas';
import { ModalShell } from '../ui/DialogShell';

const STATUS_META: Record<TableStatus, { label: string; colorClass: string }> = {
  available: { label: 'Available', colorClass: 'text-[#15803D]' },
  occupied: { label: 'Occupied', colorClass: 'text-stone-800' },
  order_pending: { label: 'Order Pending', colorClass: 'text-amber-700' },
  preparing: { label: 'Preparing', colorClass: 'text-amber-700' },
  served: { label: 'Served', colorClass: 'text-sky-700' },
  bill_pending: { label: 'Bill Pending', colorClass: 'text-red-700' },
  payment_completed: { label: 'Paid', colorClass: 'text-[#15803D]' },
};

interface AdminContactInfo {
  email: string;
  phone: string;
}

interface TableNfcManagerProps {
  restaurantSlug: string;
  restaurantName: string;
  currency: string;
  canManage: boolean;
  onNotify: (msg: string) => void;
  onNavigate: (path: string) => void;
}

export function TableNfcManager({
  restaurantName,
  currency,
  canManage,
  onNotify,
}: TableNfcManagerProps) {
  const [tables, setTables] = useState<RestaurantTable[]>([]);
  const [adminContact, setAdminContact] = useState<AdminContactInfo>({
    email: 'rkg606008@gmail.com',
    phone: '8962941437',
  });
  const [loading, setLoading] = useState(true);
  const [updatingTableId, setUpdatingTableId] = useState<string | null>(null);

  // Request More Tables Modal
  const [requestOpen, setRequestOpen] = useState(false);
  const [requestedCount, setRequestedCount] = useState('5');
  const [requestNote, setRequestNote] = useState('');
  const [submittingRequest, setSubmittingRequest] = useState(false);

  const loadTables = useCallback(async () => {
    try {
      const res = await apiFetch<{ tables: RestaurantTable[]; adminContact?: AdminContactInfo }>(
        '/api/tenant/tables',
      );
      setTables(res.tables);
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
  }, [loadTables]);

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
            Your assigned dining tables. Need more tables? Contact Admin via SMS or Email.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setRequestOpen(true)}
          className="h-10 px-4 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-lg inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
        >
          <MessageSquare className="w-4 h-4" strokeWidth={1.75} />
          Request More Tables
        </button>
      </div>

      {tables.length === 0 ? (
        <div className="bg-white border border-[#E5E2DC] rounded-xl p-6 sm:p-8 text-center space-y-3">
          <p className="text-base font-display font-bold text-stone-900">No tables assigned yet</p>
          <p className="text-xs sm:text-sm text-stone-500 max-w-md mx-auto leading-relaxed break-words">
            Contact Admin by SMS ({adminContact.phone}) or Email ({adminContact.email}) to activate tables for your restaurant.
          </p>
          <button
            type="button"
            onClick={() => setRequestOpen(true)}
            className="h-10 px-4 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-lg inline-flex items-center gap-2 cursor-pointer"
          >
            <MessageSquare className="w-4 h-4" strokeWidth={1.75} />
            Request Tables from Admin
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {tables.map((table) => {
            const meta = STATUS_META[table.status] || STATUS_META.available;
            const isUpdating = updatingTableId === table.id;
            return (
              <div
                key={table.id}
                className="bg-white border border-[#E5E2DC] rounded-xl p-5 flex flex-col justify-between gap-4"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs text-stone-500 tabular-nums">
                        Table <span className="font-mono font-semibold text-stone-900">{table.tableNumber}</span> ·{' '}
                        {table.capacity} seats
                      </p>
                      <h3 className="text-base font-display font-bold text-stone-900 mt-0.5 truncate">
                        {table.label}
                      </h3>
                    </div>
                    <span className={`text-xs font-semibold shrink-0 ${meta.colorClass}`}>{meta.label}</span>
                  </div>

                  <div className="mt-3 pt-3 border-t border-[#E5E2DC]/70 flex items-center justify-between text-xs font-mono tabular-nums">
                    <span className="font-sans text-stone-500">
                      {table.openOrdersCount || 0} active orders
                    </span>
                    <span className="font-semibold text-stone-900">
                      {formatMoney(table.runningTotal || 0, currency)}
                    </span>
                  </div>
                </div>

                {canManage && (
                  <div className="pt-2 border-t border-[#E5E2DC]/70">
                    <select
                      aria-label={`Change status for table ${table.tableNumber}`}
                      disabled={isUpdating}
                      value={table.status}
                      onChange={(e) => void handleStatusChange(table.id, e.target.value as TableStatus)}
                      className="w-full h-9 text-xs border border-stone-300 rounded-lg px-2.5 bg-white text-stone-800 disabled:opacity-50"
                    >
                      {Object.entries(STATUS_META).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v.label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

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
    </div>
  );
}
