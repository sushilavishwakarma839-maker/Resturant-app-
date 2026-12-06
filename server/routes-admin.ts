import crypto from 'node:crypto';
import type { Express, NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { buildSignedTablePath, hashPassword, verifyAuthToken } from './security.js';
import { broadcastRestaurantEvent } from './events.js';
import { extractBearerToken } from './routes-public-auth.js';
import { ensureRestaurantStationConfig } from './stations-helper.js';
import { db, type StoredProfile } from './store.js';

interface AdminRequest extends Request {
  adminProfile?: StoredProfile;
}

function requireSuperAdmin(req: AdminRequest, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Super Admin authentication required.' });
    return;
  }
  const payload = verifyAuthToken(token);
  if (!payload || payload.role !== 'super_admin') {
    res.status(403).json({ error: 'Super Admin privileges required.' });
    return;
  }
  const profile = db.get().profiles.find((p) => p.id === payload.sub && p.isActive);
  if (!profile || profile.globalRole !== 'super_admin') {
    res.status(403).json({ error: 'Super Admin account not found or inactive.' });
    return;
  }
  req.adminProfile = profile;
  next();
}

export function registerAdminRoutes(app: Express): void {
  // Super Admin Overview — restaurant info, address, subscription, and table/NFC counts (NO private orders or sales)
  app.get('/api/admin/overview', requireSuperAdmin, (_req: AdminRequest, res: Response) => {
    const state = db.get();

    const enrichedRestaurants = state.restaurants.map((r) => {
      const owner = state.profiles.find((p) => p.id === r.ownerProfileId);
      const sub = db.evaluateSubscription(r.id);
      const activeTables = state.restaurantTables.filter((t) => t.restaurantId === r.id && t.isActive);
      const activeTableIds = new Set(activeTables.map((t) => t.id));
      const activeNfcCount = state.nfcTags.filter(
        (n) => n.restaurantId === r.id && n.isActive && activeTableIds.has(n.tableId),
      ).length;

      return {
        id: r.id,
        slug: r.slug,
        name: r.name,
        restaurantType: r.restaurantType,
        address: r.address,
        email: r.email,
        mobile: r.mobile,
        gstin: r.gstin,
        openingHours: r.openingHours,
        currency: r.currency,
        ownerName: owner?.fullName || 'Owner',
        ownerEmail: owner?.email || r.email,
        ownerMobile: owner?.mobile || r.mobile,
        accountStatus: r.accountStatus,
        allowRestaurantTableControl: Boolean(r.allowRestaurantTableControl),
        subscriptionRequired: r.subscriptionRequired !== false,
        kitchenSmsEnabled: r.kitchenSmsEnabled !== false,
        kitchenAlertPhone: r.kitchenAlertPhone || r.mobile || '',
        createdAt: r.createdAt,
        tablesCount: activeTables.length,
        activeNfcCount,
        subscription: sub,
      };
    });

    const activeSubs = enrichedRestaurants.filter(
      (r) => r.subscription && (r.subscription.status === 'active' || r.subscription.status === 'trial'),
    ).length;
    const expiredSubs = enrichedRestaurants.filter(
      (r) =>
        r.subscription &&
        (r.subscription.status === 'expired' ||
          r.subscription.status === 'suspended' ||
          r.subscription.status === 'cancelled'),
    ).length;

    const totalRevenue = state.subscriptionPayments
      .filter((p) => p.status === 'verified')
      .reduce((sum, p) => sum + p.amount, 0);

    const totalActiveTables = enrichedRestaurants.reduce((sum, r) => sum + r.tablesCount, 0);
    const totalActiveNfcTags = enrichedRestaurants.reduce((sum, r) => sum + r.activeNfcCount, 0);

    // Continuous 6-month revenue trend from verified subscription payments
    const monthlyMap = new Map<string, { revenue: number; paymentsCount: number }>();
    const verifiedPayments = state.subscriptionPayments.filter((p) => p.status === 'verified');
    for (const pay of verifiedPayments) {
      const month = pay.createdAt.slice(0, 7);
      const prev = monthlyMap.get(month) || { revenue: 0, paymentsCount: 0 };
      monthlyMap.set(month, {
        revenue: prev.revenue + pay.amount,
        paymentsCount: prev.paymentsCount + 1,
      });
    }

    const nowDate = new Date();
    let anchorYear = nowDate.getUTCFullYear();
    let anchorMonth = nowDate.getUTCMonth(); // 0-11
    const sortedPaymentMonths = Array.from(monthlyMap.keys()).sort();
    const latestPayMonth = sortedPaymentMonths[sortedPaymentMonths.length - 1];
    if (latestPayMonth && /^\d{4}-\d{2}$/.test(latestPayMonth)) {
      const [py, pm] = latestPayMonth.split('-').map(Number);
      if (py > anchorYear || (py === anchorYear && pm - 1 > anchorMonth)) {
        anchorYear = py;
        anchorMonth = pm - 1;
      }
    }

    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const revenueSeries: Array<{
      month: string;
      label: string;
      revenue: number;
      paymentsCount: number;
    }> = [];
    for (let offset = 5; offset >= 0; offset -= 1) {
      const d = new Date(Date.UTC(anchorYear, anchorMonth - offset, 1));
      const y = d.getUTCFullYear();
      const m = d.getUTCMonth();
      const key = `${y}-${String(m + 1).padStart(2, '0')}`;
      const entry = monthlyMap.get(key) || { revenue: 0, paymentsCount: 0 };
      revenueSeries.push({
        month: key,
        label: `${monthNames[m]} '${String(y).slice(-2)}`,
        revenue: Math.round(entry.revenue * 100) / 100,
        paymentsCount: entry.paymentsCount,
      });
    }

    const enrichedUsers = state.profiles
      .map((p) => {
        const ownedRestaurants = state.restaurants
          .filter((r) => r.ownerProfileId === p.id)
          .map((r) => ({
            id: r.id,
            name: r.name,
            slug: r.slug,
            roleLabel: 'Owner',
          }));
        const staffMemberships = state.restaurantMembers
          .filter((m) => m.profileId === p.id)
          .map((m) => {
            const rest = state.restaurants.find((r) => r.id === m.restaurantId);
            const role = state.roles.find((rl) => rl.id === m.roleId);
            return rest
              ? {
                  id: rest.id,
                  name: rest.name,
                  slug: rest.slug,
                  roleLabel: role?.name || 'Staff',
                }
              : null;
          })
          .filter((item): item is NonNullable<typeof item> => Boolean(item));

        const linkedRestaurants = [...ownedRestaurants, ...staffMemberships];
        const roleLabel =
          p.globalRole === 'super_admin'
            ? 'Super Admin'
            : p.globalRole === 'owner'
              ? 'Restaurant Owner'
              : staffMemberships[0]?.roleLabel || 'Staff';

        return {
          id: p.id,
          fullName: p.fullName,
          email: p.email,
          mobile: p.mobile,
          globalRole: p.globalRole,
          roleLabel,
          isActive: p.isActive,
          hasPassword: Boolean(p.passwordHash),
          createdAt: p.createdAt,
          restaurants: linkedRestaurants,
        };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    res.json({
      metrics: {
        totalRestaurants: state.restaurants.length,
        totalUsers: enrichedUsers.length,
        activeSubscriptions: activeSubs,
        expiredSubscriptions: expiredSubs,
        totalRevenue,
        totalActiveTables,
        totalActiveNfcTags,
        openSupportTickets: state.supportTickets.filter((t) => t.status !== 'resolved').length,
      },
      restaurants: enrichedRestaurants,
      users: enrichedUsers,
      plans: state.subscriptionPlans,
      payments: state.subscriptionPayments,
      supportTickets: state.supportTickets,
      auditLogs: state.auditLogs.slice(0, 100),
      platformSettings: state.platformSettings,
      revenueSeries,
    });
  });

  // Activate or deactivate a non-super-admin user profile
  app.patch('/api/admin/users/:id/status', requireSuperAdmin, (req: AdminRequest, res: Response) => {
    const isActive = req.body?.isActive;
    if (typeof isActive !== 'boolean') {
      res.status(400).json({ error: 'Specify isActive as true or false.' });
      return;
    }
    const state = db.get();
    const target = state.profiles.find((p) => p.id === req.params.id);
    if (!target) {
      res.status(404).json({ error: 'User account not found.' });
      return;
    }
    if (target.globalRole === 'super_admin') {
      res.status(403).json({ error: 'Super Admin account cannot be deactivated.' });
      return;
    }
    target.isActive = isActive;
    db.addAudit(
      null,
      req.adminProfile!.fullName,
      isActive ? 'USER_ACTIVATED' : 'USER_DEACTIVATED',
      'profile',
      target.id,
      { email: target.email, fullName: target.fullName, globalRole: target.globalRole },
    );
    db.save();
    res.json({ ok: true, id: target.id, isActive: target.isActive });
  });

  // Super Admin ON/OFF controls per restaurant: Table & URL self-control + Subscription enforcement
  app.patch('/api/admin/restaurants/:id/controls', requireSuperAdmin, (req: AdminRequest, res: Response) => {
    const schema = z.object({
      allowRestaurantTableControl: z.boolean().optional(),
      subscriptionRequired: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid control settings.' });
      return;
    }

    const state = db.get();
    const rest = state.restaurants.find((r) => r.id === req.params.id);
    if (!rest) {
      res.status(404).json({ error: 'Restaurant not found.' });
      return;
    }

    if (typeof parsed.data.allowRestaurantTableControl === 'boolean') {
      rest.allowRestaurantTableControl = parsed.data.allowRestaurantTableControl;
    }
    if (typeof parsed.data.subscriptionRequired === 'boolean') {
      rest.subscriptionRequired = parsed.data.subscriptionRequired;
    }

    db.addAudit(
      rest.id,
      req.adminProfile!.fullName,
      'ADMIN_RESTAURANT_CONTROLS_UPDATED',
      'restaurant',
      rest.id,
      {
        restaurantName: rest.name,
        allowRestaurantTableControl: Boolean(rest.allowRestaurantTableControl),
        subscriptionRequired: rest.subscriptionRequired !== false,
      },
    );
    db.save();
    broadcastRestaurantEvent(rest.id, 'table_updated', {
      allowRestaurantTableControl: Boolean(rest.allowRestaurantTableControl),
      subscriptionRequired: rest.subscriptionRequired !== false,
    });
    res.json({
      restaurant: {
        ...rest,
        allowRestaurantTableControl: Boolean(rest.allowRestaurantTableControl),
        subscriptionRequired: rest.subscriptionRequired !== false,
      },
      subscription: db.evaluateSubscription(rest.id),
    });
  });

  // Restaurant information, address, owner contact, and table URLs + NFC status (NO orders/sales/bills)
  app.get('/api/admin/restaurants/:id/details', requireSuperAdmin, (req: AdminRequest, res: Response) => {
    const state = db.get();
    const rest = state.restaurants.find((r) => r.id === req.params.id);
    if (!rest) {
      res.status(404).json({ error: 'Restaurant not found.' });
      return;
    }

    const rid = rest.id;
    const ownerProfile = state.profiles.find((p) => p.id === rest.ownerProfileId) || null;
    const owner = ownerProfile
      ? {
          id: ownerProfile.id,
          fullName: ownerProfile.fullName,
          email: ownerProfile.email,
          mobile: ownerProfile.mobile,
          isActive: ownerProfile.isActive,
          hasPassword: Boolean(ownerProfile.passwordHash),
          createdAt: ownerProfile.createdAt,
        }
      : null;

    const subscription = db.evaluateSubscription(rid);

    let provisionedAnyTag = false;
    const tables = state.restaurantTables
      .filter((t) => t.restaurantId === rid && t.isActive)
      .sort((a, b) => a.tableNumber.localeCompare(b.tableNumber, undefined, { numeric: true }))
      .map((t) => {
        const tableTags = state.nfcTags.filter((n) => n.restaurantId === rid && n.tableId === t.id);
        let activeNfcTag = tableTags.find((n) => n.isActive) || null;
        if (!activeNfcTag && tableTags.length === 0) {
          const tagUid = `NFC-${rest.slug.slice(0, 4).toUpperCase()}-${t.tableNumber}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
          activeNfcTag = {
            id: crypto.randomUUID(),
            restaurantId: rid,
            tableId: t.id,
            tagUid,
            nfcUrl: buildSignedTablePath({
              restaurantId: rid,
              slug: rest.slug,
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
        const signedPath = activeNfcTag
          ? buildSignedTablePath({
              restaurantId: rid,
              slug: rest.slug,
              tableId: t.id,
              tableNumber: t.tableNumber,
              tagUid: activeNfcTag.tagUid,
            })
          : '';
        return {
          id: t.id,
          tableNumber: t.tableNumber,
          label: t.label,
          capacity: t.capacity,
          status: t.status,
          tablePath: signedPath,
          activeNfcTag: activeNfcTag ? { ...activeNfcTag, nfcUrl: signedPath } : null,
        };
      });
    if (provisionedAnyTag) {
      db.save();
    }

    const stations = ensureRestaurantStationConfig(rest);

    res.json({
      restaurant: rest,
      owner,
      subscription,
      stations,
      tables,
    });
  });

  // Super Admin sets or resets the restaurant owner's login password
  app.post('/api/admin/restaurants/:id/owner-password', requireSuperAdmin, (req: AdminRequest, res: Response) => {
    const schema = z.object({
      newPassword: z.string().min(6, 'Password must be at least 6 characters.').max(100),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter a password of at least 6 characters.' });
      return;
    }

    const state = db.get();
    const rest = state.restaurants.find((r) => r.id === req.params.id);
    if (!rest) {
      res.status(404).json({ error: 'Restaurant not found.' });
      return;
    }
    const ownerProfile = state.profiles.find((p) => p.id === rest.ownerProfileId);
    if (!ownerProfile) {
      res.status(404).json({ error: 'Owner account not found for this restaurant.' });
      return;
    }

    ownerProfile.passwordHash = hashPassword(parsed.data.newPassword);
    ownerProfile.isActive = true;

    db.addAudit(
      rest.id,
      req.adminProfile!.fullName,
      'ADMIN_OWNER_PASSWORD_RESET',
      'profile',
      ownerProfile.id,
      { restaurantName: rest.name, ownerEmail: ownerProfile.email },
    );
    db.save();
    res.json({ ok: true, ownerEmail: ownerProfile.email, hasPassword: true });
  });

  // Admin enables or disables connected Kitchen & Bill Counter modules for a restaurant
  app.post('/api/admin/restaurants/:id/stations', requireSuperAdmin, (req: AdminRequest, res: Response) => {
    const schema = z.object({
      kitchenEnabled: z.boolean().optional(),
      billCounterEnabled: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid station update payload.' });
      return;
    }

    const state = db.get();
    const rest = state.restaurants.find((r) => r.id === req.params.id);
    if (!rest) {
      res.status(404).json({ error: 'Restaurant not found.' });
      return;
    }

    ensureRestaurantStationConfig(rest);

    if (typeof parsed.data.kitchenEnabled === 'boolean') {
      rest.kitchenScreenEnabled = parsed.data.kitchenEnabled;
    }
    if (typeof parsed.data.billCounterEnabled === 'boolean') {
      rest.billCounterEnabled = parsed.data.billCounterEnabled;
    }

    const stations = ensureRestaurantStationConfig(rest);
    db.addAudit(rest.id, req.adminProfile!.fullName, 'ADMIN_STATIONS_UPDATED', 'restaurant', rest.id, {
      restaurantName: rest.name,
      kitchenEnabled: stations.kitchenEnabled,
      billCounterEnabled: stations.billCounterEnabled,
    });
    db.save();
    broadcastRestaurantEvent(rest.id, 'table_updated', { stations });
    res.json({ stations });
  });

  // Admin activates, deactivates, or reissues NFC tag for a specific restaurant table
  app.post('/api/admin/restaurants/:id/tables/:tableId/nfc', requireSuperAdmin, (req: AdminRequest, res: Response) => {
    const schema = z.object({
      action: z.enum(['activate', 'deactivate', 'reissue']),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid NFC action.' });
      return;
    }

    const state = db.get();
    const rest = state.restaurants.find((r) => r.id === req.params.id);
    if (!rest) {
      res.status(404).json({ error: 'Restaurant not found.' });
      return;
    }
    const table = state.restaurantTables.find(
      (t) => t.id === req.params.tableId && t.restaurantId === rest.id && t.isActive,
    );
    if (!table) {
      res.status(404).json({ error: 'Table not found.' });
      return;
    }

    const now = new Date().toISOString();
    const { action } = parsed.data;
    let activeNfcTag =
      state.nfcTags.find((n) => n.restaurantId === rest.id && n.tableId === table.id && n.isActive) || null;

    if (action === 'deactivate') {
      for (const tag of state.nfcTags.filter((n) => n.restaurantId === rest.id && n.tableId === table.id && n.isActive)) {
        tag.isActive = false;
        tag.deactivatedAt = now;
      }
      activeNfcTag = null;
    } else if (action === 'reissue' || (action === 'activate' && !activeNfcTag)) {
      for (const tag of state.nfcTags.filter((n) => n.restaurantId === rest.id && n.tableId === table.id && n.isActive)) {
        tag.isActive = false;
        tag.deactivatedAt = now;
      }
      const tagUid = `NFC-${rest.slug.slice(0, 4).toUpperCase()}-${table.tableNumber}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
      const signedPath = buildSignedTablePath({
        restaurantId: rest.id,
        slug: rest.slug,
        tableId: table.id,
        tableNumber: table.tableNumber,
        tagUid,
      });
      activeNfcTag = {
        id: crypto.randomUUID(),
        restaurantId: rest.id,
        tableId: table.id,
        tagUid,
        nfcUrl: signedPath,
        isActive: true,
        deactivatedAt: null,
        createdAt: now,
      };
      state.nfcTags.push(activeNfcTag);
    }

    db.addAudit(
      rest.id,
      req.adminProfile!.fullName,
      `ADMIN_NFC_${action.toUpperCase()}`,
      'nfc_tag',
      table.id,
      { restaurantName: rest.name, tableNumber: table.tableNumber, tagUid: activeNfcTag?.tagUid ?? null },
    );
    db.save();
    broadcastRestaurantEvent(rest.id, 'table_updated', { tableId: table.id });
    const tablePath = activeNfcTag
      ? buildSignedTablePath({
          restaurantId: rest.id,
          slug: rest.slug,
          tableId: table.id,
          tableNumber: table.tableNumber,
          tagUid: activeNfcTag.tagUid,
        })
      : '';
    res.json({ activeNfcTag, tablePath });
  });

  // Activate / suspend / deactivate a restaurant account
  app.patch('/api/admin/restaurants/:id/status', requireSuperAdmin, (req: AdminRequest, res: Response) => {
    const status = req.body?.accountStatus;
    if (!['active', 'suspended', 'deactivated'].includes(status)) {
      res.status(400).json({ error: 'Invalid account status.' });
      return;
    }
    const state = db.get();
    const rest = state.restaurants.find((r) => r.id === req.params.id);
    if (!rest) {
      res.status(404).json({ error: 'Restaurant not found.' });
      return;
    }
    rest.accountStatus = status;
    db.addAudit(
      rest.id,
      req.adminProfile!.fullName,
      `RESTAURANT_${status.toUpperCase()}`,
      'restaurant',
      rest.id,
      { name: rest.name },
    );
    db.save();
    res.json({ restaurant: rest });
  });

  // Set exact allocated table count for a restaurant (Admin-controlled)
  app.put('/api/admin/restaurants/:id/tables', requireSuperAdmin, (req: AdminRequest, res: Response) => {
    const schema = z.object({
      tableCount: z.number().int().min(0).max(200),
      defaultCapacity: z.number().int().min(1).max(30).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Enter a valid table count between 0 and 200.' });
      return;
    }

    const state = db.get();
    const rest = state.restaurants.find((r) => r.id === req.params.id);
    if (!rest) {
      res.status(404).json({ error: 'Restaurant not found.' });
      return;
    }

    const targetCount = parsed.data.tableCount;
    const defaultCap = parsed.data.defaultCapacity ?? 4;
    const now = new Date().toISOString();

    const existing = state.restaurantTables
      .filter((t) => t.restaurantId === rest.id)
      .sort((a, b) => a.tableNumber.localeCompare(b.tableNumber, undefined, { numeric: true }));

    // Activate first targetCount existing tables and deactivate any excess
    for (let i = 0; i < existing.length; i++) {
      const tbl = existing[i];
      const shouldBeActive = i < targetCount;
      tbl.isActive = shouldBeActive;

      const activeTag = state.nfcTags.find((n) => n.restaurantId === rest.id && n.tableId === tbl.id && n.isActive);
      if (shouldBeActive) {
        if (!activeTag) {
          const tagUid = `TBL-${rest.slug.slice(0, 4).toUpperCase()}-${tbl.tableNumber}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
          state.nfcTags.push({
            id: crypto.randomUUID(),
            restaurantId: rest.id,
            tableId: tbl.id,
            tagUid,
            nfcUrl: buildSignedTablePath({
              restaurantId: rest.id,
              slug: rest.slug,
              tableId: tbl.id,
              tableNumber: tbl.tableNumber,
              tagUid,
            }),
            isActive: true,
            deactivatedAt: null,
            createdAt: now,
          });
        }
      } else {
        for (const tag of state.nfcTags.filter((n) => n.restaurantId === rest.id && n.tableId === tbl.id && n.isActive)) {
          tag.isActive = false;
          tag.deactivatedAt = now;
        }
      }
    }

    // Create additional tables if targetCount exceeds existing records
    const usedNumbers = new Set(existing.map((t) => t.tableNumber.toLowerCase()));
    let nextNum = 1;
    let currentCount = existing.length;
    while (currentCount < targetCount) {
      let candidate = String(nextNum).padStart(2, '0');
      while (usedNumbers.has(candidate.toLowerCase())) {
        nextNum += 1;
        candidate = String(nextNum).padStart(2, '0');
      }
      usedNumbers.add(candidate.toLowerCase());
      const tableId = crypto.randomUUID();
      state.restaurantTables.push({
        id: tableId,
        restaurantId: rest.id,
        tableNumber: candidate,
        label: `Table ${candidate}`,
        capacity: defaultCap,
        status: 'available',
        mergedIntoTableId: null,
        isActive: true,
      });
      const tagUid = `TBL-${rest.slug.slice(0, 4).toUpperCase()}-${candidate}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
      state.nfcTags.push({
        id: crypto.randomUUID(),
        restaurantId: rest.id,
        tableId,
        tagUid,
        nfcUrl: buildSignedTablePath({
          restaurantId: rest.id,
          slug: rest.slug,
          tableId,
          tableNumber: candidate,
          tagUid,
        }),
        isActive: true,
        deactivatedAt: null,
        createdAt: now,
      });
      currentCount += 1;
      nextNum += 1;
    }

    const activeTables = state.restaurantTables
      .filter((t) => t.restaurantId === rest.id && t.isActive)
      .sort((a, b) => a.tableNumber.localeCompare(b.tableNumber, undefined, { numeric: true }));

    db.addNotification(
      rest.id,
      'tables_updated',
      `Tables Updated (${activeTables.length})`,
      `Admin has assigned ${activeTables.length} active ${activeTables.length === 1 ? 'table' : 'tables'} to your restaurant.`,
    );
    db.addAudit(
      rest.id,
      req.adminProfile!.fullName,
      'ADMIN_TABLES_ALLOCATED',
      'restaurant',
      rest.id,
      { restaurantName: rest.name, tableCount: activeTables.length },
    );
    db.save();
    broadcastRestaurantEvent(rest.id, 'table_updated', { tableCount: activeTables.length });
    res.json({ tablesCount: activeTables.length, tables: activeTables });
  });

  // Create or update subscription plan
  const planSchema = z.object({
    name: z.string().min(2).max(80),
    billingCycle: z.enum(['monthly', 'quarterly', 'half_yearly', 'yearly', 'custom']),
    price: z.number().min(0),
    currency: z.string().min(3).max(5).default('INR'),
    durationDays: z.number().int().min(1).max(3650),
    trialDays: z.number().int().min(0).max(180),
    maxTables: z.number().int().min(1).max(10000),
    maxStaff: z.number().int().min(1).max(10000),
    maxMenuItems: z.number().int().min(1).max(50000),
    features: z.array(z.string().min(1)).default([]),
    isActive: z.boolean().default(true),
  });

  app.post('/api/admin/plans', requireSuperAdmin, (req: AdminRequest, res: Response) => {
    const parsed = planSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid subscription plan fields.' });
      return;
    }
    const plan = { id: crypto.randomUUID(), ...parsed.data };
    db.get().subscriptionPlans.push(plan);
    db.addAudit(null, req.adminProfile!.fullName, 'PLAN_CREATED', 'subscription_plan', plan.id, {
      name: plan.name,
      price: plan.price,
    });
    db.save();
    res.status(201).json({ plan });
  });

  app.patch('/api/admin/plans/:id', requireSuperAdmin, (req: AdminRequest, res: Response) => {
    const state = db.get();
    const plan = state.subscriptionPlans.find((p) => p.id === req.params.id);
    if (!plan) {
      res.status(404).json({ error: 'Plan not found.' });
      return;
    }
    const parsed = planSchema.partial().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid plan update payload.' });
      return;
    }
    Object.assign(plan, parsed.data);
    db.addAudit(null, req.adminProfile!.fullName, 'PLAN_UPDATED', 'subscription_plan', plan.id, {
      name: plan.name,
    });
    db.save();
    res.json({ plan });
  });

  // Manage a restaurant subscription (extend, expire, suspend, set grace period)
  app.patch('/api/admin/subscriptions/:id', requireSuperAdmin, (req: AdminRequest, res: Response) => {
    const state = db.get();
    const sub = state.subscriptions.find((s) => s.id === req.params.id);
    if (!sub) {
      res.status(404).json({ error: 'Subscription not found.' });
      return;
    }
    const schema = z.object({
      status: z.enum(['trial', 'active', 'payment_pending', 'expired', 'suspended', 'cancelled']).optional(),
      planId: z.string().optional(),
      extendDays: z.number().int().min(-365).max(1095).optional(),
      graceDays: z.number().int().min(0).max(60).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid subscription adjustment.' });
      return;
    }

    if (parsed.data.planId && state.subscriptionPlans.some((p) => p.id === parsed.data.planId)) {
      sub.planId = parsed.data.planId;
    }
    if (parsed.data.status) {
      sub.status = parsed.data.status;
      if (parsed.data.status === 'expired') {
        sub.endsAt = new Date(Date.now() - 86400000).toISOString();
        sub.graceUntil = null;
      }
      if (parsed.data.status === 'active' && new Date(sub.endsAt).getTime() < Date.now()) {
        const plan = state.subscriptionPlans.find((p) => p.id === sub.planId);
        const days = plan?.durationDays || 30;
        sub.endsAt = new Date(Date.now() + days * 86400000).toISOString();
      }
    }
    if (typeof parsed.data.extendDays === 'number') {
      const base = Math.max(Date.now(), new Date(sub.endsAt).getTime());
      sub.endsAt = new Date(base + parsed.data.extendDays * 86400000).toISOString();
      if (parsed.data.extendDays > 0 && sub.status === 'expired') {
        sub.status = 'active';
      }
    }
    if (typeof parsed.data.graceDays === 'number') {
      sub.graceUntil =
        parsed.data.graceDays > 0
          ? new Date(Math.max(Date.now(), new Date(sub.endsAt).getTime()) + parsed.data.graceDays * 86400000).toISOString()
          : null;
    }

    db.addNotification(
      sub.restaurantId,
      'subscription_update',
      `Subscription Status: ${sub.status.toUpperCase()}`,
      `Your subscription expiry is now ${new Date(sub.endsAt).toLocaleDateString()}.`,
    );
    db.addAudit(
      sub.restaurantId,
      req.adminProfile!.fullName,
      'SUBSCRIPTION_MODIFIED',
      'subscription',
      sub.id,
      parsed.data,
    );
    db.save();
    res.json({ subscription: db.evaluateSubscription(sub.restaurantId) });
  });

  // Update platform-wide settings
  app.patch('/api/admin/settings', requireSuperAdmin, (req: AdminRequest, res: Response) => {
    const schema = z.object({
      platformName: z.string().min(2).max(80).optional(),
      defaultTrialDays: z.number().int().min(0).max(90).optional(),
      defaultGraceDays: z.number().int().min(0).max(30).optional(),
      supportEmail: z.string().email().optional(),
      supportPhone: z.string().min(6).max(25).optional(),
      allowSelfRegistration: z.boolean().optional(),
      maintenanceMode: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid platform settings payload.' });
      return;
    }
    const state = db.get();
    Object.assign(state.platformSettings, parsed.data);
    db.addAudit(null, req.adminProfile!.fullName, 'PLATFORM_SETTINGS_UPDATED', 'platform_settings', null, parsed.data);
    db.save();
    res.json({ platformSettings: state.platformSettings });
  });

  // Respond to or resolve support tickets
  app.patch('/api/admin/support/:id', requireSuperAdmin, (req: AdminRequest, res: Response) => {
    const state = db.get();
    const ticket = state.supportTickets.find((t) => t.id === req.params.id);
    if (!ticket) {
      res.status(404).json({ error: 'Support ticket not found.' });
      return;
    }
    const status = req.body?.status;
    if (status && ['open', 'in_progress', 'resolved'].includes(status)) {
      ticket.status = status;
    }
    if (typeof req.body?.adminReply === 'string') {
      ticket.adminReply = req.body.adminReply.trim().slice(0, 1000);
    }
    ticket.updatedAt = new Date().toISOString();
    db.addNotification(
      ticket.restaurantId,
      'support_reply',
      `Support Update: ${ticket.subject}`,
      ticket.adminReply || `Ticket marked as ${ticket.status}.`,
    );
    db.save();
    res.json({ ticket });
  });
}
