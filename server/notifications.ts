import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type * as WebPushTypes from 'web-push';
import type { KitchenAlertLog, Order, Restaurant } from '../src/types/saas.js';
import { broadcastRestaurantEvent } from './events.js';
import { db } from './store.js';

const require = createRequire(import.meta.url);
const webpush = require('web-push') as typeof WebPushTypes;

interface VapidKeyPair {
  publicKey: string;
  privateKey: string;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const VAPID_FILE = path.join(DATA_DIR, 'vapid-keys.json');

let cachedVapid: VapidKeyPair | null = null;
let vapidConfigured = false;

function ensureVapidKeys(): VapidKeyPair {
  if (cachedVapid) return cachedVapid;

  const envPub = process.env.VAPID_PUBLIC_KEY?.trim() || '';
  const envPriv = process.env.VAPID_PRIVATE_KEY?.trim() || '';
  if (envPub && envPriv) {
    cachedVapid = { publicKey: envPub, privateKey: envPriv };
  } else {
    try {
      if (fs.existsSync(VAPID_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(VAPID_FILE, 'utf8')) as Partial<VapidKeyPair>;
        if (parsed.publicKey && parsed.privateKey) {
          cachedVapid = { publicKey: parsed.publicKey, privateKey: parsed.privateKey };
        }
      }
    } catch {
      // Regenerate below if unreadable
    }

    if (!cachedVapid) {
      const generated = webpush.generateVAPIDKeys();
      cachedVapid = {
        publicKey: generated.publicKey,
        privateKey: generated.privateKey,
      };
      try {
        if (!fs.existsSync(DATA_DIR)) {
          fs.mkdirSync(DATA_DIR, { recursive: true });
        }
        fs.writeFileSync(VAPID_FILE, JSON.stringify(cachedVapid, null, 2), 'utf8');
      } catch (err) {
        console.error('Warning: unable to persist generated VAPID keys:', err);
      }
    }
  }

  if (!vapidConfigured) {
    const subject =
      process.env.VAPID_SUBJECT?.trim() || 'mailto:rkg606008@gmail.com';
    webpush.setVapidDetails(subject, cachedVapid.publicKey, cachedVapid.privateKey);
    vapidConfigured = true;
  }

  return cachedVapid;
}

export function getVapidPublicKey(): string {
  return ensureVapidKeys().publicKey;
}

export function getSmsGatewayInfo(): { configured: boolean; provider: string } {
  if (
    process.env.TWILIO_ACCOUNT_SID?.trim() &&
    process.env.TWILIO_AUTH_TOKEN?.trim() &&
    process.env.TWILIO_FROM_NUMBER?.trim()
  ) {
    return { configured: true, provider: 'Twilio SMS' };
  }
  if (process.env.FAST2SMS_API_KEY?.trim()) {
    return { configured: true, provider: 'Fast2SMS' };
  }
  if (process.env.SMS_WEBHOOK_URL?.trim()) {
    return { configured: true, provider: 'SMS Webhook' };
  }
  return { configured: false, provider: 'None (Web Push Active)' };
}

function normalizePhoneForSms(raw: string): string {
  const cleaned = raw.trim().replace(/[^\d+]/g, '');
  if (!cleaned) return '';
  if (cleaned.startsWith('+')) return cleaned;
  const digits = cleaned.replace(/\D/g, '');
  if (digits.length === 10) return `+91${digits}`;
  if (digits.length > 10) return `+${digits}`;
  return digits;
}

async function dispatchExternalSms(
  toRaw: string,
  message: string,
  meta: { restaurantId: string; restaurantName: string; orderNumber: string; tableNumber: string },
): Promise<{ status: KitchenAlertLog['smsStatus']; provider: string; error?: string }> {
  const to = normalizePhoneForSms(toRaw);
  if (!to) {
    return { status: 'disabled', provider: 'None', error: 'No kitchen phone number configured.' };
  }

  // 1) Twilio REST API
  const twilioSid = process.env.TWILIO_ACCOUNT_SID?.trim();
  const twilioToken = process.env.TWILIO_AUTH_TOKEN?.trim();
  const twilioFrom = process.env.TWILIO_FROM_NUMBER?.trim();
  if (twilioSid && twilioToken && twilioFrom) {
    try {
      const form = new URLSearchParams();
      form.set('To', to);
      form.set('From', twilioFrom);
      form.set('Body', message);
      const auth = Buffer.from(`${twilioSid}:${twilioToken}`).toString('base64');
      const res = await fetch(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(twilioSid)}/Messages.json`,
        {
          method: 'POST',
          headers: {
            Authorization: `Basic ${auth}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: form.toString(),
        },
      );
      if (res.ok) {
        return { status: 'sent', provider: 'Twilio SMS' };
      }
      const errText = await res.text().catch(() => `HTTP ${res.status}`);
      return { status: 'failed', provider: 'Twilio SMS', error: errText.slice(0, 180) };
    } catch (err) {
      return {
        status: 'failed',
        provider: 'Twilio SMS',
        error: err instanceof Error ? err.message : 'Network error',
      };
    }
  }

  // 2) Fast2SMS (India)
  const fast2SmsKey = process.env.FAST2SMS_API_KEY?.trim();
  if (fast2SmsKey) {
    try {
      const indian10 = to.replace(/\D/g, '').slice(-10);
      const res = await fetch('https://www.fast2sms.com/dev/bulkV2', {
        method: 'POST',
        headers: {
          authorization: fast2SmsKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          route: 'q',
          message,
          numbers: indian10,
        }),
      });
      if (res.ok) {
        return { status: 'sent', provider: 'Fast2SMS' };
      }
      const errText = await res.text().catch(() => `HTTP ${res.status}`);
      return { status: 'failed', provider: 'Fast2SMS', error: errText.slice(0, 180) };
    } catch (err) {
      return {
        status: 'failed',
        provider: 'Fast2SMS',
        error: err instanceof Error ? err.message : 'Network error',
      };
    }
  }

  // 3) Custom SMS Webhook (MSG91 / Exotel / n8n / Custom Gateway)
  const webhookUrl = process.env.SMS_WEBHOOK_URL?.trim();
  if (webhookUrl) {
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (process.env.SMS_WEBHOOK_SECRET?.trim()) {
        headers['X-Webhook-Secret'] = process.env.SMS_WEBHOOK_SECRET.trim();
      }
      const res = await fetch(webhookUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          to,
          message,
          ...meta,
        }),
      });
      if (res.ok) {
        return { status: 'sent', provider: 'SMS Webhook' };
      }
      const errText = await res.text().catch(() => `HTTP ${res.status}`);
      return { status: 'failed', provider: 'SMS Webhook', error: errText.slice(0, 180) };
    } catch (err) {
      return {
        status: 'failed',
        provider: 'SMS Webhook',
        error: err instanceof Error ? err.message : 'Network error',
      };
    }
  }

  return {
    status: 'logged_no_gateway',
    provider: 'None (Web Push Active)',
  };
}

export async function sendWebPushToRestaurant(
  restaurantId: string,
  payload: {
    title: string;
    body: string;
    tag: string;
    url?: string;
    orderNumber?: string;
    tableNumber?: string;
  },
): Promise<number> {
  ensureVapidKeys();
  const state = db.get();
  const subs = (state.pushSubscriptions || []).filter((s) => s.restaurantId === restaurantId);
  if (subs.length === 0) return 0;

  let sentCount = 0;
  const expiredIds = new Set<string>();
  const jsonPayload = JSON.stringify({
    title: payload.title,
    body: payload.body,
    tag: payload.tag,
    url: payload.url || '/dashboard?tab=kds',
    orderNumber: payload.orderNumber || '',
    tableNumber: payload.tableNumber || '',
    ts: Date.now(),
  });

  await Promise.all(
    subs.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: sub.keys,
          },
          jsonPayload,
          {
            TTL: 180,
            urgency: 'high',
          },
        );
        sentCount += 1;
      } catch (err: unknown) {
        const statusCode =
          typeof err === 'object' && err !== null && 'statusCode' in err
            ? Number((err as { statusCode?: number }).statusCode)
            : 0;
        if (statusCode === 404 || statusCode === 410) {
          expiredIds.add(sub.id);
        }
      }
    }),
  );

  if (expiredIds.size > 0 && state.pushSubscriptions) {
    state.pushSubscriptions = state.pushSubscriptions.filter((s) => !expiredIds.has(s.id));
    db.save();
  }

  return sentCount;
}

export async function dispatchKitchenOrderAlerts(params: {
  restaurant: Restaurant;
  order: Pick<Order, 'id' | 'orderNumber' | 'tableNumber' | 'items' | 'specialInstructions' | 'subtotal'>;
}): Promise<KitchenAlertLog> {
  const { restaurant, order } = params;
  const itemsText = order.items
    .slice(0, 6)
    .map((it) => `${it.quantity}x ${it.itemName}${it.variantName ? ` (${it.variantName})` : ''}`)
    .join(', ');
  const extraCount = order.items.length > 6 ? ` +${order.items.length - 6} more` : '';
  const noteLine = order.specialInstructions ? ` | Note: ${order.specialInstructions}` : '';

  const smsMessage = `New Order ${order.orderNumber} - Table ${order.tableNumber} (${restaurant.name}): ${itemsText}${extraCount}${noteLine}`;
  const pushTitle = `New Order ${order.orderNumber} · Table ${order.tableNumber}`;
  const pushBody = `${itemsText}${extraCount}${noteLine}`;

  const recipientPhone = (restaurant.kitchenAlertPhone || restaurant.mobile || '').trim();
  const smsEnabled = restaurant.kitchenSmsEnabled !== false;

  const [pushSentCount, smsResult] = await Promise.all([
    sendWebPushToRestaurant(restaurant.id, {
      title: pushTitle,
      body: pushBody,
      tag: `kitchen-order-${order.id}`,
      url: '/dashboard?tab=kds',
      orderNumber: order.orderNumber,
      tableNumber: order.tableNumber,
    }),
    smsEnabled
      ? dispatchExternalSms(recipientPhone, smsMessage, {
          restaurantId: restaurant.id,
          restaurantName: restaurant.name,
          orderNumber: order.orderNumber,
          tableNumber: order.tableNumber,
        })
      : Promise.resolve({
          status: 'disabled' as const,
          provider: 'Disabled',
          error: undefined,
        }),
  ]);

  const logEntry: KitchenAlertLog = {
    id: crypto.randomUUID(),
    restaurantId: restaurant.id,
    orderId: order.id,
    orderNumber: order.orderNumber,
    tableNumber: order.tableNumber,
    recipientPhone,
    message: smsMessage,
    smsStatus: smsResult.status,
    smsProvider: smsResult.provider,
    smsError: smsResult.error,
    pushSentCount,
    createdAt: new Date().toISOString(),
  };

  const state = db.get();
  if (!state.kitchenAlerts) state.kitchenAlerts = [];
  state.kitchenAlerts.unshift(logEntry);
  if (state.kitchenAlerts.length > 200) {
    state.kitchenAlerts = state.kitchenAlerts.slice(0, 200);
  }
  db.save();

  broadcastRestaurantEvent(restaurant.id, 'kitchen_alert_logged', {
    alertId: logEntry.id,
    orderNumber: logEntry.orderNumber,
    tableNumber: logEntry.tableNumber,
    smsStatus: logEntry.smsStatus,
    pushSentCount: logEntry.pushSentCount,
  });

  return logEntry;
}
