import type { Discount, Order, TaxSettings } from '../src/types/saas.js';

export interface CalculatedBillSummary {
  subtotal: number;
  discountAmount: number;
  taxableAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  taxAmount: number;
  serviceChargeAmount: number;
  roundOff: number;
  grandTotal: number;
  perSplitAmount: number;
  items: Array<{
    description: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
  }>;
}

function round2(val: number): number {
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

/**
 * Authoritative server-side billing calculation.
 * Never accepts client-submitted subtotals, taxes, or grand totals.
 */
export function calculateAuthoritativeBill(
  sessionOrders: Order[],
  taxSettings: TaxSettings,
  discount: Discount | null,
  splitCount: number,
): CalculatedBillSummary {
  const activeOrders = sessionOrders.filter((o) => o.status !== 'cancelled');
  const items: CalculatedBillSummary['items'] = [];
  let subtotal = 0;

  for (const order of activeOrders) {
    for (const item of order.items || []) {
      const addons = Array.isArray(item.addons) ? item.addons : [];
      const addonSummary =
        addons.length > 0 ? ` + ${addons.map((a) => a.name).join(', ')}` : '';
      const variantSummary = item.variantName ? ` (${item.variantName})` : '';
      const lineTotal = round2(item.lineTotal);
      subtotal = round2(subtotal + lineTotal);
      items.push({
        description: `${item.itemName}${variantSummary}${addonSummary}`,
        quantity: item.quantity,
        unitPrice: round2(lineTotal / Math.max(1, item.quantity)),
        lineTotal,
      });
    }
  }

  let discountAmount = 0;
  if (discount && discount.isActive && subtotal > 0) {
    if (discount.discountType === 'percent') {
      discountAmount = round2((subtotal * Math.min(100, discount.value)) / 100);
    } else {
      discountAmount = round2(Math.min(subtotal, discount.value));
    }
  }

  const taxableAmount = round2(Math.max(0, subtotal - discountAmount));
  const cgstAmount = round2((taxableAmount * taxSettings.cgstPercent) / 100);
  const sgstAmount = round2((taxableAmount * taxSettings.sgstPercent) / 100);
  const taxAmount = round2(cgstAmount + sgstAmount);
  const serviceChargeAmount = round2((taxableAmount * taxSettings.serviceChargePercent) / 100);

  const preRoundTotal = round2(taxableAmount + taxAmount + serviceChargeAmount);
  const grandTotal = taxSettings.enableRoundOff ? Math.round(preRoundTotal) : preRoundTotal;
  const roundOff = round2(grandTotal - preRoundTotal);

  const safeSplit = Math.max(1, Math.min(20, Math.floor(splitCount || 1)));
  const perSplitAmount = round2(grandTotal / safeSplit);

  return {
    subtotal,
    discountAmount,
    taxableAmount,
    cgstAmount,
    sgstAmount,
    taxAmount,
    serviceChargeAmount,
    roundOff,
    grandTotal,
    perSplitAmount,
    items,
  };
}
