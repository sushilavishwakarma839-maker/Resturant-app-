import { Download, FileSpreadsheet, Printer } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { apiFetch } from '../../lib/api';
import {
  exportReportExcel,
  exportReportPdf,
  formatMoney,
  type AnalyticsReportPayload,
} from '../../lib/exporters';

interface ReportsAnalyticsManagerProps {
  restaurantName: string;
  currency: string;
  onNotify: (msg: string) => void;
}

export function ReportsAnalyticsManager({
  restaurantName,
  currency,
  onNotify,
}: ReportsAnalyticsManagerProps) {
  const [range, setRange] = useState<'daily' | 'weekly' | 'monthly' | 'yearly' | 'custom'>('monthly');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [search, setSearch] = useState('');
  const [report, setReport] = useState<AnalyticsReportPayload | null>(null);
  const [loading, setLoading] = useState(true);

  const customRangeInvalid = range === 'custom' && Boolean(fromDate && toDate && fromDate > toDate);
  const customRangeIncomplete = range === 'custom' && (!fromDate || !toDate);

  const loadReport = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ range });
      if (range === 'custom' && fromDate && toDate) {
        qs.set('from', fromDate);
        qs.set('to', toDate);
      }
      const data = await apiFetch<AnalyticsReportPayload>(`/api/tenant/reports?${qs.toString()}`);
      setReport(data);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to load analytics.');
    } finally {
      setLoading(false);
    }
  }, [range, fromDate, toDate, onNotify]);

  useEffect(() => {
    if (range === 'custom') {
      if (!fromDate || !toDate || fromDate > toDate) {
        setLoading(false);
        return;
      }
    }
    void loadReport();
  }, [loadReport, range, fromDate, toDate]);

  const handleExportPdf = () => {
    if (!report) return;
    try {
      exportReportPdf(restaurantName, currency, range, report);
      onNotify('PDF report downloaded.');
    } catch {
      onNotify('Unable to export PDF report.');
    }
  };

  const handleExportExcel = () => {
    if (!report) return;
    try {
      exportReportExcel(restaurantName, range, report);
      onNotify('Excel (.xlsx) report downloaded.');
    } catch {
      onNotify('Unable to export Excel report.');
    }
  };

  const filteredItems = (report?.itemPerformance || []).filter(
    (i) =>
      i.name.toLowerCase().includes(search.toLowerCase()) ||
      i.category.toLowerCase().includes(search.toLowerCase()),
  );

  return (
    <div className="space-y-6">
      {/* Filter & Export Toolbar */}
      <div className="bg-white border border-[#E5E2DC] rounded-xl p-4 flex flex-wrap items-center justify-between gap-3 no-print">
        <div className="flex flex-wrap items-center gap-2.5 max-w-full">
          <div
            role="tablist"
            aria-label="Report time range"
            className="flex items-center gap-1 p-1 bg-[#F2F0EC] rounded-lg overflow-x-auto max-w-full"
          >
            {(['daily', 'weekly', 'monthly', 'yearly', 'custom'] as const).map((r) => (
              <button
                key={r}
                role="tab"
                aria-selected={range === r}
                type="button"
                onClick={() => setRange(r)}
                className={`px-3 h-8 text-xs font-medium rounded-md capitalize whitespace-nowrap cursor-pointer ${
                  range === r
                    ? 'bg-white text-stone-900 shadow-xs'
                    : 'text-stone-600 hover:text-stone-900'
                }`}
              >
                {r}
              </button>
            ))}
          </div>
          {range === 'custom' && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <input
                type="date"
                aria-label="From date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                className="h-9 px-2.5 border border-stone-300 rounded-lg bg-white text-stone-900"
              />
              <span className="text-stone-400">to</span>
              <input
                type="date"
                aria-label="To date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                className="h-9 px-2.5 border border-stone-300 rounded-lg bg-white text-stone-900"
              />
            </div>
          )}
        </div>

        {report && !customRangeInvalid && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleExportPdf}
              className="h-9 px-3.5 text-xs font-semibold text-white bg-stone-900 hover:bg-stone-800 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" strokeWidth={1.75} /> Export PDF
            </button>
            <button
              type="button"
              onClick={handleExportExcel}
              className="h-9 px-3.5 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" strokeWidth={1.75} /> Export Excel
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="h-9 px-3 text-xs font-medium border border-stone-300 text-stone-700 hover:bg-stone-50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" strokeWidth={1.75} /> Print
            </button>
          </div>
        )}
      </div>

      {customRangeInvalid && (
        <div
          role="alert"
          className="p-4 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 font-medium"
        >
          Start date must be on or before the end date. Select a valid range to load analytics.
        </div>
      )}

      {customRangeIncomplete && (
        <div className="p-6 rounded-xl bg-white border border-[#E5E2DC] text-center text-xs text-stone-600">
          Select both a start date and an end date above to generate a custom period report.
        </div>
      )}

      {!customRangeInvalid && !customRangeIncomplete && (loading || !report) ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
            {[1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="h-24 bg-white border border-[#E5E2DC] rounded-xl animate-pulse" />
            ))}
          </div>
          <div className="h-64 bg-white border border-[#E5E2DC] rounded-xl animate-pulse" />
        </div>
      ) : !customRangeInvalid && !customRangeIncomplete && report ? (
        <>
          {/* Verified Financial Summary */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
            {[
              {
                label: 'Verified Gross Sales',
                value: formatMoney(report.summary.grossSales, currency),
                note: 'Paid transactions only',
              },
              {
                label: 'Tax & Service Charge',
                value: formatMoney(
                  report.summary.totalTaxCollected + report.summary.totalServiceCharge,
                  currency,
                ),
                note: `Tax ${formatMoney(report.summary.totalTaxCollected, currency)}`,
              },
              {
                label: 'Orders (Comp / Canc)',
                value: `${report.summary.totalOrders}`,
                note: `${report.summary.completedOrders} comp · ${report.summary.cancelledOrders} canc`,
              },
              {
                label: 'Unpaid / Pending',
                value: formatMoney(report.summary.unpaidAmount, currency),
                note: `${report.summary.unpaidBillsCount} open invoices`,
              },
              {
                label: 'Discounts & Refunds',
                value: formatMoney(report.summary.totalDiscounts, currency),
                note: `Refunds: ${formatMoney(report.summary.totalRefunds, currency)}`,
              },
            ].map((card) => (
              <div key={card.label} className="bg-white border border-[#E5E2DC] rounded-xl p-4 min-w-0">
                <p className="text-xs text-stone-500 break-words">{card.label}</p>
                <p className="mt-1.5 text-lg sm:text-xl font-display font-bold font-mono tabular-nums text-stone-900 break-words">
                  {card.value}
                </p>
                <p className="mt-1 text-xs text-stone-500 break-words">{card.note}</p>
              </div>
            ))}
          </div>

          {/* Category Sales Chart & Payment Methods */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 bg-white border border-[#E5E2DC] rounded-xl p-4 sm:p-5 min-w-0">
              <h3 className="text-base font-display font-bold text-stone-900 mb-4">Category-Wise Sales</h3>
              {report.categorySales.length === 0 ? (
                <p className="text-xs text-stone-500 py-12 text-center">
                  No category sales recorded in this period.
                </p>
              ) : (
                <div className="h-56">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={report.categorySales}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#E5E2DC" />
                      <XAxis dataKey="category" tick={{ fontSize: 11, fill: '#57534E' }} />
                      <YAxis tick={{ fontSize: 11, fill: '#57534E' }} />
                      <Tooltip />
                      <Bar dataKey="revenue" fill="#15803D" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>

            <div className="lg:col-span-5 bg-white border border-[#E5E2DC] rounded-xl p-4 sm:p-5 space-y-4 min-w-0">
              <h3 className="text-base font-display font-bold text-stone-900">Payment Method Breakdown</h3>
              {report.paymentMethodReport.length === 0 ? (
                <p className="text-xs text-stone-500 py-3">No verified payments in this period.</p>
              ) : (
                <div className="divide-y divide-[#E5E2DC]/70 text-xs">
                  {report.paymentMethodReport.map((pm) => (
                    <div key={pm.method} className="py-2.5 flex items-center justify-between">
                      <div>
                        <span className="font-semibold text-stone-900 uppercase">{pm.method}</span>
                        <span className="text-stone-400 ml-2 font-mono tabular-nums">
                          ({pm.transactions} txns)
                        </span>
                      </div>
                      <span className="font-mono font-bold tabular-nums text-stone-900">
                        {formatMoney(pm.amount, currency)}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              <div className="pt-3 border-t border-[#E5E2DC]">
                <h4 className="text-xs font-semibold text-stone-800 mb-2">Table-Wise Revenue</h4>
                {report.tableSales.length === 0 ? (
                  <p className="text-xs text-stone-500">No table revenue recorded in this period.</p>
                ) : (
                  <div className="space-y-1.5 text-xs">
                    {report.tableSales.slice(0, 5).map((t) => (
                      <div key={t.tableNumber} className="flex justify-between font-mono tabular-nums">
                        <span className="text-stone-600">
                          Table {t.tableNumber} ({t.billsCount} bills)
                        </span>
                        <span className="font-semibold text-stone-900">
                          {formatMoney(t.revenue, currency)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Item Performance & Staff Performance */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-8 bg-white border border-[#E5E2DC] rounded-xl overflow-hidden min-w-0 max-w-full">
              <div className="p-4 border-b border-[#E5E2DC] flex flex-wrap items-center justify-between gap-3">
                <h3 className="text-base font-display font-bold text-stone-900">
                  Item Performance ({filteredItems.length})
                </h3>
                <input
                  type="search"
                  aria-label="Search menu items"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter item or category..."
                  className="h-9 px-3 text-xs border border-stone-300 rounded-lg w-full sm:w-52 bg-white text-stone-900 no-print"
                />
              </div>
              {filteredItems.length === 0 ? (
                <div className="p-8 text-center space-y-2">
                  <p className="text-xs text-stone-500">
                    {search
                      ? 'No items match your search filter.'
                      : 'No dish sales recorded in this period.'}
                  </p>
                  {search && (
                    <button
                      type="button"
                      onClick={() => setSearch('')}
                      className="text-xs font-semibold text-[#15803D] hover:underline cursor-pointer"
                    >
                      Clear filter
                    </button>
                  )}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#F2F0EC] border-b border-[#E5E2DC] text-stone-600">
                      <tr>
                        <th className="py-2.5 px-4 font-medium">Item</th>
                        <th className="py-2.5 px-4 font-medium">Category</th>
                        <th className="py-2.5 px-4 font-medium text-right">Qty Sold</th>
                        <th className="py-2.5 px-4 font-medium text-right">Revenue</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E5E2DC]/70">
                      {filteredItems.map((it) => (
                        <tr key={it.name} className="hover:bg-[#F8F7F5]/60">
                          <td className="py-2.5 px-4 font-medium text-stone-900">{it.name}</td>
                          <td className="py-2.5 px-4 text-stone-600">{it.category}</td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums text-stone-700">
                            {it.qty}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold text-stone-900">
                            {formatMoney(it.revenue, currency)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="lg:col-span-4 bg-white border border-[#E5E2DC] rounded-xl p-4 sm:p-5 min-w-0">
              <h3 className="text-base font-display font-bold text-stone-900 mb-3">
                Staff &amp; Channel Performance
              </h3>
              {report.staffPerformance.length === 0 ? (
                <p className="text-xs text-stone-500 py-6 text-center">
                  No staff order activity recorded in this period.
                </p>
              ) : (
                <div className="divide-y divide-[#E5E2DC]/70 text-xs">
                  {report.staffPerformance.map((sp) => (
                    <div key={sp.staffName} className="py-2.5 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-medium text-stone-900 truncate">{sp.staffName}</p>
                        <p className="text-[11px] text-stone-500 font-mono tabular-nums">
                          {sp.ordersHandled} orders
                        </p>
                      </div>
                      <span className="font-mono font-semibold tabular-nums text-stone-900 shrink-0">
                        {formatMoney(sp.revenueBilled, currency)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
