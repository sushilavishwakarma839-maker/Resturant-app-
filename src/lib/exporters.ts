import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import QRCode from 'qrcode';
import * as XLSX from 'xlsx';
import type { Bill, Restaurant, TaxSettings } from '../types/saas';

export function formatMoney(amount: number, currency = 'INR'): string {
  const safeCurrency = currency || 'INR';
  try {
    return new Intl.NumberFormat(safeCurrency === 'INR' ? 'en-IN' : 'en-US', {
      style: 'currency',
      currency: safeCurrency,
      maximumFractionDigits: 2,
    }).format(amount || 0);
  } catch {
    return `${safeCurrency} ${(amount || 0).toFixed(2)}`;
  }
}

export function formatDateTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function buildTablePath(restaurantSlug: string, tableNumber: string): string {
  return `/r/${encodeURIComponent(restaurantSlug.trim())}/t/${encodeURIComponent(tableNumber.trim())}`;
}

export function buildFullTableUrl(tablePath: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const normalizedPath = tablePath.startsWith('/') ? tablePath : `/${tablePath}`;
  return `${origin}${normalizedPath}`;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below for iframe permissions-policy contexts
    }
  }
  if (typeof document !== 'undefined') {
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', 'true');
      textarea.style.position = 'fixed';
      textarea.style.left = '-9999px';
      textarea.style.top = '0';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      const copied = document.execCommand('copy');
      document.body.removeChild(textarea);
      return copied;
    } catch {
      return false;
    }
  }
  return false;
}

export async function generateQrDataUrl(fullUrl: string): Promise<string> {
  return QRCode.toDataURL(fullUrl, {
    width: 360,
    margin: 2,
    color: { dark: '#0F172A', light: '#FFFFFF' },
  });
}

export function exportInvoicePdf(
  bill: Bill,
  restaurant: Pick<Restaurant, 'name' | 'address' | 'mobile' | 'gstin' | 'currency'>,
  taxSettings: TaxSettings | null,
): void {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const currency = restaurant.currency || 'INR';

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.text(restaurant.name, 40, 48);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(71, 85, 105);
  doc.text(restaurant.address || '', 40, 66);
  doc.text(`Phone: ${restaurant.mobile || ''}${restaurant.gstin ? `  |  GSTIN: ${restaurant.gstin}` : ''}`, 40, 81);

  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text(`TAX INVOICE: ${bill.invoiceNumber}`, 40, 112);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.text(`Table: ${bill.tableNumber}`, 40, 128);
  doc.text(`Date: ${formatDateTime(bill.createdAt)}`, 220, 128);
  doc.text(`Status: ${bill.paymentStatus.toUpperCase()}`, 440, 128);

  autoTable(doc, {
    startY: 146,
    head: [['Item Description', 'Qty', 'Unit Price', 'Line Total']],
    body: bill.items.map((item) => [
      item.description,
      String(item.quantity),
      formatMoney(item.unitPrice, currency),
      formatMoney(item.lineTotal, currency),
    ]),
    theme: 'grid',
    headStyles: { fillColor: [15, 23, 42], textColor: 255, fontSize: 9 },
    bodyStyles: { fontSize: 9, textColor: [30, 41, 59] },
    columnStyles: {
      1: { halign: 'right' },
      2: { halign: 'right' },
      3: { halign: 'right' },
    },
  });

  const finalY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY || 300;
  let y = finalY + 24;

  const summaryRows: Array<[string, string]> = [
    ['Subtotal', formatMoney(bill.subtotal, currency)],
  ];
  if (bill.discountAmount > 0) {
    summaryRows.push([`Discount (${bill.discountLabel || 'Applied'})`, `-${formatMoney(bill.discountAmount, currency)}`]);
  }
  summaryRows.push([`CGST (${taxSettings?.cgstPercent ?? 2.5}%)`, formatMoney(bill.cgstAmount, currency)]);
  summaryRows.push([`SGST (${taxSettings?.sgstPercent ?? 2.5}%)`, formatMoney(bill.sgstAmount, currency)]);
  if (bill.serviceChargeAmount > 0) {
    summaryRows.push([
      `Service Charge (${taxSettings?.serviceChargePercent ?? 0}%)`,
      formatMoney(bill.serviceChargeAmount, currency),
    ]);
  }
  if (bill.roundOff !== 0) {
    summaryRows.push(['Round-Off', formatMoney(bill.roundOff, currency)]);
  }
  summaryRows.push(['Grand Total', formatMoney(bill.grandTotal, currency)]);
  summaryRows.push(['Amount Paid', formatMoney(bill.paidAmount, currency)]);
  if (bill.splitCount > 1) {
    summaryRows.push([`Split (${bill.splitCount} ways)`, `${formatMoney(bill.perSplitAmount, currency)} / guest`]);
  }

  for (const [label, value] of summaryRows) {
    const isTotal = label === 'Grand Total';
    doc.setFont('helvetica', isTotal ? 'bold' : 'normal');
    doc.setFontSize(isTotal ? 11 : 10);
    doc.text(label, 350, y);
    doc.text(value, 550, y, { align: 'right' });
    y += 18;
  }

  if (taxSettings?.invoiceFooter) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(9);
    doc.setTextColor(100, 116, 139);
    doc.text(taxSettings.invoiceFooter, 40, y + 20);
  }

  doc.save(`${bill.invoiceNumber}.pdf`);
}

export interface AnalyticsReportPayload {
  summary: {
    grossSales: number;
    totalOrders: number;
    completedOrders: number;
    cancelledOrders: number;
    unpaidBillsCount: number;
    unpaidAmount: number;
    totalRefunds: number;
    totalTaxCollected: number;
    totalServiceCharge: number;
    totalDiscounts: number;
  };
  itemPerformance: Array<{ name: string; category: string; qty: number; revenue: number }>;
  categorySales: Array<{ category: string; qty: number; revenue: number }>;
  tableSales: Array<{ tableNumber: string; billsCount: number; revenue: number }>;
  paymentMethodReport: Array<{ method: string; transactions: number; amount: number }>;
  staffPerformance: Array<{ staffName: string; ordersHandled: number; revenueBilled: number }>;
  bills: Bill[];
}

export function exportReportPdf(
  restaurantName: string,
  currency: string,
  rangeLabel: string,
  report: AnalyticsReportPayload,
): void {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.text(`${restaurantName} — Business Analytics Report`, 40, 44);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(100, 116, 139);
  doc.text(`Period: ${rangeLabel}  |  Generated: ${formatDateTime(new Date().toISOString())}`, 40, 62);

  autoTable(doc, {
    startY: 82,
    head: [['Metric', 'Verified Value']],
    body: [
      ['Verified Gross Sales', formatMoney(report.summary.grossSales, currency)],
      ['Total Orders / Completed / Cancelled', `${report.summary.totalOrders} / ${report.summary.completedOrders} / ${report.summary.cancelledOrders}`],
      ['Total Tax Collected', formatMoney(report.summary.totalTaxCollected, currency)],
      ['Service Charges Collected', formatMoney(report.summary.totalServiceCharge, currency)],
      ['Total Discounts Granted', formatMoney(report.summary.totalDiscounts, currency)],
      ['Pending / Unpaid Bills', `${report.summary.unpaidBillsCount} (${formatMoney(report.summary.unpaidAmount, currency)})`],
      ['Refunded Amount', formatMoney(report.summary.totalRefunds, currency)],
    ],
    theme: 'striped',
    headStyles: { fillColor: [15, 23, 42] },
  });

  const y1 = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY || 260;
  autoTable(doc, {
    startY: y1 + 20,
    head: [['Menu Item', 'Category', 'Qty Sold', 'Revenue']],
    body: report.itemPerformance.slice(0, 15).map((item) => [
      item.name,
      item.category,
      String(item.qty),
      formatMoney(item.revenue, currency),
    ]),
    headStyles: { fillColor: [5, 150, 105] },
  });

  doc.save(`${restaurantName.toLowerCase().replace(/\s+/g, '-')}-report-${rangeLabel}.pdf`);
}

export function exportReportExcel(
  restaurantName: string,
  rangeLabel: string,
  report: AnalyticsReportPayload,
): void {
  const wb = XLSX.utils.book_new();

  const summarySheet = XLSX.utils.json_to_sheet([
    { Metric: 'Verified Gross Sales', Value: report.summary.grossSales },
    { Metric: 'Total Orders', Value: report.summary.totalOrders },
    { Metric: 'Completed Orders', Value: report.summary.completedOrders },
    { Metric: 'Cancelled Orders', Value: report.summary.cancelledOrders },
    { Metric: 'Tax Collected', Value: report.summary.totalTaxCollected },
    { Metric: 'Service Charges', Value: report.summary.totalServiceCharge },
    { Metric: 'Discounts Granted', Value: report.summary.totalDiscounts },
    { Metric: 'Unpaid Amount', Value: report.summary.unpaidAmount },
    { Metric: 'Refunds', Value: report.summary.totalRefunds },
  ]);
  XLSX.utils.book_append_sheet(wb, summarySheet, 'Summary');

  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(report.itemPerformance), 'Items');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(report.categorySales), 'Categories');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(report.tableSales), 'Tables');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(report.paymentMethodReport), 'Payments');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(report.staffPerformance), 'Staff');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      report.bills.map((b) => ({
        Invoice: b.invoiceNumber,
        Table: b.tableNumber,
        Subtotal: b.subtotal,
        Discount: b.discountAmount,
        Tax: b.taxAmount,
        ServiceCharge: b.serviceChargeAmount,
        GrandTotal: b.grandTotal,
        Paid: b.paidAmount,
        Status: b.paymentStatus,
        Date: b.createdAt,
      })),
    ),
    'Invoices',
  );

  XLSX.writeFile(wb, `${restaurantName.toLowerCase().replace(/\s+/g, '-')}-analytics-${rangeLabel}.xlsx`);
}
