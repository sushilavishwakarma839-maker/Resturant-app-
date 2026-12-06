import {
  AlertCircle,
  BellRing,
  CheckCircle2,
  ChefHat,
  ClipboardList,
  ExternalLink,
  Grid2x2,
  Loader2,
  Receipt,
  Users,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { apiFetch } from '../../lib/api';
import { formatMoney } from '../../lib/exporters';
import {
  getTableStatusMeta,
  TABLE_STATUS_META,
  TABLE_STATUS_ORDER,
} from '../../lib/tableStatusMeta';
import type { RestaurantTable, TableStatus } from '../../types/saas';

type TableFilterKey = 'all' | 'attention' | 'available' | 'occupied' | 'ordering' | 'bill_pending';

interface LiveTableStatusGridProps {
  tables: RestaurantTable[];
  currency: string;
  canManage: boolean;
  canOpenKitchen: boolean;
  canOpenBillCounter: boolean;
  onStatusUpdated: () => Promise<void> | void;
  onNotify: (msg: string) => void;
  onOpenKitchen: () => void;
  onOpenBillCounter: () => void;
  onOpenTables: () => void;
  onOpenTableMenu?: (tablePath: string) => void;
}

export function LiveTableStatusGrid({
  tables,
  currency,
  canManage,
  canOpenKitchen,
  canOpenBillCounter,
  onStatusUpdated,
  onNotify,
  onOpenKitchen,
  onOpenBillCounter,
  onOpenTables,
  onOpenTableMenu,
}: LiveTableStatusGridProps) {
  const [filter, setFilter] = useState<TableFilterKey>('all');
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  const counts = useMemo(() => {
    let available = 0;
    let occupied = 0;
    let ordering = 0;
    let billPending = 0;
    let attention = 0;

    for (const t of tables) {
      if (t.status === 'available') available += 1;
      if (t.status === 'occupied' || t.status === 'served' || t.status === 'payment_completed') {
        occupied += 1;
      }
      if (t.status === 'order_pending' || t.status === 'preparing') ordering += 1;
      if (t.status === 'bill_pending') billPending += 1;
      if (t.status === 'order_pending' || t.status === 'bill_pending' || t.needsWaiterAssistance) {
        attention += 1;
      }
    }

    return {
      all: tables.length,
      attention,
      available,
      occupied,
      ordering,
      bill_pending: billPending,
    };
  }, [tables]);

  const filteredTables = useMemo(() => {
    if (filter === 'all') return tables;
    if (filter === 'attention') {
      return tables.filter(
        (t) => t.status === 'order_pending' || t.status === 'bill_pending' || t.needsWaiterAssistance,
      );
    }
    if (filter === 'available') return tables.filter((t) => t.status === 'available');
    if (filter === 'occupied') {
      return tables.filter(
        (t) => t.status === 'occupied' || t.status === 'served' || t.status === 'payment_completed',
      );
    }
    if (filter === 'ordering') {
      return tables.filter((t) => t.status === 'order_pending' || t.status === 'preparing');
    }
    return tables.filter((t) => t.status === 'bill_pending');
  }, [tables, filter]);

  const handleQuickStatusChange = async (tableId: string, nextStatus: TableStatus) => {
    setUpdatingId(tableId);
    try {
      await apiFetch(`/api/tenant/tables/${tableId}`, {
        method: 'PATCH',
        body: { status: nextStatus },
      });
      await onStatusUpdated();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to update table status.');
    } finally {
      setUpdatingId(null);
    }
  };

  const filterButtons: Array<{
    key: TableFilterKey;
    label: string;
    count: number;
    icon: typeof CheckCircle2;
    iconClass: string;
  }> = [
    { key: 'all', label: 'All', count: counts.all, icon: Grid2x2, iconClass: 'text-stone-600' },
    {
      key: 'attention',
      label: 'Needs Action',
      count: counts.attention,
      icon: AlertCircle,
      iconClass: 'text-red-700',
    },
    {
      key: 'available',
      label: 'Available',
      count: counts.available,
      icon: CheckCircle2,
      iconClass: 'text-[#15803D]',
    },
    {
      key: 'occupied',
      label: 'Occupied',
      count: counts.occupied,
      icon: Users,
      iconClass: 'text-blue-700',
    },
    {
      key: 'ordering',
      label: 'Ordering',
      count: counts.ordering,
      icon: ClipboardList,
      iconClass: 'text-amber-700',
    },
    {
      key: 'bill_pending',
      label: 'Bill Pending',
      count: counts.bill_pending,
      icon: Receipt,
      iconClass: 'text-red-700',
    },
  ];

  return (
    <section
      aria-labelledby="live-table-status-heading"
      className="bg-white border border-[#E5E2DC] rounded-xl p-4 sm:p-5 space-y-4 min-w-0"
    >
      {/* Section Header */}
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
        <div className="min-w-0">
          <h2
            id="live-table-status-heading"
            className="text-base font-display font-bold text-stone-900"
          >
            Live Table Status
          </h2>
          <p className="text-xs text-stone-500 mt-0.5 leading-relaxed break-words">
            Real-time table floor updated automatically from guest orders, kitchen, and bill counter.
          </p>
        </div>

        <button
          type="button"
          onClick={onOpenTables}
          className="h-8 px-3 text-xs font-medium text-stone-700 bg-white hover:bg-[#F8F7F5] border border-[#E5E2DC] rounded-lg inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer self-start"
        >
          <Grid2x2 className="w-3.5 h-3.5" strokeWidth={1.75} />
          All Tables
        </button>
      </div>

      {/* Interactive Filter & Color-Coded Icon Legend Bar */}
      {tables.length > 0 && (
        <div
          role="group"
          aria-label="Filter tables by live status"
          className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-[#E5E2DC]/70"
        >
          {filterButtons.map((btn) => {
            const Icon = btn.icon;
            const active = filter === btn.key;
            return (
              <button
                key={btn.key}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(btn.key)}
                className={`h-8 px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                  active
                    ? 'bg-stone-900 border-stone-900 text-white'
                    : 'bg-[#F8F7F5] border-[#E5E2DC] text-stone-700 hover:bg-stone-100'
                }`}
              >
                <Icon
                  className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-white' : btn.iconClass}`}
                  strokeWidth={2}
                />
                <span>{btn.label}</span>
                <span
                  className={`font-mono tabular-nums text-[11px] ${
                    active ? 'text-stone-300' : 'text-stone-500'
                  }`}
                >
                  {btn.count}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Table Status Cards */}
      {tables.length === 0 ? (
        <div className="py-10 px-4 text-center border border-dashed border-[#E5E2DC] rounded-xl space-y-2.5">
          <p className="text-sm font-display font-bold text-stone-900">No dining tables active yet</p>
          <p className="text-xs text-stone-500 max-w-md mx-auto leading-relaxed">
            Once tables are assigned to your restaurant, live status indicators for every table will appear here.
          </p>
          <button
            type="button"
            onClick={onOpenTables}
            className="h-9 px-3.5 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
          >
            Open Tables
          </button>
        </div>
      ) : filteredTables.length === 0 ? (
        <div className="py-8 px-4 text-center border border-[#E5E2DC] rounded-xl bg-[#F8F7F5]/60 space-y-2">
          <p className="text-xs font-medium text-stone-700">
            No tables currently match this status filter.
          </p>
          <button
            type="button"
            onClick={() => setFilter('all')}
            className="text-xs font-semibold text-[#15803D] hover:underline cursor-pointer"
          >
            Show all {tables.length} tables
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3.5">
          {filteredTables.map((table) => {
            const meta = getTableStatusMeta(table.status);
            const StatusIcon = meta.icon;
            const isUpdating = updatingId === table.id;
            const showKitchenAction =
              canOpenKitchen && (table.status === 'order_pending' || table.status === 'preparing');
            const showBillAction =
              canOpenBillCounter && (table.status === 'bill_pending' || table.status === 'served');
            const cardBorder = table.needsWaiterAssistance
              ? 'border-red-300'
              : meta.cardBorderClass;

            return (
              <div
                key={table.id}
                className={`rounded-xl border ${cardBorder} bg-white p-3.5 flex flex-col justify-between gap-3 min-w-0 hover:border-stone-400 transition-colors`}
              >
                {/* Header: Color-Coded Icon Tile + Table Identity */}
                <div className="flex items-start gap-2.5 min-w-0">
                  <div
                    className={`w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 ${meta.iconTileClass}`}
                    aria-hidden="true"
                  >
                    <StatusIcon className="w-4 h-4" strokeWidth={2} />
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <h3 className="text-sm font-display font-bold text-stone-900 truncate">
                        Table {table.tableNumber}
                      </h3>
                      <span className="text-[11px] text-stone-500 font-mono tabular-nums shrink-0">
                        {table.capacity} seats
                      </span>
                    </div>
                    <p className="text-xs text-stone-500 truncate">{table.label}</p>
                  </div>
                </div>

                {/* Explicit Color-Coded Status Indicator Row */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className={`inline-flex items-center gap-1.5 font-semibold min-w-0 ${meta.textClass}`}>
                      <StatusIcon className="w-3.5 h-3.5 shrink-0" strokeWidth={2} />
                      <span className="truncate">{meta.label}</span>
                    </span>
                    <span className="text-[11px] text-stone-500 truncate">{meta.shortHint}</span>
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
                </div>

                {/* Live Orders & Running Total */}
                <div className="pt-2.5 border-t border-[#E5E2DC]/80 flex items-center justify-between gap-2 text-xs tabular-nums">
                  <span className="text-stone-500 truncate">
                    {table.openOrdersCount && table.openOrdersCount > 0
                      ? `${table.openOrdersCount} ${table.openOrdersCount === 1 ? 'order' : 'orders'}`
                      : 'No open orders'}
                  </span>
                  <span className="font-mono font-semibold text-stone-900 shrink-0">
                    {formatMoney(table.runningTotal || 0, currency)}
                  </span>
                </div>

                {/* Quick Controls: Status Selector + Contextual Action */}
                {(canManage || showKitchenAction || showBillAction || Boolean(onOpenTableMenu)) && (
                  <div className="flex items-center gap-2 pt-2 border-t border-[#E5E2DC]/80">
                    {canManage && (
                      <div className="relative flex-1 min-w-0">
                        <select
                          aria-label={`Change status for Table ${table.tableNumber}`}
                          disabled={isUpdating}
                          value={table.status}
                          onChange={(e) =>
                            void handleQuickStatusChange(table.id, e.target.value as TableStatus)
                          }
                          className="w-full h-8 text-xs border border-stone-300 rounded-lg px-2 bg-white text-stone-800 disabled:opacity-50"
                        >
                          {TABLE_STATUS_ORDER.map((statusKey) => (
                            <option key={statusKey} value={statusKey}>
                              {TABLE_STATUS_META[statusKey].label}
                            </option>
                          ))}
                        </select>
                        {isUpdating && (
                          <Loader2 className="w-3 h-3 animate-spin text-stone-500 absolute right-2 top-2.5 pointer-events-none" />
                        )}
                      </div>
                    )}

                    {showKitchenAction && (
                      <button
                        type="button"
                        onClick={onOpenKitchen}
                        className="h-8 px-2.5 text-xs font-semibold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-lg inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <ChefHat className="w-3.5 h-3.5" strokeWidth={2} />
                        Kitchen
                      </button>
                    )}

                    {showBillAction && (
                      <button
                        type="button"
                        onClick={onOpenBillCounter}
                        className="h-8 px-2.5 text-xs font-semibold text-red-800 bg-red-50 hover:bg-red-100 border border-red-200 rounded-lg inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Receipt className="w-3.5 h-3.5" strokeWidth={2} />
                        Bill
                      </button>
                    )}

                    {onOpenTableMenu && (table.tablePath || table.activeNfcTag?.nfcUrl) && (
                      <button
                        type="button"
                        onClick={() =>
                          onOpenTableMenu(table.tablePath || table.activeNfcTag?.nfcUrl || '')
                        }
                        title={`Open Table ${table.tableNumber} Verified Menu URL`}
                        aria-label={`Open Table ${table.tableNumber} Verified Menu URL`}
                        className="w-8 h-8 inline-flex items-center justify-center text-stone-700 bg-white hover:bg-stone-100 border border-stone-300 rounded-lg shrink-0 cursor-pointer"
                      >
                        <ExternalLink className="w-3.5 h-3.5" strokeWidth={1.75} />
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
