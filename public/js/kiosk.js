// =============================================================================
//  Public NFC Kiosk Terminal & Participant Card (/kiosk & /kiosk?uid=<code>)
//  Pure ES6 Module – Isolated from Admin scripts (ADR-005, public/AGENTS.md)
// =============================================================================

import {
  connectKioskCardLiveEvents,
  disconnectKioskCardLiveEvents,
  refreshKioskCardSilently,
  markKioskLiveMessagesReadIfVisible
} from './kiosk-live-mail.js';
import { KIOSK_GUEST_UID, isKioskGuestUid } from './kiosk-guest.js';
import { THEME_STORAGE_KEY, applyKioskTheme, syncKioskThemeButton, toggleKioskTheme } from './kiosk-theme.js';
import { loadKioskCardCache, registerKioskServiceWorker, saveKioskCardCache } from './kiosk-offline.js';
import { escapeHtml, renderCardHtml } from './kiosk-card.js';
import { kioskLang, kt } from './kiosk-i18n.js';

export { applyKioskTheme, toggleKioskTheme, escapeHtml };

export const KIOSK_AUTO_RESET_SECONDS = 25;
const HID_BUFFER_TIMEOUT_MS = 2500;
const DEFAULT_WINDOW_TITLE = 'Mission Camp';

export const kioskState = {
  currentUid: '',
  currentCard: null,
  isDirectPassMode: false,
  isPreviewMode: false,
  showAllDays: false,
  offlineSavedAt: null,
  countdownRemaining: KIOSK_AUTO_RESET_SECONDS,
  isCountdownPaused: false,
  countdownTimer: null,
  hidBuffer: '',
  lastKeyTime: 0
};

/**
 * Extracts a clean NFC UID from either a plain code or a URL containing `?uid=...`.
 * @param {unknown} rawInput
 * @returns {string}
 */
export function extractUidFromRawInput(rawInput) {
  const str = String(rawInput ?? '').trim();
  if (!str) return '';
  const uidParamMatch = str.match(/[?&]uid=([^&#\s]+)/i);
  if (uidParamMatch && uidParamMatch[1]) {
    try {
      return decodeURIComponent(uidParamMatch[1]).trim();
    } catch {
      return uidParamMatch[1].trim();
    }
  }
  return str;
}

/**
 * Builds the HTML markup for the complete participant card (Mode 2) in the current kiosk view.
 * @param {object} card
 * @returns {string}
 */
export function renderParticipantCardHtml(card = {}) {
  return renderCardHtml(card, kioskState);
}

/**
 * Shows the edition of the open card in the header (default title when no card is open) in the card language.
 * @param {object|null} card
 */
export function syncKioskWindowTitle(card) {
  const el = typeof document !== 'undefined' ? document.getElementById('kioskWindowTitle') : null;
  if (el) el.textContent = card?.form_title || DEFAULT_WINDOW_TITLE;
  syncKioskThemeButton(kioskLang(card));
}

function syncKioskDayToggle(card) {
  const btn = typeof document !== 'undefined' ? document.getElementById('kioskDayModeToggleBtn') : null;
  if (!btn) return;
  btn.style.display = card?.event_days?.length ? 'inline-flex' : 'none';
  btn.textContent = kioskState.showAllDays ? '📅' : '🗓️';
  const title = kt(kioskLang(card), kioskState.showAllDays ? 'todayOnly' : 'restOfEvent');
  btn.setAttribute?.('aria-pressed', String(kioskState.showAllDays));
  for (const attr of ['title', 'aria-label']) btn.setAttribute?.(attr, title);
}

/**
 * Přepne kartu mezi dnešním dnem a celým zbytkem akce (nepamatuje se, ticket #20).
 * @returns {boolean} nový stav `showAllDays`
 */
export function toggleKioskDayMode() {
  kioskState.showAllDays = !kioskState.showAllDays;
  const cardContentEl = typeof document !== 'undefined' ? document.getElementById('kioskCardContent') : null;
  if (kioskState.currentCard && cardContentEl) cardContentEl.innerHTML = renderParticipantCardHtml(kioskState.currentCard);
  syncKioskDayToggle(kioskState.currentCard);
  if (kioskState.countdownTimer && !kioskState.isCountdownPaused) startKioskCountdown(KIOSK_AUTO_RESET_SECONDS);
  return kioskState.showAllDays;
}

function updateCountdownDom() {
  if (typeof document === 'undefined') return;
  const secEl = document.getElementById('kioskCountdownSeconds');
  if (secEl) secEl.textContent = String(kioskState.countdownRemaining);

  const lang = kioskLang(kioskState.currentCard);
  const labelEl = document.getElementById('kioskCountdownLabel');
  if (labelEl) {
    labelEl.innerHTML = kioskState.isCountdownPaused
      ? `📌 <b>${kt(lang, 'paused')}</b>`
      : `⏱️ ${kt(lang, 'returnIn', { seconds: `<b id="kioskCountdownSeconds">${escapeHtml(kioskState.countdownRemaining)}</b>` })}`;
  }

  const barEl = document.getElementById('kioskCountdownBar');
  if (barEl) {
    const pct = Math.max(0, Math.min(100, Math.round((kioskState.countdownRemaining / KIOSK_AUTO_RESET_SECONDS) * 100)));
    barEl.style.width = `${pct}%`;
  }

  const pauseBtn = document.getElementById('kioskPauseCountdownBtn');
  const pauseText = kioskState.isCountdownPaused ? `▶️ ${kt(lang, 'resume')}` : `⏸️ ${kt(lang, 'pause')}`;
  if (pauseBtn) pauseBtn.textContent = pauseText;
  const bottomPauseBtn = document.getElementById('kioskCardBottomPauseBtn');
  if (bottomPauseBtn) bottomPauseBtn.textContent = pauseText;
  const nextBtn = document.getElementById('kioskResetBtn');
  if (nextBtn) nextBtn.textContent = `🔄 ${kt(lang, 'next')}`;
  const closeBtn = document.getElementById('kioskTitleResetBtn');
  for (const attr of ['title', 'aria-label']) closeBtn?.setAttribute?.(attr, kt(lang, 'close'));
}

/**
 * Stops the active auto-reset countdown timer.
 */
export function stopKioskCountdown() {
  if (kioskState.countdownTimer) {
    clearInterval(kioskState.countdownTimer);
    kioskState.countdownTimer = null;
  }
}

/**
 * Starts the 25-second auto-reset countdown for the displayed participant card.
 * @param {number} [seconds=KIOSK_AUTO_RESET_SECONDS]
 */
function startKioskCountdown(seconds = KIOSK_AUTO_RESET_SECONDS) {
  stopKioskCountdown();
  kioskState.countdownRemaining = seconds;
  kioskState.isCountdownPaused = false;
  updateCountdownDom();

  kioskState.countdownTimer = setInterval(() => {
    if (kioskState.isCountdownPaused) return;
    kioskState.countdownRemaining -= 1;
    updateCountdownDom();
    if (kioskState.countdownRemaining <= 0) {
      stopKioskCountdown();
      resetKioskToWelcome();
    }
  }, 1000);
}

/**
 * Toggles pausing/resuming the 25-second auto-reset countdown.
 * @returns {boolean}
 */
export function toggleKioskCountdownPause() {
  kioskState.isCountdownPaused = !kioskState.isCountdownPaused;
  updateCountdownDom();
  return kioskState.isCountdownPaused;
}

function setElDisplay(id, value) {
  const el = typeof document !== 'undefined' ? document.getElementById(id) : null;
  if (el) el.style.display = value;
}

function clearHidBufferPreview() {
  kioskState.hidBuffer = '';
  const bufferEl = typeof document !== 'undefined' ? document.getElementById('kioskBufferPreview') : null;
  if (bufferEl) {
    bufferEl.style.display = 'none';
    bufferEl.textContent = '';
  }
}

export function setKioskIdleMode(isIdle) {
  if (typeof document === 'undefined') return;
  const terminal = document.getElementById('kioskTerminalWindow');
  const hasStaffMode = Boolean(terminal?.classList?.contains?.('has-staff-mode'));
  const effectiveIdle = Boolean(isIdle) && !hasStaffMode;
  if (terminal?.classList) {
    if (effectiveIdle) terminal.classList.add('is-idle');
    else terminal.classList.remove('is-idle');
  }
  setElDisplay('kioskTitlebar', effectiveIdle ? 'none' : 'flex');
}

function syncKioskChrome(show) {
  setElDisplay('kioskTopStatusBar', show ? 'flex' : 'none');
  setElDisplay('kioskCountdownContainer', show ? 'flex' : 'none');
  setElDisplay('kioskTitleResetBtn', show ? 'inline-flex' : 'none');
}

let lookupSeq = 0;
let lookupAbort = null;

/** Drops the running card request, so its late response cannot replace a newer card or the welcome screen. */
function cancelPendingLookup() {
  lookupSeq += 1;
  lookupAbort?.abort();
  lookupAbort = null;
}

/**
 * Clears the participant card, removes `?uid=` from URL, and returns to the Kiosk welcome screen.
 */
export function resetKioskToWelcome() {
  cancelPendingLookup();
  stopKioskCountdown();
  disconnectKioskCardLiveEvents();
  kioskState.currentUid = '';
  kioskState.currentCard = null;
  kioskState.isDirectPassMode = false;
  kioskState.isPreviewMode = false;
  kioskState.isCountdownPaused = false;
  kioskState.showAllDays = false;
  syncKioskDayToggle(null);
  clearHidBufferPreview();

  if (typeof window !== 'undefined' && window.history?.replaceState) {
    window.history.replaceState(null, '', '/kiosk');
  }
  if (typeof document === 'undefined') return;

  syncKioskWindowTitle(null);
  setKioskIdleMode(true);
  setElDisplay('kioskWelcomeView', 'flex');
  setElDisplay('kioskCardView', 'none');
  setElDisplay('kioskStaffResultView', 'none');
  setElDisplay('kioskErrorBox', 'none');
  syncKioskChrome(false);
  const cardContentEl = document.getElementById('kioskCardContent');
  if (cardContentEl) cardContentEl.innerHTML = '';
}

/**
 * Displays an error box on the kiosk terminal when a UID lookup fails.
 * @param {string} message
 */
function showKioskError(message) {
  stopKioskCountdown();
  disconnectKioskCardLiveEvents();
  if (typeof document === 'undefined') return;
  setKioskIdleMode(true);
  setElDisplay('kioskWelcomeView', 'flex');
  setElDisplay('kioskCardView', 'none');
  syncKioskChrome(false);
  syncKioskDayToggle(null);
  syncKioskWindowTitle(null);
  const errorMsgEl = document.getElementById('kioskErrorMessage');
  if (errorMsgEl) errorMsgEl.textContent = message || 'Visačka nebyla nalezena.';
  setElDisplay('kioskErrorBox', 'block');
}

/**
 * Fetches participant card data from `GET /api/kiosk/lookup?uid=<code >` and renders Mode 2.
 * @param {string} rawInput
 * @param {{ updateHistory?: boolean, directPass?: boolean, skipStaff?: boolean, preview?: boolean, fromStaff?: boolean }} [options={}]
 *   `fromStaff`: card opened from a staff scan – closable, but without the auto-reset countdown.
 * @returns {Promise<object|null>}
 */
export async function lookupParticipantByUid(rawInput, { updateHistory = true, directPass = false, skipStaff = false, preview = false, fromStaff = false } = {}) {
  const uid = extractUidFromRawInput(rawInput);
  if (!uid) {
    showKioskError('Zadejte kód visačky.');
    return null;
  }

  cancelPendingLookup(); // odpověď na dřívější visačku nesmí přepsat pozdější
  const seq = lookupSeq;
  const { signal } = (lookupAbort = new AbortController());
  const isGuest = isKioskGuestUid(uid);
  if (!isGuest && !skipStaff && typeof window !== 'undefined' && typeof window.__kioskStaffInterceptUid === 'function') {
    const handled = await window.__kioskStaffInterceptUid(uid);
    if (handled || seq !== lookupSeq) return null;
  }
  setElDisplay('kioskStaffResultView', 'none');

  const canCache = Boolean(directPass) && !preview; // personal phone only, never the shared terminal
  let card = null;
  let offlineSavedAt = null;
  try {
    const res = await fetch(isGuest ? `/api/kiosk/guest?_t=${Date.now()}` : `/api/kiosk/lookup?uid=${encodeURIComponent(uid)}&_t=${Date.now()}`, { signal });
    if (canCache && res.status >= 500) throw new Error(`HTTP ${res.status}`); // osobní karta má uloženou kopii
    const data = await res.json();
    if (seq !== lookupSeq) return null;
    if (!res.ok || !data?.card) {
      showKioskError(data?.error || 'Visačka s tímto kódem nebyla nalezena.');
      return null;
    }
    card = data.card;
    if (canCache) saveKioskCardCache(uid, card);
  } catch (err) {
    if (seq !== lookupSeq) return null;
    const cached = canCache ? loadKioskCardCache(uid) : null;
    if (!cached) {
      showKioskError(`Chyba komunikace se serverem: ${err.message}`);
      return null;
    }
    card = cached.card;
    offlineSavedAt = cached.savedAt;
  }

  try {
    kioskState.currentUid = uid;
    kioskState.currentCard = card;
    kioskState.offlineSavedAt = offlineSavedAt;
    kioskState.isDirectPassMode = Boolean(directPass);
    kioskState.isPreviewMode = Boolean(preview);
    kioskState.showAllDays = false;
    if (updateHistory && typeof window !== 'undefined' && window.history?.replaceState) {
      window.history.replaceState(null, '', isGuest ? '/kiosk?guest=1' : `/kiosk?uid=${encodeURIComponent(uid)}`);
    }

    if (typeof document !== 'undefined') {
      setKioskIdleMode(false);
      setElDisplay('kioskErrorBox', 'none');
      setElDisplay('kioskWelcomeView', 'none');
      const cardContentEl = document.getElementById('kioskCardContent');
      if (cardContentEl) cardContentEl.innerHTML = renderParticipantCardHtml(card);
      syncKioskDayToggle(card);
      syncKioskWindowTitle(card);
      setElDisplay('kioskCardView', 'block');
      syncKioskChrome(!kioskState.isDirectPassMode && !fromStaff);
      if (fromStaff) setElDisplay('kioskTitleResetBtn', 'inline-flex');
      if (!offlineSavedAt) await markKioskLiveMessagesReadIfVisible(kioskState);
    }
    if (seq !== lookupSeq || kioskState.currentUid !== uid) return card; // mezitím zavřená nebo vystřídaná karta

    if (kioskState.isDirectPassMode || fromStaff) stopKioskCountdown();
    else startKioskCountdown(KIOSK_AUTO_RESET_SECONDS);
    if (!isGuest && !offlineSavedAt) {
      connectKioskCardLiveEvents(uid, async () => {
        const fresh = await refreshKioskCardSilently(kioskState, renderParticipantCardHtml);
        if (fresh && canCache) saveKioskCardCache(uid, fresh);
      });
    }
    return card;
  } catch (err) {
    showKioskError(`Chyba při zobrazení karty: ${err.message}`);
    return null;
  }
}

/**
 * Global USB HID keyboard reader listener (printable characters + Enter).
 * @param {KeyboardEvent} event
 * @returns {Promise<object|null>|null}
 */
export function handleKioskGlobalKeydown(event) {
  if (!event || event.ctrlKey || event.altKey || event.metaKey) return null;
  const target = event.target;
  const tagName = target?.tagName ? String(target.tagName).toUpperCase() : '';
  if (tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT' || target?.isContentEditable) return null;

  const now = Date.now();
  if (kioskState.lastKeyTime && now - kioskState.lastKeyTime > HID_BUFFER_TIMEOUT_MS) {
    kioskState.hidBuffer = '';
  }
  kioskState.lastKeyTime = now;

  if (event.key === 'Enter') {
    const code = kioskState.hidBuffer.trim();
    clearHidBufferPreview();
    if (code) {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      return lookupParticipantByUid(code);
    }
    if (!kioskState.currentCard || kioskState.isDirectPassMode) setElDisplay('kioskTopStatusBar', 'none');
    return null;
  }

  if (event.key === 'Escape') {
    clearHidBufferPreview();
    const staffResultOpen = typeof document !== 'undefined' && document.getElementById('kioskStaffResultView')?.style.display === 'flex';
    cancelPendingLookup();
    if (kioskState.currentCard || staffResultOpen) resetKioskToWelcome();
    else setElDisplay('kioskTopStatusBar', 'none');
    return null;
  }

  if (typeof event.key === 'string' && event.key.length === 1) {
    kioskState.hidBuffer += event.key;
    if (kioskState.currentCard && !kioskState.isDirectPassMode) {
      setElDisplay('kioskTopStatusBar', 'flex');
      const bufferEl = typeof document !== 'undefined' ? document.getElementById('kioskBufferPreview') : null;
      if (bufferEl) {
        bufferEl.style.display = 'inline-block';
        bufferEl.textContent = `Načítám čip: ${kioskState.hidBuffer}`;
      }
    }
  }
  return null;
}

/** Back online after showing the cached card → load live data again. */
function handleKioskOnline() {
  if (kioskState.offlineSavedAt && kioskState.currentUid) lookupParticipantByUid(kioskState.currentUid, { updateHistory: false, directPass: true });
}

/**
 * Opens the participant's own card from a direct link (`/kiosk?uid=…`) with offline support.
 * @param {string} uid
 */
export function openPersonalKioskCard(uid) {
  registerKioskServiceWorker();
  window.removeEventListener('online', handleKioskOnline);
  window.addEventListener('online', handleKioskOnline);
  return lookupParticipantByUid(uid, { updateHistory: false, directPass: true, skipStaff: true });
}

/**
 * Initializes the public `/kiosk` terminal on page load.
 */
export function initKioskTerminal() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  let savedTheme = 'light';
  if (typeof localStorage !== 'undefined') {
    try { savedTheme = localStorage.getItem(THEME_STORAGE_KEY) || 'light'; } catch {}
  }
  applyKioskTheme(savedTheme);

  window.removeEventListener('keydown', handleKioskGlobalKeydown);
  window.addEventListener('keydown', handleKioskGlobalKeydown);

  const params = new URLSearchParams(window.location.search || '');
  const initialUid = params.get('uid') || (params.get('guest') === '1' ? KIOSK_GUEST_UID : '');
  const isPreviewParam = params.get('preview') === '1' || params.get('preview') === 'true';
  let savedStaffMode = '';
  if (typeof localStorage !== 'undefined') {
    try { savedStaffMode = (localStorage.getItem('mc_kiosk_staff_mode') || '').trim(); } catch {}
  }
  if (initialUid && initialUid.trim() && (!savedStaffMode || isPreviewParam || isKioskGuestUid(initialUid))) {
    kioskState.isDirectPassMode = true;
    kioskState.isPreviewMode = isPreviewParam;
    if (isPreviewParam) lookupParticipantByUid(initialUid.trim(), { updateHistory: false, directPass: true, preview: true });
    else openPersonalKioskCard(initialUid.trim());
  } else if (!savedStaffMode) {
    setKioskIdleMode(true);
  }
}

if (typeof window !== 'undefined') {
  window.lookupParticipantByUid = lookupParticipantByUid;
  window.toggleKioskCountdownPause = toggleKioskCountdownPause;
  window.resetKioskToWelcome = resetKioskToWelcome;
  window.toggleKioskTheme = toggleKioskTheme;
  window.toggleKioskDayMode = toggleKioskDayMode;
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', initKioskTerminal);
    else initKioskTerminal();
  }
}
