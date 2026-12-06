import { useCallback, useEffect, useState } from 'react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

function isStandaloneMode(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

function detectIOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /iphone|ipad|ipod/i.test(navigator.userAgent);
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState<boolean>(() => isStandaloneMode());
  const [isIOS] = useState<boolean>(() => detectIOS());

  useEffect(() => {
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const promptInstall = useCallback(async (): Promise<'accepted' | 'dismissed' | 'unavailable'> => {
    if (!deferredPrompt) return 'unavailable';
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setIsInstalled(true);
    }
    setDeferredPrompt(null);
    return outcome;
  }, [deferredPrompt]);

  return {
    isInstalled,
    isIOS,
    canPromptInstall: Boolean(deferredPrompt) && !isInstalled,
    promptInstall,
  };
}

export function isPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export async function ensureServiceWorkerRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (!isPushSupported()) return null;
  const existing = await navigator.serviceWorker.getRegistration('/sw.js');
  if (existing) return existing;
  return navigator.serviceWorker.register('/sw.js', { scope: '/' });
}

export async function getCurrentPushSubscription(): Promise<PushSubscription | null> {
  if (!isPushSupported()) return null;
  try {
    const reg = await navigator.serviceWorker.getRegistration('/sw.js');
    if (!reg) return null;
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

export async function subscribeBrowserToKitchenPush(
  vapidPublicKey: string,
): Promise<{
  endpoint: string;
  keys: { p256dh: string; auth: string };
}> {
  if (!isPushSupported()) {
    throw new Error('This browser does not support lock-screen push notifications.');
  }
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error(
      'Notification permission was blocked. Please allow notifications in your browser/phone settings.',
    );
  }
  const reg = await ensureServiceWorkerRegistration();
  if (!reg) {
    throw new Error('Unable to register notification service worker.');
  }
  await navigator.serviceWorker.ready;

  let subscription = await reg.pushManager.getSubscription();
  if (!subscription) {
    subscription = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
    });
  }
  const json = subscription.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
    throw new Error('Browser returned an incomplete push subscription.');
  }
  return {
    endpoint: json.endpoint,
    keys: {
      p256dh: json.keys.p256dh,
      auth: json.keys.auth,
    },
  };
}

export async function unsubscribeBrowserFromKitchenPush(): Promise<string | null> {
  const sub = await getCurrentPushSubscription();
  if (!sub) return null;
  const endpoint = sub.endpoint;
  await sub.unsubscribe().catch(() => undefined);
  return endpoint;
}

// ---------- Kitchen Order Voice & Bell Sound Engine ----------

export type KitchenVoiceLang = 'hi-IN' | 'en-IN';

export interface KitchenVoicePrefs {
  enabled: boolean;
  lang: KitchenVoiceLang;
}

const VOICE_ENABLED_KEY = 'resthub_kitchen_voice_enabled';
const VOICE_LANG_KEY = 'resthub_kitchen_voice_lang';

let sharedAudioCtx: AudioContext | null = null;
const announcedOrderIds = new Map<string, number>();

export function getKitchenVoicePrefs(): KitchenVoicePrefs {
  if (typeof window === 'undefined') return { enabled: true, lang: 'hi-IN' };
  const rawEnabled = window.localStorage.getItem(VOICE_ENABLED_KEY);
  const rawLang = window.localStorage.getItem(VOICE_LANG_KEY);
  return {
    enabled: rawEnabled === null ? true : rawEnabled === 'true',
    lang: rawLang === 'en-IN' ? 'en-IN' : 'hi-IN',
  };
}

export function setKitchenVoicePrefs(prefs: Partial<KitchenVoicePrefs>): KitchenVoicePrefs {
  const next: KitchenVoicePrefs = { ...getKitchenVoicePrefs(), ...prefs };
  if (typeof window !== 'undefined') {
    window.localStorage.setItem(VOICE_ENABLED_KEY, String(next.enabled));
    window.localStorage.setItem(VOICE_LANG_KEY, next.lang);
  }
  return next;
}

function getOrCreateAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    sharedAudioCtx = new AudioCtx();
  }
  return sharedAudioCtx;
}

export function unlockKitchenAudio(): void {
  try {
    const ctx = getOrCreateAudioContext();
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      // Pre-load available voices so first spoken alert picks Hindi/Indian English cleanly
      window.speechSynthesis.getVoices();
    }
  } catch {
    // ignore
  }
}

export function playKitchenOrderChime(): void {
  if (typeof window === 'undefined') return;
  try {
    const ctx = getOrCreateAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }

    // Crisp 2-burst kitchen service bell chime (bright + unmistakable in a busy kitchen)
    const bursts = [
      { offset: 0, freqs: [1046.5, 1318.51, 1567.98] },
      { offset: 0.42, freqs: [1046.5, 1318.51, 1567.98] },
    ];
    const now = ctx.currentTime;

    for (const burst of bursts) {
      burst.freqs.forEach((freq, idx) => {
        const start = now + burst.offset + idx * 0.095;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, start);
        gain.gain.setValueAtTime(0.001, start);
        gain.gain.exponentialRampToValueAtTime(0.32, start + 0.018);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.28);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.3);
      });
    }
  } catch {
    // Autoplay audio may be blocked until first user tap; ignore gracefully
  }
}

export interface VoiceOrderInput {
  orderId?: string | null;
  tableNumber?: string | number | null;
  orderNumber?: string | null;
  items?: Array<{ quantity: number; itemName: string }>;
  customText?: string;
}

function shouldSkipDuplicate(orderId?: string | null): boolean {
  if (!orderId) return false;
  const now = Date.now();
  // Prune old entries older than 5 minutes
  for (const [id, ts] of announcedOrderIds.entries()) {
    if (now - ts > 5 * 60 * 1000) announcedOrderIds.delete(id);
  }
  if (announcedOrderIds.has(orderId)) return true;
  announcedOrderIds.set(orderId, now);
  return false;
}

function buildVoiceAnnouncementText(input: VoiceOrderInput, lang: KitchenVoiceLang): string {
  if (input.customText?.trim()) return input.customText.trim();

  const tablePart = input.tableNumber ? `Table ${input.tableNumber}` : 'New Table';
  const itemsList = (input.items || [])
    .slice(0, 4)
    .map((it) => `${it.quantity} ${it.itemName}`)
    .join(', ');
  const moreCount = (input.items || []).length > 4 ? (input.items || []).length - 4 : 0;

  if (lang === 'hi-IN') {
    const extra = moreCount > 0 ? `, aur ${moreCount} aur items` : '';
    return itemsList
      ? `Naya order aaya hai! ${tablePart}. ${itemsList}${extra}.`
      : `Naya order aaya hai! ${tablePart}. Kripya kitchen check karein.`;
  }

  const extra = moreCount > 0 ? `, and ${moreCount} more items` : '';
  return itemsList
    ? `New order received! ${tablePart}. ${itemsList}${extra}.`
    : `New order received! ${tablePart}. Please check the kitchen queue.`;
}

function speakKitchenText(text: string, lang: KitchenVoiceLang): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    const synth = window.speechSynthesis;
    synth.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = lang;
    utterance.rate = 0.98;
    utterance.pitch = 1.05;
    utterance.volume = 1.0;

    const voices = synth.getVoices();
    const preferred =
      voices.find((v) => v.lang.toLowerCase() === lang.toLowerCase()) ||
      voices.find((v) => v.lang.toLowerCase().startsWith(lang.slice(0, 2).toLowerCase())) ||
      voices.find((v) => v.lang.toLowerCase().startsWith('en'));
    if (preferred) {
      utterance.voice = preferred;
    }

    synth.speak(utterance);
  } catch {
    // SpeechSynthesis unavailable or blocked; bell chime still played
  }
}

export function announceKitchenOrderVoice(
  input: VoiceOrderInput,
  options?: { force?: boolean; langOverride?: KitchenVoiceLang },
): boolean {
  const prefs = getKitchenVoicePrefs();
  if (!options?.force && !prefs.enabled) return false;
  if (!options?.force && shouldSkipDuplicate(input.orderId)) return false;

  const lang = options?.langOverride || prefs.lang;

  // 1. Trigger vibration on mobile phones if supported
  try {
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      navigator.vibrate([250, 100, 250, 100, 350]);
    }
  } catch {
    // ignore
  }

  // 2. Play loud 2-burst kitchen service bell immediately
  playKitchenOrderChime();

  // 3. Speak the table number & ordered items right after the bell chime (~750ms)
  const spokenText = buildVoiceAnnouncementText(input, lang);
  window.setTimeout(() => {
    speakKitchenText(spokenText, lang);
  }, 750);

  return true;
}
