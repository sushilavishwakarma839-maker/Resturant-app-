import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import type { AuthSession, NfcTag, OrderItem, Profile, Restaurant, RestaurantTable } from '../src/types/saas.js';
import { calculateAuthoritativeBill } from './billing.js';
import { addRestaurantListener, broadcastRestaurantEvent } from './events.js';
import { verifyFirebaseIdToken, type VerifiedFirebaseUser } from './firebase-token.js';
import { dispatchKitchenOrderAlerts } from './notifications.js';
import {
  buildSignedTablePath,
  checkRateLimit,
  hashPassword,
  signAuthToken,
  slugify,
  verifyAuthToken,
  verifyPassword,
  verifyTableLink,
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

const SESSION_COOKIE_NAME = 'tp_session';

function setSessionCookie(res: Response, token: string): void {
  res.append(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; Max-Age=86400; HttpOnly; Secure; SameSite=None; Partitioned`,
  );
}

function clearSessionCookie(res: Response): void {
  res.append(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned`,
  );
}

function readCookieValue(req: Request, name: string): string | null {
  const cookieHeader = req.headers.cookie;
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    if (key === name) {
      try {
        return decodeURIComponent(part.slice(eqIdx + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

function hasValidCookieRequestOrigin(req: Request): boolean {
  if (req.headers['x-requested-with'] === 'TablePulseSPA') {
    return true;
  }
  const origin = req.headers.origin;
  const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (!origin || !hostHeader) return false;
  try {
    return new URL(origin).host.toLowerCase() === hostHeader;
  } catch {
    return false;
  }
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    const bearer = header.slice(7).trim();
    if (bearer) return bearer;
  }
  const cookieToken = readCookieValue(req, SESSION_COOKIE_NAME);
  if (!cookieToken) return null;
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return cookieToken;
  }
  return hasValidCookieRequestOrigin(req) ? cookieToken : null;
}

function normalizeDigits(value: string): string {
  return value.replace(/\D/g, '');
}

function phonesMatch(stored: string | undefined | null, input: string): boolean {
  if (!stored) return false;
  const a = normalizeDigits(stored);
  const b = normalizeDigits(input);
  if (a.length < 7 || b.length < 7) return false;
  if (a === b) return true;
  if (a.length >= 10 && b.length >= 10) {
    return a.slice(-10) === b.slice(-10);
  }
  return false;
}

function normalizeSlugInput(value: string): string {
  const trimmed = value.trim().toLowerCase();
  const urlMatch = trimmed.match(/\/r\/([^/?#]+)/);
  if (urlMatch && urlMatch[1]) {
    return decodeURIComponent(urlMatch[1]).toLowerCase();
  }
  return trimmed.replace(/^\/+|\/+$/g, '');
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

    const session = buildAuthSession(adminProfile);
    setSessionCookie(res, session.token);
    res.status(201).json({ session });
  });

  const registerOwnerSchema = z.object({
    ownerName: z.string().trim().min(2, 'Enter the owner full name (at least 2 characters).').max(80),
    restaurantName: z.string().trim().min(2, 'Enter your restaurant name (at least 2 characters).').max(100),
    email: z.string().trim().email('Enter a valid owner email address.'),
    mobile: z.string().trim().min(7, 'Enter a valid mobile number (at least 7 digits).').max(25),
    password: z.string().min(6, 'Password must be at least 6 characters.').max(100),
    address: z.string().trim().min(2, 'Enter your restaurant address.').max(240),
    restaurantType: z.string().trim().min(2).max(60),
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
      const firstIssue = parsed.error.issues[0]?.message;
      res.status(400).json({
        error: firstIssue || 'Please complete all required restaurant registration fields.',
      });
      return;
    }

    const emailLower = parsed.data.email.trim().toLowerCase();
    if (state.profiles.some((p) => p.email.toLowerCase() === emailLower)) {
      res.status(409).json({
        error: 'An account with this email is already registered. Switch to Log In instead.',
      });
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
      `Welcome to Resturant - Hub (${trialDays}-Day Trial Active)`,
      `Login Email: ${ownerProfile.email} · Restaurant Code: ${slug} · 4 table links starting at /r/${slug}/t/01 are ready.`,
    );
    db.addAudit(restaurantId, ownerProfile.fullName, 'RESTAURANT_REGISTERED', 'restaurant', restaurantId, {
      slug,
      plan: selectedPlan.name,
    });
    db.save();

    const session = buildAuthSession(ownerProfile, restaurantId);
    setSessionCookie(res, session.token);
    res.status(201).json({ session });
  });

  const loginSchema = z.object({
    identifier: z.string().trim().min(2), // email, mobile, restaurant code/slug, or staff username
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
      res.status(400).json({ error: 'Enter your email, mobile, or restaurant code and password.' });
      return;
    }

    const state = db.get();
    const rawId = parsed.data.identifier.trim();
    const idLower = rawId.toLowerCase();
    const idSlug = normalizeSlugInput(rawId);
    const idSlugified = slugify(rawId);
    const rawSlugFilter = parsed.data.restaurantSlug?.trim() || '';
    const slugFilter = rawSlugFilter ? normalizeSlugInput(rawSlugFilter) : '';
    const slugFilterSlugified = rawSlugFilter ? slugify(rawSlugFilter) : '';
    const slugFilterLower = rawSlugFilter.toLowerCase();

    const matchesBranchFilter = (r: Restaurant): boolean => {
      if (!rawSlugFilter) return true;
      const rSlug = r.slug.toLowerCase();
      const rName = r.name.trim().toLowerCase();
      return (
        rSlug === slugFilter ||
        (Boolean(slugFilterSlugified) && rSlug === slugFilterSlugified) ||
        rName === slugFilterLower
      );
    };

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
      const session = buildAuthSession(envAdmin);
      setSessionCookie(res, session.token);
      res.json({ session });
      return;
    }

    type LoginCandidate = { profile: StoredProfile; restaurantId: string | null };
    const candidates: LoginCandidate[] = [];
    const seenProfileKeys = new Set<string>();
    const addCandidate = (p: StoredProfile | undefined, restId: string | null) => {
      if (!p) return;
      const key = `${p.id}:${restId || ''}`;
      if (seenProfileKeys.has(key)) return;
      seenProfileKeys.add(key);
      candidates.push({ profile: p, restaurantId: restId });
    };

    // 1) Direct profile email match
    for (const p of state.profiles) {
      if (p.email.trim().toLowerCase() === idLower) {
        addCandidate(p, null);
      }
    }

    // 2) Restaurant contact email, slug, slugified name, or exact restaurant name match
    for (const r of state.restaurants) {
      const rEmail = r.email.trim().toLowerCase();
      const rSlug = r.slug.trim().toLowerCase();
      const rName = r.name.trim().toLowerCase();
      if (
        rEmail === idLower ||
        rSlug === idSlug ||
        (Boolean(idSlugified) && rSlug === idSlugified) ||
        rName === idLower
      ) {
        const owner = state.profiles.find((p) => p.id === r.ownerProfileId);
        addCandidate(owner, r.id);
      }
    }

    // 3) Staff username match (optionally scoped by restaurantSlug)
    for (const m of state.restaurantMembers) {
      if (m.username.trim().toLowerCase() !== idLower) continue;
      const rest = state.restaurants.find((r) => r.id === m.restaurantId);
      if (rest && !matchesBranchFilter(rest)) continue;
      const staffProf = state.profiles.find((p) => p.id === m.profileId);
      addCandidate(staffProf, m.restaurantId);
    }

    // 4) Mobile number match (owner/staff profile mobile or restaurant mobile)
    if (normalizeDigits(rawId).length >= 7) {
      for (const p of state.profiles) {
        if (phonesMatch(p.mobile, rawId)) {
          addCandidate(p, null);
        }
      }
      for (const r of state.restaurants) {
        if (phonesMatch(r.mobile, rawId)) {
          const owner = state.profiles.find((p) => p.id === r.ownerProfileId);
          addCandidate(owner, r.id);
        }
      }
    }

    // 5) Owner/staff full name match (case-insensitive)
    for (const p of state.profiles) {
      if (p.globalRole !== 'super_admin' && p.fullName.trim().toLowerCase() === idLower) {
        addCandidate(p, null);
      }
    }

    if (candidates.length === 0) {
      res.status(401).json({
        error: 'Account not found. Check your email, mobile number, restaurant name, or restaurant code.',
      });
      return;
    }

    // If multiple candidates match (e.g. shared mobile or name), prefer the one whose password verifies
    const verifiedCandidate =
      candidates.find(
        (c) => c.profile.isActive && c.profile.passwordHash && verifyPassword(parsed.data.password, c.profile.passwordHash),
      ) ||
      candidates.find((c) => c.profile.isActive && c.profile.globalRole === 'owner' && !c.profile.passwordHash) ||
      candidates.find((c) => c.profile.isActive) ||
      candidates[0];

    const profile = verifiedCandidate.profile;
    let targetRestaurantId: string | null = verifiedCandidate.restaurantId;

    if (!profile.isActive) {
      res.status(403).json({ error: 'This account has been deactivated. Contact your administrator.' });
      return;
    }

    // First-run password claim for seeded/unclaimed restaurant owner profiles
    if (profile.globalRole === 'owner' && !profile.passwordHash) {
      if (parsed.data.password.length < 6) {
        res.status(400).json({
          error: 'Set a password of at least 6 characters to activate this restaurant owner login.',
        });
        return;
      }
      profile.passwordHash = hashPassword(parsed.data.password);
      db.addAudit(
        targetRestaurantId,
        profile.fullName,
        'OWNER_PASSWORD_CLAIMED',
        'profile',
        profile.id,
      );
    } else if (!profile.passwordHash || !verifyPassword(parsed.data.password, profile.passwordHash)) {
      res.status(401).json({
        error: 'Incorrect password. Please try again or ask Admin to reset your password.',
      });
      return;
    }

    // Verify restaurant ownership / active account status for restaurant owners
    if (profile.globalRole === 'owner') {
      const ownedBranches = state.restaurants.filter((r) => r.ownerProfileId === profile.id);
      if (ownedBranches.length === 0) {
        res.status(403).json({
          error: 'No restaurant is linked to this owner account yet. Contact platform support.',
        });
        return;
      }
      if (rawSlugFilter) {
        const branchByFilter = ownedBranches.find((b) => matchesBranchFilter(b));
        if (!branchByFilter) {
          res.status(404).json({
            error: 'Restaurant code does not match your account. Leave it blank or check the code.',
          });
          return;
        }
        targetRestaurantId = branchByFilter.id;
      }
      const selectedBranch =
        (targetRestaurantId ? ownedBranches.find((b) => b.id === targetRestaurantId) : null) ||
        ownedBranches.find((b) => b.accountStatus === 'active') ||
        ownedBranches[0];
      if (!selectedBranch || selectedBranch.accountStatus !== 'active') {
        res.status(403).json({
          error: `This restaurant account is currently ${selectedBranch?.accountStatus || 'inactive'}. Contact platform support.`,
        });
        return;
      }
      targetRestaurantId = selectedBranch.id;
    }

    // For staff, verify membership and restaurant are active
    if (profile.globalRole === 'staff') {
      const member = state.restaurantMembers.find(
        (m) =>
          m.profileId === profile!.id &&
          m.isActive &&
          (!targetRestaurantId || m.restaurantId === targetRestaurantId),
      );
      if (!member) {
        res.status(403).json({ error: 'Your staff account is currently inactive.' });
        return;
      }
      const staffRest = state.restaurants.find((r) => r.id === member.restaurantId);
      if (!staffRest || staffRest.accountStatus !== 'active') {
        res.status(403).json({
          error: `This restaurant account is currently ${staffRest?.accountStatus || 'inactive'}. Contact your restaurant owner.`,
        });
        return;
      }
      targetRestaurantId = member.restaurantId;
      member.lastActiveAt = new Date().toISOString();
    }

    db.save();
    const session = buildAuthSession(profile, targetRestaurantId);
    setSessionCookie(res, session.token);
    res.json({ session });
  });

  app.post('/api/auth/logout', (_req: Request, res: Response) => {
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  app.get('/api/auth/me', (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const payload = verifyAuthToken(token);
    if (!payload) {
      clearSessionCookie(res);
      res.status(401).json({ error: 'Session expired. Please sign in again.' });
      return;
    }
    const profile = db.get().profiles.find((p) => p.id === payload.sub && p.isActive);
    if (!profile) {
      clearSessionCookie(res);
      res.status(401).json({ error: 'User account not found.' });
      return;
    }
    const session = buildAuthSession(profile, payload.restaurantId);
    if (profile.globalRole !== 'super_admin') {
      if (!session.restaurant || session.restaurant.accountStatus !== 'active') {
        clearSessionCookie(res);
        res.status(403).json({ error: 'Restaurant account is inactive or unavailable.' });
        return;
      }
    }
    setSessionCookie(res, session.token);
    res.json({ session });
  });

  const cloudTableSchema = z.object({
    tableId: z.string().min(1).max(128),
    tableNumber: z.string().min(1).max(20),
    label: z.string().min(1).max(80),
    capacity: z.number().min(1).max(100),
    isActive: z.boolean().default(true),
  });

  const cloudMenuItemSchema = z.object({
    itemId: z.string().min(1).max(128),
    categoryName: z.string().min(1).max(80),
    name: z.string().min(1).max(120),
    description: z.string().max(500).optional().default(''),
    price: z.number().min(0).max(1_000_000),
    halfPrice: z.number().min(0).max(1_000_000).optional(),
    dietaryType: z.enum(['veg', 'non_veg', 'vegan', 'egg']).default('veg'),
    isAvailable: z.boolean().default(true),
    prepTimeMins: z.number().min(0).max(240).default(15),
    imageUrl: z.string().max(500).optional().default(''),
  });

  const cloudRestaurantBundleSchema = z.object({
    restaurantId: z.string().min(1).max(128),
    ownerUid: z.string().min(1).max(128),
    slug: z.string().min(2).max(80),
    name: z.string().min(2).max(120),
    restaurantType: z.string().min(1).max(80).default('Casual Dining'),
    currency: z.string().min(3).max(5).default('INR'),
    accountStatus: z.enum(['active', 'suspended', 'deactivated']).default('active'),
    ownerName: z.string().min(1).max(100).optional(),
    ownerEmail: z.string().email().max(200).optional(),
    mobile: z.string().max(30).optional().default(''),
    address: z.string().max(240).optional().default(''),
    gstin: z.string().max(30).optional().default(''),
    openingHours: z.string().max(80).optional().default('10:00 AM – 11:00 PM'),
    description: z.string().max(500).optional().default(''),
    tables: z.array(cloudTableSchema).max(200).optional().default([]),
    menuItems: z.array(cloudMenuItemSchema).max(500).optional().default([]),
  });

  const SUPER_ADMIN_EMAIL = 'rkg606008@gmail.com';

  function restoreCloudRestaurantsForUser(
    verified: VerifiedFirebaseUser,
    bundles: Array<z.infer<typeof cloudRestaurantBundleSchema>>,
  ): { restoredCount: number; restoredSlugs: string[] } {
    const state = db.get();
    const isSuperAdmin = verified.email === SUPER_ADMIN_EMAIL;
    let restoredCount = 0;
    const restoredSlugs: string[] = [];

    for (const bundle of bundles) {
      // Strict ownership check: non-admins may only restore restaurants owned by their verified Firebase UID
      if (!isSuperAdmin && bundle.ownerUid !== verified.uid) {
        continue;
      }

      const safeSlug = slugify(bundle.slug || bundle.name) || 'restaurant';
      const existingRest = state.restaurants.find(
        (r) => r.id === bundle.restaurantId || r.slug.toLowerCase() === safeSlug,
      );
      if (existingRest) {
        continue;
      }

      const ownerEmailLower = (
        isSuperAdmin && bundle.ownerEmail ? bundle.ownerEmail : verified.email
      )
        .trim()
        .toLowerCase();
      const ownerFullName = (bundle.ownerName || verified.name || 'Restaurant Owner').trim();
      const now = new Date();
      const nowIso = now.toISOString();

      let ownerProfile = state.profiles.find(
        (p) => p.email.trim().toLowerCase() === ownerEmailLower,
      );
      if (!ownerProfile) {
        ownerProfile = {
          id: crypto.randomUUID(),
          fullName: ownerFullName,
          email: ownerEmailLower,
          mobile: bundle.mobile || '',
          globalRole: ownerEmailLower === SUPER_ADMIN_EMAIL ? 'super_admin' : 'owner',
          isActive: true,
          passwordHash: '', // Claimable via Google login or first email+password sign-in
          createdAt: nowIso,
        };
        state.profiles.push(ownerProfile);
      }

      const restaurantId = bundle.restaurantId;
      const restaurant: Restaurant = {
        id: restaurantId,
        ownerProfileId: ownerProfile.id,
        parentRestaurantId: null,
        slug: safeSlug,
        name: bundle.name.trim(),
        restaurantType: bundle.restaurantType.trim() || 'Casual Dining',
        address: bundle.address?.trim() || 'Saved Restaurant Address',
        email: ownerEmailLower,
        mobile: bundle.mobile?.trim() || ownerProfile.mobile || '',
        logoUrl: '',
        coverImageUrl: '/src/assets/images/hero_restaurant_ops_1796440849355.jpg',
        description:
          bundle.description?.trim() ||
          `${bundle.name.trim()} — fresh kitchen dishes ordered straight from your table.`,
        openingHours: bundle.openingHours?.trim() || '10:00 AM – 11:00 PM',
        gstin: bundle.gstin?.trim() || '',
        currency: bundle.currency || 'INR',
        selfOrderingEnabled: true,
        accountStatus: bundle.accountStatus || 'active',
        createdAt: nowIso,
      };
      state.restaurants.push(restaurant);
      state.roles.push(...createDefaultRolesForRestaurant(restaurantId));

      const defaultPlan = state.subscriptionPlans.find((p) => p.isActive) || state.subscriptionPlans[0];
      if (defaultPlan) {
        const trialDays = defaultPlan.trialDays ?? state.platformSettings.defaultTrialDays;
        const graceDays = state.platformSettings.defaultGraceDays;
        const endsAt = new Date(now.getTime() + trialDays * 86400000);
        const graceUntil = new Date(endsAt.getTime() + graceDays * 86400000);
        state.subscriptions.push({
          id: crypto.randomUUID(),
          restaurantId,
          planId: defaultPlan.id,
          status: 'trial',
          startsAt: nowIso,
          endsAt: endsAt.toISOString(),
          graceUntil: graceUntil.toISOString(),
          autoRenew: false,
          createdAt: nowIso,
        });
      }

      state.taxSettings.push({
        id: crypto.randomUUID(),
        restaurantId,
        taxLabel: 'GST',
        cgstPercent: 2.5,
        sgstPercent: 2.5,
        serviceChargePercent: 5,
        enableRoundOff: true,
        invoicePrefix: safeSlug.slice(0, 3).toUpperCase(),
        nextInvoiceNumber: 1001,
        invoiceFooter: `Thank you for dining at ${restaurant.name}!`,
        billLanguage: 'en',
        printerPaperWidth: '80mm',
        enabledPaymentMethods: ['cash', 'upi', 'card', 'online'],
      });

      const tablesToCreate =
        bundle.tables.length > 0
          ? bundle.tables
          : [1, 2, 3, 4].map((i) => ({
              tableId: crypto.randomUUID(),
              tableNumber: String(i).padStart(2, '0'),
              label: `Table ${String(i).padStart(2, '0')}`,
              capacity: i % 2 === 0 ? 4 : 2,
              isActive: true,
            }));

      for (const tbl of tablesToCreate) {
        const tableId = tbl.tableId || crypto.randomUUID();
        state.restaurantTables.push({
          id: tableId,
          restaurantId,
          tableNumber: tbl.tableNumber,
          label: tbl.label,
          capacity: tbl.capacity,
          status: 'available',
          mergedIntoTableId: null,
          isActive: tbl.isActive,
        });
        state.nfcTags.push({
          id: crypto.randomUUID(),
          restaurantId,
          tableId,
          tagUid: `NFC-${safeSlug.slice(0, 4).toUpperCase()}-${tbl.tableNumber}-${crypto
            .randomBytes(2)
            .toString('hex')
            .toUpperCase()}`,
          nfcUrl: `/r/${safeSlug}/t/${tbl.tableNumber}`,
          isActive: tbl.isActive,
          deactivatedAt: null,
          createdAt: nowIso,
        });
      }

      if (bundle.menuItems.length > 0) {
        const catMap = new Map<string, string>();
        let sortOrder = 1;
        for (const item of bundle.menuItems) {
          const catKey = item.categoryName.trim() || 'Menu';
          let catId = catMap.get(catKey.toLowerCase());
          if (!catId) {
            catId = crypto.randomUUID();
            catMap.set(catKey.toLowerCase(), catId);
            state.menuCategories.push({
              id: catId,
              restaurantId,
              name: catKey,
              description: '',
              sortOrder,
              isActive: true,
              availableFrom: '09:00',
              availableTo: '23:30',
            });
            sortOrder += 1;
          }

          const itemId = item.itemId || crypto.randomUUID();
          const hasHalf = typeof item.halfPrice === 'number' && item.halfPrice > 0 && item.halfPrice < item.price;
          const variants = hasHalf
            ? [
                {
                  id: crypto.randomUUID(),
                  restaurantId,
                  menuItemId: itemId,
                  name: 'Half',
                  priceDelta: Math.round((item.halfPrice! - item.price) * 100) / 100,
                  isDefault: false,
                },
                {
                  id: crypto.randomUUID(),
                  restaurantId,
                  menuItemId: itemId,
                  name: 'Full',
                  priceDelta: 0,
                  isDefault: true,
                },
              ]
            : [];

          state.menuItems.push({
            id: itemId,
            restaurantId,
            categoryId: catId,
            name: item.name,
            description: item.description || '',
            imageUrl: item.imageUrl || '/src/assets/images/dish_paneer_tikka_1796440850411.jpg',
            price: item.price,
            dietaryType: item.dietaryType === 'vegan' ? 'veg' : item.dietaryType,
            isAvailable: item.isAvailable,
            prepTimeMins: item.prepTimeMins,
            customizationOptions: '',
            variants,
            addons: [],
          });
        }
      }

      db.addAudit(restaurantId, verified.name, 'CLOUD_RESTAURANT_RESTORED', 'restaurant', restaurantId, {
        slug: safeSlug,
        tablesRestored: tablesToCreate.length,
        menuItemsRestored: bundle.menuItems.length,
      });
      restoredCount += 1;
      restoredSlugs.push(safeSlug);
    }

    if (restoredCount > 0) {
      db.save();
    }
    return { restoredCount, restoredSlugs };
  }

  const cloudSyncSchema = z.object({
    idToken: z.string().min(20),
    cloudRestaurants: z.array(cloudRestaurantBundleSchema).max(50).optional().default([]),
  });

  app.post('/api/sync/restore-from-cloud', async (req: Request, res: Response) => {
    const ip = req.ip || 'unknown';
    if (!checkRateLimit(`cloud-restore:${ip}`, 30, 60_000)) {
      res.status(429).json({ error: 'Too many sync requests. Please wait a moment.' });
      return;
    }

    const parsed = cloudSyncSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid cloud restore payload.' });
      return;
    }

    try {
      const verified = await verifyFirebaseIdToken(parsed.data.idToken);
      if (!verified) {
        res.status(401).json({ error: 'Invalid or expired Google session token.' });
        return;
      }
      const result = restoreCloudRestaurantsForUser(verified, parsed.data.cloudRestaurants);
      res.json({ ok: true, ...result });
    } catch (err) {
      console.error('Cloud restore verification error:', err);
      res.status(500).json({ error: 'Unable to verify cloud session right now.' });
    }
  });

  app.post('/api/auth/google-session', async (req: Request, res: Response) => {
    const ip = req.ip || 'unknown';
    if (!checkRateLimit(`google-auth:${ip}`, 25, 60_000)) {
      res.status(429).json({ error: 'Too many sign-in attempts. Please wait a minute.' });
      return;
    }

    const parsed = cloudSyncSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Valid Google sign-in token is required.' });
      return;
    }

    try {
      const verified = await verifyFirebaseIdToken(parsed.data.idToken);
      if (!verified) {
        res.status(401).json({ error: 'Could not verify Google sign-in token. Please try again.' });
        return;
      }

      const restored = restoreCloudRestaurantsForUser(verified, parsed.data.cloudRestaurants);
      const state = db.get();

      // Super Admin sign-in with verified Google account
      if (verified.email === SUPER_ADMIN_EMAIL) {
        let adminProfile = state.profiles.find(
          (p) => p.globalRole === 'super_admin' && p.email.trim().toLowerCase() === SUPER_ADMIN_EMAIL,
        );
        if (!adminProfile) {
          adminProfile = {
            id: crypto.randomUUID(),
            fullName: verified.name || 'Super Admin',
            email: SUPER_ADMIN_EMAIL,
            mobile: '',
            globalRole: 'super_admin',
            isActive: true,
            passwordHash: '',
            createdAt: new Date().toISOString(),
          };
          state.profiles.push(adminProfile);
          db.save();
        }
        const session = buildAuthSession(adminProfile);
        setSessionCookie(res, session.token);
        res.json({ session, restoredCount: restored.restoredCount });
        return;
      }

      // Restaurant owner sign-in by verified email
      let ownerProfile = state.profiles.find(
        (p) => p.email.trim().toLowerCase() === verified.email && p.isActive,
      );
      if (!ownerProfile) {
        const restByEmail = state.restaurants.find(
          (r) => r.email.trim().toLowerCase() === verified.email && r.accountStatus === 'active',
        );
        if (restByEmail) {
          ownerProfile = state.profiles.find((p) => p.id === restByEmail.ownerProfileId && p.isActive);
        }
      }

      if (ownerProfile) {
        const ownedBranches = state.restaurants.filter(
          (r) => r.ownerProfileId === ownerProfile!.id && r.accountStatus === 'active',
        );
        if (ownedBranches.length > 0 || ownerProfile.globalRole === 'super_admin') {
          const session = buildAuthSession(ownerProfile, ownedBranches[0]?.id || null);
          setSessionCookie(res, session.token);
          res.json({ session, restoredCount: restored.restoredCount });
          return;
        }
      }

      // Verified Google user has no restaurant yet — guide into 1-step registration
      res.json({
        needsOnboarding: true,
        googleProfile: {
          email: verified.email,
          name: verified.name,
        },
        restoredCount: restored.restoredCount,
      });
    } catch (err) {
      console.error('Google session login error:', err);
      res.status(500).json({ error: 'Unable to complete Google sign-in right now.' });
    }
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
    const session = buildAuthSession(profile, branch.id);
    setSessionCookie(res, session.token);
    res.json({ session });
  });

  // ===========================================================================
  // DYNAMIC NFC / QR CUSTOMER MENU SYSTEM (/r/:slug/t/:tableNumber)
  // ===========================================================================
  function extractTableKey(req: Request): string {
    if (typeof req.query.k === 'string') return req.query.k;
    if (typeof req.body?.tableKey === 'string') return req.body.tableKey;
    return '';
  }

  function resolveValidatedTable(
    slug: string,
    tableNumber: string,
    tableKey: string,
  ):
    | { error: string; status: number }
    | {
        restaurant: Restaurant;
        table: RestaurantTable;
        activeTag: NfcTag;
        sub: NonNullable<ReturnType<typeof db.evaluateSubscription>>;
      } {
    const state = db.get();
    const rawSlug = slug.trim();
    const rawTableNum = tableNumber.trim();
    const restaurant = state.restaurants.find((r) => r.slug === rawSlug);
    if (!restaurant) {
      return {
        error:
          'Invalid or modified table URL. Restaurant link does not match—please scan the official QR code or tap the NFC tag on your table.',
        status: 403,
      };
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

    // Strict exact table number match so changing 01 -> 1 or 01 -> 02 is rejected
    const table = state.restaurantTables.find(
      (t) => t.restaurantId === restaurant.id && t.isActive && t.tableNumber === rawTableNum,
    );
    if (!table) {
      return {
        error:
          'Invalid or modified table URL. Table number is invalid—please scan the official QR code or tap the NFC tag on your table.',
        status: 403 as const,
      };
    }

    const tableTags = state.nfcTags.filter(
      (tag) => tag.restaurantId === restaurant.id && tag.tableId === table.id,
    );
    let activeTag = tableTags.find((tag) => tag.isActive) || null;
    if (!activeTag) {
      if (tableTags.length > 0) {
        return {
          error: `The NFC/QR tag for Table ${table.tableNumber} has been deactivated. Please ask staff for the updated tag.`,
          status: 410 as const,
        };
      }
      const tagUid = `NFC-${restaurant.slug.slice(0, 4).toUpperCase()}-${table.tableNumber}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
      activeTag = {
        id: crypto.randomUUID(),
        restaurantId: restaurant.id,
        tableId: table.id,
        tagUid,
        nfcUrl: buildSignedTablePath({
          restaurantId: restaurant.id,
          slug: restaurant.slug,
          tableId: table.id,
          tableNumber: table.tableNumber,
          tagUid,
        }),
        isActive: true,
        deactivatedAt: null,
        createdAt: new Date().toISOString(),
      };
      state.nfcTags.push(activeTag);
      db.save();
    }

    const signatureValid = verifyTableLink(
      {
        restaurantId: restaurant.id,
        slug: restaurant.slug,
        tableId: table.id,
        tableNumber: table.tableNumber,
        tagUid: activeTag.tagUid,
      },
      tableKey,
    );
    if (!signatureValid) {
      return {
        error:
          'Invalid or modified table URL. Manual edits to table links are blocked for security—please scan the official QR code or tap the NFC tag on your table.',
        status: 403 as const,
      };
    }

    return { restaurant, table, activeTag, sub };
  }

  // Real-time SSE stream for public customer table menu (order status updates without polling lag)
  app.get('/api/public/menu/:slug/:tableNumber/events', (req: Request, res: Response) => {
    const result = resolveValidatedTable(
      String(req.params.slug || ''),
      String(req.params.tableNumber || ''),
      extractTableKey(req),
    );
    if ('error' in result) {
      res.status(result.status).end();
      return;
    }
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    res.write(`event: connected\ndata: ${JSON.stringify({ tableId: result.table.id })}\n\n`);

    const remove = addRestaurantListener(result.restaurant.id, res);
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

  app.get('/api/public/menu/:slug/:tableNumber', (req: Request, res: Response) => {
    const result = resolveValidatedTable(
      String(req.params.slug || ''),
      String(req.params.tableNumber || ''),
      extractTableKey(req),
    );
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
    const openSessions = state.tableSessions
      .filter(
        (s) =>
          s.restaurantId === restaurant.id &&
          s.tableId === effectiveTableId &&
          s.status !== 'closed',
      )
      .sort((a, b) => b.openedAt.localeCompare(a.openedAt));
    const activeSession = openSessions[0] || null;
    const openSessionIds = new Set(openSessions.map((s) => s.id));

    const sessionOrders = state.orders
      .filter(
        (o) =>
          o.restaurantId === restaurant.id &&
          ((openSessionIds.size > 0 && openSessionIds.has(o.sessionId)) ||
            (o.tableId === effectiveTableId &&
              !['completed', 'cancelled'].includes(o.status))),
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const tax = state.taxSettings.find((t) => t.restaurantId === restaurant.id) || {
      id: 'default-tax',
      restaurantId: restaurant.id,
      taxLabel: 'GST',
      cgstPercent: 2.5,
      sgstPercent: 2.5,
      serviceChargePercent: 0,
      enableRoundOff: true,
      invoicePrefix: 'INV',
      nextInvoiceNumber: 1001,
      invoiceFooter: '',
      billLanguage: 'en',
      printerPaperWidth: '80mm' as const,
      enabledPaymentMethods: ['cash' as const, 'upi' as const, 'card' as const],
    };
    const existingBill = activeSession
      ? state.bills.find(
          (b) => b.restaurantId === restaurant.id && b.sessionId === activeSession.id,
        ) || null
      : null;

    const runningBillPreview =
      sessionOrders.length > 0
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

    const result = resolveValidatedTable(
      String(req.params.slug || ''),
      String(req.params.tableNumber || ''),
      extractTableKey(req),
    );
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

      const itemVariants = Array.isArray(dbItem.variants) ? dbItem.variants : [];
      const itemAddons = Array.isArray(dbItem.addons) ? dbItem.addons : [];
      const dbVariant = line.variantId
        ? itemVariants.find((v) => v.id === line.variantId) || null
        : itemVariants.find((v) => v.isDefault) || null;

      const selectedAddons = (line.addonIds || [])
        .map((aid) => itemAddons.find((a) => a.id === aid && a.isAvailable))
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
    if (table.id !== effectiveTable.id) {
      table.status = 'order_pending';
    }

    db.addNotification(
      restaurant.id,
      'order_new',
      `New NFC Order ${orderNumber} · Table ${effectiveTable.tableNumber}`,
      `${orderItems.reduce((s, i) => s + i.quantity, 0)} items placed via Table ${effectiveTable.tableNumber} NFC menu.`,
    );
    db.save();
    broadcastRestaurantEvent(restaurant.id, 'order_created', {
      orderId,
      orderNumber,
      source: 'nfc_guest',
      tableId: effectiveTable.id,
      tableNumber: effectiveTable.tableNumber,
      items: orderItems.map((i) => ({ quantity: i.quantity, itemName: i.itemName })),
    });
    broadcastRestaurantEvent(restaurant.id, 'table_updated', {
      tableId: effectiveTable.id,
      status: effectiveTable.status,
    });

    // Fire background Lock-Screen Web Push & Kitchen SMS alert (non-blocking)
    void dispatchKitchenOrderAlerts({ restaurant, order: newOrder }).catch((err) => {
      console.error('Kitchen order alert dispatch error:', err);
    });

    res.status(201).json({ order: newOrder });
  });

  app.post('/api/public/menu/:slug/:tableNumber/assist', (req: Request, res: Response) => {
    const ip = req.ip || 'unknown';
    if (!checkRateLimit(`assist:${ip}`, 10, 60_000)) {
      res.status(429).json({ error: 'Assistance already requested. Staff are on the way.' });
      return;
    }

    const result = resolveValidatedTable(
      String(req.params.slug || ''),
      String(req.params.tableNumber || ''),
      extractTableKey(req),
    );
    if ('error' in result) {
      res.status(result.status).json({ error: result.error });
      return;
    }

    const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 180) : 'Guest requested table assistance';
    if (result.table.status === 'available') {
      result.table.status = 'occupied';
    }
    db.addNotification(
      result.restaurant.id,
      'assistance',
      `Assistance Needed · Table ${result.table.tableNumber}`,
      note || 'Guest tapped Call Waiter on the NFC table menu.',
    );
    db.save();
    broadcastRestaurantEvent(result.restaurant.id, 'assistance_requested', {
      tableId: result.table.id,
      tableNumber: result.table.tableNumber,
      note,
    });
    broadcastRestaurantEvent(result.restaurant.id, 'table_updated', {
      tableId: result.table.id,
      status: result.table.status,
    });
    res.json({ ok: true, message: `Waiter notified for Table ${result.table.tableNumber}.` });
  });

  app.post('/api/public/menu/:slug/:tableNumber/feedback', (req: Request, res: Response) => {
    const result = resolveValidatedTable(
      String(req.params.slug || ''),
      String(req.params.tableNumber || ''),
      extractTableKey(req),
    );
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
