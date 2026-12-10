// =============================================================================
//  Public NFC Kiosk Terminal & Participant Card (/kiosk & /kiosk?uid=<code>)
//  Pure ES6 Module – Isolated from Admin scripts (ADR-005, public/AGENTS.md)
// =============================================================================

import {
  renderKioskLiveMessagesHtml,
  connectKioskCardLiveEvents,
  disconnectKioskCardLiveEvents,
  refreshKioskCardSilently,
  markKioskLiveMessagesReadIfVisible
} from './kiosk-live-mail.js';
import { buildKioskDayFilter, isKioskPaymentOk, kioskDayBannerText } from './kiosk-day.js';
import { renderKioskLinksHtml } from './kiosk-links.js';
import { KIOSK_GUEST_UID, isKioskGuestUid, renderKioskGuestCardHtml } from './kiosk-guest.js';
import { THEME_STORAGE_KEY, applyKioskTheme, toggleKioskTheme } from './kiosk-theme.js';
import { loadKioskCardCache, registerKioskServiceWorker, renderKioskOfflineBannerHtml, saveKioskCardCache } from './kiosk-offline.js';

export { applyKioskTheme, toggleKioskTheme };

export const KIOSK_AUTO_RESET_SECONDS = 25;
const HID_BUFFER_TIMEOUT_MS = 2500;

const WORKSHOP_BLOCK_LABELS = [
  { key: 'ws_block1', label: 'Pátek dopoledne 1. část (Blok 1)' },
  { key: 'ws_block2', label: 'Pátek dopoledne 2. část (Blok 2)' },
  { key: 'ws_block3', label: 'Pátek odpoledne 1. část (Blok 3)' },
  { key: 'ws_block4', label: 'Pátek odpoledne 2. část (Blok 4)' },
  { key: 'ws_block5', label: 'Sobota odpoledne (Blok 5)' },
  { key: 'ws_block6', label: 'Neděle dopoledne 1. část (Blok 6)' },
  { key: 'ws_block7', label: 'Neděle dopoledne 2. část (Blok 7)' },
  { key: 'ws_block8', label: 'Neděle odpoledne 1. část (Blok 8)' },
  { key: 'ws_block9', label: 'Neděle odpoledne 2. část (Blok 9)' }
];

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
 * Escapes HTML special characters to prevent XSS in innerHTML templates.
 * @param {unknown} str
 * @returns {string}
 */
export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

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
 * Builds the HTML markup for the complete participant card (Mode 2).
 * @param {object} card
 * @returns {string}
 */
export function renderParticipantCardHtml(card = {}) {
  const offlineBanner = renderKioskOfflineBannerHtml(kioskState.offlineSavedAt, escapeHtml);
  if (card.is_guest) return offlineBanner + renderKioskGuestCardHtml(card, { showAll: kioskState.showAllDays, escapeHtml, withFooter: !kioskState.isDirectPassMode });
  const fullName = `${card.first_name || ''} ${card.last_name || ''}`.trim() || 'Účastník';
  const seqLabel = card.seq_id ? `#${card.seq_id}` : `#${card.id || '?'}`;
  const formTitle = card.form_title ? ` • ${escapeHtml(card.form_title)}` : '';
  const isCheckedIn = Boolean(card.is_checked_in || String(card.checked_in_at || '').trim());
  const checkedInBadge = isCheckedIn
    ? `<span class="kiosk-badge kiosk-badge-present">✅ Přítomen na akci${card.checked_in_at ? ` (${escapeHtml(card.checked_in_at)})` : ''}</span>`
    : `<span class="kiosk-badge kiosk-badge-unconfirmed">⏳ Nepřítomen</span>`;

  const payStatus = String(card.payment_status || 'Neuvedeno').trim();
  const payBadgeHtml = isKioskPaymentOk(payStatus)
    ? ''
    : `<span class="kiosk-badge kiosk-badge-unpaid">💰 Platba: ${escapeHtml(payStatus)}</span>`;
  const dayFilter = buildKioskDayFilter(card, { showAll: kioskState.showAllDays });
  const dayBanner = kioskDayBannerText(dayFilter.focusDay, { showAll: kioskState.showAllDays });
  const dayBannerHtml = dayBanner ? `<div class="kiosk-day-banner">${escapeHtml(dayBanner)}</div>` : '';

  const personalMessageHtml = renderKioskLiveMessagesHtml(card, escapeHtml);

  const chosenWorkshops = WORKSHOP_BLOCK_LABELS.filter(({ key }) => String(card[key] || '').trim());
  const activeWorkshops = chosenWorkshops.filter(({ key }) => dayFilter.isDayVisible(card.workshop_details?.[key]?.day));
  const workshopsContentHtml = activeWorkshops.length
    ? `<table class="lg-detail-table">
         <thead><tr><th>Časový blok</th><th>Zvolený workshop</th></tr></thead>
         <tbody>${activeWorkshops.map(({ key, label }) => {
           const val = String(card[key] || '').trim();
           const detail = card.workshop_details?.[key] || null;
           const displayTitle = detail ? (detail.label || detail.title || val) : val;
           const timeText = detail?.time ? String(detail.time).trim() : '';
           const roomText = detail?.room ? String(detail.room).trim() : '';
           const locText = detail?.location ? String(detail.location).trim() : '';
           const bringText = detail?.whatToBring ? String(detail.whatToBring).trim() : '';
           const placeText = roomText
             ? `${escapeHtml(roomText)}${locText ? ` (${escapeHtml(locText)})` : ''}`
             : (locText ? escapeHtml(locText) : '');
           const metaItems = [
             timeText ? `<span class="lg-ws-meta-item">🕐 ${escapeHtml(timeText)}</span>` : '',
             placeText ? `<span class="lg-ws-meta-item">📍 ${placeText}</span>` : '',
             bringText ? `<span class="lg-ws-meta-item">🎒 S sebou: ${escapeHtml(bringText)}</span>` : ''
           ].filter(Boolean);
           const metaHtml = metaItems.length ? `<div class="lg-ws-meta">${metaItems.join('')}</div>` : '';
           return `<tr class="lg-ws-row-active">
             <th>${escapeHtml(detail?.day ? `${detail.day} ${detail.part || ''}`.trim() : label)}</th>
             <td class="lg-ws-active">${escapeHtml(displayTitle)}${metaHtml}</td>
           </tr>`;
         }).join('')}</tbody>
       </table>`
    : `<p class="lg-empty-note">${chosenWorkshops.length ? 'Na tento den nemáte žádný workshop.' : 'Zatím nemáte zvolený žádný workshop.'}</p>`;

  const lunchFriday = dayFilter.isDayVisible('Pátek') ? String(card.lunch_friday || '').trim() : '';
  const lunchSunday = dayFilter.isDayVisible('Neděle') ? String(card.lunch_sunday || '').trim() : '';
  const sobotarMeals = dayFilter.isDayVisible('Sobota') ? String(card.sobotar_meals || '').trim() : '';
  const smallGroup = String(card.small_group_pref || '').trim();
  const teamRole = String(card.team_role || '').trim();
  const showSmallGroup = smallGroup && smallGroup !== '—';
  const showTeamRole = teamRole && !/^žádný$/i.test(teamRole);

  const tshirtSummary =
    String(card.tshirt_wanted || '').toLowerCase() === 'ano' || card.tshirt_size || card.tshirt_color
      ? `${card.tshirt_wanted || 'Ano'} (${card.tshirt_size || '—'}, ${card.tshirt_color || '—'})`
      : card.tshirt_wanted || 'Neobjednáno';
  const showTshirt = !card.tshirt_picked_up;

  const cardFooterHtml = kioskState.isDirectPassMode
    ? ''
    : `<div class="kiosk-card-footer">
         <button type="button" class="lg-btn lg-btn-primary" id="kioskCardBottomCloseBtn" onclick="resetKioskToWelcome()">
           🔄 Další účastník
         </button>
       </div>`;

  return `${offlineBanner}
    <div class="lg-wallet-pass kiosk-card-header" id="kioskCardHeaderBox">
      <div class="kiosk-card-identity">
        <div class="kiosk-card-avatar">🪪</div>
        <div>
          <div class="kiosk-card-seq">${escapeHtml(seqLabel)}${formTitle}</div>
          <h2 class="kiosk-card-name" id="kioskCardParticipantName">${escapeHtml(fullName)}</h2>
          <div class="kiosk-card-meta">
            <span>👥 <b>Skupina:</b> ${escapeHtml(card.participant_group || 'Účastník')}</span>
            <span> • </span>
            <span>🎫 <b>Vstupenka:</b> ${escapeHtml(card.ticket_type || 'Standard')}</span>
          </div>
        </div>
      </div>
      <div class="kiosk-card-badges">
        ${checkedInBadge}
        ${payBadgeHtml}
      </div>
    </div>
    ${dayBannerHtml}
    ${personalMessageHtml}

    <div class="kiosk-card-grid">
      <div class="kiosk-card-col">
        <section class="lg-bento-card">
          <h3 class="lg-bento-title">🛏️ Ubytování</h3>
          <table class="lg-detail-table">
            <tbody>
              <tr><th>Objekt</th><td><b>${escapeHtml(card.accommodation_house || 'Neuvedeno')}</b></td></tr>
              <tr><th>Pokoj / lůžko</th><td><b>${escapeHtml(card.accommodation_bed || 'Nepřiřazeno')}</b></td></tr>
              <tr><th>Termín</th><td>${escapeHtml(card.stay_dates || 'Celá akce')}</td></tr>
            </tbody>
          </table>
        </section>

        <section class="lg-bento-card">
          <h3 class="lg-bento-title">🍽️ Strava</h3>
          <table class="lg-detail-table">
            <tbody>
              <tr><th>Dieta</th><td><b>${escapeHtml(card.diet || 'Bez omezení')}</b></td></tr>
              ${lunchFriday ? `<tr><th>Oběd pátek</th><td>${escapeHtml(lunchFriday)}</td></tr>` : ''}
              ${lunchSunday ? `<tr><th>Oběd neděle</th><td>${escapeHtml(lunchSunday)}</td></tr>` : ''}
              <tr><th>Jídla</th><td>${escapeHtml(card.meals || 'Standardní')}</td></tr>
              ${sobotarMeals ? `<tr><th>Sobota</th><td>${escapeHtml(sobotarMeals)}</td></tr>` : ''}
            </tbody>
          </table>
        </section>

        ${showTshirt || showSmallGroup || showTeamRole ? `<section class="lg-bento-card">
          <h3 class="lg-bento-title">${showTshirt ? '👕 Tričko &amp; tým' : '👥 Tým'}</h3>
          <table class="lg-detail-table">
            <tbody>
              ${showTshirt ? `<tr><th>Tričko</th><td><b>${escapeHtml(tshirtSummary)}</b></td></tr>` : ''}
              ${showSmallGroup ? `<tr><th>Skupinka</th><td>${escapeHtml(smallGroup)}</td></tr>` : ''}
              ${showTeamRole ? `<tr><th>Tým</th><td>${escapeHtml(teamRole)}</td></tr>` : ''}
            </tbody>
          </table>
        </section>` : ''}
      </div>

      <div class="kiosk-card-col">
        <section class="lg-bento-card">
          <h3 class="lg-bento-title">📚 Workshopy (${escapeHtml(card.workshop_group || 'Bloky 1–9')})</h3>
          <div class="lg-ws-group-pill">
            <span>Skupina:</span>
            <span>${escapeHtml(card.workshop_group || 'Nepřiřazeno')}</span>
          </div>
          ${workshopsContentHtml}
        </section>
      </div>
    </div>

    ${renderKioskLinksHtml(card.quick_links, escapeHtml)}
    ${cardFooterHtml}
  `;
}

function syncKioskDayToggle(card) {
  const btn = typeof document !== 'undefined' ? document.getElementById('kioskDayModeToggleBtn') : null;
  if (!btn) return;
  btn.style.display = card?.event_days?.length ? 'inline-flex' : 'none';
  btn.textContent = kioskState.showAllDays ? '📅' : '🗓️';
  const title = kioskState.showAllDays ? 'Jen dnešní den' : 'Celý zbytek akce';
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

  const labelEl = document.getElementById('kioskCountdownLabel');
  if (labelEl) {
    labelEl.innerHTML = kioskState.isCountdownPaused
      ? '📌 <b>Pozastaveno</b>'
      : `⏱️ Návrat za <b id="kioskCountdownSeconds">${escapeHtml(kioskState.countdownRemaining)}</b> s`;
  }

  const barEl = document.getElementById('kioskCountdownBar');
  if (barEl) {
    const pct = Math.max(0, Math.min(100, Math.round((kioskState.countdownRemaining / KIOSK_AUTO_RESET_SECONDS) * 100)));
    barEl.style.width = `${pct}%`;
  }

  const pauseBtn = document.getElementById('kioskPauseCountdownBtn');
  if (pauseBtn) {
    pauseBtn.textContent = kioskState.isCountdownPaused ? '▶️ Pokračovat' : '⏸️ Pozastavit';
  }
  const bottomPauseBtn = document.getElementById('kioskCardBottomPauseBtn');
  if (bottomPauseBtn) {
    bottomPauseBtn.textContent = kioskState.isCountdownPaused ? '▶️ Pokračovat' : '⏸️ Pozastavit';
  }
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

function setKioskIdleMode(isIdle) {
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

/**
 * Clears the participant card, removes `?uid=` from URL, and returns to the Kiosk welcome screen.
 */
export function resetKioskToWelcome() {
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

  setKioskIdleMode(true);
  setElDisplay('kioskWelcomeView', 'flex');
  setElDisplay('kioskCardView', 'none');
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
  const errorMsgEl = document.getElementById('kioskErrorMessage');
  if (errorMsgEl) errorMsgEl.textContent = message || 'Visačka nebyla nalezena.';
  setElDisplay('kioskErrorBox', 'block');
}

/**
 * Fetches participant card data from `GET /api/kiosk/lookup?uid=<code >` and renders Mode 2.
 * @param {string} rawInput
 * @param {{ updateHistory?: boolean, directPass?: boolean, skipStaff?: boolean, preview?: boolean }} [options={}]
 * @returns {Promise<object|null>}
 */
export async function lookupParticipantByUid(rawInput, { updateHistory = true, directPass = false, skipStaff = false, preview = false } = {}) {
  const uid = extractUidFromRawInput(rawInput);
  if (!uid) {
    showKioskError('Zadejte kód visačky.');
    return null;
  }

  const isGuest = isKioskGuestUid(uid);
  if (!isGuest && !skipStaff && typeof window !== 'undefined' && typeof window.__kioskStaffInterceptUid === 'function') {
    const handled = await window.__kioskStaffInterceptUid(uid);
    if (handled) return null;
  }

  const canCache = Boolean(directPass) && !preview; // personal phone only, never the shared terminal
  let card = null;
  let offlineSavedAt = null;
  try {
    const res = await fetch(isGuest ? `/api/kiosk/guest?_t=${Date.now()}` : `/api/kiosk/lookup?uid=${encodeURIComponent(uid)}&_t=${Date.now()}`);
    const data = await res.json();
    if (!res.ok || !data?.card) {
      showKioskError(data?.error || 'Visačka s tímto kódem nebyla nalezena.');
      return null;
    }
    card = data.card;
    if (canCache) saveKioskCardCache(uid, card);
  } catch (err) {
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
      setElDisplay('kioskCardView', 'block');
      syncKioskChrome(!kioskState.isDirectPassMode);
      if (!offlineSavedAt) await markKioskLiveMessagesReadIfVisible(kioskState);
    }

    if (kioskState.isDirectPassMode) stopKioskCountdown();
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
    if (kioskState.currentCard) resetKioskToWelcome();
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

/**
 * Initializes the public `/kiosk` terminal on page load.
 */
export function initKioskTerminal() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  let savedTheme = 'light';
  if (typeof localStorage !== 'undefined') {
    try {
      savedTheme = localStorage.getItem(THEME_STORAGE_KEY) || 'light';
    } catch {
      savedTheme = 'light';
    }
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
    lookupParticipantByUid(initialUid.trim(), { updateHistory: false, directPass: true, preview: isPreviewParam });
    if (!isPreviewParam) {
      registerKioskServiceWorker();
      // Back online after showing the cached card → load live data again.
      window.addEventListener('online', () => {
        if (kioskState.offlineSavedAt && kioskState.currentUid) lookupParticipantByUid(kioskState.currentUid, { updateHistory: false, directPass: true });
      });
    }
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
