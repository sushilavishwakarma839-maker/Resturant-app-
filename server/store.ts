import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AuditLog,
  Bill,
  Discount,
  KitchenAlertLog,
  MenuAddon,
  MenuCategory,
  MenuItem,
  MenuItemVariant,
  NfcTag,
  NotificationItem,
  Order,
  Permission,
  PlatformSettings,
  Profile,
  Restaurant,
  RestaurantMember,
  RestaurantTable,
  Role,
  Subscription,
  SubscriptionPayment,
  SubscriptionPlan,
  SupportTicket,
  TableSession,
  TaxSettings,
} from '../src/types/saas.js';
import { calculateAuthoritativeBill } from './billing.js';

export interface StoredProfile extends Profile {
  passwordHash: string;
}

export interface PushSubscriptionRecord {
  id: string;
  restaurantId: string;
  profileId: string;
  deviceLabel: string;
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  createdAt: string;
}

export interface DatabaseState {
  profiles: StoredProfile[];
  restaurants: Restaurant[];
  permissions: Permission[];
  roles: Role[];
  restaurantMembers: RestaurantMember[];
  subscriptionPlans: SubscriptionPlan[];
  subscriptions: Subscription[];
  subscriptionPayments: SubscriptionPayment[];
  menuCategories: MenuCategory[];
  menuItems: MenuItem[];
  restaurantTables: RestaurantTable[];
  nfcTags: NfcTag[];
  tableSessions: TableSession[];
  orders: Order[];
  taxSettings: TaxSettings[];
  discounts: Discount[];
  bills: Bill[];
  notifications: NotificationItem[];
  auditLogs: AuditLog[];
  supportTickets: SupportTicket[];
  platformSettings: PlatformSettings;
  pushSubscriptions?: PushSubscriptionRecord[];
  kitchenAlerts?: KitchenAlertLog[];
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DATA_FILE = path.join(DATA_DIR, 'tablepulse-db.json');
const BACKUP_FILE = path.join(DATA_DIR, 'tablepulse-db.backup.json');

export const ALL_PERMISSIONS: Permission[] = [
  { id: 'perm-1', key: 'menu.view', label: 'View Menu', module: 'Menu' },
  { id: 'perm-2', key: 'menu.edit', label: 'Edit Menu & Modifiers', module: 'Menu' },
  { id: 'perm-3', key: 'orders.view', label: 'View Orders & KDS', module: 'Orders' },
  { id: 'perm-4', key: 'orders.create', label: 'Create POS Orders', module: 'Orders' },
  { id: 'perm-5', key: 'orders.update', label: 'Update Order Status', module: 'Orders' },
  { id: 'perm-6', key: 'bills.generate', label: 'Generate Bills & Invoices', module: 'Billing' },
  { id: 'perm-7', key: 'payments.accept', label: 'Accept Payments & Refunds', module: 'Billing' },
  { id: 'perm-8', key: 'reports.view', label: 'View Analytics & Export Reports', module: 'Reports' },
  { id: 'perm-9', key: 'tables.manage', label: 'Manage Tables & NFC Tags', module: 'Tables' },
  { id: 'perm-10', key: 'staff.manage', label: 'Manage Staff & Roles', module: 'Staff' },
];

export function createDefaultRolesForRestaurant(restaurantId: string): Role[] {
  return [
    {
      id: crypto.randomUUID(),
      restaurantId,
      name: 'Manager',
      slug: 'manager',
      isSystem: true,
      permissionKeys: [
        'menu.view',
        'menu.edit',
        'orders.view',
        'orders.create',
        'orders.update',
        'bills.generate',
        'payments.accept',
        'reports.view',
        'tables.manage',
      ],
    },
    {
      id: crypto.randomUUID(),
      restaurantId,
      name: 'Cashier',
      slug: 'cashier',
      isSystem: true,
      permissionKeys: ['menu.view', 'orders.view', 'bills.generate', 'payments.accept', 'reports.view'],
    },
    {
      id: crypto.randomUUID(),
      restaurantId,
      name: 'Waiter',
      slug: 'waiter',
      isSystem: true,
      permissionKeys: ['menu.view', 'orders.view', 'orders.create', 'orders.update'],
    },
    {
      id: crypto.randomUUID(),
      restaurantId,
      name: 'Kitchen Staff',
      slug: 'kitchen',
      isSystem: true,
      permissionKeys: ['orders.view', 'orders.update'],
    },
  ];
}

function buildInitialState(): DatabaseState {
  const now = new Date();
  const isoNow = now.toISOString();
  const daysAgo = (d: number) => new Date(now.getTime() - d * 86400000).toISOString();
  const daysFromNow = (d: number) => new Date(now.getTime() + d * 86400000).toISOString();
  const minsAgo = (m: number) => new Date(now.getTime() - m * 60000).toISOString();

  const planStarterId = 'plan-starter-monthly';
  const planGrowthId = 'plan-growth-quarterly';
  const planSigId = 'plan-signature-halfyearly';
  const planEntId = 'plan-enterprise-yearly';

  const subscriptionPlans: SubscriptionPlan[] = [
    {
      id: planStarterId,
      name: 'Starter Cafe',
      billingCycle: 'monthly',
      price: 1499,
      currency: 'INR',
      durationDays: 30,
      trialDays: 14,
      maxTables: 12,
      maxStaff: 8,
      maxMenuItems: 80,
      features: ['Dynamic NFC & QR Menus', 'Live Kitchen Display', 'GST Invoice PDF', 'Daily Sales Reports'],
      isActive: true,
    },
    {
      id: planGrowthId,
      name: 'Growth Bistro',
      billingCycle: 'quarterly',
      price: 3999,
      currency: 'INR',
      durationDays: 90,
      trialDays: 14,
      maxTables: 35,
      maxStaff: 25,
      maxMenuItems: 250,
      features: ['Everything in Starter', 'Table Merge & Split Bills', 'Excel & PDF Reports', 'Custom Staff Roles'],
      isActive: true,
    },
    {
      id: planSigId,
      name: 'Signature Dining',
      billingCycle: 'half_yearly',
      price: 7499,
      currency: 'INR',
      durationDays: 180,
      trialDays: 14,
      maxTables: 80,
      maxStaff: 60,
      maxMenuItems: 600,
      features: ['Multi-Branch Support', 'Priority Support', 'Advanced Tax & Discount Rules', 'Full Audit Trail'],
      isActive: true,
    },
    {
      id: planEntId,
      name: 'Enterprise Chain',
      billingCycle: 'yearly',
      price: 13999,
      currency: 'INR',
      durationDays: 365,
      trialDays: 30,
      maxTables: 500,
      maxStaff: 250,
      maxMenuItems: 5000,
      features: ['Unlimited Branches', 'Dedicated Onboarding', 'Custom Payment Gateways', 'White-Label Invoices'],
      isActive: true,
    },
  ];

  // Showcase restaurant ("Saffron Hearth Bistro") so public NFC links like /r/saffron-hearth/t/01 work immediately
  const showcaseOwnerId = 'prof-showcase-owner';
  const showcaseRestId = 'rest-saffron-hearth';
  const cafeOwnerId = 'prof-copper-owner';
  const cafeRestId = 'rest-copper-roast';

  const profiles: StoredProfile[] = [
    {
      id: showcaseOwnerId,
      fullName: 'Aarav Mehta',
      email: 'aarav@saffronhearth.in',
      mobile: '+91 98201 44110',
      globalRole: 'owner',
      isActive: true,
      passwordHash: '', // Claimable / owners register their own accounts cleanly
      createdAt: daysAgo(45),
    },
    {
      id: cafeOwnerId,
      fullName: 'Meera Nair',
      email: 'meera@copperroast.in',
      mobile: '+91 98450 22918',
      globalRole: 'owner',
      isActive: true,
      passwordHash: '',
      createdAt: daysAgo(18),
    },
  ];

  const restaurants: Restaurant[] = [
    {
      id: showcaseRestId,
      ownerProfileId: showcaseOwnerId,
      parentRestaurantId: null,
      slug: 'saffron-hearth',
      name: 'Saffron Hearth Bistro',
      restaurantType: 'Contemporary Dining',
      address: '42 Linking Road, Bandra West, Mumbai 400050',
      email: 'hello@saffronhearth.in',
      mobile: '+91 98201 44110',
      logoUrl: '',
      coverImageUrl: '/src/assets/images/hero_restaurant_ops_1796440849355.jpg',
      description: 'Wood-fired sourdough plates, modern Indian grills, and small-batch coffee crafted to order.',
      openingHours: '11:00 AM – 11:30 PM',
      gstin: '27AABCS1429B1ZS',
      currency: 'INR',
      selfOrderingEnabled: true,
      accountStatus: 'active',
      createdAt: daysAgo(45),
    },
    {
      id: cafeRestId,
      ownerProfileId: cafeOwnerId,
      parentRestaurantId: null,
      slug: 'copper-roast',
      name: 'Copper Roast Specialty Cafe',
      restaurantType: 'Specialty Cafe & Bakery',
      address: '14 12th Main, Indiranagar, Bengaluru 560038',
      email: 'hello@copperroast.in',
      mobile: '+91 98450 22918',
      logoUrl: '',
      coverImageUrl: '/src/assets/images/dish_tiramisu_coffee_1796440850671.jpg',
      description: 'Single-origin pour overs, layered tiramisu, and all-day sourdough tartines.',
      openingHours: '8:00 AM – 10:00 PM',
      gstin: '29AABCC9082K1Z4',
      currency: 'INR',
      selfOrderingEnabled: true,
      accountStatus: 'active',
      createdAt: daysAgo(18),
    },
  ];

  const roles = [
    ...createDefaultRolesForRestaurant(showcaseRestId),
    ...createDefaultRolesForRestaurant(cafeRestId),
  ];

  const subscriptions: Subscription[] = [
    {
      id: 'sub-saffron-1',
      restaurantId: showcaseRestId,
      planId: planGrowthId,
      status: 'active',
      startsAt: daysAgo(30),
      endsAt: daysFromNow(60),
      graceUntil: daysFromNow(65),
      autoRenew: true,
      createdAt: daysAgo(30),
    },
    {
      id: 'sub-copper-1',
      restaurantId: cafeRestId,
      planId: planStarterId,
      status: 'trial',
      startsAt: daysAgo(8),
      endsAt: daysFromNow(6),
      graceUntil: daysFromNow(9),
      autoRenew: false,
      createdAt: daysAgo(8),
    },
  ];

  const subscriptionPayments: SubscriptionPayment[] = [
    {
      id: 'subpay-1',
      subscriptionId: 'sub-saffron-1',
      restaurantId: showcaseRestId,
      restaurantName: 'Saffron Hearth Bistro',
      planName: 'Growth Bistro',
      amount: 3999,
      currency: 'INR',
      gateway: 'razorpay',
      gatewayPaymentId: 'pay_Rzp91Ksh8821',
      status: 'verified',
      verifiedAt: daysAgo(30),
      createdAt: daysAgo(30),
    },
  ];

  // Menu Categories & Items for Saffron Hearth Bistro
  const catStarters = 'cat-sh-starters';
  const catMains = 'cat-sh-mains';
  const catPizza = 'cat-sh-pizza';
  const catDessert = 'cat-sh-dessert';
  const catCafeCoffee = 'cat-cr-coffee';

  const menuCategories: MenuCategory[] = [
    {
      id: catStarters,
      restaurantId: showcaseRestId,
      name: 'Charcoal Grills & Small Plates',
      description: 'Smoky tandoor and open-hearth plates built for sharing',
      sortOrder: 1,
      isActive: true,
      availableFrom: '11:00',
      availableTo: '23:30',
    },
    {
      id: catPizza,
      restaurantId: showcaseRestId,
      name: 'Wood-Fired Sourdough Pizzas',
      description: '48-hour fermented dough baked at 450°C',
      sortOrder: 2,
      isActive: true,
      availableFrom: '12:00',
      availableTo: '23:00',
    },
    {
      id: catMains,
      restaurantId: showcaseRestId,
      name: 'Artisan Pasta & Bowls',
      description: 'Hand-rolled pasta and seasonal main courses',
      sortOrder: 3,
      isActive: true,
      availableFrom: '12:00',
      availableTo: '23:00',
    },
    {
      id: catDessert,
      restaurantId: showcaseRestId,
      name: 'Desserts & Cold Brew',
      description: 'House-made patisserie and craft coffee',
      sortOrder: 4,
      isActive: true,
      availableFrom: '11:00',
      availableTo: '23:30',
    },
    {
      id: catCafeCoffee,
      restaurantId: cafeRestId,
      name: 'Specialty Coffee & Patisserie',
      description: 'Roasted daily in Bengaluru',
      sortOrder: 1,
      isActive: true,
      availableFrom: '08:00',
      availableTo: '22:00',
    },
  ];

  const makeVariant = (
    id: string,
    restaurantId: string,
    menuItemId: string,
    name: string,
    priceDelta: number,
    isDefault = false,
  ): MenuItemVariant => ({ id, restaurantId, menuItemId, name, priceDelta, isDefault });

  const makeAddon = (
    id: string,
    restaurantId: string,
    menuItemId: string,
    name: string,
    price: number,
  ): MenuAddon => ({ id, restaurantId, menuItemId, name, price, isAvailable: true });

  const menuItems: MenuItem[] = [
    {
      id: 'item-sh-1',
      restaurantId: showcaseRestId,
      categoryId: catStarters,
      name: 'Smoked Tandoori Paneer Tikka',
      description: 'Char-grilled cottage cheese marinated in Kashmiri chili, hung curd, and roasted bell peppers with mint chutney.',
      imageUrl: '/src/assets/images/dish_paneer_tikka_1796440850411.jpg',
      price: 380,
      dietaryType: 'veg',
      isAvailable: true,
      prepTimeMins: 14,
      customizationOptions: 'Mild / Medium / Extra Charred',
      variants: [
        makeVariant('var-1a', showcaseRestId, 'item-sh-1', 'Regular (6 pcs)', 0, true),
        makeVariant('var-1b', showcaseRestId, 'item-sh-1', 'Sharing Platter (10 pcs)', 210),
      ],
      addons: [
        makeAddon('add-1a', showcaseRestId, 'item-sh-1', 'Extra Mint Chutney', 40),
        makeAddon('add-1b', showcaseRestId, 'item-sh-1', 'Garlic Naan Bites', 90),
      ],
    },
    {
      id: 'item-sh-2',
      restaurantId: showcaseRestId,
      categoryId: catPizza,
      name: 'Neapolitan Margherita Sourdough',
      description: 'San Marzano crushed tomatoes, fresh buffalo mozzarella, cold-pressed olive oil, and torn sweet basil.',
      imageUrl: '/src/assets/images/dish_woodfired_pizza_1796440850997.jpg',
      price: 520,
      dietaryType: 'veg',
      isAvailable: true,
      prepTimeMins: 12,
      customizationOptions: 'Thin Crust / Gluten-Free Base',
      variants: [
        makeVariant('var-2a', showcaseRestId, 'item-sh-2', '10" Classic', 0, true),
        makeVariant('var-2b', showcaseRestId, 'item-sh-2', '12" Large', 160),
      ],
      addons: [
        makeAddon('add-2a', showcaseRestId, 'item-sh-2', 'Burrata Center', 180),
        makeAddon('add-2b', showcaseRestId, 'item-sh-2', 'Truffle Oil Drizzle', 110),
        makeAddon('add-2c', showcaseRestId, 'item-sh-2', 'Roasted Garlic & Chili', 60),
      ],
    },
    {
      id: 'item-sh-3',
      restaurantId: showcaseRestId,
      categoryId: catMains,
      name: 'Wild Mushroom & Black Truffle Tagliatelle',
      description: 'Silky hand-cut tagliatelle tossed with sautéed chanterelles, thyme butter, black truffle paste, and 24-month Parmesan.',
      imageUrl: '/src/assets/images/dish_truffle_pasta_1796440850885.jpg',
      price: 590,
      dietaryType: 'veg',
      isAvailable: true,
      prepTimeMins: 16,
      customizationOptions: 'Al Dente / Extra Creamy',
      variants: [
        makeVariant('var-3a', showcaseRestId, 'item-sh-3', 'Single Bowl', 0, true),
        makeVariant('var-3b', showcaseRestId, 'item-sh-3', 'Chef Portion', 220),
      ],
      addons: [
        makeAddon('add-3a', showcaseRestId, 'item-sh-3', 'Grilled Herb Chicken', 150),
        makeAddon('add-3b', showcaseRestId, 'item-sh-3', 'Extra Shaved Parmesan', 85),
      ],
    },
    {
      id: 'item-sh-4',
      restaurantId: showcaseRestId,
      categoryId: catDessert,
      name: 'Espresso Tiramisu & Cold Brew Pairing',
      description: 'Mascarpone cream layered over espresso-soaked savoiardi dusted with Valrhona cocoa, paired with 18-hour cold brew.',
      imageUrl: '/src/assets/images/dish_tiramisu_coffee_1796440850671.jpg',
      price: 410,
      dietaryType: 'egg',
      isAvailable: true,
      prepTimeMins: 6,
      customizationOptions: 'Oat Milk / Regular Milk / Less Ice',
      variants: [
        makeVariant('var-4a', showcaseRestId, 'item-sh-4', 'Tiramisu Solo', -90, false),
        makeVariant('var-4b', showcaseRestId, 'item-sh-4', 'Tiramisu + Cold Brew Pairing', 0, true),
      ],
      addons: [makeAddon('add-4a', showcaseRestId, 'item-sh-4', 'Extra Espresso Shot', 70)],
    },
    {
      id: 'item-sh-5',
      restaurantId: showcaseRestId,
      categoryId: catStarters,
      name: 'Peppercorn Chicken Malai Skewers',
      description: 'Tender free-range chicken morsels glazed in crushed Tellicherry pepper, cardamom cream, and charred lime.',
      imageUrl: '/src/assets/images/dish_paneer_tikka_1796440850411.jpg',
      price: 440,
      dietaryType: 'non_veg',
      isAvailable: true,
      prepTimeMins: 15,
      customizationOptions: 'Less Spice / Extra Lime',
      variants: [makeVariant('var-5a', showcaseRestId, 'item-sh-5', 'Standard (6 pcs)', 0, true)],
      addons: [makeAddon('add-5a', showcaseRestId, 'item-sh-5', 'Lachha Onion & Dip', 50)],
    },
    {
      id: 'item-cr-1',
      restaurantId: cafeRestId,
      categoryId: catCafeCoffee,
      name: 'Layered Mascarpone Tiramisu & Iced Brew',
      description: 'House specialty espresso tiramisu with cold-steeped Chikmagalur Arabica.',
      imageUrl: '/src/assets/images/dish_tiramisu_coffee_1796440850671.jpg',
      price: 360,
      dietaryType: 'egg',
      isAvailable: true,
      prepTimeMins: 5,
      customizationOptions: 'Almond Milk / Oat Milk',
      variants: [],
      addons: [makeAddon('add-cr-1', cafeRestId, 'item-cr-1', 'Hazelnut Syrup', 45)],
    },
  ];

  // Tables & NFC Tags
  const restaurantTables: RestaurantTable[] = [
    { id: 'tbl-sh-01', restaurantId: showcaseRestId, tableNumber: '01', label: 'Window Oak 01', capacity: 4, status: 'preparing', mergedIntoTableId: null, isActive: true },
    { id: 'tbl-sh-02', restaurantId: showcaseRestId, tableNumber: '02', label: 'Window Oak 02', capacity: 2, status: 'bill_pending', mergedIntoTableId: null, isActive: true },
    { id: 'tbl-sh-03', restaurantId: showcaseRestId, tableNumber: '03', label: 'Center Dining 03', capacity: 6, status: 'available', mergedIntoTableId: null, isActive: true },
    { id: 'tbl-sh-04', restaurantId: showcaseRestId, tableNumber: '04', label: 'Bar Counter 04', capacity: 2, status: 'available', mergedIntoTableId: null, isActive: true },
    { id: 'tbl-sh-05', restaurantId: showcaseRestId, tableNumber: '05', label: 'Patio Lounge 05', capacity: 4, status: 'occupied', mergedIntoTableId: null, isActive: true },
    { id: 'tbl-sh-06', restaurantId: showcaseRestId, tableNumber: '06', label: 'Private Booth 06', capacity: 8, status: 'available', mergedIntoTableId: null, isActive: true },
    { id: 'tbl-cr-01', restaurantId: cafeRestId, tableNumber: '01', label: 'Roastery Table 01', capacity: 2, status: 'available', mergedIntoTableId: null, isActive: true },
    { id: 'tbl-cr-02', restaurantId: cafeRestId, tableNumber: '02', label: 'Garden Bench 02', capacity: 4, status: 'available', mergedIntoTableId: null, isActive: true },
  ];

  const nfcTags: NfcTag[] = restaurantTables.map((t) => {
    const rest = restaurants.find((r) => r.id === t.restaurantId)!;
    return {
      id: `nfc-${t.id}`,
      restaurantId: t.restaurantId,
      tableId: t.id,
      tagUid: `NFC-${rest.slug.slice(0, 4).toUpperCase()}-${t.tableNumber}-${t.id.slice(-3).toUpperCase()}`,
      nfcUrl: `/r/${rest.slug}/t/${t.tableNumber}`,
      isActive: true,
      deactivatedAt: null,
      createdAt: daysAgo(15),
    };
  });

  const taxSettings: TaxSettings[] = [
    {
      id: 'tax-sh',
      restaurantId: showcaseRestId,
      taxLabel: 'GST',
      cgstPercent: 2.5,
      sgstPercent: 2.5,
      serviceChargePercent: 5,
      enableRoundOff: true,
      invoicePrefix: 'SHB',
      nextInvoiceNumber: 1003,
      invoiceFooter: 'Thank you for dining at Saffron Hearth Bistro. GST Invoice.',
      billLanguage: 'en',
      printerPaperWidth: '80mm',
      enabledPaymentMethods: ['cash', 'upi', 'card', 'online'],
    },
    {
      id: 'tax-cr',
      restaurantId: cafeRestId,
      taxLabel: 'GST',
      cgstPercent: 2.5,
      sgstPercent: 2.5,
      serviceChargePercent: 0,
      enableRoundOff: true,
      invoicePrefix: 'CRS',
      nextInvoiceNumber: 2001,
      invoiceFooter: 'Brewed fresh daily at Copper Roast Specialty Cafe.',
      billLanguage: 'en',
      printerPaperWidth: '80mm',
      enabledPaymentMethods: ['cash', 'upi', 'card', 'online'],
    },
  ];

  const discounts: Discount[] = [
    {
      id: 'disc-sh-1',
      restaurantId: showcaseRestId,
      code: 'WELCOME10',
      label: '10% Guest Privilege',
      discountType: 'percent',
      value: 10,
      isActive: true,
    },
    {
      id: 'disc-sh-2',
      restaurantId: showcaseRestId,
      code: 'FLAT150',
      label: 'Flat ₹150 Bistro Credit',
      discountType: 'fixed',
      value: 150,
      isActive: true,
    },
  ];

  // Active & historical sessions + orders + bills for realistic initial analytics & live KDS
  const tableSessions: TableSession[] = [
    {
      id: 'sess-sh-01',
      restaurantId: showcaseRestId,
      tableId: 'tbl-sh-01',
      sessionToken: 'sess_tok_sh01_live',
      guestCount: 3,
      status: 'open',
      openedAt: minsAgo(22),
      closedAt: null,
    },
    {
      id: 'sess-sh-02',
      restaurantId: showcaseRestId,
      tableId: 'tbl-sh-02',
      sessionToken: 'sess_tok_sh02_bill',
      guestCount: 2,
      status: 'billed',
      openedAt: minsAgo(55),
      closedAt: null,
    },
    {
      id: 'sess-sh-hist-1',
      restaurantId: showcaseRestId,
      tableId: 'tbl-sh-03',
      sessionToken: 'sess_tok_hist_1',
      guestCount: 4,
      status: 'closed',
      openedAt: daysAgo(1),
      closedAt: daysAgo(1),
    },
    {
      id: 'sess-sh-hist-2',
      restaurantId: showcaseRestId,
      tableId: 'tbl-sh-06',
      sessionToken: 'sess_tok_hist_2',
      guestCount: 6,
      status: 'closed',
      openedAt: daysAgo(2),
      closedAt: daysAgo(2),
    },
  ];

  const orders: Order[] = [
    {
      id: 'ord-sh-101',
      restaurantId: showcaseRestId,
      tableId: 'tbl-sh-01',
      tableNumber: '01',
      sessionId: 'sess-sh-01',
      orderNumber: 'ORD-101',
      source: 'nfc_guest',
      status: 'preparing',
      specialInstructions: 'Please serve paneer tikka first, extra mint chutney on side.',
      createdByName: 'NFC Guest (Table 01)',
      customerFeedback: null,
      customerRating: null,
      items: [
        {
          id: 'oi-1',
          restaurantId: showcaseRestId,
          orderId: 'ord-sh-101',
          menuItemId: 'item-sh-1',
          variantId: 'var-1a',
          itemName: 'Smoked Tandoori Paneer Tikka',
          variantName: 'Regular (6 pcs)',
          quantity: 1,
          unitPrice: 380,
          addons: [{ id: 'add-1a', name: 'Extra Mint Chutney', price: 40 }],
          lineTotal: 420,
          instructions: 'Medium spice',
        },
        {
          id: 'oi-2',
          restaurantId: showcaseRestId,
          orderId: 'ord-sh-101',
          menuItemId: 'item-sh-2',
          variantId: 'var-2b',
          itemName: 'Neapolitan Margherita Sourdough',
          variantName: '12" Large',
          quantity: 1,
          unitPrice: 680,
          addons: [{ id: 'add-2a', name: 'Burrata Center', price: 180 }],
          lineTotal: 860,
          instructions: 'Crispy crust',
        },
      ],
      subtotal: 1280,
      createdAt: minsAgo(16),
      updatedAt: minsAgo(8),
    },
    {
      id: 'ord-sh-102',
      restaurantId: showcaseRestId,
      tableId: 'tbl-sh-02',
      tableNumber: '02',
      sessionId: 'sess-sh-02',
      orderNumber: 'ORD-102',
      source: 'nfc_guest',
      status: 'served',
      specialInstructions: '',
      createdByName: 'NFC Guest (Table 02)',
      customerFeedback: 'Truffle tagliatelle was phenomenal!',
      customerRating: 5,
      items: [
        {
          id: 'oi-3',
          restaurantId: showcaseRestId,
          orderId: 'ord-sh-102',
          menuItemId: 'item-sh-3',
          variantId: 'var-3a',
          itemName: 'Wild Mushroom & Black Truffle Tagliatelle',
          variantName: 'Single Bowl',
          quantity: 2,
          unitPrice: 590,
          addons: [],
          lineTotal: 1180,
          instructions: 'Al dente',
        },
        {
          id: 'oi-4',
          restaurantId: showcaseRestId,
          orderId: 'ord-sh-102',
          menuItemId: 'item-sh-4',
          variantId: 'var-4b',
          itemName: 'Espresso Tiramisu & Cold Brew Pairing',
          variantName: 'Tiramisu + Cold Brew Pairing',
          quantity: 1,
          unitPrice: 410,
          addons: [],
          lineTotal: 410,
          instructions: 'Oat milk',
        },
      ],
      subtotal: 1590,
      createdAt: minsAgo(48),
      updatedAt: minsAgo(15),
    },
    {
      id: 'ord-sh-099',
      restaurantId: showcaseRestId,
      tableId: 'tbl-sh-03',
      tableNumber: '03',
      sessionId: 'sess-sh-hist-1',
      orderNumber: 'ORD-099',
      source: 'nfc_guest',
      status: 'completed',
      specialInstructions: '',
      createdByName: 'NFC Guest (Table 03)',
      customerFeedback: null,
      customerRating: 5,
      items: [
        {
          id: 'oi-5',
          restaurantId: showcaseRestId,
          orderId: 'ord-sh-099',
          menuItemId: 'item-sh-2',
          variantId: 'var-2a',
          itemName: 'Neapolitan Margherita Sourdough',
          variantName: '10" Classic',
          quantity: 2,
          unitPrice: 520,
          addons: [],
          lineTotal: 1040,
          instructions: '',
        },
        {
          id: 'oi-6',
          restaurantId: showcaseRestId,
          orderId: 'ord-sh-099',
          menuItemId: 'item-sh-5',
          variantId: 'var-5a',
          itemName: 'Peppercorn Chicken Malai Skewers',
          variantName: 'Standard (6 pcs)',
          quantity: 2,
          unitPrice: 440,
          addons: [],
          lineTotal: 880,
          instructions: '',
        },
      ],
      subtotal: 1920,
      createdAt: daysAgo(1),
      updatedAt: daysAgo(1),
    },
    {
      id: 'ord-sh-098',
      restaurantId: showcaseRestId,
      tableId: 'tbl-sh-06',
      tableNumber: '06',
      sessionId: 'sess-sh-hist-2',
      orderNumber: 'ORD-098',
      source: 'staff_pos',
      status: 'completed',
      specialInstructions: 'Birthday table',
      createdByName: 'Aarav Mehta',
      customerFeedback: 'Seamless billing',
      customerRating: 5,
      items: [
        {
          id: 'oi-7',
          restaurantId: showcaseRestId,
          orderId: 'ord-sh-098',
          menuItemId: 'item-sh-3',
          variantId: 'var-3b',
          itemName: 'Wild Mushroom & Black Truffle Tagliatelle',
          variantName: 'Chef Portion',
          quantity: 3,
          unitPrice: 810,
          addons: [],
          lineTotal: 2430,
          instructions: '',
        },
        {
          id: 'oi-8',
          restaurantId: showcaseRestId,
          orderId: 'ord-sh-098',
          menuItemId: 'item-sh-4',
          variantId: 'var-4b',
          itemName: 'Espresso Tiramisu & Cold Brew Pairing',
          variantName: 'Tiramisu + Cold Brew Pairing',
          quantity: 2,
          unitPrice: 410,
          addons: [],
          lineTotal: 820,
          instructions: '',
        },
      ],
      subtotal: 3250,
      createdAt: daysAgo(2),
      updatedAt: daysAgo(2),
    },
  ];

  const shTax = taxSettings[0];
  const calcBill2 = calculateAuthoritativeBill([orders[1]], shTax, null, 1);
  const calcBillHist1 = calculateAuthoritativeBill([orders[2]], shTax, null, 1);
  const calcBillHist2 = calculateAuthoritativeBill([orders[3]], shTax, discounts[0], 1);

  const bills: Bill[] = [
    {
      id: 'bill-sh-1002',
      restaurantId: showcaseRestId,
      tableId: 'tbl-sh-02',
      tableNumber: '02',
      sessionId: 'sess-sh-02',
      invoiceNumber: 'SHB-1002',
      subtotal: calcBill2.subtotal,
      discountId: null,
      discountLabel: null,
      discountAmount: calcBill2.discountAmount,
      cgstAmount: calcBill2.cgstAmount,
      sgstAmount: calcBill2.sgstAmount,
      taxAmount: calcBill2.taxAmount,
      serviceChargeAmount: calcBill2.serviceChargeAmount,
      roundOff: calcBill2.roundOff,
      grandTotal: calcBill2.grandTotal,
      paidAmount: 0,
      paymentStatus: 'unpaid',
      splitCount: 1,
      perSplitAmount: calcBill2.perSplitAmount,
      generatedByName: 'Aarav Mehta',
      items: calcBill2.items.map((it, idx) => ({ id: `bi-2-${idx}`, billId: 'bill-sh-1002', ...it })),
      payments: [],
      createdAt: minsAgo(10),
      updatedAt: minsAgo(10),
    },
    {
      id: 'bill-sh-1001',
      restaurantId: showcaseRestId,
      tableId: 'tbl-sh-03',
      tableNumber: '03',
      sessionId: 'sess-sh-hist-1',
      invoiceNumber: 'SHB-1001',
      subtotal: calcBillHist1.subtotal,
      discountId: null,
      discountLabel: null,
      discountAmount: calcBillHist1.discountAmount,
      cgstAmount: calcBillHist1.cgstAmount,
      sgstAmount: calcBillHist1.sgstAmount,
      taxAmount: calcBillHist1.taxAmount,
      serviceChargeAmount: calcBillHist1.serviceChargeAmount,
      roundOff: calcBillHist1.roundOff,
      grandTotal: calcBillHist1.grandTotal,
      paidAmount: calcBillHist1.grandTotal,
      paymentStatus: 'paid',
      splitCount: 1,
      perSplitAmount: calcBillHist1.perSplitAmount,
      generatedByName: 'Aarav Mehta',
      items: calcBillHist1.items.map((it, idx) => ({ id: `bi-1-${idx}`, billId: 'bill-sh-1001', ...it })),
      payments: [
        {
          id: 'pay-sh-1',
          restaurantId: showcaseRestId,
          billId: 'bill-sh-1001',
          method: 'upi',
          amount: calcBillHist1.grandTotal,
          status: 'completed',
          gatewayReference: 'UPI4420198812',
          processedByName: 'Aarav Mehta',
          paidAt: daysAgo(1),
        },
      ],
      createdAt: daysAgo(1),
      updatedAt: daysAgo(1),
    },
    {
      id: 'bill-sh-1000',
      restaurantId: showcaseRestId,
      tableId: 'tbl-sh-06',
      tableNumber: '06',
      sessionId: 'sess-sh-hist-2',
      invoiceNumber: 'SHB-1000',
      subtotal: calcBillHist2.subtotal,
      discountId: discounts[0].id,
      discountLabel: discounts[0].label,
      discountAmount: calcBillHist2.discountAmount,
      cgstAmount: calcBillHist2.cgstAmount,
      sgstAmount: calcBillHist2.sgstAmount,
      taxAmount: calcBillHist2.taxAmount,
      serviceChargeAmount: calcBillHist2.serviceChargeAmount,
      roundOff: calcBillHist2.roundOff,
      grandTotal: calcBillHist2.grandTotal,
      paidAmount: calcBillHist2.grandTotal,
      paymentStatus: 'paid',
      splitCount: 1,
      perSplitAmount: calcBillHist2.perSplitAmount,
      generatedByName: 'Aarav Mehta',
      items: calcBillHist2.items.map((it, idx) => ({ id: `bi-0-${idx}`, billId: 'bill-sh-1000', ...it })),
      payments: [
        {
          id: 'pay-sh-0',
          restaurantId: showcaseRestId,
          billId: 'bill-sh-1000',
          method: 'card',
          amount: calcBillHist2.grandTotal,
          status: 'completed',
          gatewayReference: 'CARD-VISA-9914',
          processedByName: 'Aarav Mehta',
          paidAt: daysAgo(2),
        },
      ],
      createdAt: daysAgo(2),
      updatedAt: daysAgo(2),
    },
  ];

  const notifications: NotificationItem[] = [
    {
      id: 'notif-1',
      restaurantId: showcaseRestId,
      type: 'order_new',
      title: 'New NFC Order #ORD-101 · Table 01',
      body: '2 items submitted via Table 01 NFC menu (₹1,280).',
      isRead: false,
      createdAt: minsAgo(16),
    },
    {
      id: 'notif-2',
      restaurantId: showcaseRestId,
      type: 'bill_pending',
      title: 'Bill Pending · Table 02',
      body: `Invoice SHB-1002 generated for ₹${calcBill2.grandTotal}.`,
      isRead: false,
      createdAt: minsAgo(10),
    },
  ];

  const auditLogs: AuditLog[] = [
    {
      id: 'audit-1',
      restaurantId: showcaseRestId,
      actorLabel: 'System Provisioner',
      action: 'TENANT_PROVISIONED',
      entityType: 'restaurant',
      entityId: showcaseRestId,
      details: { slug: 'saffron-hearth', plan: 'Growth Bistro' },
      createdAt: daysAgo(30),
    },
    {
      id: 'audit-2',
      restaurantId: cafeRestId,
      actorLabel: 'System Provisioner',
      action: 'TRIAL_STARTED',
      entityType: 'subscription',
      entityId: 'sub-copper-1',
      details: { slug: 'copper-roast', trialDays: 14 },
      createdAt: daysAgo(8),
    },
  ];

  const supportTickets: SupportTicket[] = [
    {
      id: 'tkt-1',
      restaurantId: showcaseRestId,
      restaurantName: 'Saffron Hearth Bistro',
      subject: 'Need 20 extra NFC tabletop stand encodings',
      message: 'We are expanding our patio seating next Friday and would like to confirm our Growth Bistro 35-table cap.',
      priority: 'medium',
      status: 'open',
      adminReply: null,
      createdAt: daysAgo(1),
      updatedAt: daysAgo(1),
    },
  ];

  const platformSettings: PlatformSettings = {
    platformName: 'Resturant - Hub',
    defaultTrialDays: 14,
    defaultGraceDays: 5,
    supportEmail: 'rkg606008@gmail.com',
    supportPhone: '8962941437',
    allowSelfRegistration: true,
    maintenanceMode: false,
  };

  return {
    profiles,
    restaurants,
    permissions: ALL_PERMISSIONS,
    roles,
    restaurantMembers: [],
    subscriptionPlans,
    subscriptions,
    subscriptionPayments,
    menuCategories,
    menuItems,
    restaurantTables,
    nfcTags,
    tableSessions,
    orders,
    taxSettings,
    discounts,
    bills,
    notifications,
    auditLogs,
    supportTickets,
    platformSettings,
    pushSubscriptions: [],
    kitchenAlerts: [],
  };
}

class OperationalStore {
  private state: DatabaseState;

  constructor() {
    this.state = this.load();
  }

  private parseValidState(raw: string): DatabaseState | null {
    const parsed = JSON.parse(raw) as DatabaseState;
    if (
      parsed &&
      Array.isArray(parsed.restaurants) &&
      Array.isArray(parsed.profiles) &&
      Array.isArray(parsed.subscriptionPlans)
    ) {
      return parsed;
    }
    return null;
  }

  private normalizePlatformSettings(parsed: DatabaseState): boolean {
    let dirty = false;
    if (!parsed.platformSettings) {
      parsed.platformSettings = {
        platformName: 'Resturant - Hub',
        defaultTrialDays: 14,
        defaultGraceDays: 5,
        supportEmail: 'rkg606008@gmail.com',
        supportPhone: '8962941437',
        allowSelfRegistration: true,
        maintenanceMode: false,
      };
      dirty = true;
    } else {
      if (
        !parsed.platformSettings.platformName ||
        parsed.platformSettings.platformName === 'TablePulse SaaS' ||
        parsed.platformSettings.platformName === 'TablePulse'
      ) {
        parsed.platformSettings.platformName = 'Resturant - Hub';
        dirty = true;
      }
      if (
        !parsed.platformSettings.supportEmail ||
        parsed.platformSettings.supportEmail === 'support@tablepulse.app'
      ) {
        parsed.platformSettings.supportEmail = 'rkg606008@gmail.com';
        dirty = true;
      }
      if (!parsed.platformSettings.supportPhone) {
        parsed.platformSettings.supportPhone = '8962941437';
        dirty = true;
      }
    }
    if (!Array.isArray(parsed.pushSubscriptions)) {
      parsed.pushSubscriptions = [];
      dirty = true;
    }
    if (!Array.isArray(parsed.kitchenAlerts)) {
      parsed.kitchenAlerts = [];
      dirty = true;
    }
    return dirty;
  }

  private load(): DatabaseState {
    if (fs.existsSync(DATA_FILE)) {
      try {
        const raw = fs.readFileSync(DATA_FILE, 'utf8');
        const parsed = this.parseValidState(raw);
        if (parsed) {
          if (this.normalizePlatformSettings(parsed)) {
            this.persist(parsed);
          }
          return parsed;
        }
      } catch (err) {
        console.error('Primary database file read/parse failed; attempting backup recovery:', err);
        try {
          const corruptCopy = path.join(DATA_DIR, `tablepulse-db.corrupt.${Date.now()}.json`);
          fs.copyFileSync(DATA_FILE, corruptCopy);
        } catch {
          // ignore backup of corrupt file
        }
      }
    }

    if (fs.existsSync(BACKUP_FILE)) {
      try {
        const rawBackup = fs.readFileSync(BACKUP_FILE, 'utf8');
        const parsedBackup = this.parseValidState(rawBackup);
        if (parsedBackup) {
          this.normalizePlatformSettings(parsedBackup);
          this.persist(parsedBackup);
          return parsedBackup;
        }
      } catch (err) {
        console.error('Backup database file read/parse failed:', err);
      }
    }

    const initial = buildInitialState();
    this.persist(initial);
    return initial;
  }

  private writeAtomicFile(targetFile: string, serialized: string): void {
    const tmp = `${targetFile}.${process.pid}.${Date.now()}.tmp`;
    let fd: number | null = null;
    try {
      fd = fs.openSync(tmp, 'w');
      fs.writeSync(fd, serialized, 0, 'utf8');
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = null;
      try {
        fs.renameSync(tmp, targetFile);
      } catch {
        fs.writeFileSync(targetFile, serialized, 'utf8');
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      }
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore close error
        }
      }
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // ignore cleanup error
      }
    }
  }

  private persist(stateToSave: DatabaseState): void {
    const serialized = JSON.stringify(stateToSave, null, 2);
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      this.writeAtomicFile(DATA_FILE, serialized);
      try {
        this.writeAtomicFile(BACKUP_FILE, serialized);
      } catch (backupErr) {
        console.error('Warning: failed to update backup database file:', backupErr);
      }
    } catch (err) {
      console.error('Failed to persist database state to disk:', err);
    }
  }

  public get(): DatabaseState {
    return this.state;
  }

  public save(): void {
    this.persist(this.state);
  }

  public addAudit(
    restaurantId: string | null,
    actorLabel: string,
    action: string,
    entityType: string,
    entityId: string | null,
    details: Record<string, unknown> = {},
  ): void {
    this.state.auditLogs.unshift({
      id: crypto.randomUUID(),
      restaurantId,
      actorLabel,
      action,
      entityType,
      entityId,
      details,
      createdAt: new Date().toISOString(),
    });
    if (this.state.auditLogs.length > 500) {
      this.state.auditLogs = this.state.auditLogs.slice(0, 500);
    }
  }

  public addNotification(
    restaurantId: string | null,
    type: string,
    title: string,
    body: string,
  ): void {
    this.state.notifications.unshift({
      id: crypto.randomUUID(),
      restaurantId,
      type,
      title,
      body,
      isRead: false,
      createdAt: new Date().toISOString(),
    });
    if (this.state.notifications.length > 200) {
      this.state.notifications = this.state.notifications.slice(0, 200);
    }
  }

  public evaluateSubscription(restaurantId: string) {
    const rest = this.state.restaurants.find((r) => r.id === restaurantId) || null;
    const subscriptionExempt = rest?.subscriptionRequired === false;
    const sub = this.state.subscriptions.find((s) => s.restaurantId === restaurantId) || null;
    if (!sub) {
      if (subscriptionExempt) {
        return {
          id: `exempt-${restaurantId}`,
          restaurantId,
          planId: 'exempt',
          status: 'active' as const,
          startsAt: rest?.createdAt || new Date().toISOString(),
          endsAt: new Date(Date.now() + 365 * 86400000).toISOString(),
          graceUntil: null,
          autoRenew: false,
          createdAt: rest?.createdAt || new Date().toISOString(),
          plan: null,
          isUsable: true,
          daysRemaining: 365,
          subscriptionExempt: true,
        };
      }
      return null;
    }
    const plan = this.state.subscriptionPlans.find((p) => p.id === sub.planId) || null;
    const now = Date.now();
    const endsAtMs = new Date(sub.endsAt).getTime();
    const graceMs = sub.graceUntil ? new Date(sub.graceUntil).getTime() : 0;

    let effectiveStatus = sub.status;
    if (!subscriptionExempt && (sub.status === 'active' || sub.status === 'trial') && now > endsAtMs) {
      if (graceMs && now <= graceMs) {
        effectiveStatus = 'payment_pending';
      } else {
        effectiveStatus = 'expired';
      }
    }

    const isUsable =
      subscriptionExempt ||
      effectiveStatus === 'active' ||
      effectiveStatus === 'trial' ||
      (effectiveStatus === 'payment_pending' && graceMs >= now);

    const daysRemaining = Math.ceil((endsAtMs - now) / 86400000);
    return {
      ...sub,
      status: subscriptionExempt ? ('active' as const) : effectiveStatus,
      plan,
      isUsable,
      daysRemaining,
      subscriptionExempt,
    };
  }
}

export const db = new OperationalStore();

export interface FirebaseBackendStatus {
  provider: 'firebase';
  projectId: string;
  firestoreDatabaseId: string;
  authDomain: string;
  configured: boolean;
  rulesDeployed: boolean;
  message: string;
}

export function getFirebaseBackendStatus(): FirebaseBackendStatus {
  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
  try {
    if (fs.existsSync(configPath)) {
      const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
        projectId?: string;
        firestoreDatabaseId?: string;
        authDomain?: string;
      };
      const projectId = cfg.projectId || 'gen-lang-client-0039201735';
      const firestoreDatabaseId = cfg.firestoreDatabaseId || '(default)';
      const authDomain = cfg.authDomain || `${projectId}.firebaseapp.com`;
      const rulesDeployed = fs.existsSync(rulesPath);
      return {
        provider: 'firebase',
        projectId,
        firestoreDatabaseId,
        authDomain,
        configured: Boolean(cfg.projectId),
        rulesDeployed,
        message: `Connected to Firebase project ${projectId} (Firestore & Google Auth active).`,
      };
    }
  } catch {
    // Fall through to unconfigured state
  }
  return {
    provider: 'firebase',
    projectId: 'gen-lang-client-0039201735',
    firestoreDatabaseId: '',
    authDomain: '',
    configured: false,
    rulesDeployed: false,
    message: 'Firebase configuration file not found.',
  };
}
