// =============================================================================
//  Public NFC Kiosk Terminal & Participant Card (/kiosk & /kiosk?uid=<code >)
//  Pure ES6 Module – Isolated from Admin scripts (ADR-005, public/AGENTS.md)
// =============================================================================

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
      btn.textContent = normalized === 'dark' ? '☀️ Světlý režim' : '🌙 Tmavý režim';
      if (typeof btn.setAttribute === 'function') {
        btn.setAttribute('aria-pressed', normalized === 'dark' ? 'true' : 'false');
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
    : `<span class="kiosk-badge kiosk-badge-unconfirmed">⏳ Nepotvrzeno (čeká na Check-in)</span>`;

  const payStatus = String(card.payment_status || 'Neuvedeno').trim();
  const payBadgeClass = /zaplaceno/i.test(payStatus) ? 'kiosk-badge-paid' : 'kiosk-badge-unpaid';

  const personalMessageHtml = String(card.kiosk_message || '').trim()
    ? `<div class="kiosk-message-banner" id="kioskPersonalMessageBox">
         <div class="kiosk-message-title">📣 Osobní vzkaz od organizátorů</div>
         <div class="kiosk-message-body">${escapeHtml(card.kiosk_message)}</div>
       </div>`
    : '';

  const workshopRowsHtml = WORKSHOP_BLOCK_LABELS.map(({ key, label }) => {
    const val = String(card[key] || '').trim();
    const rowClass = val ? 'lg-ws-row-active' : 'lg-ws-row-empty';
    const cellClass = val ? 'lg-ws-active' : 'lg-ws-empty';
    return `<tr class="${rowClass}">
      <th>${escapeHtml(label)}</th>
      <td class="${cellClass}">${val ? escapeHtml(val) : '— Nevybráno —'}</td>
    </tr>`;
  }).join('');

  const tshirtSummary =
    String(card.tshirt_wanted || '').toLowerCase() === 'ano' || card.tshirt_size || card.tshirt_color
      ? `${card.tshirt_wanted || 'Ano'} (${card.tshirt_size || '—'}, ${card.tshirt_color || '—'})`
      : card.tshirt_wanted || 'Neobjednáno';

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
          <h3 class="lg-bento-title">🛏️ Ubytování a pokoj</h3>
          <table class="lg-detail-table">
            <tbody>
              <tr><th>Ubytovací objekt</th><td><b>${escapeHtml(card.accommodation_house || 'Neuvedeno')}</b></td></tr>
              <tr><th>Pokoj / lůžko</th><td><b>${escapeHtml(card.accommodation_bed || 'Nepřiřazeno')}</b></td></tr>
              <tr><th>Termín pobytu</th><td>${escapeHtml(card.stay_dates || 'Celá akce')}</td></tr>
            </tbody>
          </table>
        </section>

        <section class="lg-bento-card">
          <h3 class="lg-bento-title">🍽️ Strava a obědy</h3>
          <table class="lg-detail-table">
            <tbody>
              <tr><th>Typ stravy / dieta</th><td><b>${escapeHtml(card.diet || 'Bez omezení')}</b></td></tr>
              <tr><th>Oběd pátek</th><td>${escapeHtml(card.lunch_friday || '—')}</td></tr>
              <tr><th>Oběd neděle</th><td>${escapeHtml(card.lunch_sunday || '—')}</td></tr>
              <tr><th>Objednaná jídla</th><td>${escapeHtml(card.meals || 'Standardní stravování')}</td></tr>
              ${card.sobotar_meals ? `<tr><th>Sobotární strava</th><td>${escapeHtml(card.sobotar_meals)}</td></tr>` : ''}
            </tbody>
          </table>
        </section>

        <section class="lg-bento-card">
          <h3 class="lg-bento-title">👕 Tričko, skupinka a tým</h3>
          <table class="lg-detail-table">
            <tbody>
              <tr><th>Tričko (velikost, barva)</th><td><b>${escapeHtml(tshirtSummary)}</b></td></tr>
              <tr><th>Malá skupinka</th><td>${escapeHtml(card.small_group_pref || '—')}</td></tr>
              <tr><th>Tým / služba</th><td>${escapeHtml(card.team_role || 'Žádný')}</td></tr>
            </tbody>
          </table>
        </section>
      </div>

      <div class="kiosk-card-col">
        <section class="lg-bento-card">
          <h3 class="lg-bento-title">📚 Rozvrh workshopů (${escapeHtml(card.workshop_group || 'Bloky 1–9')})</h3>
          <div class="lg-ws-group-pill">
            <span>Skupina na misijní aktivity:</span>
            <span>${escapeHtml(card.workshop_group || 'Nepřiřazeno')}</span>
          </div>
          <table class="lg-detail-table">
            <thead><tr><th>Časový blok</th><th>Zvolený workshop</th></tr></thead>
            <tbody>${workshopRowsHtml}</tbody>
          </table>
        </section>
      </div>
    </div>

    <div class="kiosk-card-footer">
      <button type="button" class="lg-btn" id="kioskCardBottomPauseBtn" onclick="toggleKioskCountdownPause()">
        ${kioskState.isCountdownPaused ? '▶️ Obnovit odpočet (25 s)' : '⏸️ Pozastavit odpočet / Ponechat otevřené'}
      </button>
      <button type="button" class="lg-btn lg-btn-primary" id="kioskCardBottomCloseBtn" onclick="resetKioskToWelcome()">
        🔄 Zavřít / Další účastník
      </button>
    </div>
  `;
}

function updateCountdownDom() {
  if (typeof document === 'undefined') return;
  const secEl = document.getElementById('kioskCountdownSeconds');
  if (secEl) secEl.textContent = String(kioskState.countdownRemaining);

  const labelEl = document.getElementById('kioskCountdownLabel');
  if (labelEl) {
    labelEl.innerHTML = kioskState.isCountdownPaused
      ? '📌 <b>Odpočet pozastaven</b> (karta zůstane otevřená)'
      : `⏱️ Automatický návrat za <b id="kioskCountdownSeconds">${escapeHtml(kioskState.countdownRemaining)}</b> s`;
  }

  const barEl = document.getElementById('kioskCountdownBar');
  if (barEl) {
    const pct = Math.max(0, Math.min(100, Math.round((kioskState.countdownRemaining / KIOSK_AUTO_RESET_SECONDS) * 100)));
    barEl.style.width = `${pct}%`;
  }

  const pauseBtn = document.getElementById('kioskPauseCountdownBtn');
  if (pauseBtn) {
    pauseBtn.textContent = kioskState.isCountdownPaused ? '▶️ Obnovit odpočet' : '⏸️ Pozastavit odpočet / Ponechat otevřené';
  }
  const bottomPauseBtn = document.getElementById('kioskCardBottomPauseBtn');
  if (bottomPauseBtn) {
    bottomPauseBtn.textContent = kioskState.isCountdownPaused ? '▶️ Obnovit odpočet (25 s)' : '⏸️ Pozastavit odpočet / Ponechat otevřené';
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

/**
 * Clears the participant card, removes `?uid=` from URL, and returns to the Kiosk welcome screen.
 */
export function resetKioskToWelcome() {
  stopKioskCountdown();
  kioskState.currentUid = '';
  kioskState.currentCard = null;
  kioskState.hidBuffer = '';
  kioskState.isCountdownPaused = false;

  if (typeof window !== 'undefined' && window.history?.replaceState) {
    window.history.replaceState(null, '', '/kiosk');
  }
  if (typeof document === 'undefined') return;

  const welcomeEl = document.getElementById('kioskWelcomeView');
  const cardViewEl = document.getElementById('kioskCardView');
  const cardContentEl = document.getElementById('kioskCardContent');
  const errorBoxEl = document.getElementById('kioskErrorBox');
  const countdownEl = document.getElementById('kioskCountdownContainer');
  const manualInput = document.getElementById('kioskManualUidInput');
  const statusLeft = document.getElementById('kioskStatusLeft');
  const bufferEl = document.getElementById('kioskBufferPreview');

  if (welcomeEl) welcomeEl.style.display = 'flex';
  if (cardViewEl) cardViewEl.style.display = 'none';
  if (cardContentEl) cardContentEl.innerHTML = '';
  if (errorBoxEl) errorBoxEl.style.display = 'none';
  if (countdownEl) countdownEl.style.display = 'none';
  if (manualInput) manualInput.value = '';
  if (bufferEl) {
    bufferEl.style.display = 'none';
    bufferEl.textContent = '';
  }
  if (statusLeft) statusLeft.textContent = '🟢 Terminál připraven – čekám na přiložení NFC visačky…';
}

/**
 * Displays a Win98 error box on the kiosk terminal when a UID lookup fails.
 * @param {string} message
 */
export function showKioskError(message) {
  stopKioskCountdown();
  if (typeof document === 'undefined') return;
  const welcomeEl = document.getElementById('kioskWelcomeView');
  const cardViewEl = document.getElementById('kioskCardView');
  const errorBoxEl = document.getElementById('kioskErrorBox');
  const errorMsgEl = document.getElementById('kioskErrorMessage');
  const countdownEl = document.getElementById('kioskCountdownContainer');
  const statusLeft = document.getElementById('kioskStatusLeft');

  if (welcomeEl) welcomeEl.style.display = 'flex';
  if (cardViewEl) cardViewEl.style.display = 'none';
  if (countdownEl) countdownEl.style.display = 'none';
  if (errorMsgEl) errorMsgEl.textContent = message || 'Visačka nebyla nalezena.';
  if (errorBoxEl) errorBoxEl.style.display = 'block';
  if (statusLeft) statusLeft.textContent = `⚠️ Chyba načtení visačky: ${message || 'Neznámá chyba'}`;
}

/**
 * Fetches participant card data from `GET /api/kiosk/lookup?uid=<code >` and renders Mode 2.
 * @param {string} rawInput
 * @param {{ updateHistory?: boolean }} [options={}]
 * @returns {Promise<object|null>}
 */
export async function lookupParticipantByUid(rawInput, { updateHistory = true } = {}) {
  const uid = extractUidFromRawInput(rawInput);
  if (!uid) {
    showKioskError('Zadejte nebo načtěte kód NFC visačky (uid).');
    return null;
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
    if (updateHistory && typeof window !== 'undefined' && window.history?.replaceState) {
      window.history.replaceState(null, '', `/kiosk?uid=${encodeURIComponent(uid)}`);
    }

    if (typeof document !== 'undefined') {
      const welcomeEl = document.getElementById('kioskWelcomeView');
      const cardViewEl = document.getElementById('kioskCardView');
      const cardContentEl = document.getElementById('kioskCardContent');
      const errorBoxEl = document.getElementById('kioskErrorBox');
      const countdownEl = document.getElementById('kioskCountdownContainer');
      const statusLeft = document.getElementById('kioskStatusLeft');

      if (errorBoxEl) errorBoxEl.style.display = 'none';
      if (welcomeEl) welcomeEl.style.display = 'none';
      if (cardContentEl) cardContentEl.innerHTML = renderParticipantCardHtml(data.card);
      if (cardViewEl) cardViewEl.style.display = 'block';
      if (countdownEl) countdownEl.style.display = 'flex';
      if (statusLeft) {
        const fullName = `${data.card.first_name || ''} ${data.card.last_name || ''}`.trim();
        statusLeft.textContent = `🪪 Zobrazena karta: ${fullName} (#${data.card.seq_id || data.card.id})`;
      }
    }

    startKioskCountdown(KIOSK_AUTO_RESET_SECONDS);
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
    kioskState.hidBuffer = '';
    const bufferEl = typeof document !== 'undefined' ? document.getElementById('kioskBufferPreview') : null;
    if (bufferEl) {
      bufferEl.style.display = 'none';
      bufferEl.textContent = '';
    }
    if (code) {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      return lookupParticipantByUid(code);
    }
    return null;
  }

  if (event.key === 'Escape') {
    kioskState.hidBuffer = '';
    if (kioskState.currentCard) resetKioskToWelcome();
    return null;
  }

  if (typeof event.key === 'string' && event.key.length === 1) {
    kioskState.hidBuffer += event.key;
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
  if (initialUid && initialUid.trim()) {
    lookupParticipantByUid(initialUid.trim(), { updateHistory: false });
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
