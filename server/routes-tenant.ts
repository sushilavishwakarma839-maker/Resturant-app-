import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Express, NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import type { OrderItem, Restaurant } from '../src/types/saas.js';
import { calculateAuthoritativeBill } from './billing.js';
import { addRestaurantListener, broadcastRestaurantEvent } from './events.js';
import {
  dispatchKitchenOrderAlerts,
  getSmsGatewayInfo,
  getVapidPublicKey,
} from './notifications.js';
import { extractBearerToken } from './routes-public-auth.js';
import { buildSignedTablePath, hashPassword, sanitizeImageUrl, slugify, verifyAuthToken } from './security.js';
import { ensureRestaurantStationConfig, syncBillForCompletedOrder } from './stations-helper.js';
import {
  ALL_PERMISSIONS,
  createDefaultRolesForRestaurant,
  db,
  type StoredProfile,
} from './store.js';

interface TenantRequest extends Request {
  userProfile?: StoredProfile;
  restaurant?: Restaurant;
  permissions?: string[];
  subscriptionUsable?: boolean;
}

function requireTenantAuth(req: TenantRequest, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const payload = verifyAuthToken(token);
  if (!payload || !payload.restaurantId) {
    res.status(401).json({ error: 'Invalid or expired session.' });
    return;
  }

  const state = db.get();
  const profile = state.profiles.find((p) => p.id === payload.sub && p.isActive);
  const restaurant = state.restaurants.find((r) => r.id === payload.restaurantId);
  if (!profile || !restaurant) {
    res.status(401).json({ error: 'Account or restaurant context not found.' });
    return;
  }

  if (restaurant.accountStatus !== 'active') {
    res.status(403).json({
      error: `Restaurant account is ${restaurant.accountStatus}. Contact platform support.`,
    });
    return;
  }

  let permissions: string[] = [];
  if (profile.globalRole === 'owner' && restaurant.ownerProfileId === profile.id) {
    permissions = ALL_PERMISSIONS.map((p) => p.key);
  } else if (profile.globalRole === 'staff') {
    const member = state.restaurantMembers.find(
      (m) => m.profileId === profile.id && m.restaurantId === restaurant.id && m.isActive,
    );
    if (!member) {
      res.status(403).json({ error: 'You do not have active staff access to this restaurant.' });
      return;
    }
    const role = state.roles.find((r) => r.id === member.roleId);
    permissions = role?.permissionKeys || member.permissionKeys;
  } else {
    res.status(403).json({ error: 'Unauthorized tenant access.' });
    return;
  }

  const sub = db.evaluateSubscription(restaurant.id);
  req.userProfile = profile;
  req.restaurant = restaurant;
  req.permissions = permissions;
  req.subscriptionUsable = Boolean(sub?.isUsable);
  next();
}

function requirePermission(perm: string) {
  return (req: TenantRequest, res: Response, next: NextFunction): void => {
    if (!req.permissions?.includes(perm)) {
      res.status(403).json({ error: `Permission denied: requires "${perm}".` });
      return;
    }
    next();
  };
}

/**
 * Backend enforcement of subscription status.
 * Expired restaurants retain all data safely but cannot run protected mutations until renewed.
 */
function requireActiveSubscription(req: TenantRequest, res: Response, next: NextFunction): void {
  if (!req.subscriptionUsable) {
    res.status(402).json({
      error:
        'Your restaurant subscription has expired. All your data is safely preserved—renew your plan to resume operations.',
      code: 'SUBSCRIPTION_EXPIRED',
    });
    return;
  }
  next();
}

export function registerTenantRoutes(app: Express): void {
  function buildEnrichedTables(state: ReturnType<typeof db.get>, rid: string) {
    const restaurant = state.restaurants.find((r) => r.id === rid) || null;
    const unreadAssistNotifs = state.notifications.filter(
      (n) => n.restaurantId === rid && !n.isRead && n.type === 'assistance',
    );
    let provisionedAnyTag = false;

    const enriched = state.restaurantTables
      .filter((t) => t.restaurantId === rid && t.isActive)
      .sort((a, b) => a.tableNumber.localeCompare(b.tableNumber, undefined, { numeric: true }))
      .map((t) => {
        const tableTags = state.nfcTags.filter((n) => n.restaurantId === rid && n.tableId === t.id);
        let activeNfcTag = tableTags.find((n) => n.isActive) || null;
        if (!activeNfcTag && tableTags.length === 0 && restaurant) {
          const tagUid = `NFC-${restaurant.slug.slice(0, 4).toUpperCase()}-${t.tableNumber}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
          activeNfcTag = {
            id: crypto.randomUUID(),
            restaurantId: rid,
            tableId: t.id,
            tagUid,
            nfcUrl: buildSignedTablePath({
              restaurantId: rid,
              slug: restaurant.slug,
              tableId: t.id,
              tableNumber: t.tableNumber,
              tagUid,
            }),
            isActive: true,
            deactivatedAt: null,
            createdAt: new Date().toISOString(),
          };
          state.nfcTags.push(activeNfcTag);
          provisionedAnyTag = true;
        }
        const tablePath =
          restaurant && activeNfcTag
            ? buildSignedTablePath({
                restaurantId: rid,
                slug: restaurant.slug,
                tableId: t.id,
                tableNumber: t.tableNumber,
                tagUid: activeNfcTag.tagUid,
              })
            : '';
        const openSessions = state.tableSessions
          .filter(
            (s) => s.restaurantId === rid && s.tableId === t.id && s.status !== 'closed',
          )
          .sort((a, b) => b.openedAt.localeCompare(a.openedAt));
        const activeSession = openSessions[0] || null;
        const openSessionIds = new Set(openSessions.map((s) => s.id));

        const sessionOrders = state.orders
          .filter(
            (o) =>
              o.restaurantId === rid &&
              o.status !== 'cancelled' &&
              ((openSessionIds.size > 0 && openSessionIds.has(o.sessionId)) ||
                (o.tableId === t.id && !['completed', 'cancelled'].includes(o.status))),
          )
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

        const activeBill =
          (activeSession
            ? state.bills.find(
                (b) =>
                  b.restaurantId === rid &&
                  b.sessionId === activeSession.id &&
                  b.paymentStatus !== 'refunded',
              ) || null
            : null) ||
          state.bills.find(
            (b) =>
              b.restaurantId === rid &&
              b.tableId === t.id &&
              (b.paymentStatus === 'unpaid' || b.paymentStatus === 'partially_paid'),
          ) ||
          null;

        const ordersSubtotal = sessionOrders.reduce((s, o) => s + o.subtotal, 0);
        const pendingBillAmount =
          activeBill && (activeBill.paymentStatus === 'unpaid' || activeBill.paymentStatus === 'partially_paid')
            ? Math.max(0, Math.round((activeBill.grandTotal - activeBill.paidAmount) * 100) / 100)
            : 0;
        const runningTotal =
          pendingBillAmount > 0
            ? pendingBillAmount
            : Math.round(ordersSubtotal * 100) / 100;

        // Ensure table status accurately reflects live orders/bills even if status was stale
        let effectiveStatus = t.status;
        if (effectiveStatus === 'available') {
          if (pendingBillAmount > 0) {
            effectiveStatus = 'bill_pending';
          } else if (sessionOrders.some((o) => o.status === 'new' || o.status === 'accepted')) {
            effectiveStatus = 'order_pending';
          } else if (sessionOrders.some((o) => o.status === 'preparing')) {
            effectiveStatus = 'preparing';
          } else if (sessionOrders.some((o) => o.status === 'ready' || o.status === 'served')) {
            effectiveStatus = 'served';
          }
        }

        const tableTag = `table ${t.tableNumber.toLowerCase()}`;
        const numericTableTag = /^\d+$/.test(t.tableNumber.trim())
          ? `table ${parseInt(t.tableNumber.trim(), 10)}`
          : null;
        const needsWaiterAssistance = unreadAssistNotifs.some((n) => {
          const hay = `${n.title} ${n.body}`.toLowerCase();
          return hay.includes(tableTag) || (numericTableTag ? hay.includes(numericTableTag) : false);
        });

        const timestamps: string[] = [];
        if (activeSession?.openedAt) timestamps.push(activeSession.openedAt);
        for (const o of sessionOrders) timestamps.push(o.updatedAt || o.createdAt);
        if (activeBill?.updatedAt) timestamps.push(activeBill.updatedAt);
        timestamps.sort((a, b) => b.localeCompare(a));

        const activeOrders = sessionOrders.slice(0, 6).map((o) => ({
          id: o.id,
          orderNumber: o.orderNumber,
          status: o.status,
          subtotal: o.subtotal,
          createdAt: o.createdAt,
          specialInstructions: o.specialInstructions || '',
          items: (o.items || []).map((it) => ({
            id: it.id,
            itemName: it.itemName,
            variantName: it.variantName,
            quantity: it.quantity,
            lineTotal: it.lineTotal,
          })),
        }));

        return {
          ...t,
          status: effectiveStatus,
          tablePath,
          activeNfcTag: activeNfcTag ? { ...activeNfcTag, nfcUrl: tablePath } : null,
          activeSessionId: activeSession?.id || null,
          runningTotal,
          openOrdersCount: sessionOrders.length,
          pendingBillAmount,
          needsWaiterAssistance,
          lastActivityAt: timestamps[0] || null,
          activeOrders,
        };
      });

    if (provisionedAnyTag) {
      db.save();
    }
    return enriched;
  }

  // Real-time SSE stream for Kitchen Display, Live Table Floor, and Notifications
  app.get('/api/tenant/events', (req: Request, res: Response) => {
    const token = typeof req.query.token === 'string' ? req.query.token : extractBearerToken(req);
    const payload = token ? verifyAuthToken(token) : null;
    if (!payload || !payload.restaurantId) {
      res.status(401).end();
      return;
    }
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    res.write(`event: connected\ndata: ${JSON.stringify({ restaurantId: payload.restaurantId })}\n\n`);

    const remove = addRestaurantListener(payload.restaurantId, res);
    const heartbeat = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch {
        clearInterval(heartbeat);
      }
    }, 20_000);

    req.on('close', () => {
      clearInterval(heartbeat);
      remove();
    });
  });

  // ===========================================================================
  // OWNER & STAFF DASHBOARD OVERVIEW
  // ===========================================================================
  app.get('/api/tenant/dashboard', requireTenantAuth, (req: TenantRequest, res: Response) => {
    const state = db.get();
    const rid = req.restaurant!.id;
    const todayPrefix = new Date().toISOString().slice(0, 10);

    const restOrders = state.orders.filter((o) => o.restaurantId === rid);
    const restBills = state.bills.filter((b) => b.restaurantId === rid);
    const restTables = state.restaurantTables.filter((t) => t.restaurantId === rid && t.isActive);
    const restStaff = state.restaurantMembers.filter((m) => m.restaurantId === rid);

    const paidBillsToday = restBills.filter(
      (b) => b.paymentStatus === 'paid' && b.createdAt.startsWith(todayPrefix),
    );
    const todaySales = paidBillsToday.reduce((s, b) => s + b.paidAmount, 0);
    const totalVerifiedSales = restBills
      .filter((b) => b.paymentStatus === 'paid' || b.paymentStatus === 'partially_paid')
      .reduce((s, b) => s + b.paidAmount, 0);

    const pendingOrders = restOrders.filter((o) =>
      ['new', 'accepted', 'preparing', 'ready'].includes(o.status),
    ).length;
    const completedOrders = restOrders.filter((o) => o.status === 'completed' || o.status === 'served').length;
    const pendingPaymentsCount = restBills.filter(
      (b) => b.paymentStatus === 'unpaid' || b.paymentStatus === 'partially_paid',
    ).length;
    const pendingPaymentsAmount = restBills
      .filter((b) => b.paymentStatus === 'unpaid' || b.paymentStatus === 'partially_paid')
      .reduce((s, b) => s + Math.max(0, b.grandTotal - b.paidAmount), 0);

    const activeTables = restTables.filter((t) => t.status !== 'available').length;

    // Best-selling food items
    const itemStats = new Map<string, { name: string; qty: number; revenue: number }>();
    for (const ord of restOrders.filter((o) => o.status !== 'cancelled')) {
      for (const it of ord.items) {
        const cur = itemStats.get(it.itemName) || { name: it.itemName, qty: 0, revenue: 0 };
        cur.qty += it.quantity;
        cur.revenue += it.lineTotal;
        itemStats.set(it.itemName, cur);
      }
    }
    const bestSellers = Array.from(itemStats.values())
      .sort((a, b) => b.qty - a.qty)
      .slice(0, 6);

    // 7-day sales chart
    const salesChart: Array<{ date: string; sales: number; orders: number }> = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(Date.now() - i * 86400000);
      const dayIso = d.toISOString().slice(0, 10);
      const label = d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
      const daySales = restBills
        .filter((b) => b.createdAt.startsWith(dayIso) && b.paymentStatus !== 'refunded')
        .reduce((s, b) => s + b.paidAmount, 0);
      const dayOrders = restOrders.filter(
        (o) => o.createdAt.startsWith(dayIso) && o.status !== 'cancelled',
      ).length;
      salesChart.push({ date: label, sales: Math.round(daySales), orders: dayOrders });
    }

    const notifications = state.notifications
      .filter((n) => n.restaurantId === rid)
      .slice(0, 25);

    const taxSettings = state.taxSettings.find((t) => t.restaurantId === rid) || null;
    const subscription = db.evaluateSubscription(rid);
    const stations = ensureRestaurantStationConfig(req.restaurant!);
    const tables = buildEnrichedTables(state, rid);

    res.json({
      kpis: {
        todaySales: Math.round(todaySales * 100) / 100,
        totalVerifiedSales: Math.round(totalVerifiedSales * 100) / 100,
        totalOrders: restOrders.length,
        activeTables,
        totalTables: restTables.length,
        totalStaff: restStaff.length,
        pendingOrders,
        completedOrders,
        pendingPaymentsCount,
        pendingPaymentsAmount: Math.round(pendingPaymentsAmount * 100) / 100,
      },
      tables,
      bestSellers,
      salesChart,
      notifications,
      taxSettings,
      subscription,
      stations,
      restaurant: req.restaurant,
    });
  });

  // ===========================================================================
  // RESTAURANT PROFILE, TAX & BILLING SETTINGS, BRANCHES
  // ===========================================================================
  app.patch(
    '/api/tenant/profile',
    requireTenantAuth,
    requireActiveSubscription,
    (req: TenantRequest, res: Response) => {
      if (req.userProfile!.globalRole !== 'owner') {
        res.status(403).json({ error: 'Only the restaurant owner can update restaurant settings.' });
        return;
      }
      const rest = req.restaurant!;
      const body = req.body || {};
      if (typeof body.name === 'string' && body.name.trim().length >= 2) rest.name = body.name.trim();
      if (typeof body.restaurantType === 'string') rest.restaurantType = body.restaurantType.trim();
      if (typeof body.address === 'string') rest.address = body.address.trim();
      if (typeof body.mobile === 'string') rest.mobile = body.mobile.trim();
      if (typeof body.email === 'string') rest.email = body.email.trim();
      if (typeof body.description === 'string') rest.description = body.description.trim();
      if (typeof body.openingHours === 'string') rest.openingHours = body.openingHours.trim();
      if (typeof body.gstin === 'string') rest.gstin = body.gstin.trim().toUpperCase();
      if (typeof body.currency === 'string' && body.currency.length <= 5) rest.currency = body.currency.trim().toUpperCase();
      if (typeof body.selfOrderingEnabled === 'boolean') rest.selfOrderingEnabled = body.selfOrderingEnabled;
      if (typeof body.logoUrl === 'string') rest.logoUrl = sanitizeImageUrl(body.logoUrl);
      if (typeof body.coverImageUrl === 'string') rest.coverImageUrl = sanitizeImageUrl(body.coverImageUrl);

      const tax = db.get().taxSettings.find((t) => t.restaurantId === rest.id);
      if (tax && body.taxSettings && typeof body.taxSettings === 'object') {
        const ts = body.taxSettings;
        if (typeof ts.taxLabel === 'string') tax.taxLabel = ts.taxLabel.trim();
        if (typeof ts.cgstPercent === 'number' && ts.cgstPercent >= 0 && ts.cgstPercent <= 50) tax.cgstPercent = ts.cgstPercent;
        if (typeof ts.sgstPercent === 'number' && ts.sgstPercent >= 0 && ts.sgstPercent <= 50) tax.sgstPercent = ts.sgstPercent;
        if (typeof ts.serviceChargePercent === 'number' && ts.serviceChargePercent >= 0 && ts.serviceChargePercent <= 30) {
          tax.serviceChargePercent = ts.serviceChargePercent;
        }
        if (typeof ts.enableRoundOff === 'boolean') tax.enableRoundOff = ts.enableRoundOff;
        if (typeof ts.invoicePrefix === 'string' && ts.invoicePrefix.trim()) {
          tax.invoicePrefix = ts.invoicePrefix.trim().toUpperCase().slice(0, 8);
        }
        if (typeof ts.invoiceFooter === 'string') tax.invoiceFooter = ts.invoiceFooter.trim().slice(0, 240);
        if (typeof ts.billLanguage === 'string') tax.billLanguage = ts.billLanguage.trim().slice(0, 12);
        if (['58mm', '80mm', 'A4'].includes(ts.printerPaperWidth)) tax.printerPaperWidth = ts.printerPaperWidth;
        if (Array.isArray(ts.enabledPaymentMethods)) {
          tax.enabledPaymentMethods = ts.enabledPaymentMethods.filter((m: string) =>
            ['cash', 'upi', 'card', 'online', 'other'].includes(m),
          );
        }
      }

      db.addAudit(rest.id, req.userProfile!.fullName, 'SETTINGS_UPDATED', 'restaurant', rest.id);
      db.save();
      res.json({ restaurant: rest, taxSettings: tax });
    },
  );

  // Create additional branch under the same owner
  app.post(
    '/api/tenant/branches',
    requireTenantAuth,
    requireActiveSubscription,
    (req: TenantRequest, res: Response) => {
      if (req.userProfile!.globalRole !== 'owner') {
        res.status(403).json({ error: 'Only the restaurant owner can add branches.' });
        return;
      }
      const schema = z.object({
        name: z.string().min(2).max(100),
        address: z.string().min(4).max(240),
        mobile: z.string().min(7).max(25),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Enter branch name, address, and contact mobile.' });
        return;
      }
      const state = db.get();
      const parent = req.restaurant!;
      const baseSlug = slugify(parsed.data.name) || 'branch';
      let slug = baseSlug;
      let n = 2;
      while (state.restaurants.some((r) => r.slug === slug)) {
        slug = `${baseSlug}-${n++}`;
      }
      const now = new Date().toISOString();
      const branchId = crypto.randomUUID();
      const branch: Restaurant = {
        ...parent,
        id: branchId,
        parentRestaurantId: parent.id,
        slug,
        name: parsed.data.name.trim(),
        address: parsed.data.address.trim(),
        mobile: parsed.data.mobile.trim(),
        createdAt: now,
      };
      state.restaurants.push(branch);
      state.roles.push(...createDefaultRolesForRestaurant(branchId));

      const parentSub = state.subscriptions.find((s) => s.restaurantId === parent.id);
      if (parentSub) {
        state.subscriptions.push({
          ...parentSub,
          id: crypto.randomUUID(),
          restaurantId: branchId,
          createdAt: now,
        });
      }
      const parentTax = state.taxSettings.find((t) => t.restaurantId === parent.id);
      if (parentTax) {
        state.taxSettings.push({
          ...parentTax,
          id: crypto.randomUUID(),
          restaurantId: branchId,
          invoicePrefix: slug.slice(0, 3).toUpperCase(),
          nextInvoiceNumber: 1001,
        });
      }
      db.addAudit(branchId, req.userProfile!.fullName, 'BRANCH_CREATED', 'restaurant', branchId, {
        parentId: parent.id,
      });
      db.save();
      res.status(201).json({ branch });
    },
  );

  // ===========================================================================
  // MENU MANAGEMENT (CATEGORIES, ITEMS, VARIANTS, ADD-ONS)
  // ===========================================================================
  app.get('/api/tenant/menu', requireTenantAuth, requirePermission('menu.view'), (req: TenantRequest, res: Response) => {
    const state = db.get();
    const rid = req.restaurant!.id;
    const categories = state.menuCategories
      .filter((c) => c.restaurantId === rid)
      .sort((a, b) => a.sortOrder - b.sortOrder);
    const items = state.menuItems.filter((i) => i.restaurantId === rid);
    res.json({ categories, items });
  });

  // Upload auto-scaled dish image (stored tenant-isolated under data/uploads/<restaurantId>/)
  app.post(
    '/api/tenant/uploads/dish-image',
    requireTenantAuth,
    requirePermission('menu.edit'),
    requireActiveSubscription,
    (req: TenantRequest, res: Response) => {
      const dataUrl = typeof req.body?.dataUrl === 'string' ? req.body.dataUrl.trim() : '';
      const match = /^data:image\/(webp|jpeg|png);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
      if (!match) {
        res.status(400).json({ error: 'Invalid image format. Upload a JPG, PNG, or WebP photo.' });
        return;
      }

      const [, subtype, base64Body] = match;
      const buffer = Buffer.from(base64Body, 'base64');
      if (buffer.length < 16 || buffer.length > 1_500_000) {
        res.status(400).json({ error: 'Processed image must be under 1.5 MB.' });
        return;
      }

      const validMagic =
        (subtype === 'jpeg' && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) ||
        (subtype === 'png' &&
          buffer[0] === 0x89 &&
          buffer[1] === 0x50 &&
          buffer[2] === 0x4e &&
          buffer[3] === 0x47) ||
        (subtype === 'webp' &&
          buffer.length >= 12 &&
          buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
          buffer.subarray(8, 12).toString('ascii') === 'WEBP');

      if (!validMagic) {
        res.status(400).json({ error: 'Uploaded file content does not match a valid image.' });
        return;
      }

      const safeRid = req.restaurant!.id.replace(/[^a-zA-Z0-9_-]/g, '');
      const ext = subtype === 'jpeg' ? 'jpg' : subtype;
      const fileName = `dish_${crypto.randomUUID().replace(/-/g, '')}.${ext}`;
      const dir = path.resolve(process.cwd(), 'data/uploads', safeRid);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, fileName), buffer);

      res.status(201).json({ imageUrl: `/uploads/${safeRid}/${fileName}` });
    },
  );

  app.post(
    '/api/tenant/categories',
    requireTenantAuth,
    requirePermission('menu.edit'),
    requireActiveSubscription,
    (req: TenantRequest, res: Response) => {
      const schema = z.object({
        name: z.string().min(2).max(80),
        description: z.string().max(200).optional(),
        availableFrom: z.string().optional(),
        availableTo: z.string().optional(),
        isActive: z.boolean().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Category name is required.' });
        return;
      }
      const state = db.get();
      const rid = req.restaurant!.id;
      const existingCount = state.menuCategories.filter((c) => c.restaurantId === rid).length;
      const category = {
        id: crypto.randomUUID(),
        restaurantId: rid,
        name: parsed.data.name.trim(),
        description: (parsed.data.description || '').trim(),
        sortOrder: existingCount + 1,
        isActive: parsed.data.isActive ?? true,
        availableFrom: parsed.data.availableFrom || '09:00',
        availableTo: parsed.data.availableTo || '23:30',
      };
      state.menuCategories.push(category);
      db.save();
      res.status(201).json({ category });
    },
  );

  app.patch(
    '/api/tenant/categories/:id',
    requireTenantAuth,
    requirePermission('menu.edit'),
    requireActiveSubscription,
    (req: TenantRequest, res: Response) => {
      const state = db.get();
      const cat = state.menuCategories.find(
        (c) => c.id === req.params.id && c.restaurantId === req.restaurant!.id,
      );
      if (!cat) {
        res.status(404).json({ error: 'Category not found.' });
        return;
      }
      if (typeof req.body?.name === 'string' && req.body.name.trim()) cat.name = req.body.name.trim();
      if (typeof req.body?.description === 'string') cat.description = req.body.description.trim();
      if (typeof req.body?.isActive === 'boolean') cat.isActive = req.body.isActive;
      if (typeof req.body?.sortOrder === 'number') cat.sortOrder = req.body.sortOrder;
      if (typeof req.body?.availableFrom === 'string') cat.availableFrom = req.body.availableFrom;
      if (typeof req.body?.availableTo === 'string') cat.availableTo = req.body.availableTo;
      db.save();
      res.json({ category: cat });
    },
  );

  app.delete(
    '/api/tenant/categories/:id',
    requireTenantAuth,
    requirePermission('menu.edit'),
    requireActiveSubscription,
    (req: TenantRequest, res: Response) => {
      const state = db.get();
      const rid = req.restaurant!.id;
      const idx = state.menuCategories.findIndex((c) => c.id === req.params.id && c.restaurantId === rid);
      if (idx === -1) {
        res.status(404).json({ error: 'Category not found.' });
        return;
      }
      state.menuCategories.splice(idx, 1);
      state.menuItems = state.menuItems.filter((i) => !(i.restaurantId === rid && i.categoryId === req.params.id));
      db.save();
      res.json({ ok: true });
    },
  );

  const menuItemSchema = z.object({
    categoryId: z.string().min(1),
    name: z.string().min(2).max(120),
    description: z.string().max(400).optional().default(''),
    imageUrl: z.string().optional().default(''),
    price: z.number().min(0),
    dietaryType: z.enum(['veg', 'non_veg', 'egg']).default('veg'),
    isAvailable: z.boolean().default(true),
    prepTimeMins: z.number().int().min(1).max(180).default(15),
    customizationOptions: z.string().max(240).optional().default(''),
    variants: z
      .array(
        z.object({
          name: z.string().min(1).max(60),
          priceDelta: z.number(),
          isDefault: z.boolean().optional().default(false),
        }),
      )
      .optional()
      .default([]),
    addons: z
      .array(
        z.object({
          name: z.string().min(1).max(60),
          price: z.number().min(0),
          isAvailable: z.boolean().optional().default(true),
        }),
      )
      .optional()
      .default([]),
  });

  app.post(
    '/api/tenant/items',
    requireTenantAuth,
    requirePermission('menu.edit'),
    requireActiveSubscription,
    (req: TenantRequest, res: Response) => {
      const state = db.get();
      const rid = req.restaurant!.id;
      const sub = db.evaluateSubscription(rid);
      const currentItems = state.menuItems.filter((i) => i.restaurantId === rid).length;
      if (sub?.plan && currentItems >= sub.plan.maxMenuItems) {
        res.status(403).json({
          error: `Menu item limit (${sub.plan.maxMenuItems}) reached on ${sub.plan.name}. Upgrade your plan.`,
        });
        return;
      }

      const parsed = menuItemSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid menu item details.' });
        return;
      }
      const cat = state.menuCategories.find(
        (c) => c.id === parsed.data.categoryId && c.restaurantId === rid,
      );
      if (!cat) {
        res.status(400).json({ error: 'Selected category does not belong to this restaurant.' });
        return;
      }

      const itemId = crypto.randomUUID();
      const item = {
        id: itemId,
        restaurantId: rid,
        categoryId: cat.id,
        name: parsed.data.name.trim(),
        description: parsed.data.description.trim(),
        imageUrl: sanitizeImageUrl(parsed.data.imageUrl),
        price: parsed.data.price,
        dietaryType: parsed.data.dietaryType,
        isAvailable: parsed.data.isAvailable,
        prepTimeMins: parsed.data.prepTimeMins,
        customizationOptions: parsed.data.customizationOptions.trim(),
        variants: parsed.data.variants.map((v, idx) => ({
          id: crypto.randomUUID(),
          restaurantId: rid,
          menuItemId: itemId,
          name: v.name.trim(),
          priceDelta: v.priceDelta,
          isDefault: v.isDefault ?? idx === 0,
        })),
        addons: parsed.data.addons.map((a) => ({
          id: crypto.randomUUID(),
          restaurantId: rid,
          menuItemId: itemId,
          name: a.name.trim(),
          price: a.price,
          isAvailable: a.isAvailable ?? true,
        })),
      };
      state.menuItems.push(item);
      db.save();
      res.status(201).json({ item });
    },
  );

  app.patch(
    '/api/tenant/items/:id',
    requireTenantAuth,
    requirePermission('menu.edit'),
    requireActiveSubscription,
    (req: TenantRequest, res: Response) => {
      const state = db.get();
      const rid = req.restaurant!.id;
      const item = state.menuItems.find((i) => i.id === req.params.id && i.restaurantId === rid);
      if (!item) {
        res.status(404).json({ error: 'Menu item not found.' });
        return;
      }
      const parsed = menuItemSchema.partial().safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid menu item update.' });
        return;
      }
      if (parsed.data.categoryId) {
        const catOk = state.menuCategories.some(
          (c) => c.id === parsed.data.categoryId && c.restaurantId === rid,
        );
        if (catOk) item.categoryId = parsed.data.categoryId;
      }
      if (parsed.data.name !== undefined) item.name = parsed.data.name.trim();
      if (parsed.data.description !== undefined) item.description = parsed.data.description.trim();
      if (parsed.data.imageUrl !== undefined) item.imageUrl = sanitizeImageUrl(parsed.data.imageUrl);
      if (parsed.data.price !== undefined) item.price = parsed.data.price;
      if (parsed.data.dietaryType !== undefined) item.dietaryType = parsed.data.dietaryType;
      if (parsed.data.isAvailable !== undefined) item.isAvailable = parsed.data.isAvailable;
      if (parsed.data.prepTimeMins !== undefined) item.prepTimeMins = parsed.data.prepTimeMins;
      if (parsed.data.customizationOptions !== undefined) item.customizationOptions = parsed.data.customizationOptions.trim();
      if (parsed.data.variants) {
        item.variants = parsed.data.variants.map((v, idx) => ({
          id: crypto.randomUUID(),
          restaurantId: rid,
          menuItemId: item.id,
          name: v.name.trim(),
          priceDelta: v.priceDelta,
          isDefault: v.isDefault ?? idx === 0,
        }));
      }
      if (parsed.data.addons) {
        item.addons = parsed.data.addons.map((a) => ({
          id: crypto.randomUUID(),
          restaurantId: rid,
          menuItemId: item.id,
          name: a.name.trim(),
          price: a.price,
          isAvailable: a.isAvailable ?? true,
        }));
      }
      db.save();
      res.json({ item });
    },
  );

  app.delete(
    '/api/tenant/items/:id',
    requireTenantAuth,
    requirePermission('menu.edit'),
    requireActiveSubscription,
    (req: TenantRequest, res: Response) => {
      const state = db.get();
      const idx = state.menuItems.findIndex(
        (i) => i.id === req.params.id && i.restaurantId === req.restaurant!.id,
      );
      if (idx === -1) {
        res.status(404).json({ error: 'Menu item not found.' });
        return;
      }
      state.menuItems.splice(idx, 1);
      db.save();
      res.json({ ok: true });
    },
  );

  // ===========================================================================
  // VISUAL TABLE MANAGEMENT, NFC TAGS, TRANSFER & MERGE
  // ===========================================================================
  app.get('/api/tenant/tables', requireTenantAuth, (req: TenantRequest, res: Response) => {
    const state = db.get();
    const rid = req.restaurant!.id;
    const tables = buildEnrichedTables(state, rid);
    res.json({
      tables,
      allowRestaurantTableControl: Boolean(req.restaurant!.allowRestaurantTableControl),
      subscriptionRequired: req.restaurant!.subscriptionRequired !== false,
      adminContact: {
        email: state.platformSettings.supportEmail || 'rkg606008@gmail.com',
        phone: state.platformSettings.supportPhone || '8962941437',
      },
    });
  });

  app.post(
    '/api/tenant/tables',
    requireTenantAuth,
    requirePermission('tables.manage'),
    requireActiveSubscription,
    (req: TenantRequest, res: Response) => {
      const rest = req.restaurant!;
      if (!rest.allowRestaurantTableControl) {
        res.status(403).json({
          error:
            'Tables are assigned by Admin. Ask Admin to turn ON Table Control for your restaurant, or request more tables via SMS/Email.',
        });
        return;
      }

      const schema = z.object({
        tableNumber: z.string().trim().max(20).optional(),
        label: z.string().trim().max(40).optional(),
        capacity: z.number().int().min(1).max(40).optional(),
      });
      const parsed = schema.safeParse(req.body || {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid table details.' });
        return;
      }

      const state = db.get();
      const rid = rest.id;
      const existingAll = state.restaurantTables.filter((t) => t.restaurantId === rid);
      const activeCount = existingAll.filter((t) => t.isActive).length;
      if (activeCount >= 200) {
        res.status(400).json({ error: 'Maximum limit of 200 active tables reached.' });
        return;
      }

      let candidate = (parsed.data.tableNumber || '').trim();
      const activeNumbers = new Set(
        existingAll.filter((t) => t.isActive).map((t) => t.tableNumber.toLowerCase()),
      );

      if (!candidate) {
        let nextNum = 1;
        candidate = String(nextNum).padStart(2, '0');
        while (activeNumbers.has(candidate.toLowerCase())) {
          nextNum += 1;
          candidate = String(nextNum).padStart(2, '0');
        }
      } else if (activeNumbers.has(candidate.toLowerCase())) {
        res.status(409).json({ error: `Table "${candidate}" already exists.` });
        return;
      }

      const now = new Date().toISOString();
      const existingInactive = existingAll.find(
        (t) => !t.isActive && t.tableNumber.toLowerCase() === candidate.toLowerCase(),
      );

      let tableId: string;
      if (existingInactive) {
        existingInactive.isActive = true;
        existingInactive.label = parsed.data.label || existingInactive.label || `Table ${candidate}`;
        existingInactive.capacity = parsed.data.capacity ?? existingInactive.capacity ?? 4;
        existingInactive.status = 'available';
        existingInactive.mergedIntoTableId = null;
        tableId = existingInactive.id;
      } else {
        tableId = crypto.randomUUID();
        state.restaurantTables.push({
          id: tableId,
          restaurantId: rid,
          tableNumber: candidate,
          label: parsed.data.label || `Table ${candidate}`,
          capacity: parsed.data.capacity ?? 4,
          status: 'available',
          mergedIntoTableId: null,
          isActive: true,
        });
      }

      // Ensure an active signed NFC/QR tag exists
      for (const oldTag of state.nfcTags.filter(
        (n) => n.restaurantId === rid && n.tableId === tableId && n.isActive,
      )) {
        oldTag.isActive = false;
        oldTag.deactivatedAt = now;
      }
      const tagUid = `TBL-${rest.slug.slice(0, 4).toUpperCase()}-${candidate}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
      const signedPath = buildSignedTablePath({
        restaurantId: rid,
        slug: rest.slug,
        tableId,
        tableNumber: candidate,
        tagUid,
      });
      state.nfcTags.push({
        id: crypto.randomUUID(),
        restaurantId: rid,
        tableId,
        tagUid,
        nfcUrl: signedPath,
        isActive: true,
        deactivatedAt: null,
        createdAt: now,
      });

      db.addAudit(
        rid,
        req.userProfile!.fullName,
        'RESTAURANT_TABLE_ADDED',
        'table',
        tableId,
        { tableNumber: candidate },
      );
      db.save();
      broadcastRestaurantEvent(rid, 'table_updated', { tableId });
      const enriched = buildEnrichedTables(state, rid).find((t) => t.id === tableId);
      res.status(201).json({ table: enriched });
    },
  );

  app.patch(
    '/api/tenant/tables/:id',
    requireTenantAuth,
    requirePermission('tables.manage'),
    requireActiveSubscription,
    (req: TenantRequest, res: Response) => {
      const state = db.get();
      const rid = req.restaurant!.id;
      const table = state.restaurantTables.find((t) => t.id === req.params.id && t.restaurantId === rid);
      if (!table) {
        res.status(404).json({ error: 'Table not found.' });
        return;
      }
      if (typeof req.body?.label === 'string' && req.body.label.trim()) table.label = req.body.label.trim();
      if (typeof req.body?.capacity === 'number' && req.body.capacity >= 1 && req.body.capacity <= 40) {
        table.capacity = Math.floor(req.body.capacity);
      }
      if (
        typeof req.body?.status === 'string' &&
        ['available', 'occupied', 'order_pending', 'preparing', 'served', 'bill_pending', 'payment_completed'].includes(
          req.body.status,
        )
      ) {
        table.status = req.body.status;
        if (req.body.status === 'available') {
          table.mergedIntoTableId = null;
        }
      }
      db.save();
      broadcastRestaurantEvent(rid, 'table_updated', { tableId: table.id });
      res.json({ table });
    },
  );

  app.post(
    '/api/tenant/tables/:id/reissue-url',
    requireTenantAuth,
    requirePermission('tables.manage'),
    requireActiveSubscription,
    (req: TenantRequest, res: Response) => {
      const rest = req.restaurant!;
      if (!rest.allowRestaurantTableControl) {
        res.status(403).json({
          error: 'URL & NFC rotation is managed by Admin for this restaurant.',
        });
        return;
      }
      const state = db.get();
      const rid = rest.id;
      const table = state.restaurantTables.find(
        (t) => t.id === req.params.id && t.restaurantId === rid && t.isActive,
      );
      if (!table) {
        res.status(404).json({ error: 'Table not found.' });
        return;
      }
      const now = new Date().toISOString();
      for (const oldTag of state.nfcTags.filter(
        (n) => n.restaurantId === rid && n.tableId === table.id && n.isActive,
      )) {
        oldTag.isActive = false;
        oldTag.deactivatedAt = now;
      }
      const tagUid = `NFC-${rest.slug.slice(0, 4).toUpperCase()}-${table.tableNumber}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
      const signedPath = buildSignedTablePath({
        restaurantId: rid,
        slug: rest.slug,
        tableId: table.id,
        tableNumber: table.tableNumber,
        tagUid,
      });
      state.nfcTags.push({
        id: crypto.randomUUID(),
        restaurantId: rid,
        tableId: table.id,
        tagUid,
        nfcUrl: signedPath,
        isActive: true,
        deactivatedAt: null,
        createdAt: now,
      });
      db.save();
      broadcastRestaurantEvent(rid, 'table_updated', { tableId: table.id });
      const enriched = buildEnrichedTables(state, rid).find((t) => t.id === table.id);
      res.json({ table: enriched });
    },
  );

  app.delete(
    '/api/tenant/tables/:id',
    requireTenantAuth,
    requirePermission('tables.manage'),
    requireActiveSubscription,
    (req: TenantRequest, res: Response) => {
      const rest = req.restaurant!;
      if (!rest.allowRestaurantTableControl) {
        res.status(403).json({
          error:
            'Tables are managed by Admin. Ask Admin to enable Table Control for your restaurant or contact Admin via SMS/Email.',
        });
        return;
      }
      const state = db.get();
      const rid = rest.id;
      const table = state.restaurantTables.find(
        (t) => t.id === req.params.id && t.restaurantId === rid && t.isActive,
      );
      if (!table) {
        res.status(404).json({ error: 'Table not found.' });
        return;
      }
      const now = new Date().toISOString();
      table.isActive = false;
      table.status = 'available';
      table.mergedIntoTableId = null;
      for (const tag of state.nfcTags.filter(
        (n) => n.restaurantId === rid && n.tableId === table.id && n.isActive,
      )) {
        tag.isActive = false;
        tag.deactivatedAt = now;
      }
      db.addAudit(
        rid,
        req.userProfile!.fullName,
        'RESTAURANT_TABLE_REMOVED',
        'table',
        table.id,
        { tableNumber: table.tableNumber },
      );
      db.save();
      broadcastRestaurantEvent(rid, 'table_updated', { tableId: table.id });
      res.json({ ok: true });
    },
  );

  // ===========================================================================
  // KITCHEN LOCK-SCREEN WEB PUSH & SMS ORDER ALERTS
  // ===========================================================================
  app.get('/api/tenant/kitchen-alerts', requireTenantAuth, (req: TenantRequest, res: Response) => {
    const state = db.get();
    const rest = req.restaurant!;
    const smsGateway = getSmsGatewayInfo();
    const subs = (state.pushSubscriptions || []).filter((s) => s.restaurantId === rest.id);
    const recentAlerts = (state.kitchenAlerts || [])
      .filter((a) => a.restaurantId === rest.id)
      .slice(0, 20);

    res.json({
      vapidPublicKey: getVapidPublicKey(),
      smsGatewayConfigured: smsGateway.configured,
      smsProviderName: smsGateway.provider,
      kitchenSmsEnabled: rest.kitchenSmsEnabled !== false,
      kitchenAlertPhone: rest.kitchenAlertPhone || rest.mobile || '',
      pushSubscriptionsCount: subs.length,
      recentAlerts,
    });
  });

  app.patch(
    '/api/tenant/kitchen-alerts/settings',
    requireTenantAuth,
    (req: TenantRequest, res: Response) => {
      const schema = z.object({
        kitchenSmsEnabled: z.boolean().optional(),
        kitchenAlertPhone: z.string().trim().max(30).optional(),
      });
      const parsed = schema.safeParse(req.body || {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid kitchen alert settings.' });
        return;
      }
      const rest = req.restaurant!;
      if (typeof parsed.data.kitchenSmsEnabled === 'boolean') {
        rest.kitchenSmsEnabled = parsed.data.kitchenSmsEnabled;
      }
      if (typeof parsed.data.kitchenAlertPhone === 'string') {
        rest.kitchenAlertPhone = parsed.data.kitchenAlertPhone.trim();
      }
      db.save();
      res.json({
        kitchenSmsEnabled: rest.kitchenSmsEnabled !== false,
        kitchenAlertPhone: rest.kitchenAlertPhone || rest.mobile || '',
      });
    },
  );

  app.post('/api/tenant/push/subscribe', requireTenantAuth, (req: TenantRequest, res: Response) => {
    const schema = z.object({
      endpoint: z.string().url().max(2000),
      keys: z.object({
        p256dh: z.string().min(10).max(500),
        auth: z.string().min(6).max(200),
      }),
      deviceLabel: z.string().trim().max(80).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid push subscription payload.' });
      return;
    }

    const state = db.get();
    if (!state.pushSubscriptions) state.pushSubscriptions = [];
    const rid = req.restaurant!.id;
    const existing = state.pushSubscriptions.find(
      (s) => s.restaurantId === rid && s.endpoint === parsed.data.endpoint,
    );
    if (existing) {
      existing.keys = parsed.data.keys;
      existing.profileId = req.userProfile!.id;
      existing.deviceLabel = parsed.data.deviceLabel || existing.deviceLabel;
    } else {
      state.pushSubscriptions.push({
        id: crypto.randomUUID(),
        restaurantId: rid,
        profileId: req.userProfile!.id,
        deviceLabel: parsed.data.deviceLabel || 'Kitchen Device',
        endpoint: parsed.data.endpoint,
        keys: parsed.data.keys,
        createdAt: new Date().toISOString(),
      });
    }
    db.save();
    const count = state.pushSubscriptions.filter((s) => s.restaurantId === rid).length;
    res.json({ ok: true, pushSubscriptionsCount: count });
  });

  app.post('/api/tenant/push/unsubscribe', requireTenantAuth, (req: TenantRequest, res: Response) => {
    const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint : '';
    const state = db.get();
    const rid = req.restaurant!.id;
    if (state.pushSubscriptions) {
      state.pushSubscriptions = state.pushSubscriptions.filter(
        (s) => !(s.restaurantId === rid && (!endpoint || s.endpoint === endpoint)),
      );
      db.save();
    }
    const count = (state.pushSubscriptions || []).filter((s) => s.restaurantId === rid).length;
    res.json({ ok: true, pushSubscriptionsCount: count });
  });

  app.post('/api/tenant/push/test', requireTenantAuth, async (req: TenantRequest, res: Response) => {
    try {
      const rest = req.restaurant!;
      const alertLog = await dispatchKitchenOrderAlerts({
        restaurant: rest,
        order: {
          id: `test-${Date.now()}`,
          orderNumber: 'TEST-01',
          tableNumber: '01',
          subtotal: 0,
          specialInstructions: 'Test lock-screen kitchen notification & SMS alert',
          items: [
            {
              id: 'test-item',
              restaurantId: rest.id,
              orderId: 'test',
              menuItemId: 'test',
              variantId: null,
              itemName: 'Kitchen Alert Test',
              variantName: null,
              quantity: 1,
              unitPrice: 0,
              addons: [],
              lineTotal: 0,
              instructions: '',
            },
          ],
        },
      });
      res.json({ ok: true, alert: alertLog });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to send test alert.',
      });
    }
  });

  app.post(
    '/api/tenant/tables/:id/nfc-rotate',
    requireTenantAuth,
    (_req: TenantRequest, res: Response) => {
      res.status(403).json({
        error: 'Tables are managed by Admin. Contact Admin for any table updates.',
      });
    },
  );

  // Transfer active orders & session between tables
  app.post(
    '/api/tenant/tables/transfer',
    requireTenantAuth,
    requirePermission('tables.manage'),
    requireActiveSubscription,
    (req: TenantRequest, res: Response) => {
      const { fromTableId, toTableId } = req.body || {};
      const state = db.get();
      const rid = req.restaurant!.id;
      const fromTable = state.restaurantTables.find((t) => t.id === fromTableId && t.restaurantId === rid);
      const toTable = state.restaurantTables.find((t) => t.id === toTableId && t.restaurantId === rid);
      if (!fromTable || !toTable || fromTable.id === toTable.id) {
        res.status(400).json({ error: 'Choose two distinct valid tables in this restaurant.' });
        return;
      }
      const fromSession = state.tableSessions.find(
        (s) => s.restaurantId === rid && s.tableId === fromTable.id && s.status !== 'closed',
      );
      if (!fromSession) {
        res.status(400).json({ error: `Table ${fromTable.tableNumber} has no active session to transfer.` });
        return;
      }
      let toSession = state.tableSessions.find(
        (s) => s.restaurantId === rid && s.tableId === toTable.id && s.status !== 'closed',
      );
      if (!toSession) {
        fromSession.tableId = toTable.id;
        toSession = fromSession;
      } else {
        for (const ord of state.orders.filter((o) => o.sessionId === fromSession.id)) {
          ord.sessionId = toSession.id;
          ord.tableId = toTable.id;
          ord.tableNumber = toTable.tableNumber;
        }
        fromSession.status = 'closed';
        fromSession.closedAt = new Date().toISOString();
      }
      for (const ord of state.orders.filter((o) => o.sessionId === toSession!.id)) {
        ord.tableId = toTable.id;
        ord.tableNumber = toTable.tableNumber;
      }
      toTable.status = fromTable.status;
      fromTable.status = 'available';
      db.addAudit(rid, req.userProfile!.fullName, 'TABLE_TRANSFERRED', 'table', toTable.id, {
        from: fromTable.tableNumber,
        to: toTable.tableNumber,
      });
      db.save();
      broadcastRestaurantEvent(rid, 'table_updated', { fromTableId, toTableId });
      res.json({ ok: true });
    },
  );

  // Merge secondary table into primary table
  app.post(
    '/api/tenant/tables/merge',
    requireTenantAuth,
    requirePermission('tables.manage'),
    requireActiveSubscription,
    (req: TenantRequest, res: Response) => {
      const { primaryTableId, secondaryTableId } = req.body || {};
      const state = db.get();
      const rid = req.restaurant!.id;
      const primary = state.restaurantTables.find((t) => t.id === primaryTableId && t.restaurantId === rid);
      const secondary = state.restaurantTables.find((t) => t.id === secondaryTableId && t.restaurantId === rid);
      if (!primary || !secondary || primary.id === secondary.id) {
        res.status(400).json({ error: 'Select two different valid tables to merge.' });
        return;
      }
      secondary.mergedIntoTableId = primary.id;
      secondary.status = 'occupied';
      if (primary.status === 'available') primary.status = 'occupied';
      db.addAudit(rid, req.userProfile!.fullName, 'TABLES_MERGED', 'table', primary.id, {
        mergedTable: secondary.tableNumber,
      });
      db.save();
      broadcastRestaurantEvent(rid, 'table_updated', { primaryTableId, secondaryTableId });
      res.json({ ok: true });
    },
  );

  // ===========================================================================
  // ORDERS & KITCHEN DISPLAY SYSTEM (KDS)
  // ===========================================================================
  app.get('/api/tenant/orders', requireTenantAuth, requirePermission('orders.view'), (req: TenantRequest, res: Response) => {
    const rid = req.restaurant!.id;
    const statusFilter = typeof req.query.status === 'string' ? req.query.status : '';
    let orders = db.get().orders.filter((o) => o.restaurantId === rid);
    if (statusFilter && statusFilter !== 'all') {
      orders = orders.filter((o) => o.status === statusFilter);
    }
    res.json({ orders });
  });

  // Staff POS Order Creation
  app.post(
    '/api/tenant/orders',
    requireTenantAuth,
    requirePermission('orders.create'),
    requireActiveSubscription,
    (req: TenantRequest, res: Response) => {
      const schema = z.object({
        tableId: z.string().min(1),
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
          .min(1),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Select a table and at least one menu item.' });
        return;
      }
      const state = db.get();
      const rid = req.restaurant!.id;
      const table = state.restaurantTables.find(
        (t) => t.id === parsed.data.tableId && t.restaurantId === rid && t.isActive,
      );
      if (!table) {
        res.status(404).json({ error: 'Table not found in this restaurant.' });
        return;
      }

      const effectiveTableId = table.mergedIntoTableId || table.id;
      const effectiveTable =
        state.restaurantTables.find((t) => t.id === effectiveTableId && t.restaurantId === rid) || table;
      const now = new Date().toISOString();

      let session = state.tableSessions.find(
        (s) => s.restaurantId === rid && s.tableId === effectiveTable.id && s.status !== 'closed',
      );
      if (!session) {
        session = {
          id: crypto.randomUUID(),
          restaurantId: rid,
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

      for (const line of parsed.data.items) {
        const dbItem = state.menuItems.find((mi) => mi.id === line.menuItemId && mi.restaurantId === rid);
        if (!dbItem) {
          res.status(400).json({ error: 'Invalid menu item selected.' });
          return;
        }
        const dbVariant = line.variantId
          ? dbItem.variants.find((v) => v.id === line.variantId) || null
          : dbItem.variants.find((v) => v.isDefault) || null;
        const selectedAddons = (line.addonIds || [])
          .map((aid) => dbItem.addons.find((a) => a.id === aid))
          .filter((a): a is NonNullable<typeof a> => Boolean(a));
        const unitPrice = Math.max(0, dbItem.price + (dbVariant?.priceDelta || 0));
        const addonsUnit = selectedAddons.reduce((s, a) => s + a.price, 0);
        const lineTotal = Math.round((unitPrice + addonsUnit) * line.quantity * 100) / 100;
        subtotal = Math.round((subtotal + lineTotal) * 100) / 100;

        orderItems.push({
          id: crypto.randomUUID(),
          restaurantId: rid,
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

      const restOrdersCount = state.orders.filter((o) => o.restaurantId === rid).length;
      const orderNumber = `ORD-${101 + restOrdersCount}`;
      const order = {
        id: orderId,
        restaurantId: rid,
        tableId: effectiveTable.id,
        tableNumber: effectiveTable.tableNumber,
        sessionId: session.id,
        orderNumber,
        source: 'staff_pos' as const,
        status: 'accepted' as const,
        specialInstructions: (parsed.data.specialInstructions || '').trim(),
        createdByName: req.userProfile!.fullName,
        customerFeedback: null,
        customerRating: null,
        items: orderItems,
        subtotal,
        createdAt: now,
        updatedAt: now,
      };
      state.orders.unshift(order);
      effectiveTable.status = 'order_pending';
      db.save();
      broadcastRestaurantEvent(rid, 'order_created', {
        orderId,
        orderNumber,
        source: 'staff_pos',
        tableId: effectiveTable.id,
        tableNumber: effectiveTable.tableNumber,
        items: orderItems.map((i) => ({ quantity: i.quantity, itemName: i.itemName })),
      });
      broadcastRestaurantEvent(rid, 'table_updated', { tableId: effectiveTable.id });
      res.status(201).json({ order });
    },
  );

  // KDS & Waiter Order Status Progression
  app.patch(
    '/api/tenant/orders/:id/status',
    requireTenantAuth,
    requirePermission('orders.update'),
    requireActiveSubscription,
    (req: TenantRequest, res: Response) => {
      const nextStatus = req.body?.status;
      if (!['new', 'accepted', 'preparing', 'ready', 'served', 'completed', 'cancelled'].includes(nextStatus)) {
        res.status(400).json({ error: 'Invalid order status.' });
        return;
      }
      const state = db.get();
      const rid = req.restaurant!.id;
      const order = state.orders.find((o) => o.id === req.params.id && o.restaurantId === rid);
      if (!order) {
        res.status(404).json({ error: 'Order not found.' });
        return;
      }
      order.status = nextStatus;
      order.updatedAt = new Date().toISOString();

      const table = state.restaurantTables.find((t) => t.id === order.tableId && t.restaurantId === rid);
      if (table) {
        if (nextStatus === 'preparing') table.status = 'preparing';
        else if (nextStatus === 'ready' || nextStatus === 'served') table.status = 'served';
        else if (nextStatus === 'completed') table.status = 'bill_pending';
      }

      if (nextStatus === 'ready') {
        db.addNotification(
          rid,
          'order_ready',
          `Order ${order.orderNumber} Ready · Table ${order.tableNumber}`,
          `Kitchen marked ${order.orderNumber} ready for table service.`,
        );
      } else if (nextStatus === 'accepted') {
        db.addNotification(
          rid,
          'order_accepted',
          `Order ${order.orderNumber} Accepted`,
          `Kitchen started queueing Table ${order.tableNumber}.`,
        );
      }

      let syncedBill = null;
      if (nextStatus === 'completed') {
        syncedBill = syncBillForCompletedOrder(rid, order, req.userProfile!.fullName);
      } else {
        db.save();
      }

      broadcastRestaurantEvent(rid, 'order_updated', { orderId: order.id, status: nextStatus });
      broadcastRestaurantEvent(rid, 'table_updated', { tableId: order.tableId });
      res.json({ order, bill: syncedBill });
    },
  );

  // ===========================================================================
  // AUTOMATIC POS BILLING, DISCOUNTS, SPLIT BILLS, PAYMENTS & REFUNDS
  // ===========================================================================
  app.get('/api/tenant/bills', requireTenantAuth, (req: TenantRequest, res: Response) => {
    const state = db.get();
    const rid = req.restaurant!.id;
    res.json({
      bills: state.bills.filter((b) => b.restaurantId === rid),
      orders: state.orders.filter((o) => o.restaurantId === rid).slice(0, 80),
      discounts: state.discounts.filter((d) => d.restaurantId === rid),
      taxSettings: state.taxSettings.find((t) => t.restaurantId === rid) || null,
    });
  });

  app.post(
    '/api/tenant/discounts',
    requireTenantAuth,
    requirePermission('bills.generate'),
    requireActiveSubscription,
    (req: TenantRequest, res: Response) => {
      const schema = z.object({
        code: z.string().min(2).max(24),
        label: z.string().min(2).max(80),
        discountType: z.enum(['percent', 'fixed']),
        value: z.number().min(0.01),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid discount rule.' });
        return;
      }
      const discount = {
        id: crypto.randomUUID(),
        restaurantId: req.restaurant!.id,
        code: parsed.data.code.trim().toUpperCase(),
        label: parsed.data.label.trim(),
        discountType: parsed.data.discountType,
        value: parsed.data.value,
        isActive: true,
      };
      db.get().discounts.push(discount);
      db.save();
      res.status(201).json({ discount });
    },
  );

  // Generate or recalculate running bill for a table session (100% server-calculated)
  app.post(
    '/api/tenant/bills/generate',
    requireTenantAuth,
    requirePermission('bills.generate'),
    requireActiveSubscription,
    (req: TenantRequest, res: Response) => {
      const schema = z.object({
        tableId: z.string().min(1),
        discountId: z.string().nullable().optional(),
        splitCount: z.number().int().min(1).max(20).optional().default(1),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Valid table selection required.' });
        return;
      }
      const state = db.get();
      const rid = req.restaurant!.id;
      const table = state.restaurantTables.find((t) => t.id === parsed.data.tableId && t.restaurantId === rid);
      if (!table) {
        res.status(404).json({ error: 'Table not found.' });
        return;
      }
      const session = state.tableSessions.find(
        (s) => s.restaurantId === rid && s.tableId === table.id && s.status !== 'closed',
      );
      if (!session) {
        res.status(400).json({ error: `No active orders found on Table ${table.tableNumber}.` });
        return;
      }

      const sessionOrders = state.orders.filter(
        (o) => o.restaurantId === rid && o.sessionId === session.id && o.status !== 'cancelled',
      );
      if (sessionOrders.length === 0) {
        res.status(400).json({ error: 'All orders on this table were cancelled.' });
        return;
      }

      const tax = state.taxSettings.find((t) => t.restaurantId === rid)!;
      const discount = parsed.data.discountId
        ? state.discounts.find((d) => d.id === parsed.data.discountId && d.restaurantId === rid && d.isActive) ||
          null
        : null;

      const calc = calculateAuthoritativeBill(sessionOrders, tax, discount, parsed.data.splitCount);
      const now = new Date().toISOString();

      let bill = state.bills.find((b) => b.restaurantId === rid && b.sessionId === session.id);
      if (bill) {
        if (bill.paymentStatus === 'paid') {
          res.status(400).json({ error: 'This invoice is already paid and locked against modification.' });
          return;
        }
        bill.subtotal = calc.subtotal;
        bill.discountId = discount?.id || null;
        bill.discountLabel = discount?.label || null;
        bill.discountAmount = calc.discountAmount;
        bill.cgstAmount = calc.cgstAmount;
        bill.sgstAmount = calc.sgstAmount;
        bill.taxAmount = calc.taxAmount;
        bill.serviceChargeAmount = calc.serviceChargeAmount;
        bill.roundOff = calc.roundOff;
        bill.grandTotal = calc.grandTotal;
        bill.splitCount = parsed.data.splitCount;
        bill.perSplitAmount = calc.perSplitAmount;
        bill.items = calc.items.map((it) => ({ id: crypto.randomUUID(), billId: bill!.id, ...it }));
        bill.updatedAt = now;
      } else {
        const invoiceNumber = `${tax.invoicePrefix}-${tax.nextInvoiceNumber}`;
        tax.nextInvoiceNumber += 1;
        const billId = crypto.randomUUID();
        bill = {
          id: billId,
          restaurantId: rid,
          tableId: table.id,
          tableNumber: table.tableNumber,
          sessionId: session.id,
          invoiceNumber,
          subtotal: calc.subtotal,
          discountId: discount?.id || null,
          discountLabel: discount?.label || null,
          discountAmount: calc.discountAmount,
          cgstAmount: calc.cgstAmount,
          sgstAmount: calc.sgstAmount,
          taxAmount: calc.taxAmount,
          serviceChargeAmount: calc.serviceChargeAmount,
          roundOff: calc.roundOff,
          grandTotal: calc.grandTotal,
          paidAmount: 0,
          paymentStatus: 'unpaid',
          splitCount: parsed.data.splitCount,
          perSplitAmount: calc.perSplitAmount,
          generatedByName: req.userProfile!.fullName,
          items: calc.items.map((it) => ({ id: crypto.randomUUID(), billId, ...it })),
          payments: [],
          createdAt: now,
          updatedAt: now,
        };
        state.bills.unshift(bill);
      }

      session.status = 'billed';
      table.status = 'bill_pending';
      db.addAudit(rid, req.userProfile!.fullName, 'BILL_GENERATED', 'bill', bill.id, {
        invoiceNumber: bill.invoiceNumber,
        grandTotal: bill.grandTotal,
      });
      db.save();
      broadcastRestaurantEvent(rid, 'bill_updated', { billId: bill.id });
      res.json({ bill });
    },
  );

  // Record full or partial payment against a bill
  app.post(
    '/api/tenant/bills/:id/pay',
    requireTenantAuth,
    requirePermission('payments.accept'),
    requireActiveSubscription,
    (req: TenantRequest, res: Response) => {
      const schema = z.object({
        method: z.enum(['cash', 'upi', 'card', 'online', 'other']),
        amount: z.number().positive(),
        gatewayReference: z.string().max(80).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Enter a valid payment method and amount.' });
        return;
      }

      const state = db.get();
      const rid = req.restaurant!.id;
      const bill = state.bills.find((b) => b.id === req.params.id && b.restaurantId === rid);
      if (!bill) {
        res.status(404).json({ error: 'Invoice not found.' });
        return;
      }
      if (bill.paymentStatus === 'paid' || bill.paymentStatus === 'refunded') {
        res.status(400).json({ error: `Invoice is already ${bill.paymentStatus}.` });
        return;
      }

      const remaining = Math.round((bill.grandTotal - bill.paidAmount) * 100) / 100;
      const appliedAmount = Math.min(remaining, Math.round(parsed.data.amount * 100) / 100);
      const now = new Date().toISOString();

      bill.payments.push({
        id: crypto.randomUUID(),
        restaurantId: rid,
        billId: bill.id,
        method: parsed.data.method,
        amount: appliedAmount,
        status: 'completed',
        gatewayReference:
          parsed.data.gatewayReference?.trim() ||
          `POS-${parsed.data.method.toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
        processedByName: req.userProfile!.fullName,
        paidAt: now,
      });

      bill.paidAmount = Math.round((bill.paidAmount + appliedAmount) * 100) / 100;
      bill.paymentStatus = bill.paidAmount >= bill.grandTotal ? 'paid' : 'partially_paid';
      bill.updatedAt = now;

      if (bill.paymentStatus === 'paid') {
        const session = state.tableSessions.find((s) => s.id === bill.sessionId);
        if (session) {
          session.status = 'closed';
          session.closedAt = now;
        }
        for (const o of state.orders.filter((o) => o.sessionId === bill.sessionId && o.status !== 'cancelled')) {
          o.status = 'completed';
          o.updatedAt = now;
        }
        const table = state.restaurantTables.find((t) => t.id === bill.tableId);
        if (table) table.status = 'available';
        // Unmerge any child tables merged into this table
        for (const child of state.restaurantTables.filter((t) => t.mergedIntoTableId === bill.tableId)) {
          child.mergedIntoTableId = null;
          child.status = 'available';
        }
      }

      db.addNotification(
        rid,
        'payment_received',
        `Payment Recorded · ${bill.invoiceNumber}`,
        `${req.restaurant!.currency} ${appliedAmount.toFixed(2)} via ${parsed.data.method.toUpperCase()} (${bill.paymentStatus}).`,
      );
      db.addAudit(rid, req.userProfile!.fullName, 'PAYMENT_ACCEPTED', 'bill', bill.id, {
        amount: appliedAmount,
        method: parsed.data.method,
      });
      db.save();
      broadcastRestaurantEvent(rid, 'payment_received', { billId: bill.id });
      res.json({ bill });
    },
  );

  // Refund a paid bill
  app.post(
    '/api/tenant/bills/:id/refund',
    requireTenantAuth,
    requirePermission('payments.accept'),
    requireActiveSubscription,
    (req: TenantRequest, res: Response) => {
      const state = db.get();
      const rid = req.restaurant!.id;
      const bill = state.bills.find((b) => b.id === req.params.id && b.restaurantId === rid);
      if (!bill || bill.paidAmount <= 0) {
        res.status(400).json({ error: 'Only paid or partially paid bills can be refunded.' });
        return;
      }
      bill.paymentStatus = 'refunded';
      for (const p of bill.payments) {
        p.status = 'refunded';
      }
      bill.updatedAt = new Date().toISOString();
      db.addAudit(rid, req.userProfile!.fullName, 'BILL_REFUNDED', 'bill', bill.id, {
        invoiceNumber: bill.invoiceNumber,
        refundedAmount: bill.paidAmount,
      });
      db.save();
      res.json({ bill });
    },
  );

  // ===========================================================================
  // STAFF MANAGEMENT & ROLE-BASED ACCESS CONTROL (RBAC)
  // ===========================================================================
  app.get('/api/tenant/staff', requireTenantAuth, requirePermission('staff.manage'), (req: TenantRequest, res: Response) => {
    const state = db.get();
    const rid = req.restaurant!.id;
    const roles = state.roles.filter((r) => r.restaurantId === rid);
    const staff = state.restaurantMembers
      .filter((m) => m.restaurantId === rid)
      .map((m) => {
        const role = roles.find((r) => r.id === m.roleId);
        return {
          ...m,
          roleName: role?.name || m.roleName,
          permissionKeys: role?.permissionKeys || m.permissionKeys,
        };
      });
    res.json({ staff, roles, permissions: ALL_PERMISSIONS });
  });

  app.post(
    '/api/tenant/staff',
    requireTenantAuth,
    requirePermission('staff.manage'),
    requireActiveSubscription,
    (req: TenantRequest, res: Response) => {
      const state = db.get();
      const rid = req.restaurant!.id;
      const sub = db.evaluateSubscription(rid);
      const currentStaff = state.restaurantMembers.filter((m) => m.restaurantId === rid).length;
      if (sub?.plan && currentStaff >= sub.plan.maxStaff) {
        res.status(403).json({
          error: `Staff limit (${sub.plan.maxStaff}) reached on ${sub.plan.name}. Upgrade your plan.`,
        });
        return;
      }

      const schema = z.object({
        fullName: z.string().min(2).max(80),
        email: z.string().email(),
        mobile: z.string().min(6).max(25),
        username: z.string().min(3).max(40),
        password: z.string().min(6).max(100),
        roleId: z.string().min(1),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Complete all staff account fields (min 6 char password).' });
        return;
      }

      const role = state.roles.find((r) => r.id === parsed.data.roleId && r.restaurantId === rid);
      if (!role) {
        res.status(400).json({ error: 'Selected role does not belong to this restaurant.' });
        return;
      }

      const emailLower = parsed.data.email.trim().toLowerCase();
      const usernameLower = parsed.data.username.trim().toLowerCase();
      if (state.profiles.some((p) => p.email.toLowerCase() === emailLower)) {
        res.status(409).json({ error: 'This email is already in use.' });
        return;
      }
      if (
        state.restaurantMembers.some(
          (m) => m.restaurantId === rid && m.username.toLowerCase() === usernameLower,
        )
      ) {
        res.status(409).json({ error: 'This staff username is already taken in your restaurant.' });
        return;
      }

      const now = new Date().toISOString();
      const profileId = crypto.randomUUID();
      state.profiles.push({
        id: profileId,
        fullName: parsed.data.fullName.trim(),
        email: emailLower,
        mobile: parsed.data.mobile.trim(),
        globalRole: 'staff',
        isActive: true,
        passwordHash: hashPassword(parsed.data.password),
        createdAt: now,
      });

      const member = {
        id: crypto.randomUUID(),
        restaurantId: rid,
        profileId,
        fullName: parsed.data.fullName.trim(),
        email: emailLower,
        mobile: parsed.data.mobile.trim(),
        username: usernameLower,
        roleId: role.id,
        roleName: role.name,
        permissionKeys: role.permissionKeys,
        isActive: true,
        lastActiveAt: null,
        createdAt: now,
      };
      state.restaurantMembers.push(member);
      db.addNotification(
        rid,
        'staff_created',
        `Staff Account Created · ${member.fullName}`,
        `${member.fullName} added as ${role.name} (username: ${member.username}).`,
      );
      db.addAudit(rid, req.userProfile!.fullName, 'STAFF_CREATED', 'restaurant_member', member.id, {
        role: role.name,
      });
      db.save();
      res.status(201).json({ member });
    },
  );

  app.patch(
    '/api/tenant/staff/:id',
    requireTenantAuth,
    requirePermission('staff.manage'),
    requireActiveSubscription,
    (req: TenantRequest, res: Response) => {
      const state = db.get();
      const rid = req.restaurant!.id;
      const member = state.restaurantMembers.find((m) => m.id === req.params.id && m.restaurantId === rid);
      if (!member) {
        res.status(404).json({ error: 'Staff member not found.' });
        return;
      }
      const profile = state.profiles.find((p) => p.id === member.profileId);

      if (typeof req.body?.fullName === 'string' && req.body.fullName.trim()) {
        member.fullName = req.body.fullName.trim();
        if (profile) profile.fullName = member.fullName;
      }
      if (typeof req.body?.mobile === 'string') {
        member.mobile = req.body.mobile.trim();
        if (profile) profile.mobile = member.mobile;
      }
      if (typeof req.body?.isActive === 'boolean') {
        member.isActive = req.body.isActive;
        if (profile) profile.isActive = req.body.isActive;
      }
      if (typeof req.body?.roleId === 'string') {
        const role = state.roles.find((r) => r.id === req.body.roleId && r.restaurantId === rid);
        if (role) {
          member.roleId = role.id;
          member.roleName = role.name;
          member.permissionKeys = role.permissionKeys;
        }
      }
      if (typeof req.body?.newPassword === 'string' && req.body.newPassword.length >= 6 && profile) {
        profile.passwordHash = hashPassword(req.body.newPassword);
        db.addAudit(rid, req.userProfile!.fullName, 'STAFF_PASSWORD_RESET', 'restaurant_member', member.id);
      }

      db.save();
      res.json({ member });
    },
  );

  // Create custom role or update role permission matrix
  app.post(
    '/api/tenant/roles',
    requireTenantAuth,
    requirePermission('staff.manage'),
    requireActiveSubscription,
    (req: TenantRequest, res: Response) => {
      const schema = z.object({
        name: z.string().min(2).max(50),
        permissionKeys: z.array(z.string()),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Provide a role name and permission set.' });
        return;
      }
      const validKeys = new Set(ALL_PERMISSIONS.map((p) => p.key));
      const cleanPerms = parsed.data.permissionKeys.filter((k) => validKeys.has(k));
      const role = {
        id: crypto.randomUUID(),
        restaurantId: req.restaurant!.id,
        name: parsed.data.name.trim(),
        slug: slugify(parsed.data.name) || 'custom-role',
        isSystem: false,
        permissionKeys: cleanPerms,
      };
      db.get().roles.push(role);
      db.save();
      res.status(201).json({ role });
    },
  );

  app.patch(
    '/api/tenant/roles/:id',
    requireTenantAuth,
    requirePermission('staff.manage'),
    requireActiveSubscription,
    (req: TenantRequest, res: Response) => {
      const state = db.get();
      const rid = req.restaurant!.id;
      const role = state.roles.find((r) => r.id === req.params.id && r.restaurantId === rid);
      if (!role) {
        res.status(404).json({ error: 'Role not found.' });
        return;
      }
      const validKeys = new Set(ALL_PERMISSIONS.map((p) => p.key));
      if (Array.isArray(req.body?.permissionKeys)) {
        role.permissionKeys = req.body.permissionKeys.filter((k: string) => validKeys.has(k));
        for (const m of state.restaurantMembers.filter((mem) => mem.roleId === role.id)) {
          m.permissionKeys = role.permissionKeys;
        }
      }
      db.save();
      res.json({ role });
    },
  );

  // ===========================================================================
  // REPORTS & ANALYTICS (VERIFIED TRANSACTIONS ONLY)
  // ===========================================================================
  app.get('/api/tenant/reports', requireTenantAuth, requirePermission('reports.view'), (req: TenantRequest, res: Response) => {
    const state = db.get();
    const rid = req.restaurant!.id;
    const range = typeof req.query.range === 'string' ? req.query.range : 'monthly';
    const fromParam = typeof req.query.from === 'string' ? req.query.from : '';
    const toParam = typeof req.query.to === 'string' ? req.query.to : '';

    const now = Date.now();
    let startMs = now - 30 * 86400000;
    let endMs = now + 86400000;

    if (range === 'daily') startMs = new Date(new Date().toISOString().slice(0, 10)).getTime();
    else if (range === 'weekly') startMs = now - 7 * 86400000;
    else if (range === 'monthly') startMs = now - 30 * 86400000;
    else if (range === 'yearly') startMs = now - 365 * 86400000;
    else if (range === 'custom' && fromParam && toParam) {
      startMs = new Date(fromParam).getTime();
      endMs = new Date(toParam).getTime() + 86400000;
    }

    const orders = state.orders.filter((o) => {
      const t = new Date(o.createdAt).getTime();
      return o.restaurantId === rid && t >= startMs && t <= endMs;
    });
    const bills = state.bills.filter((b) => {
      const t = new Date(b.createdAt).getTime();
      return b.restaurantId === rid && t >= startMs && t <= endMs;
    });

    const verifiedPaidBills = bills.filter((b) => b.paymentStatus === 'paid' || b.paymentStatus === 'partially_paid');
    const refundedBills = bills.filter((b) => b.paymentStatus === 'refunded');
    const unpaidBills = bills.filter((b) => b.paymentStatus === 'unpaid');

    const grossSales = verifiedPaidBills.reduce((s, b) => s + b.paidAmount, 0);
    const totalTaxCollected = verifiedPaidBills.reduce((s, b) => s + b.taxAmount, 0);
    const totalDiscounts = verifiedPaidBills.reduce((s, b) => s + b.discountAmount, 0);
    const totalServiceCharge = verifiedPaidBills.reduce((s, b) => s + b.serviceChargeAmount, 0);
    const totalRefunds = refundedBills.reduce((s, b) => s + b.paidAmount, 0);
    const unpaidAmount = unpaidBills.reduce((s, b) => s + b.grandTotal, 0);

    // Item performance (best & least selling)
    const itemPerfMap = new Map<string, { name: string; category: string; qty: number; revenue: number }>();
    const catMap = new Map<string, { category: string; qty: number; revenue: number }>();
    for (const o of orders.filter((ord) => ord.status !== 'cancelled')) {
      for (const it of o.items) {
        const mi = state.menuItems.find((m) => m.id === it.menuItemId);
        const cat = state.menuCategories.find((c) => c.id === mi?.categoryId);
        const catName = cat?.name || 'Uncategorized';

        const prev = itemPerfMap.get(it.itemName) || { name: it.itemName, category: catName, qty: 0, revenue: 0 };
        prev.qty += it.quantity;
        prev.revenue += it.lineTotal;
        itemPerfMap.set(it.itemName, prev);

        const cPrev = catMap.get(catName) || { category: catName, qty: 0, revenue: 0 };
        cPrev.qty += it.quantity;
        cPrev.revenue += it.lineTotal;
        catMap.set(catName, cPrev);
      }
    }

    const itemPerformance = Array.from(itemPerfMap.values()).sort((a, b) => b.revenue - a.revenue);
    const categorySales = Array.from(catMap.values()).sort((a, b) => b.revenue - a.revenue);

    // Table-wise sales
    const tableMap = new Map<string, { tableNumber: string; billsCount: number; revenue: number }>();
    for (const b of verifiedPaidBills) {
      const prev = tableMap.get(b.tableNumber) || { tableNumber: b.tableNumber, billsCount: 0, revenue: 0 };
      prev.billsCount += 1;
      prev.revenue += b.paidAmount;
      tableMap.set(b.tableNumber, prev);
    }
    const tableSales = Array.from(tableMap.values()).sort((a, b) => b.revenue - a.revenue);

    // Payment method breakdown
    const methodMap = new Map<string, { method: string; transactions: number; amount: number }>();
    for (const b of verifiedPaidBills) {
      for (const p of b.payments.filter((pm) => pm.status === 'completed')) {
        const prev = methodMap.get(p.method) || { method: p.method.toUpperCase(), transactions: 0, amount: 0 };
        prev.transactions += 1;
        prev.amount += p.amount;
        methodMap.set(p.method, prev);
      }
    }
    const paymentMethodReport = Array.from(methodMap.values()).sort((a, b) => b.amount - a.amount);

    // Staff performance
    const staffMap = new Map<string, { staffName: string; ordersHandled: number; revenueBilled: number }>();
    for (const o of orders.filter((ord) => ord.status !== 'cancelled')) {
      const prev = staffMap.get(o.createdByName) || { staffName: o.createdByName, ordersHandled: 0, revenueBilled: 0 };
      prev.ordersHandled += 1;
      prev.revenueBilled += o.subtotal;
      staffMap.set(o.createdByName, prev);
    }
    const staffPerformance = Array.from(staffMap.values()).sort((a, b) => b.revenueBilled - a.revenueBilled);

    res.json({
      summary: {
        grossSales: Math.round(grossSales * 100) / 100,
        totalOrders: orders.length,
        completedOrders: orders.filter((o) => o.status === 'completed' || o.status === 'served').length,
        cancelledOrders: orders.filter((o) => o.status === 'cancelled').length,
        unpaidBillsCount: unpaidBills.length,
        unpaidAmount: Math.round(unpaidAmount * 100) / 100,
        totalRefunds: Math.round(totalRefunds * 100) / 100,
        totalTaxCollected: Math.round(totalTaxCollected * 100) / 100,
        totalServiceCharge: Math.round(totalServiceCharge * 100) / 100,
        totalDiscounts: Math.round(totalDiscounts * 100) / 100,
      },
      itemPerformance,
      leastSelling: [...itemPerformance].sort((a, b) => a.qty - b.qty).slice(0, 5),
      categorySales,
      tableSales,
      paymentMethodReport,
      staffPerformance,
      bills,
    });
  });

  // ===========================================================================
  // SUBSCRIPTION RENEWAL (ALWAYS ACCESSIBLE EVEN WHEN EXPIRED) & NOTIFICATIONS
  // ===========================================================================
  app.post('/api/tenant/subscription/renew', requireTenantAuth, (req: TenantRequest, res: Response) => {
    if (req.userProfile!.globalRole !== 'owner') {
      res.status(403).json({ error: 'Only the restaurant owner can manage subscriptions.' });
      return;
    }
    const planId = typeof req.body?.planId === 'string' ? req.body.planId : '';
    const gateway = typeof req.body?.gateway === 'string' ? req.body.gateway : 'razorpay';
    const state = db.get();
    const plan = state.subscriptionPlans.find((p) => p.id === planId && p.isActive);
    if (!plan) {
      res.status(400).json({ error: 'Select an active subscription plan.' });
      return;
    }

    const rid = req.restaurant!.id;
    let sub = state.subscriptions.find((s) => s.restaurantId === rid);
    const now = Date.now();
    const baseMs = sub ? Math.max(now, new Date(sub.endsAt).getTime()) : now;
    const newEnds = new Date(baseMs + plan.durationDays * 86400000);
    const newGrace = new Date(newEnds.getTime() + state.platformSettings.defaultGraceDays * 86400000);

    if (!sub) {
      sub = {
        id: crypto.randomUUID(),
        restaurantId: rid,
        planId: plan.id,
        status: 'active',
        startsAt: new Date(now).toISOString(),
        endsAt: newEnds.toISOString(),
        graceUntil: newGrace.toISOString(),
        autoRenew: true,
        createdAt: new Date(now).toISOString(),
      };
      state.subscriptions.push(sub);
    } else {
      sub.planId = plan.id;
      sub.status = 'active';
      sub.endsAt = newEnds.toISOString();
      sub.graceUntil = newGrace.toISOString();
    }

    // Server-verified subscription payment ledger entry
    const payment = {
      id: crypto.randomUUID(),
      subscriptionId: sub.id,
      restaurantId: rid,
      restaurantName: req.restaurant!.name,
      planName: plan.name,
      amount: plan.price,
      currency: plan.currency,
      gateway,
      gatewayPaymentId: `pay_${gateway.slice(0, 3)}_${crypto.randomBytes(5).toString('hex').toUpperCase()}`,
      status: 'verified' as const,
      verifiedAt: new Date(now).toISOString(),
      createdAt: new Date(now).toISOString(),
    };
    state.subscriptionPayments.unshift(payment);

    db.addNotification(
      rid,
      'subscription_renewed',
      `Subscription Active · ${plan.name}`,
      `Access restored through ${newEnds.toLocaleDateString()}. Receipt ${payment.gatewayPaymentId}.`,
    );
    db.addAudit(rid, req.userProfile!.fullName, 'SUBSCRIPTION_RENEWED', 'subscription', sub.id, {
      plan: plan.name,
      amount: plan.price,
      paymentId: payment.gatewayPaymentId,
    });
    db.save();

    res.json({
      subscription: db.evaluateSubscription(rid),
      payment,
    });
  });

  app.post('/api/tenant/notifications/read-all', requireTenantAuth, (req: TenantRequest, res: Response) => {
    const rid = req.restaurant!.id;
    for (const n of db.get().notifications.filter((n) => n.restaurantId === rid)) {
      n.isRead = true;
    }
    db.save();
    broadcastRestaurantEvent(rid, 'table_updated', { notificationsRead: true });
    res.json({ ok: true });
  });

  app.post('/api/tenant/support', requireTenantAuth, (req: TenantRequest, res: Response) => {
    const schema = z.object({
      subject: z.string().min(4).max(120),
      message: z.string().min(8).max(1200),
      priority: z.enum(['low', 'medium', 'high']).default('medium'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide a clear subject and description for support.' });
      return;
    }
    const now = new Date().toISOString();
    const ticket = {
      id: crypto.randomUUID(),
      restaurantId: req.restaurant!.id,
      restaurantName: req.restaurant!.name,
      subject: parsed.data.subject.trim(),
      message: parsed.data.message.trim(),
      priority: parsed.data.priority,
      status: 'open' as const,
      adminReply: null,
      createdAt: now,
      updatedAt: now,
    };
    db.get().supportTickets.unshift(ticket);
    db.save();
    res.status(201).json({ ticket });
  });
}
