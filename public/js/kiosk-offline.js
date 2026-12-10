// =============================================================================
//  Public /kiosk: offline cache of the last card on a personal phone.
//  Only direct links (`/kiosk?uid=…`, `/kiosk?guest=1`), never the shared kiosk
//  terminal or the admin preview. When the network fails, the last card is shown
//  with an "Offline – data k HH:MM" banner. The Service Worker (`/kiosk-sw.js`)
//  caches only the static /kiosk shell, never `/api/*`.
// =============================================================================

import { kt, kDate } from './kiosk-i18n.js';

export const KIOSK_CARD_CACHE_KEY = 'mc_kiosk_card_cache';
export const KIOSK_SW_URL = '/kiosk-sw.js';

const sameUid = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();

/**
 * Stores the last loaded card (only one, overwrites the previous one).
 * @param {string} uid
 * @param {object} card
 * @param {{ storage?: Storage, now?: Date }} [options]
 * @returns {boolean}
 */
export function saveKioskCardCache(uid, card, { storage = globalThis.localStorage, now = new Date() } = {}) {
  if (!storage || !uid || !card) return false;
  try {
    storage.setItem(KIOSK_CARD_CACHE_KEY, JSON.stringify({ uid: String(uid).trim(), card, savedAt: now.toISOString() }));
    return true;
  } catch {
    return false;
  }
}

/**
 * Returns the cached card for this UID, or null.
 * @param {string} uid
 * @param {{ storage?: Storage }} [options]
 * @returns {{ uid: string, card: object, savedAt: string }|null}
 */
export function loadKioskCardCache(uid, { storage = globalThis.localStorage } = {}) {
  if (!storage || !uid) return null;
  try {
    const entry = JSON.parse(storage.getItem(KIOSK_CARD_CACHE_KEY) || 'null');
    if (!entry?.card || !entry.savedAt || !sameUid(entry.uid, uid)) return null;
    return entry;
  } catch {
    return null;
  }
}

/**
 * "Offline – data k 14:05" (same day) or "Offline – data k 26. 3. 14:05" (older data).
 * @param {string} savedAt ISO timestamp
 * @param {Date} [now]
 * @param {'cs'|'en'} [lang='cs']
 * @returns {string}
 */
export function kioskOfflineBannerText(savedAt, now = new Date(), lang = 'cs') {
  const d = new Date(savedAt);
  if (Number.isNaN(d.getTime())) return kt(lang, 'offlineSaved');
  const time = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  const sameDay = d.toDateString() === now.toDateString();
  return kt(lang, 'offlineAt', { time: `${sameDay ? '' : `${kDate(lang, d.getDate(), d.getMonth() + 1)} `}${time}` });
}

/**
 * Banner markup above the card (empty when the card is live).
 * @param {string|null} savedAt
 * @param {(val: unknown) => string} escapeHtml
 * @param {'cs'|'en'} [lang='cs']
 * @returns {string}
 */
export function renderKioskOfflineBannerHtml(savedAt, escapeHtml, lang = 'cs') {
  if (!savedAt) return '';
  return `<div class="kiosk-offline-banner" id="kioskOfflineBanner" role="status">📶 ${escapeHtml(kioskOfflineBannerText(savedAt, new Date(), lang))}</div>`;
}

/**
 * Registers the network-first Service Worker for the /kiosk shell (silently ignored when unsupported).
 * @param {Navigator} [nav]
 * @returns {Promise<boolean>}
 */
export async function registerKioskServiceWorker(nav = globalThis.navigator) {
  if (!nav?.serviceWorker?.register) return false;
  try {
    await nav.serviceWorker.register(KIOSK_SW_URL, { scope: '/kiosk' });
    return true;
  } catch {
    return false;
  }
}
