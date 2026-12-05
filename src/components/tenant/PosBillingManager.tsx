import { CreditCard, Download, Loader2, Minus, Plus, Printer, Receipt, RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { apiFetch } from '../../lib/api';
import { exportInvoicePdf, formatDateTime, formatMoney } from '../../lib/exporters';
import type {
  Bill,
  Discount,
  MenuItem,
  Order,
  PaymentMethod,
  Restaurant,
  RestaurantTable,
  TaxSettings,
} from '../../types/saas';
import { ConfirmDialog, ModalShell } from '../ui/DialogShell';

interface PosBillingManagerProps {
  restaurant: Restaurant;
  canCreateOrder: boolean;
  canGenerateBill: boolean;
  canAcceptPayment: boolean;
  refreshSignal?: number;
  onNotify: (msg: string) => void;
}

export function PosBillingManager({
  restaurant,
  canCreateOrder,
  canGenerateBill,
  canAcceptPayment,
  refreshSignal = 0,
  onNotify,
}: PosBillingManagerProps) {
  const [bills, setBills] = useState<Bill[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [discounts, setDiscounts] = useState<Discount[]>([]);
  const [taxSettings, setTaxSettings] = useState<TaxSettings | null>(null);
  const [tables, setTables] = useState<RestaurantTable[]>([]);
  const [menuItems, setMenuItems] = useState<MenuItem[]>([]);
  const [loading, setLoading] = useState(true);

  // Generate Bill Controls
  const [billTableId, setBillTableId] = useState('');
  const [billDiscountId, setBillDiscountId] = useState('');
  const [splitCount, setSplitCount] = useState('1');
  const [generatingBill, setGeneratingBill] = useState(false);

  // Payment Modal
  const [payModalBill, setPayModalBill] = useState<Bill | null>(null);
  const [payMethod, setPayMethod] = useState<PaymentMethod>('upi');
  const [payAmount, setPayAmount] = useState('');
  const [payRef, setPayRef] = useState('');
  const [recordingPay, setRecordingPay] = useState(false);

  // Refund Confirm Dialog
  const [refundBill, setRefundBill] = useState<Bill | null>(null);
  const [refunding, setRefunding] = useState(false);

  // Quick Staff POS Order Modal
  const [posOpen, setPosOpen] = useState(false);
  const [posTableId, setPosTableId] = useState('');
  const [posCart, setPosCart] = useState<Record<string, number>>({});
  const [posNotes, setPosNotes] = useState('');
  const [creatingOrder, setCreatingOrder] = useState(false);

  // Discount Modal
  const [discOpen, setDiscOpen] = useState(false);
  const [discCode, setDiscCode] = useState('');
  const [discLabel, setDiscLabel] = useState('');
  const [discType, setDiscType] = useState<'percent' | 'fixed'>('percent');
  const [discValue, setDiscValue] = useState('10');
  const [creatingDiscount, setCreatingDiscount] = useState(false);

  const loadAll = useCallback(async () => {
    try {
      const [bRes, tRes, mRes] = await Promise.all([
        apiFetch<{ bills: Bill[]; orders?: Order[]; discounts: Discount[]; taxSettings: TaxSettings | null }>('/api/tenant/bills'),
        apiFetch<{ tables: RestaurantTable[] }>('/api/tenant/tables'),
        apiFetch<{ items: MenuItem[] }>('/api/tenant/menu'),
      ]);
      setBills(bRes.bills);
      setOrders(bRes.orders || []);
      setDiscounts(bRes.discounts);
      setTaxSettings(bRes.taxSettings);
      setTables(tRes.tables);
      setMenuItems(mRes.items.filter((i) => i.isAvailable));

      const activeTbl = tRes.tables.find((t) => (t.openOrdersCount || 0) > 0) || tRes.tables[0];
      if (!billTableId && activeTbl) setBillTableId(activeTbl.id);
      if (!posTableId && tRes.tables[0]) setPosTableId(tRes.tables[0].id);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to load Bill Counter data.');
    } finally {
      setLoading(false);
    }
  }, [billTableId, posTableId, onNotify]);

  useEffect(() => {
    void loadAll();
  }, [loadAll, refreshSignal]);

  const activeCounterBills = useMemo(
    () => bills.filter((b) => b.paymentStatus === 'unpaid' || b.paymentStatus === 'partially_paid'),
    [bills],
  );

  const posOrderSummary = useMemo(() => {
    let count = 0;
    let subtotal = 0;
    for (const item of menuItems) {
      const qty = posCart[item.id] || 0;
      if (qty > 0) {
        count += qty;
        subtotal += item.price * qty;
      }
    }
    return { count, subtotal };
  }, [menuItems, posCart]);

  const handleGenerateBill = async (e: FormEvent) => {
    e.preventDefault();
    if (!billTableId || generatingBill) return;
    setGeneratingBill(true);
    try {
      const { bill } = await apiFetch<{ bill: Bill }>('/api/tenant/bills/generate', {
        method: 'POST',
        body: {
          tableId: billTableId,
          discountId: billDiscountId || null,
          splitCount: Number(splitCount) || 1,
        },
      });
      onNotify(`Invoice ${bill.invoiceNumber} generated (${formatMoney(bill.grandTotal, restaurant.currency)}).`);
      await loadAll();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to generate bill.');
    } finally {
      setGeneratingBill(false);
    }
  };

  const openPaymentModal = (bill: Bill) => {
    setPayModalBill(bill);
    const remaining = Math.max(0, Math.round((bill.grandTotal - bill.paidAmount) * 100) / 100);
    setPayAmount(String(remaining));
    setPayMethod('upi');
    setPayRef('');
  };

  const handleRecordPayment = async (e: FormEvent) => {
    e.preventDefault();
    if (!payModalBill || recordingPay) return;
    setRecordingPay(true);
    try {
      await apiFetch(`/api/tenant/bills/${payModalBill.id}/pay`, {
        method: 'POST',
        body: {
          method: payMethod,
          amount: Number(payAmount),
          gatewayReference: payRef.trim() || undefined,
        },
      });
      setPayModalBill(null);
      onNotify('Payment recorded and verified.');
      await loadAll();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Payment failed.');
    } finally {
      setRecordingPay(false);
    }
  };

  const handleConfirmRefund = async () => {
    if (!refundBill || refunding) return;
    setRefunding(true);
    try {
      await apiFetch(`/api/tenant/bills/${refundBill.id}/refund`, { method: 'POST' });
      onNotify(`Invoice ${refundBill.invoiceNumber} refunded.`);
      setRefundBill(null);
      await loadAll();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Refund failed.');
    } finally {
      setRefunding(false);
    }
  };

  const handleCreatePosOrder = async (e: FormEvent) => {
    e.preventDefault();
    if (creatingOrder) return;
    const lines = Object.entries(posCart)
      .filter(([, qty]) => qty > 0)
      .map(([menuItemId, quantity]) => ({ menuItemId, quantity }));
    if (lines.length === 0) {
      onNotify('Select at least one dish for the POS order.');
      return;
    }
    setCreatingOrder(true);
    try {
      await apiFetch('/api/tenant/orders', {
        method: 'POST',
        body: { tableId: posTableId, specialInstructions: posNotes.trim(), items: lines },
      });
      setPosOpen(false);
      setPosCart({});
      setPosNotes('');
      onNotify('Staff POS order sent to Kitchen Display.');
      await loadAll();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'POS order failed.');
    } finally {
      setCreatingOrder(false);
    }
  };

  const handleCreateDiscount = async (e: FormEvent) => {
    e.preventDefault();
    if (creatingDiscount) return;
    setCreatingDiscount(true);
    try {
      await apiFetch('/api/tenant/discounts', {
        method: 'POST',
        body: {
          code: discCode.trim(),
          label: discLabel.trim(),
          discountType: discType,
          value: Number(discValue),
        },
      });
      setDiscOpen(false);
      setDiscCode('');
      setDiscLabel('');
      setDiscValue('10');
      onNotify('Discount rule added.');
      await loadAll();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to add discount.');
    } finally {
      setCreatingDiscount(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-44 bg-white border border-[#E5E2DC] rounded-xl animate-pulse" />
        <div className="h-64 bg-white border border-[#E5E2DC] rounded-xl animate-pulse" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Top POS Actions & Bill Generator */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <form
          onSubmit={handleGenerateBill}
          className="lg:col-span-8 bg-white border border-[#E5E2DC] rounded-xl p-4 sm:p-5 space-y-4 min-w-0"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-base font-display font-bold text-stone-900">Tax Invoice Generator</h2>
              <p className="text-xs sm:text-[13px] text-stone-500 mt-0.5 tabular-nums leading-relaxed">
                Applies {taxSettings?.cgstPercent ?? 2.5}% CGST + {taxSettings?.sgstPercent ?? 2.5}% SGST &amp;{' '}
                {taxSettings?.serviceChargePercent ?? 0}% service charge.
              </p>
            </div>
            {canCreateOrder && (
              <button
                type="button"
                disabled={tables.length === 0 || menuItems.length === 0}
                onClick={() => setPosOpen(true)}
                className="h-9 px-3.5 text-xs font-semibold text-white bg-stone-900 hover:bg-stone-800 disabled:opacity-40 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" strokeWidth={2} />
                New Staff Order
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor="pos-bill-table" className="block text-xs font-medium text-stone-700 mb-1.5">
                Table Session
              </label>
              <select
                id="pos-bill-table"
                disabled={tables.length === 0}
                value={billTableId}
                onChange={(e) => setBillTableId(e.target.value)}
                className="w-full h-10 px-3 text-xs text-stone-900 border border-stone-300 rounded-lg bg-white disabled:opacity-50"
              >
                {tables.length === 0 ? (
                  <option value="">No tables assigned</option>
                ) : (
                  tables.map((t) => (
                    <option key={t.id} value={t.id}>
                      Table {t.tableNumber} ({t.openOrdersCount || 0} orders ·{' '}
                      {formatMoney(t.runningTotal || 0, restaurant.currency)})
                    </option>
                  ))
                )}
              </select>
            </div>

            <div>
              <label htmlFor="pos-bill-disc" className="block text-xs font-medium text-stone-700 mb-1.5">
                Discount Rule
              </label>
              <select
                id="pos-bill-disc"
                value={billDiscountId}
                onChange={(e) => setBillDiscountId(e.target.value)}
                className="w-full h-10 px-3 text-xs text-stone-900 border border-stone-300 rounded-lg bg-white"
              >
                <option value="">No Discount</option>
                {discounts.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.code} — {d.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="pos-bill-split" className="block text-xs font-medium text-stone-700 mb-1.5">
                Split Bill Ways
              </label>
              <input
                id="pos-bill-split"
                type="number"
                min={1}
                max={20}
                value={splitCount}
                onChange={(e) => setSplitCount(e.target.value)}
                className="w-full h-10 px-3 text-xs font-mono tabular-nums text-stone-900 border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            {canGenerateBill && (
              <button
                type="submit"
                disabled={generatingBill || tables.length === 0}
                className="h-10 px-4 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] disabled:opacity-50 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                {generatingBill ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Receipt className="w-3.5 h-3.5" strokeWidth={1.75} />
                )}
                {generatingBill ? 'Calculating...' : 'Generate Tax Invoice'}
              </button>
            )}
            {canGenerateBill && (
              <button
                type="button"
                onClick={() => setDiscOpen(true)}
                className="h-10 px-3.5 text-xs font-medium border border-stone-300 bg-white text-stone-700 hover:bg-stone-50 rounded-lg whitespace-nowrap cursor-pointer"
              >
                + New Discount Code
              </button>
            )}
          </div>
        </form>

        <div className="lg:col-span-4 bg-white border border-[#E5E2DC] rounded-xl p-4 sm:p-5 space-y-3 text-xs sm:text-[13px] min-w-0">
          <h3 className="text-base font-display font-bold text-stone-900">Tax &amp; Invoice Rules</h3>
          <div className="space-y-2.5">
            <div className="flex justify-between gap-2">
              <span className="text-stone-500">Invoice Series</span>
              <span className="font-mono font-semibold text-stone-900">
                {taxSettings?.invoicePrefix}-{taxSettings?.nextInvoiceNumber}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-stone-500">GSTIN</span>
              <span className="font-mono text-stone-800">{restaurant.gstin || 'Not set'}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-stone-500">CGST / SGST</span>
              <span className="font-mono tabular-nums text-stone-800">
                {taxSettings?.cgstPercent ?? 2.5}% / {taxSettings?.sgstPercent ?? 2.5}%
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-stone-500">Service Charge</span>
              <span className="font-mono tabular-nums text-stone-800">
                {taxSettings?.serviceChargePercent ?? 0}%
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-stone-500">Printer Profile</span>
              <span className="font-mono text-stone-800">{taxSettings?.printerPaperWidth || '80mm'}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Live Counter Bills synced from Kitchen */}
      {activeCounterBills.length > 0 && (
        <div className="space-y-3 min-w-0">
          <div>
            <h2 className="text-base font-display font-bold text-stone-900">
              Active Bill Counter Queue ({activeCounterBills.length})
            </h2>
            <p className="text-xs sm:text-[13px] text-stone-500 mt-0.5 leading-relaxed">
              Updated automatically when Kitchen marks an order complete. Review items and collect payment.
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {activeCounterBills.map((bill) => {
              const relatedOrders = orders.filter(
                (o) => o.sessionId === bill.sessionId && o.status !== 'cancelled',
              );
              const due = Math.max(0, Math.round((bill.grandTotal - bill.paidAmount) * 100) / 100);
              return (
                <div
                  key={bill.id}
                  className="bg-white border border-[#E5E2DC] rounded-xl p-4 flex flex-col justify-between gap-3 min-w-0"
                >
                  <div className="space-y-3 min-w-0">
                    <div className="flex flex-wrap items-start justify-between gap-2 pb-2.5 border-b border-[#E5E2DC]">
                      <div className="min-w-0">
                        <p className="text-xs font-mono text-stone-500 break-all">{bill.invoiceNumber}</p>
                        <h3 className="text-base font-display font-bold text-stone-900 mt-0.5">
                          Table {bill.tableNumber}
                        </h3>
                      </div>
                      <div className="text-left sm:text-right min-w-0 max-w-full">
                        <span className="text-xs font-semibold text-amber-700 capitalize">
                          {bill.paymentStatus.replace('_', ' ')}
                        </span>
                        <p className="text-xs font-mono text-stone-400 mt-0.5 break-words">
                          {relatedOrders.map((o) => o.orderNumber).join(', ') || formatDateTime(bill.updatedAt)}
                        </p>
                      </div>
                    </div>

                    <ul className="space-y-1.5 text-xs sm:text-[13px]">
                      {bill.items.map((item) => (
                        <li key={item.id} className="flex items-start justify-between gap-2">
                          <span className="text-stone-700 min-w-0 break-words leading-snug">
                            <span className="font-mono font-semibold text-stone-900 mr-1.5">
                              {item.quantity}x
                            </span>
                            {item.description}
                          </span>
                          <span className="font-mono tabular-nums text-stone-900 shrink-0">
                            {formatMoney(item.lineTotal, restaurant.currency)}
                          </span>
                        </li>
                      ))}
                    </ul>

                    <div className="pt-2.5 border-t border-[#E5E2DC] space-y-1 text-xs">
                      <div className="flex justify-between gap-2 text-stone-500">
                        <span>Subtotal</span>
                        <span className="font-mono tabular-nums">
                          {formatMoney(bill.subtotal, restaurant.currency)}
                        </span>
                      </div>
                      {bill.discountAmount > 0 && (
                        <div className="flex justify-between gap-2 text-[#15803D]">
                          <span>Discount</span>
                          <span className="font-mono tabular-nums">
                            -{formatMoney(bill.discountAmount, restaurant.currency)}
                          </span>
                        </div>
                      )}
                      <div className="flex justify-between gap-2 text-stone-500">
                        <span>GST &amp; Service</span>
                        <span className="font-mono tabular-nums">
                          {formatMoney(bill.taxAmount + bill.serviceChargeAmount, restaurant.currency)}
                        </span>
                      </div>
                      <div className="flex justify-between gap-2 font-bold text-stone-900 text-sm pt-1 border-t border-[#E5E2DC]/70">
                        <span>Balance Due</span>
                        <span className="font-mono tabular-nums">
                          {formatMoney(due, restaurant.currency)}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#E5E2DC]">
                    {canAcceptPayment && (
                      <button
                        type="button"
                        onClick={() => openPaymentModal(bill)}
                        className="flex-1 min-w-[140px] h-9 px-3 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-lg inline-flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <CreditCard className="w-3.5 h-3.5 shrink-0" strokeWidth={1.75} />
                        Collect Payment
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        exportInvoicePdf(bill, restaurant, taxSettings);
                        onNotify(`Downloaded ${bill.invoiceNumber}.pdf.`);
                      }}
                      className="h-9 px-2.5 text-xs font-medium border border-stone-300 bg-white text-stone-700 hover:bg-stone-50 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" strokeWidth={1.75} />
                      PDF
                    </button>
                    <button
                      type="button"
                      onClick={() => window.print()}
                      aria-label={`Print invoice ${bill.invoiceNumber}`}
                      className="w-9 h-9 inline-flex items-center justify-center border border-stone-300 bg-white text-stone-600 hover:bg-stone-50 rounded-lg cursor-pointer"
                    >
                      <Printer className="w-3.5 h-3.5" strokeWidth={1.75} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Invoices Ledger */}
      <div className="bg-white border border-[#E5E2DC] rounded-xl overflow-hidden min-w-0 max-w-full">
        <div className="px-4 sm:px-5 py-4 border-b border-[#E5E2DC]">
          <h2 className="text-base font-display font-bold text-stone-900">
            Invoices &amp; Running Bills ({bills.length})
          </h2>
        </div>

        {bills.length === 0 ? (
          <div className="p-10 text-center text-sm text-stone-500">
            No invoices generated yet. Select a table with active orders above to create a GST invoice.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#F8F7F5] border-b border-[#E5E2DC] text-stone-500">
                <tr>
                  <th className="py-3 px-4 font-medium">Invoice #</th>
                  <th className="py-3 px-4 font-medium">Table</th>
                  <th className="py-3 px-4 font-medium text-right">Subtotal</th>
                  <th className="py-3 px-4 font-medium text-right">Tax &amp; SC</th>
                  <th className="py-3 px-4 font-medium text-right">Grand Total</th>
                  <th className="py-3 px-4 font-medium text-right">Paid</th>
                  <th className="py-3 px-4 font-medium">Status</th>
                  <th className="py-3 px-4 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5E2DC]/70">
                {bills.map((bill) => (
                  <tr key={bill.id} className="hover:bg-[#F8F7F5]/60">
                    <td className="py-3 px-4 whitespace-nowrap">
                      <p className="font-mono font-semibold text-stone-900">{bill.invoiceNumber}</p>
                      <p className="text-xs text-stone-500">{formatDateTime(bill.createdAt)}</p>
                    </td>
                    <td className="py-3 px-4 font-mono text-stone-700 whitespace-nowrap">
                      T-{bill.tableNumber}
                      {bill.splitCount > 1 && (
                        <span className="block text-xs text-stone-500 tabular-nums">
                          Split {bill.splitCount}x ({formatMoney(bill.perSplitAmount, restaurant.currency)})
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-stone-700 whitespace-nowrap">
                      {formatMoney(bill.subtotal, restaurant.currency)}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-stone-600 whitespace-nowrap">
                      {formatMoney(bill.taxAmount + bill.serviceChargeAmount, restaurant.currency)}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-bold text-stone-900 whitespace-nowrap">
                      {formatMoney(bill.grandTotal, restaurant.currency)}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-[#15803D] whitespace-nowrap">
                      {formatMoney(bill.paidAmount, restaurant.currency)}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span
                        className={`font-semibold capitalize ${
                          bill.paymentStatus === 'paid'
                            ? 'text-[#15803D]'
                            : bill.paymentStatus === 'refunded'
                              ? 'text-stone-500'
                              : 'text-amber-700'
                        }`}
                      >
                        {bill.paymentStatus.replace('_', ' ')}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        {canAcceptPayment &&
                          (bill.paymentStatus === 'unpaid' || bill.paymentStatus === 'partially_paid') && (
                            <button
                              type="button"
                              onClick={() => openPaymentModal(bill)}
                              className="h-8 px-2.5 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-lg inline-flex items-center gap-1 cursor-pointer"
                            >
                              <CreditCard className="w-3.5 h-3.5" strokeWidth={1.75} />
                              Pay
                            </button>
                          )}
                        <button
                          type="button"
                          onClick={() => {
                            exportInvoicePdf(bill, restaurant, taxSettings);
                            onNotify(`Downloaded ${bill.invoiceNumber}.pdf.`);
                          }}
                          className="h-8 px-2.5 text-xs font-medium border border-stone-300 bg-white text-stone-700 hover:bg-stone-50 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" strokeWidth={1.75} />
                          PDF
                        </button>
                        <button
                          type="button"
                          onClick={() => window.print()}
                          aria-label={`Print invoice ${bill.invoiceNumber}`}
                          title="Print invoice"
                          className="w-8 h-8 inline-flex items-center justify-center text-stone-600 hover:bg-stone-100 rounded-lg cursor-pointer"
                        >
                          <Printer className="w-3.5 h-3.5" strokeWidth={1.75} />
                        </button>
                        {canAcceptPayment && bill.paymentStatus === 'paid' && (
                          <button
                            type="button"
                            onClick={() => setRefundBill(bill)}
                            aria-label={`Refund invoice ${bill.invoiceNumber}`}
                            title="Refund invoice"
                            className="w-8 h-8 inline-flex items-center justify-center text-red-700 hover:bg-red-50 rounded-lg cursor-pointer"
                          >
                            <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.75} />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Record Payment Modal */}
      <ModalShell
        open={Boolean(payModalBill)}
        onClose={() => setPayModalBill(null)}
        title={payModalBill ? `Collect Payment · Table ${payModalBill.tableNumber}` : undefined}
        subtitle={payModalBill ? `Invoice ${payModalBill.invoiceNumber}` : undefined}
        maxWidthClass="max-w-md"
      >
        {payModalBill && (
          <form onSubmit={handleRecordPayment} className="p-5 space-y-4">
            <p className="text-xs font-mono tabular-nums text-stone-600 bg-[#F8F7F5] border border-[#E5E2DC] rounded-lg px-3.5 py-2.5">
              Balance Due:{' '}
              <strong className="text-stone-900">
                {formatMoney(payModalBill.grandTotal - payModalBill.paidAmount, restaurant.currency)}
              </strong>
            </p>

            <div>
              <label htmlFor="pay-method" className="block text-xs font-medium text-stone-700 mb-1.5">
                Payment Method
              </label>
              <select
                id="pay-method"
                value={payMethod}
                onChange={(e) => setPayMethod(e.target.value as PaymentMethod)}
                className="w-full h-10 px-3 text-sm text-stone-900 border border-stone-300 rounded-lg bg-white focus:border-[#15803D]"
              >
                <option value="upi">UPI</option>
                <option value="cash">Cash</option>
                <option value="card">Card (POS Terminal)</option>
                <option value="online">Online Gateway</option>
                <option value="other">Other</option>
              </select>
            </div>

            <div>
              <label htmlFor="pay-amount" className="block text-xs font-medium text-stone-700 mb-1.5">
                Amount Received (partial or full)
              </label>
              <input
                id="pay-amount"
                type="number"
                step="0.01"
                min="0.01"
                required
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
                className="w-full h-10 px-3 text-sm font-mono tabular-nums text-stone-900 border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>

            <div>
              <label htmlFor="pay-ref" className="block text-xs font-medium text-stone-700 mb-1.5">
                Transaction Reference <span className="text-stone-400">(optional)</span>
              </label>
              <input
                id="pay-ref"
                value={payRef}
                onChange={(e) => setPayRef(e.target.value)}
                className="w-full h-10 px-3 text-sm font-mono text-stone-900 border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-[#E5E2DC]">
              <button
                type="button"
                onClick={() => setPayModalBill(null)}
                className="h-10 px-4 text-xs font-medium text-stone-700 border border-stone-300 rounded-lg hover:bg-stone-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={recordingPay}
                className="h-10 px-4 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] disabled:opacity-50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
              >
                {recordingPay && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Record Payment
              </button>
            </div>
          </form>
        )}
      </ModalShell>

      {/* Staff POS Order Modal */}
      <ModalShell
        open={posOpen}
        onClose={() => setPosOpen(false)}
        title="New Staff POS Order"
        maxWidthClass="max-w-lg"
      >
        <form onSubmit={handleCreatePosOrder} className="p-5 space-y-4">
          <div>
            <label htmlFor="pos-order-table" className="block text-xs font-medium text-stone-700 mb-1.5">
              Select Table
            </label>
            <select
              id="pos-order-table"
              value={posTableId}
              onChange={(e) => setPosTableId(e.target.value)}
              className="w-full h-10 px-3 text-sm text-stone-900 border border-stone-300 rounded-lg bg-white focus:border-[#15803D]"
            >
              {tables.map((t) => (
                <option key={t.id} value={t.id}>
                  Table {t.tableNumber} — {t.label}
                </option>
              ))}
            </select>
          </div>

          <div className="max-h-60 overflow-y-auto divide-y divide-[#E5E2DC]/70 border border-[#E5E2DC] rounded-lg">
            {menuItems.map((item) => {
              const qty = posCart[item.id] || 0;
              return (
                <div key={item.id} className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <p className="font-medium text-stone-900 truncate">{item.name}</p>
                    <p className="font-mono tabular-nums text-stone-500">
                      {formatMoney(item.price, restaurant.currency)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={qty === 0}
                      aria-label={`Remove one ${item.name}`}
                      onClick={() =>
                        setPosCart((prev) => ({ ...prev, [item.id]: Math.max(0, (prev[item.id] || 0) - 1) }))
                      }
                      className="w-8 h-8 border border-stone-300 rounded-lg flex items-center justify-center hover:bg-stone-50 disabled:opacity-35 cursor-pointer"
                    >
                      <Minus className="w-3.5 h-3.5" strokeWidth={2} />
                    </button>
                    <span className="w-6 text-center font-mono tabular-nums font-semibold text-stone-900">
                      {qty}
                    </span>
                    <button
                      type="button"
                      aria-label={`Add one ${item.name}`}
                      onClick={() =>
                        setPosCart((prev) => ({ ...prev, [item.id]: (prev[item.id] || 0) + 1 }))
                      }
                      className="w-8 h-8 bg-stone-900 hover:bg-stone-800 text-white rounded-lg flex items-center justify-center cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" strokeWidth={2} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <div>
            <label htmlFor="pos-order-note" className="block text-xs font-medium text-stone-700 mb-1.5">
              Kitchen Instructions <span className="text-stone-400">(optional)</span>
            </label>
            <input
              id="pos-order-note"
              value={posNotes}
              onChange={(e) => setPosNotes(e.target.value)}
              className="w-full h-10 px-3 text-xs text-stone-900 border border-stone-300 rounded-lg focus:border-[#15803D]"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[#E5E2DC]">
            <p className="text-xs font-mono tabular-nums text-stone-700">
              {posOrderSummary.count} items ·{' '}
              <strong className="text-stone-900">
                {formatMoney(posOrderSummary.subtotal, restaurant.currency)}
              </strong>
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setPosOpen(false)}
                className="h-10 px-4 text-xs font-medium text-stone-700 border border-stone-300 rounded-lg hover:bg-stone-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creatingOrder || posOrderSummary.count === 0}
                className="h-10 px-4 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] disabled:opacity-50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
              >
                {creatingOrder && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Send to Kitchen
              </button>
            </div>
          </div>
        </form>
      </ModalShell>

      {/* New Discount Modal */}
      <ModalShell
        open={discOpen}
        onClose={() => setDiscOpen(false)}
        title="Create Discount Rule"
        maxWidthClass="max-w-sm"
      >
        <form onSubmit={handleCreateDiscount} className="p-5 space-y-4">
          <div>
            <label htmlFor="disc-code" className="block text-xs font-medium text-stone-700 mb-1.5">
              Discount Code
            </label>
            <input
              id="disc-code"
              required
              value={discCode}
              onChange={(e) => setDiscCode(e.target.value)}
              className="w-full h-10 px-3 text-sm font-mono uppercase text-stone-900 border border-stone-300 rounded-lg focus:border-[#15803D]"
            />
          </div>
          <div>
            <label htmlFor="disc-label" className="block text-xs font-medium text-stone-700 mb-1.5">
              Label
            </label>
            <input
              id="disc-label"
              required
              value={discLabel}
              onChange={(e) => setDiscLabel(e.target.value)}
              className="w-full h-10 px-3 text-sm text-stone-900 border border-stone-300 rounded-lg focus:border-[#15803D]"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="disc-type" className="block text-xs font-medium text-stone-700 mb-1.5">
                Type
              </label>
              <select
                id="disc-type"
                value={discType}
                onChange={(e) => setDiscType(e.target.value as 'percent' | 'fixed')}
                className="w-full h-10 px-3 text-sm text-stone-900 border border-stone-300 rounded-lg bg-white focus:border-[#15803D]"
              >
                <option value="percent">Percent (%)</option>
                <option value="fixed">Fixed Amount</option>
              </select>
            </div>
            <div>
              <label htmlFor="disc-value" className="block text-xs font-medium text-stone-700 mb-1.5">
                Value
              </label>
              <input
                id="disc-value"
                type="number"
                step="0.01"
                min="0.01"
                required
                value={discValue}
                onChange={(e) => setDiscValue(e.target.value)}
                className="w-full h-10 px-3 text-sm font-mono tabular-nums text-stone-900 border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-[#E5E2DC]">
            <button
              type="button"
              onClick={() => setDiscOpen(false)}
              className="h-10 px-4 text-xs font-medium text-stone-700 border border-stone-300 rounded-lg hover:bg-stone-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creatingDiscount}
              className="h-10 px-4 text-xs font-semibold text-white bg-stone-900 hover:bg-stone-800 disabled:opacity-50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
            >
              {creatingDiscount && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Save Discount
            </button>
          </div>
        </form>
      </ModalShell>

      {/* Refund Confirmation Dialog */}
      <ConfirmDialog
        open={Boolean(refundBill)}
        title="Refund paid invoice?"
        description={
          refundBill
            ? `This will mark invoice ${refundBill.invoiceNumber} (${formatMoney(refundBill.paidAmount, restaurant.currency)}) as refunded and record it in the audit trail.`
            : ''
        }
        confirmLabel="Refund Invoice"
        loading={refunding}
        onConfirm={handleConfirmRefund}
        onCancel={() => setRefundBill(null)}
      />
    </div>
  );
}
