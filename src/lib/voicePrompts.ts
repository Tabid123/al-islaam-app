// Voice prompts (cod tilmaameed) for the customer flow.
// Audio files live in public/voices/*.mp3 (recorded prompts supplied by admin).
// One shared player: sequences never overlap, navigating stops playback,
// mute choice is persisted, and a blocked autoplay is retried on the
// customer's first tap anywhere (mobile browsers require a gesture).

export const VOICES = {
  welcome: '/voices/welcome.mp3',
  providerSelection: '/voices/provider-selection.mp3',
  categories: '/voices/categories.mp3',
  packages: '/voices/packages.mp3',
  packagesHormuud: '/voices/packages-hormuud.mp3',
  paymentMethod: '/voices/payment-method.mp3',
  payerNumber: '/voices/payer-number.mp3',
  confirmation: '/voices/confirmation.mp3',
  receiverHormuudInternet: '/voices/receiver-hormuud-internet.mp3',
  receiverHormuudVoice: '/voices/receiver-hormuud-voice.mp3',
  receiverSomnetInternet: '/voices/receiver-somnet-internet.mp3',
  receiverSomnetVoice: '/voices/receiver-somnet-voice.mp3',
  receiverSomtelInternet: '/voices/receiver-somtel-internet.mp3',
  receiverSomtelVoice: '/voices/receiver-somtel-voice.mp3',
  receiverAmtel: '/voices/receiver-amtel.mp3',
  receiverSomlink: '/voices/receiver-somlink.mp3',
  receiver5g: '/voices/receiver-5g.mp3',
  receiverDsl: '/voices/receiver-dsl.mp3',
  receiverAdsl: '/voices/receiver-adsl.mp3',
  receiverAdslArday: '/voices/receiver-adsl-arday.mp3',
  // Copied from Iftin-Resellers-System offline mode prompt (public/audio/offline.wav).
  offline: '/voices/offline.mp3',
  // Copied from Iftin-Resellers-System (public/audio/phone.wav + otp.wav).
  phone: '/voices/phone.mp3',
  otp: '/voices/otp.mp3',
} as const;

/** Receiver-number prompt for a provider/category, or null if none recorded. */
export function receiverVoiceFor(providerName?: string | null, categoryName?: string | null, packageName?: string | null): string | null {
  const provider = (providerName || '').toLowerCase();
  const category = (categoryName || '').toLowerCase();
  const isVoice = /ku ?hadal|voice|hadal/.test(category);
  const pkg = (packageName || '').toLowerCase();
  // Live catalog spells it 'ADSL ARDEY KII HORE' (e), not 'arday' (a) — match both, before generic ADSL.
  if (/ard[ae]y|student/.test(category) || /ard[ae]y|student/.test(pkg) || /ard[ae]y|student/.test(provider)) return VOICES.receiverAdslArday;
  if (category.includes('adsl')) return VOICES.receiverAdsl;
  if (category.includes('5g')) return VOICES.receiver5g;
  if (category.includes('dsl')) return VOICES.receiverDsl;
  if (provider.includes('hormuud')) return isVoice ? VOICES.receiverHormuudVoice : VOICES.receiverHormuudInternet;
  if (provider.includes('somnet')) return isVoice ? VOICES.receiverSomnetVoice : VOICES.receiverSomnetInternet;
  if (provider.includes('somtel')) return isVoice ? VOICES.receiverSomtelVoice : VOICES.receiverSomtelInternet;
  if (provider.includes('amtel')) return VOICES.receiverAmtel;
  if (provider.includes('somlink')) return VOICES.receiverSomlink;
  return null;
}

const MUTE_KEY = 'al-islaam-voice-muted';
const listeners = new Set<() => void>();

export function isVoiceMuted(): boolean {
  try { return localStorage.getItem(MUTE_KEY) === 'true'; } catch { return false; }
}

export function setVoiceMuted(muted: boolean) {
  try { localStorage.setItem(MUTE_KEY, String(muted)); } catch {}
  if (muted) stopVoice();
  listeners.forEach((fn) => fn());
}

export function onVoiceMuteChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

// Audio is stored as base64 text (public/voices/*.mp3.b64) because the
// GitHub connector used to ship this cannot push binary files. Decoded to a
// Blob URL once per prompt and cached for the session.
const blobUrlCache = new Map<string, Promise<string>>();
export function resolveVoiceUrl(url: string): Promise<string> {
  let cached = blobUrlCache.get(url);
  if (!cached) {
    cached = fetch(`${url}.b64`)
      .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.text(); })
      .then((b64) => {
        const bin = atob(b64.replace(/\s/g, ''));
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return URL.createObjectURL(new Blob([bytes], { type: 'audio/mpeg' }));
      });
    blobUrlCache.set(url, cached);
  }
  return cached;
}

let current: HTMLAudioElement | null = null;
let queue: string[] = [];
let lastSequence: string[] = [];
let lastKey = '';
let pendingBlocked: string[] | null = null;
let gestureHooked = false;

function hookGestureRetry() {
  if (gestureHooked || typeof window === 'undefined') return;
  gestureHooked = true;
  const retry = () => {
    if (pendingBlocked && !isVoiceMuted()) {
      const seq = pendingBlocked;
      pendingBlocked = null;
      playVoiceSequence(seq, lastKey, true);
    }
  };
  window.addEventListener('pointerdown', retry, { passive: true });
  window.addEventListener('keydown', retry);
}

async function playNext() {
  const url = queue.shift();
  if (!url) { current = null; return; }
  let src = url;
  try { src = await resolveVoiceUrl(url); } catch { playNext(); return; }
  if (isVoiceMuted()) { queue = []; current = null; return; }
  const audio = new Audio(src);
  audio.preload = 'auto';
  audio.setAttribute('playsinline', 'true');
  current = audio;
  audio.onended = () => { if (current === audio) playNext(); };
  audio.onerror = () => { if (current === audio) playNext(); };
  audio.play().catch(() => {
    // Autoplay blocked (no user gesture yet): remember and retry on first tap.
    if (current === audio) {
      pendingBlocked = [url, ...queue];
      queue = [];
      current = null;
      hookGestureRetry();
    }
  });
}

/**
 * Play a sequence of prompts in order, replacing anything currently playing.
 * `key` dedupes repeat calls for the same screen (e.g. React re-renders);
 * pass force=true for an explicit replay tap.
 */
export function playVoiceSequence(urls: (string | null | undefined)[], key: string, force = false) {
  const seq = urls.filter((u): u is string => !!u);
  if (!seq.length || isVoiceMuted()) return;
  if (!force && key && key === lastKey) return;
  lastKey = key;
  lastSequence = seq;
  pendingBlocked = null;
  stopVoice(true);
  queue = [...seq];
  playNext();
}

export function replayLastVoice() {
  if (lastSequence.length) playVoiceSequence(lastSequence, lastKey, true);
}

export function hasLastVoice(): boolean {
  return lastSequence.length > 0;
}

export function stopVoice(keepKey = false) {
  queue = [];
  if (current) {
    current.onended = null;
    current.onerror = null;
    current.pause();
    current = null;
  }
  if (!keepKey) {
    pendingBlocked = null;
    lastKey = '';
  }
}
