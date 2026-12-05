import { CheckCircle2, ChefHat, Clock, Loader2, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';
import type { Bill, Order, OrderStatus } from '../../types/saas';

interface KitchenDisplayBoardProps {
  canUpdate: boolean;
  refreshSignal: number;
  onNotify: (msg: string) => void;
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

  const loadOrders = useCallback(
    async (manual = false) => {
      if (manual) setSyncing(true);
      try {
        const res = await apiFetch<{ orders: Order[] }>('/api/tenant/orders');
        setOrders(res.orders);
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'Unable to load kitchen queue.');
      } finally {
        setLoading(false);
        if (manual) setSyncing(false);
      }
    },
    [onNotify],
  );

  useEffect(() => {
    void loadOrders(false);
  }, [loadOrders, refreshSignal]);

  // Keep elapsed kitchen wait timers fresh every 30s
  useEffect(() => {
    const t = window.setInterval(() => setNowTs(Date.now()), 30000);
    return () => window.clearInterval(t);
  }, []);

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
            onClick={() => void loadOrders(true)}
            className="h-10 px-3 text-xs font-medium bg-[#1F1E1C] border border-stone-800 text-stone-200 hover:bg-stone-800 disabled:opacity-50 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} strokeWidth={1.75} />
            {syncing ? 'Syncing...' : 'Sync'}
          </button>
        </div>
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
    </div>
  );
}
