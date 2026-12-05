import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import type { AuthSession, NfcTag, OrderItem, Profile, Restaurant, RestaurantTable } from '../src/types/saas.js';
import { calculateAuthoritativeBill } from './billing.js';
import { broadcastRestaurantEvent } from './events.js';
import {
  checkRateLimit,
  hashPassword,
  signAuthToken,
  slugify,
  verifyAuthToken,
  verifyPassword,
} from './security.js';
import {
  ALL_PERMISSIONS,
  createDefaultRolesForRestaurant,
  db,
  getFirebaseBackendStatus,
  type StoredProfile,
} from './store.js';

export function toPublicProfile(p: StoredProfile): Profile {
  return {
    id: p.id,
    fullName: p.fullName,
    email: p.email,
    mobile: p.mobile,
    globalRole: p.globalRole,
    isActive: p.isActive,
    createdAt: p.createdAt,
  };
}

export function buildAuthSession(profile: StoredProfile, activeRestaurantId?: string | null): AuthSession {
  const state = db.get();
  let restaurant: Restaurant | null = null;
  let branches: Restaurant[] = [];
  let roleName = profile.globalRole === 'super_admin' ? 'Super Admin' : 'Owner';
  let permissions: string[] = [];

  if (profile.globalRole === 'super_admin') {
    permissions = ['super_admin.*'];
  } else if (profile.globalRole === 'owner') {
    branches = state.restaurants.filter((r) => r.ownerProfileId === profile.id);
    restaurant =
      (activeRestaurantId ? branches.find((b) => b.id === activeRestaurantId) : null) ||
      branches[0] ||
      null;
    roleName = 'Restaurant Owner';
    permissions = ALL_PERMISSIONS.map((p) => p.key);
  } else {
    const member = state.restaurantMembers.find(
      (m) =>
        m.profileId === profile.id &&
        m.isActive &&
        (!activeRestaurantId || m.restaurantId === activeRestaurantId),
    );
    if (member) {
      restaurant = state.restaurants.find((r) => r.id === member.restaurantId) || null;
      branches = restaurant ? [restaurant] : [];
      const role = state.roles.find((r) => r.id === member.roleId);
      roleName = role?.name || member.roleName;
      permissions = role?.permissionKeys || member.permissionKeys;
    }
  }

  const subscription = restaurant ? db.evaluateSubscription(restaurant.id) : null;
  const token = signAuthToken({
    sub: profile.id,
    role: profile.globalRole,
    restaurantId: restaurant?.id || null,
  });

  return {
    token,
    profile: toPublicProfile(profile),
    restaurant,
    branches,
    subscription,
    roleName,
    permissions,
  };
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  return header.slice(7).trim();
}

export function registerPublicAndAuthRoutes(app: Express): void {
  // Health + Firebase configuration status
  app.get('/api/health', (_req: Request, res: Response) => {
    const firebase = getFirebaseBackendStatus();
    res.json({
      ok: true,
      timestamp: new Date().toISOString(),
      firebase,
    });
  });

  // Public subscription plans
  app.get('/api/plans', (_req: Request, res: Response) => {
    const plans = db.get().subscriptionPlans.filter((p) => p.isActive);
    res.json({ plans });
  });

  // Public showcase restaurants list (for landing page NFC tryout links only — no private financial data)
  app.get('/api/public/showcase', (_req: Request, res: Response) => {
    const state = db.get();
    const items = state.restaurants
      .filter((r) => r.accountStatus === 'active')
      .slice(0, 4)
      .map((r) => {
        const firstTable = state.restaurantTables.find(
          (t) => t.restaurantId === r.id && t.isActive,
        );
        return {
          slug: r.slug,
          name: r.name,
          restaurantType: r.restaurantType,
          address: r.address,
          coverImageUrl: r.coverImageUrl,
          sampleTableNumber: firstTable?.tableNumber || '01',
        };
      });
    res.json({ restaurants: items });
  });

  // ===========================================================================
  // AUTH & FIRST-RUN SUPER ADMIN BOOTSTRAP
  // ===========================================================================
  app.get('/api/auth/bootstrap-status', (_req: Request, res: Response) => {
    const state = db.get();
    const superAdminExists = state.profiles.some((p) => p.globalRole === 'super_admin' && p.passwordHash);
    const envPasscodeConfigured = Boolean(
      process.env.SUPER_ADMIN_PASSCODE && process.env.SUPER_ADMIN_PASSCODE.trim().length >= 6,
    );
    res.json({
      superAdminClaimed: superAdminExists || envPasscodeConfigured,
      envPasscodeConfigured,
      allowSelfRegistration: state.platformSettings.allowSelfRegistration,
    });
  });

  const bootstrapSchema = z.object({
    fullName: z.string().min(2).max(80),
    email: z.string().email(),
    password: z.string().min(8).max(100),
  });

  app.post('/api/auth/bootstrap-super-admin', (req: Request, res: Response) => {
    const ip = req.ip || 'unknown';
    if (!checkRateLimit(`bootstrap:${ip}`, 10, 60_000)) {
      res.status(429).json({ error: 'Too many requests. Please wait a minute.' });
      return;
    }

    const state = db.get();
    const alreadyClaimed = state.profiles.some(
      (p) => p.globalRole === 'super_admin' && p.passwordHash,
    );
    const envConfigured = Boolean(
      process.env.SUPER_ADMIN_PASSCODE && process.env.SUPER_ADMIN_PASSCODE.trim().length >= 6,
    );
    if (alreadyClaimed || envConfigured) {
      res.status(403).json({
        error: 'Super Admin has already been configured. Please sign in with your credentials.',
      });
      return;
    }

    const parsed = bootstrapSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Enter a valid name, email, and password (min 8 characters).' });
      return;
    }

    const emailLower = parsed.data.email.trim().toLowerCase();
    if (state.profiles.some((p) => p.email.toLowerCase() === emailLower)) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }

    const adminProfile: StoredProfile = {
      id: crypto.randomUUID(),
      fullName: parsed.data.fullName.trim(),
      email: emailLower,
      mobile: '',
      globalRole: 'super_admin',
      isActive: true,
      passwordHash: hashPassword(parsed.data.password),
      createdAt: new Date().toISOString(),
    };

    state.profiles.push(adminProfile);
    db.addAudit(null, adminProfile.fullName, 'SUPER_ADMIN_CLAIMED', 'profile', adminProfile.id);
    db.save();

    res.status(201).json({ session: buildAuthSession(adminProfile) });
  });

  const registerOwnerSchema = z.object({
    ownerName: z.string().min(2).max(80),
    restaurantName: z.string().min(2).max(100),
    email: z.string().email(),
    mobile: z.string().min(7).max(25),
    password: z.string().min(6).max(100),
    address: z.string().min(4).max(240),
    restaurantType: z.string().min(2).max(60),
    currency: z.string().min(3).max(5).optional(),
    planId: z.string().optional(),
    seedStarterMenu: z.boolean().optional(),
  });

  app.post('/api/auth/register-owner', (req: Request, res: Response) => {
    const ip = req.ip || 'unknown';
    if (!checkRateLimit(`reg:${ip}`, 15, 60_000)) {
      res.status(429).json({ error: 'Too many registration attempts. Please try again shortly.' });
      return;
    }

    const state = db.get();
    if (!state.platformSettings.allowSelfRegistration) {
      res.status(403).json({ error: 'New restaurant registrations are temporarily paused.' });
      return;
    }

    const parsed = registerOwnerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please complete all required restaurant registration fields.' });
      return;
    }

    const emailLower = parsed.data.email.trim().toLowerCase();
    if (state.profiles.some((p) => p.email.toLowerCase() === emailLower)) {
      res.status(409).json({ error: 'An account with this email is already registered.' });
      return;
    }

    const baseSlug = slugify(parsed.data.restaurantName) || 'restaurant';
    let slug = baseSlug;
    let counter = 2;
    while (state.restaurants.some((r) => r.slug === slug)) {
      slug = `${baseSlug}-${counter}`;
      counter += 1;
    }

    const now = new Date();
    const ownerProfile: StoredProfile = {
      id: crypto.randomUUID(),
      fullName: parsed.data.ownerName.trim(),
      email: emailLower,
      mobile: parsed.data.mobile.trim(),
      globalRole: 'owner',
      isActive: true,
      passwordHash: hashPassword(parsed.data.password),
      createdAt: now.toISOString(),
    };

    const restaurantId = crypto.randomUUID();
    const restaurant: Restaurant = {
      id: restaurantId,
      ownerProfileId: ownerProfile.id,
      parentRestaurantId: null,
      slug,
      name: parsed.data.restaurantName.trim(),
      restaurantType: parsed.data.restaurantType.trim(),
      address: parsed.data.address.trim(),
      email: emailLower,
      mobile: parsed.data.mobile.trim(),
      logoUrl: '',
      coverImageUrl: '/src/assets/images/hero_restaurant_ops_1796440849355.jpg',
      description: `${parsed.data.restaurantName.trim()} — fresh kitchen dishes ordered straight from your table.`,
      openingHours: '10:00 AM – 11:00 PM',
      gstin: '',
      currency: parsed.data.currency || 'INR',
      selfOrderingEnabled: true,
      accountStatus: 'active',
      createdAt: now.toISOString(),
    };

    const selectedPlan =
      state.subscriptionPlans.find((p) => p.id === parsed.data.planId && p.isActive) ||
      state.subscriptionPlans[0];
    const trialDays = selectedPlan?.trialDays ?? state.platformSettings.defaultTrialDays;
    const graceDays = state.platformSettings.defaultGraceDays;

    const subscriptionId = crypto.randomUUID();
    const endsAt = new Date(now.getTime() + trialDays * 86400000);
    const graceUntil = new Date(endsAt.getTime() + graceDays * 86400000);

    state.profiles.push(ownerProfile);
    state.restaurants.push(restaurant);
    state.roles.push(...createDefaultRolesForRestaurant(restaurantId));
    state.subscriptions.push({
      id: subscriptionId,
      restaurantId,
      planId: selectedPlan.id,
      status: 'trial',
      startsAt: now.toISOString(),
      endsAt: endsAt.toISOString(),
      graceUntil: graceUntil.toISOString(),
      autoRenew: false,
      createdAt: now.toISOString(),
    });
    state.taxSettings.push({
      id: crypto.randomUUID(),
      restaurantId,
      taxLabel: 'GST',
      cgstPercent: 2.5,
      sgstPercent: 2.5,
      serviceChargePercent: 5,
      enableRoundOff: true,
      invoicePrefix: slug.slice(0, 3).toUpperCase(),
      nextInvoiceNumber: 1001,
      invoiceFooter: `Thank you for dining at ${restaurant.name}!`,
      billLanguage: 'en',
      printerPaperWidth: '80mm',
      enabledPaymentMethods: ['cash', 'upi', 'card', 'online'],
    });

    // Provision 4 initial NFC-ready tables so owner can immediately scan/test
    for (let i = 1; i <= 4; i++) {
      const tableNum = String(i).padStart(2, '0');
      const tableId = crypto.randomUUID();
      state.restaurantTables.push({
        id: tableId,
        restaurantId,
        tableNumber: tableNum,
        label: `Table ${tableNum}`,
        capacity: i % 2 === 0 ? 4 : 2,
        status: 'available',
        mergedIntoTableId: null,
        isActive: true,
      });
      state.nfcTags.push({
        id: crypto.randomUUID(),
        restaurantId,
        tableId,
        tagUid: `NFC-${slug.slice(0, 4).toUpperCase()}-${tableNum}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
        nfcUrl: `/r/${slug}/t/${tableNum}`,
        isActive: true,
        deactivatedAt: null,
        createdAt: now.toISOString(),
      });
    }

    if (parsed.data.seedStarterMenu !== false) {
      const catId = crypto.randomUUID();
      state.menuCategories.push({
        id: catId,
        restaurantId,
        name: 'Signature Specials',
        description: 'House favorites ready to customize',
        sortOrder: 1,
        isActive: true,
        availableFrom: '10:00',
        availableTo: '23:00',
      });
      const itemId = crypto.randomUUID();
      state.menuItems.push({
        id: itemId,
        restaurantId,
        categoryId: catId,
        name: 'Smoked Paneer Tikka Platter',
        description: 'Char-grilled cottage cheese with charred peppers and fresh mint chutney.',
        imageUrl: '/src/assets/images/dish_paneer_tikka_1796440850411.jpg',
        price: 360,
        dietaryType: 'veg',
        isAvailable: true,
        prepTimeMins: 14,
        customizationOptions: 'Mild / Medium / Spicy',
        variants: [
          { id: crypto.randomUUID(), restaurantId, menuItemId: itemId, name: 'Regular', priceDelta: 0, isDefault: true },
          { id: crypto.randomUUID(), restaurantId, menuItemId: itemId, name: 'Family Platter', priceDelta: 190, isDefault: false },
        ],
        addons: [
          { id: crypto.randomUUID(), restaurantId, menuItemId: itemId, name: 'Extra Mint Dip', price: 35, isAvailable: true },
        ],
      });
    }

    db.addNotification(
      restaurantId,
      'welcome',
      `Welcome to TablePulse (${trialDays}-Day Trial Active)`,
      `4 NFC table links starting at /r/${slug}/t/01 are ready for immediate use.`,
    );
    db.addAudit(restaurantId, ownerProfile.fullName, 'RESTAURANT_REGISTERED', 'restaurant', restaurantId, {
      slug,
      plan: selectedPlan.name,
    });
    db.save();

    res.status(201).json({ session: buildAuthSession(ownerProfile, restaurantId) });
  });

  const loginSchema = z.object({
    identifier: z.string().min(2), // email or staff username
    password: z.string().min(1),
    restaurantSlug: z.string().optional(),
  });

  app.post('/api/auth/login', (req: Request, res: Response) => {
    const ip = req.ip || 'unknown';
    if (!checkRateLimit(`login:${ip}`, 25, 60_000)) {
      res.status(429).json({ error: 'Too many login attempts. Please wait a minute.' });
      return;
    }

    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Enter your email/username and password.' });
      return;
    }

    const state = db.get();
    const idLower = parsed.data.identifier.trim().toLowerCase();

    // Check env-configured SUPER_ADMIN_PASSCODE override if signing in as superadmin
    const envPasscode = process.env.SUPER_ADMIN_PASSCODE?.trim();
    if (envPasscode && idLower === 'superadmin@tablepulse.app' && parsed.data.password === envPasscode) {
      let envAdmin = state.profiles.find((p) => p.globalRole === 'super_admin');
      if (!envAdmin) {
        envAdmin = {
          id: crypto.randomUUID(),
          fullName: 'Platform Super Admin',
          email: 'superadmin@tablepulse.app',
          mobile: '',
          globalRole: 'super_admin',
          isActive: true,
          passwordHash: hashPassword(envPasscode),
          createdAt: new Date().toISOString(),
        };
        state.profiles.push(envAdmin);
        db.save();
      }
      res.json({ session: buildAuthSession(envAdmin) });
      return;
    }

    // Match by email first
    let profile = state.profiles.find((p) => p.email.toLowerCase() === idLower);
    let targetRestaurantId: string | null = null;

    // Or match by staff username (optionally scoped by restaurantSlug)
    if (!profile) {
      const slugFilter = parsed.data.restaurantSlug?.trim().toLowerCase();
      const member = state.restaurantMembers.find((m) => {
        if (m.username.toLowerCase() !== idLower) return false;
        if (!slugFilter) return true;
        const rest = state.restaurants.find((r) => r.id === m.restaurantId);
        return rest?.slug.toLowerCase() === slugFilter;
      });
      if (member) {
        profile = state.profiles.find((p) => p.id === member.profileId);
        targetRestaurantId = member.restaurantId;
        member.lastActiveAt = new Date().toISOString();
      }
    }

    if (!profile || !profile.passwordHash || !verifyPassword(parsed.data.password, profile.passwordHash)) {
      res.status(401).json({ error: 'Invalid credentials. Check your email/username and password.' });
      return;
    }

    if (!profile.isActive) {
      res.status(403).json({ error: 'This account has been deactivated. Contact your administrator.' });
      return;
    }

    // For staff, verify membership is active
    if (profile.globalRole === 'staff') {
      const member = state.restaurantMembers.find((m) => m.profileId === profile!.id && m.isActive);
      if (!member) {
        res.status(403).json({ error: 'Your staff account is currently inactive.' });
        return;
      }
      targetRestaurantId = member.restaurantId;
      member.lastActiveAt = new Date().toISOString();
    }

    db.save();
    res.json({ session: buildAuthSession(profile, targetRestaurantId) });
  });

  app.get('/api/auth/me', (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const payload = verifyAuthToken(token);
    if (!payload) {
      res.status(401).json({ error: 'Session expired. Please sign in again.' });
      return;
    }
    const profile = db.get().profiles.find((p) => p.id === payload.sub && p.isActive);
    if (!profile) {
      res.status(401).json({ error: 'User account not found.' });
      return;
    }
    res.json({ session: buildAuthSession(profile, payload.restaurantId) });
  });

  app.post('/api/auth/switch-branch', (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    const payload = token ? verifyAuthToken(token) : null;
    if (!payload) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const branchId = typeof req.body?.restaurantId === 'string' ? req.body.restaurantId : '';
    const state = db.get();
    const profile = state.profiles.find((p) => p.id === payload.sub);
    if (!profile || profile.globalRole !== 'owner') {
      res.status(403).json({ error: 'Only restaurant owners can switch branches.' });
      return;
    }
    const branch = state.restaurants.find(
      (r) => r.id === branchId && r.ownerProfileId === profile.id,
    );
    if (!branch) {
      res.status(404).json({ error: 'Branch not found or not owned by your account.' });
      return;
    }
    res.json({ session: buildAuthSession(profile, branch.id) });
  });

  // ===========================================================================
  // DYNAMIC NFC / QR CUSTOMER MENU SYSTEM (/r/:slug/t/:tableNumber)
  // ===========================================================================
  function resolveValidatedTable(
    slug: string,
    tableNumber: string,
  ):
    | { error: string; status: number }
    | {
        restaurant: Restaurant;
        table: RestaurantTable;
        activeTag: NfcTag;
        sub: NonNullable<ReturnType<typeof db.evaluateSubscription>>;
      } {
    const state = db.get();
    const restaurant = state.restaurants.find(
      (r) => r.slug.toLowerCase() === slug.trim().toLowerCase(),
    );
    if (!restaurant) {
      return { error: 'Restaurant not found for this NFC/QR link.', status: 404 };
    }
    if (restaurant.accountStatus !== 'active') {
      return {
        error: `${restaurant.name} is currently unavailable.`,
        status: 403 as const,
      };
    }

    const sub = db.evaluateSubscription(restaurant.id);
    if (!sub || !sub.isUsable) {
      return {
        error: `${restaurant.name}'s digital table service is temporarily paused pending subscription renewal.`,
        status: 402 as const,
      };
    }

    const normalizedTableNum = tableNumber.trim().toLowerCase();
    const table = state.restaurantTables.find(
      (t) =>
        t.restaurantId === restaurant.id &&
        t.tableNumber.toLowerCase() === normalizedTableNum &&
        t.isActive,
    );
    if (!table) {
      return {
        error: `Table "${tableNumber}" is not registered or is inactive at ${restaurant.name}.`,
        status: 404 as const,
      };
    }

    const activeTag = state.nfcTags.find(
      (tag) => tag.restaurantId === restaurant.id && tag.tableId === table.id && tag.isActive,
    );
    if (!activeTag) {
      return {
        error: `The NFC/QR tag for Table ${table.tableNumber} has been deactivated. Please ask staff for the updated tag.`,
        status: 410 as const,
      };
    }

    return { restaurant, table, activeTag, sub };
  }

  app.get('/api/public/menu/:slug/:tableNumber', (req: Request, res: Response) => {
    const result = resolveValidatedTable(String(req.params.slug || ''), String(req.params.tableNumber || ''));
    if ('error' in result) {
      res.status(result.status).json({ error: result.error });
      return;
    }

    const state = db.get();
    const { restaurant, table } = result;
    const effectiveTableId = table.mergedIntoTableId || table.id;

    const categories = state.menuCategories
      .filter((c) => c.restaurantId === restaurant.id && c.isActive)
      .sort((a, b) => a.sortOrder - b.sortOrder);

    const items = state.menuItems.filter((i) => i.restaurantId === restaurant.id);
    const activeSession = state.tableSessions.find(
      (s) =>
        s.restaurantId === restaurant.id &&
        s.tableId === effectiveTableId &&
        s.status !== 'closed',
    );

    const sessionOrders = activeSession
      ? state.orders
          .filter((o) => o.restaurantId === restaurant.id && o.sessionId === activeSession.id)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      : [];

    const tax = state.taxSettings.find((t) => t.restaurantId === restaurant.id);
    const existingBill = activeSession
      ? state.bills.find(
          (b) => b.restaurantId === restaurant.id && b.sessionId === activeSession.id,
        ) || null
      : null;

    const runningBillPreview =
      tax && sessionOrders.length > 0
        ? calculateAuthoritativeBill(sessionOrders, tax, null, 1)
        : null;

    res.json({
      restaurant: {
        id: restaurant.id,
        slug: restaurant.slug,
        name: restaurant.name,
        restaurantType: restaurant.restaurantType,
        address: restaurant.address,
        mobile: restaurant.mobile,
        logoUrl: restaurant.logoUrl,
        coverImageUrl: restaurant.coverImageUrl,
        description: restaurant.description,
        openingHours: restaurant.openingHours,
        currency: restaurant.currency,
        selfOrderingEnabled: restaurant.selfOrderingEnabled,
      },
      table: {
        id: table.id,
        tableNumber: table.tableNumber,
        label: table.label,
        capacity: table.capacity,
        status: table.status,
      },
      taxSummary: tax
        ? {
            taxLabel: tax.taxLabel,
            cgstPercent: tax.cgstPercent,
            sgstPercent: tax.sgstPercent,
            serviceChargePercent: tax.serviceChargePercent,
            enabledPaymentMethods: tax.enabledPaymentMethods,
          }
        : null,
      categories,
      items,
      activeSession: activeSession || null,
      orders: sessionOrders,
      bill: existingBill,
      runningBillPreview,
    });
  });

  const guestOrderSchema = z.object({
    specialInstructions: z.string().max(400).optional(),
    items: z
      .array(
        z.object({
          menuItemId: z.string().min(1),
          variantId: z.string().nullable().optional(),
          addonIds: z.array(z.string()).optional(),
          quantity: z.number().int().min(1).max(50),
          instructions: z.string().max(200).optional(),
        }),
      )
      .min(1)
      .max(40),
  });

  app.post('/api/public/menu/:slug/:tableNumber/orders', (req: Request, res: Response) => {
    const ip = req.ip || 'unknown';
    if (!checkRateLimit(`guest-order:${ip}`, 20, 60_000)) {
      res.status(429).json({ error: 'Order rate limit reached. Please wait a moment.' });
      return;
    }

    const result = resolveValidatedTable(String(req.params.slug || ''), String(req.params.tableNumber || ''));
    if ('error' in result) {
      res.status(result.status).json({ error: result.error });
      return;
    }

    const { restaurant, table } = result;
    if (!restaurant.selfOrderingEnabled) {
      res.status(403).json({
        error: 'Self-ordering is currently disabled by this restaurant. Use "Call Waiter" to order.',
      });
      return;
    }

    const parsed = guestOrderSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please select at least one valid menu item.' });
      return;
    }

    const state = db.get();
    const effectiveTableId = table.mergedIntoTableId || table.id;
    const effectiveTable =
      state.restaurantTables.find((t) => t.id === effectiveTableId && t.restaurantId === restaurant.id) ||
      table;

    // Ensure open table session
    let session = state.tableSessions.find(
      (s) =>
        s.restaurantId === restaurant.id &&
        s.tableId === effectiveTable.id &&
        s.status !== 'closed',
    );
    const now = new Date().toISOString();
    if (!session) {
      session = {
        id: crypto.randomUUID(),
        restaurantId: restaurant.id,
        tableId: effectiveTable.id,
        sessionToken: `sess_${crypto.randomBytes(8).toString('hex')}`,
        guestCount: effectiveTable.capacity,
        status: 'open',
        openedAt: now,
        closedAt: null,
      };
      state.tableSessions.push(session);
    }

    const orderId = crypto.randomUUID();
    const orderItems: OrderItem[] = [];
    let subtotal = 0;

    // STRICT server-side pricing lookup — client prices are never trusted or accepted
    for (const line of parsed.data.items) {
      const dbItem = state.menuItems.find(
        (mi) => mi.id === line.menuItemId && mi.restaurantId === restaurant.id,
      );
      if (!dbItem || !dbItem.isAvailable) {
        res.status(400).json({ error: 'One or more selected menu items are no longer available.' });
        return;
      }

      const dbVariant = line.variantId
        ? dbItem.variants.find((v) => v.id === line.variantId) || null
        : dbItem.variants.find((v) => v.isDefault) || null;

      const selectedAddons = (line.addonIds || [])
        .map((aid) => dbItem.addons.find((a) => a.id === aid && a.isAvailable))
        .filter((a): a is NonNullable<typeof a> => Boolean(a));

      const unitPrice = Math.max(0, dbItem.price + (dbVariant?.priceDelta || 0));
      const addonsUnit = selectedAddons.reduce((sum, a) => sum + a.price, 0);
      const lineTotal = Math.round((unitPrice + addonsUnit) * line.quantity * 100) / 100;
      subtotal = Math.round((subtotal + lineTotal) * 100) / 100;

      orderItems.push({
        id: crypto.randomUUID(),
        restaurantId: restaurant.id,
        orderId,
        menuItemId: dbItem.id,
        variantId: dbVariant?.id || null,
        itemName: dbItem.name,
        variantName: dbVariant?.name || null,
        quantity: line.quantity,
        unitPrice,
        addons: selectedAddons.map((a) => ({ id: a.id, name: a.name, price: a.price })),
        lineTotal,
        instructions: (line.instructions || '').trim(),
      });
    }

    const restOrdersCount = state.orders.filter((o) => o.restaurantId === restaurant.id).length;
    const orderNumber = `ORD-${101 + restOrdersCount}`;

    const newOrder = {
      id: orderId,
      restaurantId: restaurant.id,
      tableId: effectiveTable.id,
      tableNumber: effectiveTable.tableNumber,
      sessionId: session.id,
      orderNumber,
      source: 'nfc_guest' as const,
      status: 'new' as const,
      specialInstructions: (parsed.data.specialInstructions || '').trim(),
      createdByName: `NFC Guest (Table ${effectiveTable.tableNumber})`,
      customerFeedback: null,
      customerRating: null,
      items: orderItems,
      subtotal,
      createdAt: now,
      updatedAt: now,
    };

    state.orders.unshift(newOrder);
    effectiveTable.status = 'order_pending';

    db.addNotification(
      restaurant.id,
      'order_new',
      `New NFC Order ${orderNumber} · Table ${effectiveTable.tableNumber}`,
      `${orderItems.reduce((s, i) => s + i.quantity, 0)} items placed via Table ${effectiveTable.tableNumber} NFC menu.`,
    );
    db.save();
    broadcastRestaurantEvent(restaurant.id, 'order_created', { orderId, tableNumber: effectiveTable.tableNumber });

    res.status(201).json({ order: newOrder });
  });

  app.post('/api/public/menu/:slug/:tableNumber/assist', (req: Request, res: Response) => {
    const ip = req.ip || 'unknown';
    if (!checkRateLimit(`assist:${ip}`, 10, 60_000)) {
      res.status(429).json({ error: 'Assistance already requested. Staff are on the way.' });
      return;
    }

    const result = resolveValidatedTable(String(req.params.slug || ''), String(req.params.tableNumber || ''));
    if ('error' in result) {
      res.status(result.status).json({ error: result.error });
      return;
    }

    const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 180) : 'Guest requested table assistance';
    db.addNotification(
      result.restaurant.id,
      'assistance',
      `Assistance Needed · Table ${result.table.tableNumber}`,
      note || 'Guest tapped Call Waiter on the NFC table menu.',
    );
    db.save();
    broadcastRestaurantEvent(result.restaurant.id, 'assistance_requested', {
      tableNumber: result.table.tableNumber,
      note,
    });
    res.json({ ok: true, message: `Waiter notified for Table ${result.table.tableNumber}.` });
  });

  app.post('/api/public/menu/:slug/:tableNumber/feedback', (req: Request, res: Response) => {
    const result = resolveValidatedTable(String(req.params.slug || ''), String(req.params.tableNumber || ''));
    if ('error' in result) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    const rating = Number(req.body?.rating);
    const comment = typeof req.body?.comment === 'string' ? req.body.comment.trim().slice(0, 300) : '';
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      res.status(400).json({ error: 'Please select a rating from 1 to 5 stars.' });
      return;
    }
    const state = db.get();
    const latestOrder = state.orders.find(
      (o) => o.restaurantId === result.restaurant.id && o.tableId === result.table.id,
    );
    if (latestOrder) {
      latestOrder.customerRating = rating;
      latestOrder.customerFeedback = comment;
    }
    db.addNotification(
      result.restaurant.id,
      'feedback',
      `Guest Feedback (${rating}/5) · Table ${result.table.tableNumber}`,
      comment || `Guest rated their experience ${rating} out of 5 stars.`,
    );
    db.save();
    res.json({ ok: true });
  });

  // Guest online menu payment is currently paused (Coming Soon) — bills are settled at the Bill Counter
  app.post('/api/public/menu/:slug/:tableNumber/pay', (_req: Request, res: Response) => {
    res.status(503).json({
      error: 'Online payment from the menu is coming soon. Please pay at the Bill Counter.',
    });
  });
}
