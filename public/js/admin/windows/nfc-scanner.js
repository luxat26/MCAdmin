// =============================================================================
//  Win98 Admin Window: NFC Kiosk Modes & Live Scanner Bar
// =============================================================================

import {
  apiFetch, escapeHtml, showActionToast, adminState, updateAdminState, onWindowLifecycle
} from '../core/index.js';
import { extractKioskUidInput, loadKioskParticipants } from './nfc-kiosk.js';
import { vibrateNfc, hasWebNfcSupport, extractUidFromNdefEvent, cancelPendingNfcPairing } from './nfc-pairing.js';
import { canManageCustomModes } from './nfc-modes-modal.js';
import { canEditKioskLinks } from './nfc-links-modal.js';
import { MEAL_VIEW, loadMealSummary, postMealScan, renderMealResultDetails } from './nfc-meals.js';
import { playScanSound, scanSoundKind, renderScanSoundButton } from './scanner-sound.js';

export {
  vibrateNfc,
  hasWebNfcSupport,
  extractUidFromNdefEvent,
  pairSelectedParticipantNfcTag,
  closeKioskMobileDetail
} from './nfc-pairing.js';
export {
  canManageCustomModes,
  loadSelectedParticipantModes,
  openKioskParticipantModesModal,
  closeKioskParticipantModesModal,
  toggleParticipantModeManual,
  openCreateKioskModeDialog,
  closeCreateKioskModeDialog,
  submitCreateKioskMode,
  deleteActiveCustomKioskMode
} from './nfc-modes-modal.js';

let activeNfcScanController = null;
let webNfcStarting = false;
let modesLoadSeq = 0;
let scanSeq = 0;
let shownScanSeq = 0;
let forceInFlight = false;
let lastScannedUid = '';
let lastScannedAtMs = 0;
let lastIneligibleScan = null;
let lastCardFormId = null;

/** Loads built-in + custom kiosk scan modes from GET /api/admin/kiosk/modes. */
export async function loadKioskModes() {
  const formId = String(adminState.currentFormId || '');
  if (lastCardFormId !== null && lastCardFormId !== formId) {
    lastCardFormId = null;
    lastIneligibleScan = null;
    shownScanSeq = scanSeq;
    renderKioskScanResultCard(null);
  }
  if (adminState.kioskActiveView === MEAL_VIEW) loadMealSummary();
  const seq = ++modesLoadSeq;
  try {
    const qs = formId ? `?formId=${encodeURIComponent(formId)}` : '';
    const res = await apiFetch(`/api/admin/kiosk/modes${qs}`);
    const data = await res.json().catch(() => null);
    if (seq !== modesLoadSeq || !res.ok || !data) return [];
    const modes = Array.isArray(data.modes) ? data.modes : [];
    updateAdminState({ kioskModes: modes });
    renderKioskModeTabs();
    renderKioskScannerHeader();
    return modes;
  } catch {
    return [];
  }
}

/** Renders the top mode switcher bar (Seznam & Párování + Dorazil + Výdej trička + custom modes). */
function renderKioskModeTabs() {
  if (typeof document === 'undefined') return;
  const bar = document.getElementById('kioskModeTabsBar');
  if (!bar) return;

  const activeView = adminState.kioskActiveView || 'list';
  const modes = Array.isArray(adminState.kioskModes) && adminState.kioskModes.length
    ? adminState.kioskModes
    : [
        { slug: 'checkin', name: 'Dorazil', icon: '✅', isSystem: true, completedCount: 0 },
        { slug: 'tshirt', name: 'Trička', icon: '👕', isSystem: true, completedCount: 0 }
      ];

  const tabsHtml = [
    `<button type="button" class="win-tab ${activeView === 'list' ? 'active' : ''}" data-kiosk-view="list" onclick="switchKioskView('list')">📋 Seznam</button>`,
    ...modes.map((m) => {
      const slugEsc = escapeHtml(m.slug);
      const isAct = activeView === m.slug;
      return `<button type="button" class="win-tab ${isAct ? 'active' : ''}" data-kiosk-view="${slugEsc}" onclick="switchKioskView('${slugEsc}')">${escapeHtml(m.icon || '📌')} ${escapeHtml(m.name)} <span style="opacity:0.75;">(${Number(m.completedCount || 0)})</span></button>`;
    }),
    `<button type="button" class="win-tab ${activeView === MEAL_VIEW ? 'active' : ''}" data-kiosk-view="${MEAL_VIEW}" onclick="switchKioskView('${MEAL_VIEW}')">🍽️ Jídlo</button>`
  ].join('');

  const addBtn = canManageCustomModes()
    ? `<button type="button" class="win-btn" id="kioskAddModeBtn" onclick="openCreateKioskModeDialog()" style="padding:2px 8px; font-size:11px; font-weight:bold;">➕ Nový režim</button>`
    : '';
  const linksBtn = canEditKioskLinks()
    ? `<button type="button" class="win-btn" id="kioskLinksBtn" onclick="openKioskLinksDialog()" style="padding:2px 8px; font-size:11px; font-weight:bold;" title="Rychlé odkazy dole na kartě /kiosk">🔗 Odkazy</button>`
    : '';
  const kioskBtn = `<button type="button" class="win-btn btn-default" id="kioskOpenPublicTerminalBtn" onclick="openPublicKioskTerminal()" style="padding:2px 8px; font-size:11px; font-weight:bold;" title="Otevřít veřejný terminál (/kiosk)">🖥️ Kiosek</button>`;

  bar.innerHTML = `<div class="kiosk-mode-tabs-scroll">${tabsHtml}</div><div class="kiosk-mode-bar-actions">${addBtn}${linksBtn}${kioskBtn}</div>`;
}

/** Updates the active scanner mode header (title, rules badges, delete button for custom modes). */
function renderKioskScannerHeader() {
  if (typeof document === 'undefined') return;
  const activeView = adminState.kioskActiveView || 'list';
  if (activeView === 'list') return;

  const mode = (adminState.kioskModes || []).find((m) => m.slug === activeView);
  const titleEl = document.getElementById('kioskScannerModeTitle');
  const rulesEl = document.getElementById('kioskScannerModeRules');
  const delBtn = document.getElementById('kioskScannerDeleteModeBtn');
  const mealBox = document.getElementById('kioskMealControls');
  const isMeal = activeView === MEAL_VIEW;
  if (mealBox) mealBox.style.display = isMeal ? 'block' : 'none';
  renderScanSoundButton();
  if (isMeal) {
    if (titleEl) titleEl.textContent = '🍽️ Výdej jídla';
    if (rulesEl) rulesEl.textContent = 'Kontrola: objednaná jídla (den + S/O/V) • druhý výdej = alarm';
    if (delBtn) delBtn.style.display = 'none';
    updateWebNfcScannerButtonUI();
    return;
  }

  if (titleEl) {
    titleEl.textContent = mode ? `${mode.icon || '📌'} ${mode.name}` : activeView;
  }
  if (rulesEl && mode) {
    const badges = [`Odbaveno: ${Number(mode.completedCount || 0)}`];
    if (mode.slug === 'tshirt') badges.push('Kontrola: Objednané tričko + velikost/barva');
    if (mode.requirePaid) badges.push('Vyžaduje: Zaplaceno');
    if (mode.checkField && mode.slug !== 'tshirt') {
      badges.push(`Kontrola pole: ${mode.checkField}${mode.checkExpected ? ` = ${mode.checkExpected}` : ''}`);
    }
    rulesEl.textContent = badges.join(' • ');
  }
  if (delBtn) {
    const showDelete = Boolean(mode && !mode.isSystem && canManageCustomModes());
    delBtn.style.display = showDelete ? 'inline-flex' : 'none';
    delBtn.dataset.modeId = showDelete ? String(mode.id) : '';
  }

  updateWebNfcScannerButtonUI();
}

/** Switches between 'list' (Seznam & Párování) and any scanner mode slug. */
export function switchKioskView(viewKey = 'list') {
  const nextView = String(viewKey || 'list');
  updateAdminState({ kioskActiveView: nextView });
  lastIneligibleScan = null;
  shownScanSeq = scanSeq; // odpověď na sken z předchozího režimu patří už jen do historie
  renderKioskModeTabs();

  if (typeof document !== 'undefined') {
    const listPanel = document.getElementById('kioskListWorkspacePanel');
    const scanPanel = document.getElementById('kioskScannerWorkspacePanel');
    const isList = nextView === 'list';
    if (listPanel) listPanel.style.display = isList ? 'flex' : 'none';
    if (scanPanel) scanPanel.style.display = isList ? 'none' : 'flex';

    if (isList) {
      stopKioskWebNfcScanner();
    } else {
      cancelPendingNfcPairing();
      renderKioskScannerHeader();
      renderKioskScanResultCard(null);
      if (nextView === MEAL_VIEW) loadMealSummary();
      const input = document.getElementById('kioskModeScanInput');
      if (input && typeof input.focus === 'function') input.focus();
    }
  }
}

function updateWebNfcScannerButtonUI() {
  if (typeof document === 'undefined') return;
  const btn = document.getElementById('kioskWebNfcToggleBtn');
  if (!btn) return;
  if (!hasWebNfcSupport()) {
    btn.disabled = true;
    btn.textContent = '📱 Jen Android Chrome';
    return;
  }
  btn.disabled = webNfcStarting;
  if (activeNfcScanController) {
    btn.textContent = '🟢 Skener aktivní (zastavit)';
    btn.classList.add('btn-default');
  } else {
    btn.textContent = '📡 Spustit skener';
    btn.classList.remove('btn-default');
  }
}

export function activateIphoneStaffMode() {
  if (adminState.kioskActiveView === MEAL_VIEW) {
    showActionToast('Výdej jídla zatím funguje jen v tomto okně (USB čtečka, Android).', 'error');
    return;
  }
  const slug = adminState.kioskActiveView && adminState.kioskActiveView !== 'list' ? adminState.kioskActiveView : 'checkin';
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem('mc_kiosk_staff_mode', slug);
  } catch {}
  showActionToast('iPhone skener zapnut — otevři /kiosk a přikládej karty.', 'success');
  if (typeof window !== 'undefined') window.location.href = '/kiosk';
}

/** Starts or stops continuous Android Chrome Web NFC scanning in the active scanner mode. */
export async function toggleKioskWebNfcScanner() {
  if (webNfcStarting) return;
  if (activeNfcScanController) {
    stopKioskWebNfcScanner();
    return;
  }
  if (!hasWebNfcSupport()) {
    showActionToast('Web NFC není v tomto prohlížeči podporováno (použijte Android Chrome).', 'error');
    return;
  }

  // Set before scan() resolves: closing the window during the permission prompt must stop it too.
  const controller = new AbortController();
  activeNfcScanController = controller;
  webNfcStarting = true;
  const btn = typeof document !== 'undefined' ? document.getElementById('kioskWebNfcToggleBtn') : null;
  if (btn) btn.disabled = true;
  try {
    const ndef = new window.NDEFReader();
    await ndef.scan({ signal: controller.signal });
    if (controller.signal.aborted) return;
    webNfcStarting = false;
    updateWebNfcScannerButtonUI();

    ndef.onreading = (event) => {
      if (controller.signal.aborted) return;
      const uid = extractUidFromNdefEvent(event);
      if (!uid) return;
      const nowMs = Date.now();
      if (uid === lastScannedUid && nowMs - lastScannedAtMs < 1800) return;
      lastScannedUid = uid;
      lastScannedAtMs = nowMs;
      executeKioskModeScan(uid, false);
    };
    ndef.onreadingerror = () => {
      showActionToast('Tag se nepodařilo přečíst — přiložte ho prosím znovu.', 'error');
    };
    showActionToast('Mobilní NFC skener spuštěn — můžete přikládat karty!', 'success');
  } catch (err) {
    if (controller.signal.aborted) return;
    webNfcStarting = false;
    activeNfcScanController = null;
    updateWebNfcScannerButtonUI();
    showActionToast(`Nepodařilo se spustit Web NFC: ${err.message}`, 'error');
  }
}

/** Stops active Web NFC background scan if running. */
export function stopKioskWebNfcScanner() {
  if (activeNfcScanController) {
    try { activeNfcScanController.abort(); } catch {}
    activeNfcScanController = null;
  }
  webNfcStarting = false;
  updateWebNfcScannerButtonUI();
}

/** Handles form submit from the USB HID reader / manual UID field in scanner mode. */
export async function submitKioskModeScan(e) {
  if (e && typeof e.preventDefault === 'function') e.preventDefault();
  const input = typeof document !== 'undefined' ? document.getElementById('kioskModeScanInput') : null;
  const uid = extractKioskUidInput(input?.value || '');
  if (!uid) {
    showActionToast('Zadejte nebo pípněte NFC UID visačky.', 'error');
    return null;
  }
  if (input) {
    input.value = '';
    if (typeof input.focus === 'function') input.focus();
  }
  return executeKioskModeScan(uid, false);
}

/**
 * Calls POST /api/admin/kiosk/modes/:slug/scan and updates the big color result card + history.
 * An answer overtaken by a newer scan or a mode switch goes to the history only.
 * @param {string} nfcUid
 * @param {boolean} [force=false]
 * @param {{ day: string, type: string }|null} [shownMeal] meal on the refused card that `force` overrides
 */
export async function executeKioskModeScan(nfcUid, force = false, shownMeal = null) {
  const slug = adminState.kioskActiveView || 'checkin';
  if (slug === 'list') return null;
  const seq = ++scanSeq;
  const scanFormId = String(adminState.currentFormId || '');
  const handleScanFailure = (msg) => {
    playScanSound('error');
    vibrateNfc([140, 60, 140]);
    if (!force && seq > shownScanSeq) {
      shownScanSeq = seq;
      lastIneligibleScan = null;
      lastCardFormId = scanFormId;
      renderKioskScanResultCard({ status: 'error', message: msg });
    }
    showActionToast(msg, 'error');
  };

  try {
    const { res, data } = slug === MEAL_VIEW
      ? await postMealScan(nfcUid, force ? shownMeal : null)
      : await apiFetch(`/api/admin/kiosk/modes/${encodeURIComponent(slug)}/scan`, {
        method: 'POST',
        body: JSON.stringify({ nfcUid, force })
      }).then(async (r) => ({ res: r, data: await r.json().catch(() => null) }));
    if (!res.ok || !data) {
      handleScanFailure(data?.error || 'Skenování selhalo.');
      return null;
    }
    playScanSound(scanSoundKind(data));

    if (data.status === 'ok') vibrateNfc(75);
    else if (data.status === 'already_done') vibrateNfc([60, 50, 60]);
    else vibrateNfc([140, 60, 140]);
    if (seq > shownScanSeq) {
      shownScanSeq = seq;
      lastIneligibleScan = data.status === 'ineligible' ? { nfcUid: data.nfcUid, day: data.mealDay, type: data.mealType } : null;
      lastCardFormId = scanFormId;
      renderKioskScanResultCard(data);
    }

    const history = [
      { ...data, timeStr: new Date().toLocaleTimeString('cs-CZ', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) },
      ...(adminState.kioskScanHistory || [])
    ].slice(0, 15);
    updateAdminState({ kioskScanHistory: history });
    renderKioskScanHistory();

    if (data.status === 'ok' && slug !== MEAL_VIEW) {
      loadKioskModes();
      loadKioskParticipants();
    }
    return data;
  } catch (err) {
    handleScanFailure(`Chyba skenování: ${err.message}`);
    return null;
  }
}

/** Retries the last ineligible scan with force=true (manual staff override). */
export async function forceLastKioskModeScan() {
  if (!lastIneligibleScan?.nfcUid || forceInFlight) return null;
  forceInFlight = true;
  try {
    const { nfcUid, day, type } = lastIneligibleScan;
    return await executeKioskModeScan(nfcUid, true, { day, type });
  } finally {
    forceInFlight = false;
  }
}

function renderKioskScanResultCard(data) {
  if (typeof document === 'undefined') return;
  const card = document.getElementById('kioskScanResultCard');
  if (!card) return;
  if (!data) {
    lastCardFormId = null;
    card.className = 'kiosk-scan-result-card scan-idle';
    card.innerHTML = '<div style="font-size:28px;">📡</div><div style="font-size:14px;font-weight:bold;">Připraveno</div><div style="font-size:11px;color:#555;">Přilož kartu.</div>';
    return;
  }
  const dueText = Number(data.amountDue) > 0
    ? `Doplatit ${Number(data.amountDue).toLocaleString('cs-CZ')} Kč`
    : `Platba: ${escapeHtml(data.paymentStatus || 'Nezaplaceno')}`;
  const paidBadge = data.paid !== false ? '' : `<span class="badge-tag badge-red">⚠️ ${dueText}</span>`;
  const tshirt = data.modeSlug === 'tshirt' && (data.tshirtSize || data.tshirtColor)
    ? `<div class="kiosk-tshirt-callout">👕 ${escapeHtml(data.tshirtSize || '?')} ${data.tshirtColor ? `— ${escapeHtml(data.tshirtColor)}` : ''}</div>` : '';
  const cardBtn = data.nfcUid && data.status !== 'not_found'
    ? `<button type="button" class="win-btn" data-uid="${escapeHtml(data.nfcUid)}" onclick="openKioskCardPreview(this.dataset.uid)" style="margin-top:8px;padding:6px 12px;font-size:12px;">🪪 Karta</button>`
    : '';
  const mealHtml = data.mealLabel ? renderMealResultDetails(data) : '';
  const badgesWrap = (inner) => `<div style="display:flex;flex-wrap:wrap;justify-content:center;gap:6px;margin-top:4px;">${inner}</div>`;
  if (data.status === 'ok') {
    card.className = 'kiosk-scan-result-card scan-ok';
    card.innerHTML = `<div style="font-size:32px;">✅</div><div style="font-size:18px;font-weight:bold;color:#005500;">${escapeHtml(data.fullName)}</div>${tshirt}${mealHtml}<div style="font-size:13px;font-weight:bold;">${escapeHtml(data.message)}</div>${badgesWrap(`${paidBadge}<span class="badge-tag badge-blue">🪪 ${escapeHtml(data.nfcUid)}</span><span class="badge-tag badge-blue">🕒 ${escapeHtml(data.scannedAt || '')}</span>`)}${cardBtn}`;
  } else if (data.status === 'already_done') {
    card.className = 'kiosk-scan-result-card scan-warn';
    card.innerHTML = `<div style="font-size:32px;">⚠️</div><div style="font-size:18px;font-weight:bold;color:#8a4b00;">${escapeHtml(data.fullName)} — ${data.mealLabel ? 'UŽ VYDÁNO' : 'UŽ ODBAVENO'}</div>${tshirt}${mealHtml}<div style="font-size:13px;font-weight:bold;">${escapeHtml(data.message)}</div>${badgesWrap(`${paidBadge}<span class="badge-tag badge-yellow">🕒 Původní čas: ${escapeHtml(data.scannedAt || '')}</span>`)}${cardBtn}`;
  } else if (data.status === 'ineligible') {
    card.className = 'kiosk-scan-result-card scan-error';
    card.innerHTML = `<div style="font-size:32px;">⛔</div><div style="font-size:18px;font-weight:bold;color:#8b0000;">${escapeHtml(data.fullName)}</div><div style="font-size:13px;font-weight:bold;color:#8b0000;">${escapeHtml(data.reason || data.message)}</div>${mealHtml}${badgesWrap(paidBadge)}<button type="button" class="win-btn btn-default" onclick="forceLastKioskModeScan()" style="margin-top:8px;padding:6px 12px;font-size:12px;">⚠️ Přesto vydat</button>${cardBtn}`;
  } else if (data.status === 'error') {
    card.className = 'kiosk-scan-result-card scan-error';
    card.innerHTML = `<div style="font-size:32px;">❌</div><div style="font-size:16px;font-weight:bold;color:#8b0000;">Skenování se nezdařilo</div><div style="font-size:12px;">${escapeHtml(data.message || 'Zkuste přiložit kartu znovu.')}</div>`;
  } else {
    card.className = 'kiosk-scan-result-card scan-error';
    card.innerHTML = `<div style="font-size:32px;">❓</div><div style="font-size:16px;font-weight:bold;color:#8b0000;">Neznámá NFC karta</div><div style="font-size:12px;">${escapeHtml(data.message || 'Visačka není přiřazena žádnému účastníkovi.')}</div>`;
  }
}

/**
 * Opens a read-only preview of the participant's whole /kiosk card in one reused window
 * (preview=1: no staff scan, no read receipts; the app forbids framing, so no iframe).
 * @param {string} uid
 */
export function openKioskCardPreview(uid) {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid || typeof window === 'undefined' || typeof window.open !== 'function') return;
  window.open(`/kiosk?uid=${encodeURIComponent(cleanUid)}&preview=1`, 'mcKioskCardPreview', 'width=1040,height=820');
}

function renderKioskScanHistory() {
  if (typeof document === 'undefined') return;
  const list = document.getElementById('kioskScanHistoryList');
  if (!list) return;
  const items = adminState.kioskScanHistory || [];
  if (!items.length) {
    list.innerHTML = '<div style="color:#666; font-size:11px; padding:6px;">Zatím žádná pípnutí v této relaci.</div>';
    return;
  }
  const iconMap = { ok: '🟢', already_done: '🟠', ineligible: '🔴', not_found: '❓' };
  list.innerHTML = items
    .map((it) => `<div style="padding:3px 6px; border-bottom:1px solid #e0e0e0; font-size:11px; display:flex; justify-content:space-between; gap:8px;">
      <span>${iconMap[it.status] || '•'} <b>${escapeHtml(it.fullName || it.nfcUid || '?')}</b> — ${escapeHtml(it.message || '')}</span>
      <span style="color:#666; white-space:nowrap;">${escapeHtml(it.timeStr || '')}</span>
    </div>`)
    .join('');
}

onWindowLifecycle('kioskAdminModalBackdrop', { onHide: stopKioskWebNfcScanner });

if (typeof window !== 'undefined') {
  Object.assign(window, {
    loadKioskModes,
    switchKioskView,
    toggleKioskWebNfcScanner,
    stopKioskWebNfcScanner,
    submitKioskModeScan,
    executeKioskModeScan,
    forceLastKioskModeScan,
    activateIphoneStaffMode,
    openKioskCardPreview
  });
}
