import crypto from 'node:crypto';
import type { Bill, Order, Restaurant, StationLinks } from '../src/types/saas.js';
import { calculateAuthoritativeBill } from './billing.js';
import { broadcastRestaurantEvent } from './events.js';
import { db } from './store.js';

/**
 * Ensures a restaurant has Kitchen and Bill Counter enabled flags initialized.
 */
export function ensureRestaurantStationConfig(rest: Restaurant): StationLinks {
  let mutated = false;
  if (typeof rest.kitchenScreenEnabled !== 'boolean') {
    rest.kitchenScreenEnabled = true;
    mutated = true;
  }
  if (typeof rest.billCounterEnabled !== 'boolean') {
    rest.billCounterEnabled = true;
    mutated = true;
  }
  if (mutated) {
    db.save();
  }
  return {
    kitchenEnabled: rest.kitchenScreenEnabled,
    billCounterEnabled: rest.billCounterEnabled,
  };
}

/**
 * Automatically creates or recalculates the authoritative GST bill for a table's
 * active session as soon as Kitchen marks an order as completed, and pushes
 * real-time SSE updates to the Bill Counter in the restaurant workspace.
 */
export function syncBillForCompletedOrder(
  restaurantId: string,
  order: Order,
  actorName: string,
): Bill | null {
  const state = db.get();
  const tax = state.taxSettings.find((t) => t.restaurantId === restaurantId);
  if (!tax) return null;

  const sessionOrders = state.orders.filter(
    (o) => o.restaurantId === restaurantId && o.sessionId === order.sessionId && o.status !== 'cancelled',
  );
  if (sessionOrders.length === 0) return null;

  const now = new Date().toISOString();
  let bill = state.bills.find((b) => b.restaurantId === restaurantId && b.sessionId === order.sessionId);

  if (bill && bill.paymentStatus === 'paid') {
    return bill;
  }

  const existingDiscount = bill?.discountId
    ? state.discounts.find(
        (d) => d.id === bill!.discountId && d.restaurantId === restaurantId && d.isActive,
      ) || null
    : null;
  const splitCount = bill?.splitCount || 1;

  const calc = calculateAuthoritativeBill(sessionOrders, tax, existingDiscount, splitCount);

  if (bill) {
    bill.subtotal = calc.subtotal;
    bill.discountAmount = calc.discountAmount;
    bill.cgstAmount = calc.cgstAmount;
    bill.sgstAmount = calc.sgstAmount;
    bill.taxAmount = calc.taxAmount;
    bill.serviceChargeAmount = calc.serviceChargeAmount;
    bill.roundOff = calc.roundOff;
    bill.grandTotal = calc.grandTotal;
    bill.perSplitAmount = calc.perSplitAmount;
    bill.items = calc.items.map((it) => ({ id: crypto.randomUUID(), billId: bill!.id, ...it }));
    bill.updatedAt = now;
  } else {
    const invoiceNumber = `${tax.invoicePrefix}-${tax.nextInvoiceNumber}`;
    tax.nextInvoiceNumber += 1;
    const billId = crypto.randomUUID();
    bill = {
      id: billId,
      restaurantId,
      tableId: order.tableId,
      tableNumber: order.tableNumber,
      sessionId: order.sessionId,
      invoiceNumber,
      subtotal: calc.subtotal,
      discountId: null,
      discountLabel: null,
      discountAmount: calc.discountAmount,
      cgstAmount: calc.cgstAmount,
      sgstAmount: calc.sgstAmount,
      taxAmount: calc.taxAmount,
      serviceChargeAmount: calc.serviceChargeAmount,
      roundOff: calc.roundOff,
      grandTotal: calc.grandTotal,
      paidAmount: 0,
      paymentStatus: 'unpaid',
      splitCount: 1,
      perSplitAmount: calc.perSplitAmount,
      generatedByName: actorName,
      items: calc.items.map((it) => ({ id: crypto.randomUUID(), billId, ...it })),
      payments: [],
      createdAt: now,
      updatedAt: now,
    };
    state.bills.unshift(bill);
  }

  const session = state.tableSessions.find(
    (s) => s.id === order.sessionId && s.restaurantId === restaurantId,
  );
  if (session && session.status === 'open') {
    session.status = 'billed';
  }

  const table = state.restaurantTables.find(
    (t) => t.id === order.tableId && t.restaurantId === restaurantId,
  );
  if (table) {
    table.status = 'bill_pending';
  }

  db.addNotification(
    restaurantId,
    'bill_ready',
    `Bill Ready · Table ${order.tableNumber}`,
    `Order ${order.orderNumber} completed in kitchen. ${bill.invoiceNumber} updated at Bill Counter.`,
  );

  db.addAudit(restaurantId, actorName, 'KITCHEN_COMPLETED_BILL_SYNCED', 'bill', bill.id, {
    orderNumber: order.orderNumber,
    tableNumber: order.tableNumber,
    invoiceNumber: bill.invoiceNumber,
    grandTotal: bill.grandTotal,
  });

  db.save();
  broadcastRestaurantEvent(restaurantId, 'bill_updated', {
    billId: bill.id,
    tableNumber: order.tableNumber,
    orderId: order.id,
  });
  broadcastRestaurantEvent(restaurantId, 'table_updated', { tableId: order.tableId });
  return bill;
}
