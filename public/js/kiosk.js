// =============================================================================
//  Public NFC Kiosk Terminal & Participant Card (/kiosk & /kiosk?uid=<code>)
//  Pure ES6 Module – Isolated from Admin scripts (ADR-005, public/AGENTS.md)
// =============================================================================

import {
  renderKioskLiveMessagesHtml,
  connectKioskCardLiveEvents,
  disconnectKioskCardLiveEvents,
  refreshKioskCardSilently
} from './kiosk-live-mail.js';

export const KIOSK_AUTO_RESET_SECONDS = 25;
const HID_BUFFER_TIMEOUT_MS = 2500;
const THEME_STORAGE_KEY = 'mc_public_theme';

export const WORKSHOP_BLOCK_LABELS = [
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
  countdownRemaining: KIOSK_AUTO_RESET_SECONDS,
  isCountdownPaused: false,
  countdownTimer: null,
  hidBuffer: '',
  lastKeyTime: 0,
  isWebNfcScanning: false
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
 * Extracts an NFC UID from a Web NFC `NDEFReadingEvent` (URL record, text record, or chip serialNumber).
 * @param {object} event
 * @returns {string}
 */
export function extractUidFromNdefEvent(event) {
  if (!event) return '';
  const records = event.message?.records;
  if (Array.isArray(records) || (records && typeof records[Symbol.iterator] === 'function')) {
    for (const record of records) {
      if (typeof record?.text === 'string' && record.text.trim()) {
        const extracted = extractUidFromRawInput(record.text);
        if (extracted) return extracted;
      }
      if (record?.data) {
        try {
          const decoded = new TextDecoder(record.encoding || 'utf-8').decode(record.data);
          const extracted = extractUidFromRawInput(decoded);
          if (extracted) return extracted;
        } catch {
          // Ignore malformed payload
        }
      }
    }
  }
  return event.serialNumber ? String(event.serialNumber).trim() : '';
}

/**
 * Applies the Liquid Glass color theme ('light' or 'dark') to the document root and updates the toggle button.
 * @param {string} [theme='light']
 * @returns {'light'|'dark'}
 */
export function applyKioskTheme(theme = 'light') {
  const normalized = theme === 'dark' ? 'dark' : 'light';
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    if (root && typeof root.setAttribute === 'function') {
      if (normalized === 'dark') root.setAttribute('data-theme', 'dark');
      else if (typeof root.removeAttribute === 'function') root.removeAttribute('data-theme');
    }
    const btn = document.getElementById('kioskThemeToggleBtn');
    if (btn) {
      btn.textContent = normalized === 'dark' ? '☀️' : '🌙';
      if (typeof btn.setAttribute === 'function') {
        btn.setAttribute('aria-pressed', normalized === 'dark' ? 'true' : 'false');
        btn.setAttribute('title', normalized === 'dark' ? 'Světlý režim' : 'Tmavý režim');
      }
    }
  }
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, normalized);
    } catch {
      // Ignore storage errors in restricted environments
    }
  }
  return normalized;
}

/**
 * Toggles between Light Airy Liquid Glass and Deep Aurora Dark Glass themes.
 * @returns {'light'|'dark'}
 */
export function toggleKioskTheme() {
  const isDark =
    typeof document !== 'undefined' &&
    document.documentElement?.getAttribute?.('data-theme') === 'dark';
  return applyKioskTheme(isDark ? 'light' : 'dark');
}

/**
 * Builds the HTML markup for the complete participant card (Mode 2).
 * @param {object} card
 * @returns {string}
 */
export function renderParticipantCardHtml(card = {}) {
  const fullName = `${card.first_name || ''} ${card.last_name || ''}`.trim() || 'Účastník';
  const seqLabel = card.seq_id ? `#${card.seq_id}` : `#${card.id || '?'}`;
  const formTitle = card.form_title ? ` • ${escapeHtml(card.form_title)}` : '';
  const isCheckedIn = Boolean(card.is_checked_in || String(card.checked_in_at || '').trim());
  const checkedInBadge = isCheckedIn
    ? `<span class="kiosk-badge kiosk-badge-present">✅ Přítomen na akci${card.checked_in_at ? ` (${escapeHtml(card.checked_in_at)})` : ''}</span>`
    : `<span class="kiosk-badge kiosk-badge-unconfirmed">⏳ Nepřítomen</span>`;

  const payStatus = String(card.payment_status || 'Neuvedeno').trim();
  const payBadgeClass = /zaplaceno/i.test(payStatus) ? 'kiosk-badge-paid' : 'kiosk-badge-unpaid';

  const personalMessageHtml = renderKioskLiveMessagesHtml(card, escapeHtml);

  const activeWorkshops = WORKSHOP_BLOCK_LABELS.filter(({ key }) => String(card[key] || '').trim());
  const workshopsContentHtml = activeWorkshops.length
    ? `<table class="lg-detail-table">
         <thead><tr><th>Časový blok</th><th>Zvolený workshop</th></tr></thead>
         <tbody>${activeWorkshops.map(({ key, label }) => {
           const val = String(card[key] || '').trim();
           return `<tr class="lg-ws-row-active">
             <th>${escapeHtml(label)}</th>
             <td class="lg-ws-active">${escapeHtml(val)}</td>
           </tr>`;
         }).join('')}</tbody>
       </table>`
    : '<p class="lg-empty-note">Zatím nemáte zvolený žádný workshop.</p>';

  const lunchFriday = String(card.lunch_friday || '').trim();
  const lunchSunday = String(card.lunch_sunday || '').trim();
  const smallGroup = String(card.small_group_pref || '').trim();
  const teamRole = String(card.team_role || '').trim();
  const showSmallGroup = smallGroup && smallGroup !== '—';
  const showTeamRole = teamRole && !/^žádný$/i.test(teamRole);

  const tshirtSummary =
    String(card.tshirt_wanted || '').toLowerCase() === 'ano' || card.tshirt_size || card.tshirt_color
      ? `${card.tshirt_wanted || 'Ano'} (${card.tshirt_size || '—'}, ${card.tshirt_color || '—'})`
      : card.tshirt_wanted || 'Neobjednáno';

  const cardFooterHtml = kioskState.isDirectPassMode
    ? ''
    : `<div class="kiosk-card-footer">
         <button type="button" class="lg-btn lg-btn-primary" id="kioskCardBottomCloseBtn" onclick="resetKioskToWelcome()">
           🔄 Další účastník
         </button>
       </div>`;

  return `
    ${personalMessageHtml}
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
        <span class="kiosk-badge ${payBadgeClass}">💰 Platba: ${escapeHtml(payStatus)}</span>
      </div>
    </div>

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
              ${card.sobotar_meals ? `<tr><th>Sobota</th><td>${escapeHtml(card.sobotar_meals)}</td></tr>` : ''}
            </tbody>
          </table>
        </section>

        <section class="lg-bento-card">
          <h3 class="lg-bento-title">👕 Tričko &amp; tým</h3>
          <table class="lg-detail-table">
            <tbody>
              <tr><th>Tričko</th><td><b>${escapeHtml(tshirtSummary)}</b></td></tr>
              ${showSmallGroup ? `<tr><th>Skupinka</th><td>${escapeHtml(smallGroup)}</td></tr>` : ''}
              ${showTeamRole ? `<tr><th>Tým</th><td>${escapeHtml(teamRole)}</td></tr>` : ''}
            </tbody>
          </table>
        </section>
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

    ${cardFooterHtml}
  `;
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
export function startKioskCountdown(seconds = KIOSK_AUTO_RESET_SECONDS) {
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
  kioskState.isCountdownPaused = false;
  clearHidBufferPreview();

  if (typeof window !== 'undefined' && window.history?.replaceState) {
    window.history.replaceState(null, '', '/kiosk');
  }
  if (typeof document === 'undefined') return;

  setElDisplay('kioskWelcomeView', 'flex');
  setElDisplay('kioskCardView', 'none');
  setElDisplay('kioskErrorBox', 'none');
  syncKioskChrome(false);
  const cardContentEl = document.getElementById('kioskCardContent');
  if (cardContentEl) cardContentEl.innerHTML = '';
  const manualInput = document.getElementById('kioskManualUidInput');
  if (manualInput) manualInput.value = '';
}

/**
 * Displays an error box on the kiosk terminal when a UID lookup fails.
 * @param {string} message
 */
export function showKioskError(message) {
  stopKioskCountdown();
  disconnectKioskCardLiveEvents();
  if (typeof document === 'undefined') return;
  setElDisplay('kioskWelcomeView', 'flex');
  setElDisplay('kioskCardView', 'none');
  syncKioskChrome(false);
  const errorMsgEl = document.getElementById('kioskErrorMessage');
  if (errorMsgEl) errorMsgEl.textContent = message || 'Visačka nebyla nalezena.';
  setElDisplay('kioskErrorBox', 'block');
}

/**
 * Fetches participant card data from `GET /api/kiosk/lookup?uid=<code >` and renders Mode 2.
 * @param {string} rawInput
 * @param {{ updateHistory?: boolean, directPass?: boolean }} [options={}]
 * @returns {Promise<object|null>}
 */
export async function lookupParticipantByUid(rawInput, { updateHistory = true, directPass = false, skipStaff = false } = {}) {
  const uid = extractUidFromRawInput(rawInput);
  if (!uid) {
    showKioskError('Zadejte kód visačky.');
    return null;
  }

  if (!skipStaff && typeof window !== 'undefined' && typeof window.__kioskStaffInterceptUid === 'function') {
    const handled = await window.__kioskStaffInterceptUid(uid);
    if (handled) return null;
  }

  try {
    const res = await fetch(`/api/kiosk/lookup?uid=${encodeURIComponent(uid)}&_t=${Date.now()}`);
    const data = await res.json();
    if (!res.ok || !data?.card) {
      showKioskError(data?.error || 'Visačka s tímto kódem nebyla nalezena.');
      return null;
    }

    kioskState.currentUid = uid;
    kioskState.currentCard = data.card;
    kioskState.isDirectPassMode = Boolean(directPass);
    if (updateHistory && typeof window !== 'undefined' && window.history?.replaceState) {
      window.history.replaceState(null, '', `/kiosk?uid=${encodeURIComponent(uid)}`);
    }

    if (typeof document !== 'undefined') {
      setElDisplay('kioskErrorBox', 'none');
      setElDisplay('kioskWelcomeView', 'none');
      const cardContentEl = document.getElementById('kioskCardContent');
      if (cardContentEl) cardContentEl.innerHTML = renderParticipantCardHtml(data.card);
      setElDisplay('kioskCardView', 'block');
      syncKioskChrome(!kioskState.isDirectPassMode);
    }

    if (kioskState.isDirectPassMode) stopKioskCountdown();
    else startKioskCountdown(KIOSK_AUTO_RESET_SECONDS);
    connectKioskCardLiveEvents(uid, () => refreshKioskCardSilently(kioskState, renderParticipantCardHtml));
    return data.card;
  } catch (err) {
    showKioskError(`Chyba komunikace se serverem: ${err.message}`);
    return null;
  }
}

/**
 * Form submit handler for the manual/demo UID input on the welcome screen.
 * @param {Event} [event]
 * @returns {Promise<object|null>}
 */
export async function submitManualKioskLookup(event) {
  if (event && typeof event.preventDefault === 'function') event.preventDefault();
  const inputEl = typeof document !== 'undefined' ? document.getElementById('kioskManualUidInput') : null;
  return lookupParticipantByUid(inputEl ? inputEl.value : '');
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
    setElDisplay('kioskTopStatusBar', 'flex');
    const bufferEl = typeof document !== 'undefined' ? document.getElementById('kioskBufferPreview') : null;
    if (bufferEl) {
      bufferEl.style.display = 'inline-block';
      bufferEl.textContent = `Načítám čip: ${kioskState.hidBuffer}`;
    }
  }
  return null;
}

/**
 * Starts Web NFC (`NDEFReader`) scanning on supported mobile browsers.
 * @returns {Promise<boolean>}
 */
export async function startWebNfcScan() {
  const statusEl = typeof document !== 'undefined' ? document.getElementById('kioskWebNfcStatus') : null;
  if (typeof window === 'undefined' || !('NDEFReader' in window)) {
    if (statusEl) statusEl.textContent = 'Web NFC není v tomto prohlížeči podporováno.';
    return false;
  }
  try {
    const reader = new window.NDEFReader();
    await reader.scan();
    kioskState.isWebNfcScanning = true;
    if (statusEl) statusEl.textContent = '📡 Čtečka NFC v telefonu je aktivní – přiložte visačku k zadní straně telefonu…';
    reader.onreading = (event) => {
      const uid = extractUidFromNdefEvent(event);
      if (uid) lookupParticipantByUid(uid);
    };
    return true;
  } catch (err) {
    if (statusEl) statusEl.textContent = `Nepodařilo se aktivovat Web NFC: ${err.message}`;
    return false;
  }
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

  const originUrlEl = document.getElementById('kioskExampleOriginUrl');
  if (originUrlEl && window.location?.origin) {
    originUrlEl.textContent = `${window.location.origin}/kiosk?uid=MC-A1B2C3D4`;
  }
  const webNfcSec = document.getElementById('kioskWebNfcSection');
  if (webNfcSec && 'NDEFReader' in window) webNfcSec.style.display = 'block';

  window.removeEventListener('keydown', handleKioskGlobalKeydown);
  window.addEventListener('keydown', handleKioskGlobalKeydown);

  const initialUid = new URLSearchParams(window.location.search || '').get('uid');
  let savedStaffMode = '';
  if (typeof localStorage !== 'undefined') {
    try { savedStaffMode = (localStorage.getItem('mc_kiosk_staff_mode') || '').trim(); } catch {}
  }
  if (initialUid && initialUid.trim() && !savedStaffMode) {
    kioskState.isDirectPassMode = true;
    lookupParticipantByUid(initialUid.trim(), { updateHistory: false, directPass: true });
  }
}

if (typeof window !== 'undefined') {
  window.lookupParticipantByUid = lookupParticipantByUid;
  window.submitManualKioskLookup = submitManualKioskLookup;
  window.toggleKioskCountdownPause = toggleKioskCountdownPause;
  window.resetKioskToWelcome = resetKioskToWelcome;
  window.startWebNfcScan = startWebNfcScan;
  window.toggleKioskTheme = toggleKioskTheme;
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', initKioskTerminal);
    else initKioskTerminal();
  }
}
