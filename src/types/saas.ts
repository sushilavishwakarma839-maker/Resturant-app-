export type GlobalRole = 'super_admin' | 'owner' | 'staff';

export type AccountStatus = 'active' | 'suspended' | 'deactivated';

export type BillingCycle = 'monthly' | 'quarterly' | 'half_yearly' | 'yearly' | 'custom';

export type SubscriptionStatus =
  | 'trial'
  | 'active'
  | 'payment_pending'
  | 'expired'
  | 'suspended'
  | 'cancelled';

export type TableStatus =
  | 'available'
  | 'occupied'
  | 'order_pending'
  | 'preparing'
  | 'served'
  | 'bill_pending'
  | 'payment_completed';

export type OrderStatus =
  | 'new'
  | 'accepted'
  | 'preparing'
  | 'ready'
  | 'served'
  | 'completed'
  | 'cancelled';

export type PaymentMethod = 'cash' | 'upi' | 'card' | 'online' | 'other';
export type PaymentStatus = 'unpaid' | 'partially_paid' | 'paid' | 'refunded';
export type DietaryType = 'veg' | 'non_veg' | 'egg';

export interface Profile {
  id: string;
  fullName: string;
  email: string;
  mobile: string;
  globalRole: GlobalRole;
  isActive: boolean;
  createdAt: string;
}

export interface Restaurant {
  id: string;
  ownerProfileId: string;
  parentRestaurantId: string | null;
  slug: string;
  name: string;
  restaurantType: string;
  address: string;
  email: string;
  mobile: string;
  logoUrl: string;
  coverImageUrl: string;
  description: string;
  openingHours: string;
  gstin: string;
  currency: string;
  selfOrderingEnabled: boolean;
  kitchenScreenEnabled?: boolean;
  billCounterEnabled?: boolean;
  allowRestaurantTableControl?: boolean;
  subscriptionRequired?: boolean;
  kitchenSmsEnabled?: boolean;
  kitchenAlertPhone?: string;
  accountStatus: AccountStatus;
  createdAt: string;
}

export interface KitchenAlertLog {
  id: string;
  restaurantId: string;
  orderId: string;
  orderNumber: string;
  tableNumber: string;
  recipientPhone: string;
  message: string;
  smsStatus: 'sent' | 'logged_no_gateway' | 'disabled' | 'failed';
  smsProvider: string;
  smsError?: string;
  pushSentCount: number;
  createdAt: string;
}

export interface StationLinks {
  kitchenEnabled: boolean;
  billCounterEnabled: boolean;
}

export interface Permission {
  id: string;
  key: string;
  label: string;
  module: string;
}

export interface Role {
  id: string;
  restaurantId: string | null;
  name: string;
  slug: string;
  isSystem: boolean;
  permissionKeys: string[];
}

export interface RestaurantMember {
  id: string;
  restaurantId: string;
  profileId: string;
  fullName: string;
  email: string;
  mobile: string;
  username: string;
  roleId: string;
  roleName: string;
  permissionKeys: string[];
  isActive: boolean;
  lastActiveAt: string | null;
  createdAt: string;
}

export interface SubscriptionPlan {
  id: string;
  name: string;
  billingCycle: BillingCycle;
  price: number;
  currency: string;
  durationDays: number;
  trialDays: number;
  maxTables: number;
  maxStaff: number;
  maxMenuItems: number;
  features: string[];
  isActive: boolean;
}

export interface Subscription {
  id: string;
  restaurantId: string;
  planId: string;
  status: SubscriptionStatus;
  startsAt: string;
  endsAt: string;
  graceUntil: string | null;
  autoRenew: boolean;
  createdAt: string;
}

export interface SubscriptionPayment {
  id: string;
  subscriptionId: string;
  restaurantId: string;
  restaurantName: string;
  planName: string;
  amount: number;
  currency: string;
  gateway: string;
  gatewayPaymentId: string;
  status: 'pending' | 'verified' | 'failed' | 'refunded';
  verifiedAt: string | null;
  createdAt: string;
}

export interface MenuCategory {
  id: string;
  restaurantId: string;
  name: string;
  description: string;
  sortOrder: number;
  isActive: boolean;
  availableFrom: string;
  availableTo: string;
}

export interface MenuItemVariant {
  id: string;
  restaurantId: string;
  menuItemId: string;
  name: string;
  priceDelta: number;
  isDefault: boolean;
}

export interface MenuAddon {
  id: string;
  restaurantId: string;
  menuItemId: string;
  name: string;
  price: number;
  isAvailable: boolean;
}

export interface MenuItem {
  id: string;
  restaurantId: string;
  categoryId: string;
  name: string;
  description: string;
  imageUrl: string;
  price: number;
  dietaryType: DietaryType;
  isAvailable: boolean;
  prepTimeMins: number;
  customizationOptions: string;
  variants: MenuItemVariant[];
  addons: MenuAddon[];
}

export interface NfcTag {
  id: string;
  restaurantId: string;
  tableId: string;
  tagUid: string;
  nfcUrl: string;
  isActive: boolean;
  deactivatedAt: string | null;
  createdAt: string;
}

export interface TableActiveOrderSummary {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  subtotal: number;
  createdAt: string;
  specialInstructions: string;
  items: Array<{
    id: string;
    itemName: string;
    variantName: string | null;
    quantity: number;
    lineTotal: number;
  }>;
}

export interface RestaurantTable {
  id: string;
  restaurantId: string;
  tableNumber: string;
  label: string;
  capacity: number;
  status: TableStatus;
  mergedIntoTableId: string | null;
  isActive: boolean;
  tablePath?: string;
  activeNfcTag?: NfcTag | null;
  activeSessionId?: string | null;
  runningTotal?: number;
  openOrdersCount?: number;
  pendingBillAmount?: number;
  needsWaiterAssistance?: boolean;
  lastActivityAt?: string | null;
  activeOrders?: TableActiveOrderSummary[];
}

export interface TableSession {
  id: string;
  restaurantId: string;
  tableId: string;
  sessionToken: string;
  guestCount: number;
  status: 'open' | 'billed' | 'closed';
  openedAt: string;
  closedAt: string | null;
}

export interface OrderItem {
  id: string;
  restaurantId: string;
  orderId: string;
  menuItemId: string;
  variantId: string | null;
  itemName: string;
  variantName: string | null;
  quantity: number;
  unitPrice: number;
  addons: Array<{ id: string; name: string; price: number }>;
  lineTotal: number;
  instructions: string;
}

export interface Order {
  id: string;
  restaurantId: string;
  tableId: string;
  tableNumber: string;
  sessionId: string;
  orderNumber: string;
  source: 'nfc_guest' | 'staff_pos';
  status: OrderStatus;
  specialInstructions: string;
  createdByName: string;
  customerFeedback: string | null;
  customerRating: number | null;
  items: OrderItem[];
  subtotal: number;
  createdAt: string;
  updatedAt: string;
}

export interface TaxSettings {
  id: string;
  restaurantId: string;
  taxLabel: string;
  cgstPercent: number;
  sgstPercent: number;
  serviceChargePercent: number;
  enableRoundOff: boolean;
  invoicePrefix: string;
  nextInvoiceNumber: number;
  invoiceFooter: string;
  billLanguage: string;
  printerPaperWidth: '58mm' | '80mm' | 'A4';
  enabledPaymentMethods: PaymentMethod[];
}

export interface Discount {
  id: string;
  restaurantId: string;
  code: string;
  label: string;
  discountType: 'percent' | 'fixed';
  value: number;
  isActive: boolean;
}

export interface BillItem {
  id: string;
  billId: string;
  description: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
}

export interface Payment {
  id: string;
  restaurantId: string;
  billId: string;
  method: PaymentMethod;
  amount: number;
  status: 'pending' | 'completed' | 'refunded' | 'failed';
  gatewayReference: string;
  processedByName: string;
  paidAt: string;
}

export interface Bill {
  id: string;
  restaurantId: string;
  tableId: string;
  tableNumber: string;
  sessionId: string;
  invoiceNumber: string;
  subtotal: number;
  discountId: string | null;
  discountLabel: string | null;
  discountAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  taxAmount: number;
  serviceChargeAmount: number;
  roundOff: number;
  grandTotal: number;
  paidAmount: number;
  paymentStatus: PaymentStatus;
  splitCount: number;
  perSplitAmount: number;
  generatedByName: string;
  items: BillItem[];
  payments: Payment[];
  createdAt: string;
  updatedAt: string;
}

export interface NotificationItem {
  id: string;
  restaurantId: string | null;
  type: string;
  title: string;
  body: string;
  isRead: boolean;
  createdAt: string;
}

export interface AuditLog {
  id: string;
  restaurantId: string | null;
  actorLabel: string;
  action: string;
  entityType: string;
  entityId: string | null;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface SupportTicket {
  id: string;
  restaurantId: string;
  restaurantName: string;
  subject: string;
  message: string;
  priority: 'low' | 'medium' | 'high';
  status: 'open' | 'in_progress' | 'resolved';
  adminReply: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PlatformSettings {
  platformName: string;
  defaultTrialDays: number;
  defaultGraceDays: number;
  supportEmail: string;
  supportPhone: string;
  allowSelfRegistration: boolean;
  maintenanceMode: boolean;
}

export interface AuthSession {
  token: string;
  profile: Profile;
  restaurant: Restaurant | null;
  branches: Restaurant[];
  subscription: (Subscription & { plan: SubscriptionPlan | null; isUsable: boolean; daysRemaining: number }) | null;
  roleName: string;
  permissions: string[];
}
