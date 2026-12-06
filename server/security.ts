import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { GlobalRole } from '../src/types/saas.js';

const TOKEN_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16
    ? process.env.SESSION_SECRET
    : crypto.randomBytes(32).toString('hex');

let cachedTableLinkSecret: string | null = null;

function getTableLinkSecret(): string {
  if (cachedTableLinkSecret) return cachedTableLinkSecret;
  const envSecret =
    process.env.TABLE_LINK_SECRET ||
    process.env.AUTH_TOKEN_SECRET ||
    process.env.SESSION_SECRET ||
    '';
  if (envSecret.trim().length >= 16) {
    cachedTableLinkSecret = crypto
      .createHash('sha256')
      .update(`tablepulse-table-url-v1:${envSecret.trim()}`)
      .digest('hex');
    return cachedTableLinkSecret;
  }
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {
        appId?: string;
        firestoreDatabaseId?: string;
        projectId?: string;
      };
      const seed = `${raw.projectId || ''}|${raw.appId || ''}|${raw.firestoreDatabaseId || ''}`;
      if (seed.replace(/\|/g, '').length >= 12) {
        cachedTableLinkSecret = crypto
          .createHash('sha256')
          .update(`tablepulse-table-url-v1:${seed}`)
          .digest('hex');
        return cachedTableLinkSecret;
      }
    }
  } catch {
    // Fallback below if config is unreadable
  }
  cachedTableLinkSecret = crypto
    .createHash('sha256')
    .update(`tablepulse-table-url-v1:${TOKEN_SECRET}`)
    .digest('hex');
  return cachedTableLinkSecret;
}

export interface TableLinkSignInput {
  restaurantId: string;
  slug: string;
  tableId: string;
  tableNumber: string;
  tagUid: string;
}

export function signTableLink(input: TableLinkSignInput): string {
  const payload = [
    input.restaurantId.trim(),
    input.slug.trim(),
    input.tableId.trim(),
    input.tableNumber.trim(),
    input.tagUid.trim(),
  ].join('|');
  return crypto
    .createHmac('sha256', getTableLinkSecret())
    .update(payload)
    .digest('hex')
    .slice(0, 16);
}

export function verifyTableLink(
  input: TableLinkSignInput,
  candidateKey: string | undefined | null,
): boolean {
  if (!candidateKey || typeof candidateKey !== 'string') return false;
  const cleaned = candidateKey.trim().toLowerCase();
  if (!/^[a-f0-9]{16}$/.test(cleaned)) return false;
  const expected = signTableLink(input);
  const a = Buffer.from(cleaned, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function buildSignedTablePath(input: TableLinkSignInput): string {
  const key = signTableLink(input);
  return `/r/${encodeURIComponent(input.slug.trim())}/t/${encodeURIComponent(input.tableNumber.trim())}?k=${key}`;
}

export interface TokenPayload {
  sub: string;
  role: GlobalRole;
  restaurantId: string | null;
  exp: number;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const [, salt, hashHex] = parts;
  const candidate = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hashHex, 'hex');
  if (candidate.length !== expected.length) {
    return false;
  }
  return crypto.timingSafeEqual(candidate, expected);
}

export function signAuthToken(payload: Omit<TokenPayload, 'exp'>, ttlHours = 24): string {
  const fullPayload: TokenPayload = {
    ...payload,
    exp: Date.now() + ttlHours * 60 * 60 * 1000,
  };
  const encoded = Buffer.from(JSON.stringify(fullPayload)).toString('base64url');
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyAuthToken(token: string): TokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', TOKEN_SECRET).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as TokenPayload;
    if (!parsed.exp || Date.now() > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function sanitizeImageUrl(url: string | undefined | null): string {
  if (!url) return '';
  const trimmed = url.trim();
  if (trimmed.startsWith('/src/assets/images/') && !trimmed.includes('..')) {
    return trimmed;
  }
  if (/^\/uploads\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+\.(webp|jpe?g|png)$/.test(trimmed)) {
    return trimmed;
  }
  if (
    /^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(trimmed) &&
    trimmed.length <= 800_000
  ) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return trimmed;
    }
    return '';
  } catch {
    return '';
  }
}

export function slugify(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

const rateBuckets = new Map<string, { count: number; resetAt: number }>();

export function checkRateLimit(key: string, maxRequests: number, windowMs: number): boolean {
  const now = Date.now();
  const bucket = rateBuckets.get(key);
  if (!bucket || now > bucket.resetAt) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (bucket.count >= maxRequests) {
    return false;
  }
  bucket.count += 1;
  return true;
}
