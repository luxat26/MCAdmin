// =============================================================================
//  Win98 Admin Window: NFC Kiosk Modes, Web NFC 1-Tap Pairing & Live Scanner
// =============================================================================

import { apiFetch, escapeHtml, showActionToast, adminState, updateAdminState } from '../core/index.js';
import {
  extractKioskUidInput, buildKioskCardUrl, getSelectedKioskParticipant,
  showKioskAdminError, loadKioskParticipants, renderKioskAdminWindow
} from './nfc-kiosk.js';

let activeNfcScanController = null;
let activeNfcPairController = null;
let lastScannedUid = '';
let lastScannedAtMs = 0;
let lastIneligibleScan = null;

function canManageCustomModes() {
  const perms = adminState.currentUser?.permissions || {};
  return Boolean(perms.superadmin || perms.canService);
}

function hasWebNfcSupport() {
  return typeof window !== 'undefined' && typeof window.NDEFReader === 'function';
}

function extractUidFromNdefEvent(event) {
  try {
    const records = event?.message?.records || [];
    for (const rec of records) {
      if (rec.recordType === 'url' || rec.recordType === 'text') {
        const decoder = new TextDecoder(rec.encoding || 'utf-8');
        const text = decoder.decode(rec.data);
        const extracted = extractKioskUidInput(text);
        if (extracted) return extracted;
      }
    }
  } catch {}
  const serial = String(event?.serialNumber || '').trim();
  return serial ? serial.replace(/:/g, '').toUpperCase() : '';
}

/**
 * Loads built-in + custom kiosk scan modes from GET /api/admin/kiosk/modes.
 * @returns {Promise<object[]>}
 */
export async function loadKioskModes() {
  try {
    const formId = adminState.currentFormId || '';
    const qs = formId ? `?formId=${encodeURIComponent(String(formId))}` : '';
    const res = await apiFetch(`/api/admin/kiosk/modes${qs}`);
    const data = await res.json();
    if (!res.ok) return [];
    const modes = Array.isArray(data.modes) ? data.modes : [];
    updateAdminState({ kioskModes: modes });
    renderKioskModeTabs();
    renderKioskScannerHeader();
    return modes;
  } catch {
    return [];
  }
}

/**
 * Renders the top mode switcher bar (Seznam & Párování + Dorazil + Výdej trička + custom modes).
 */
export function renderKioskModeTabs() {
  if (typeof document === 'undefined') return;
  const bar = document.getElementById('kioskModeTabsBar');
  if (!bar) return;

  const activeView = adminState.kioskActiveView || 'list';
  const modes = Array.isArray(adminState.kioskModes) && adminState.kioskModes.length
    ? adminState.kioskModes
    : [
        { slug: 'checkin', name: 'Dorazil (Check-in)', icon: '✅', isSystem: true, completedCount: 0 },
        { slug: 'tshirt', name: 'Výdej trička', icon: '👕', isSystem: true, completedCount: 0 }
      ];

  const tabsHtml = [
    `<button type="button" class="win-tab ${activeView === 'list' ? 'active' : ''}" data-kiosk-view="list" onclick="switchKioskView('list')">📋 Seznam &amp; Párování</button>`,
    ...modes.map((m) => {
      const slugEsc = escapeHtml(m.slug);
      const isAct = activeView === m.slug;
      const countBadge = `<span style="opacity:0.75; margin-left:3px;">(${Number(m.completedCount || 0)})</span>`;
      return `<button type="button" class="win-tab ${isAct ? 'active' : ''}" data-kiosk-view="${slugEsc}" onclick="switchKioskView('${slugEsc}')">${escapeHtml(m.icon || '📌')} ${escapeHtml(m.name)}${countBadge}</button>`;
    })
  ];

  if (canManageCustomModes()) {
    tabsHtml.push(
      `<button type="button" class="win-btn" id="kioskAddModeBtn" onclick="openCreateKioskModeDialog()" style="margin-left:auto; padding:2px 8px; font-size:11px; font-weight:bold;">➕ Nový režim</button>`
    );
  }

  bar.innerHTML = tabsHtml.join('');
}

/**
 * Updates the active scanner mode header (title, rules badges, delete button for custom modes).
 */
export function renderKioskScannerHeader() {
  if (typeof document === 'undefined') return;
  const activeView = adminState.kioskActiveView || 'list';
  if (activeView === 'list') return;

  const mode = (adminState.kioskModes || []).find((m) => m.slug === activeView);
  const titleEl = document.getElementById('kioskScannerModeTitle');
  const rulesEl = document.getElementById('kioskScannerModeRules');
  const delBtn = document.getElementById('kioskScannerDeleteModeBtn');

  if (titleEl) {
    titleEl.textContent = mode ? `${mode.icon || '📌'} Režim: ${mode.name}` : `Režim: ${activeView}`;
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

/**
 * Switches between 'list' (Seznam & Párování) and any scanner mode slug.
 * @param {string} viewKey
 */
export function switchKioskView(viewKey = 'list') {
  const nextView = String(viewKey || 'list');
  updateAdminState({ kioskActiveView: nextView });
  lastIneligibleScan = null;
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
      renderKioskScannerHeader();
      renderKioskScanResultCard(null);
      const input = document.getElementById('kioskModeScanInput');
      if (input && typeof input.focus === 'function') input.focus();
    }
  }
}

function updateWebNfcScannerButtonUI() {
  if (typeof document === 'undefined') return;
  const btn = document.getElementById('kioskWebNfcToggleBtn');
  const hint = document.getElementById('kioskWebNfcHint');
  if (!btn) return;

  if (!hasWebNfcSupport()) {
    btn.disabled = true;
    btn.textContent = '📱 Web NFC (vyžaduje Android Chrome)';
    if (hint) hint.textContent = 'Na PC / iPhonu použijte USB čtečku nebo ruční zadání UID níže.';
    return;
  }

  btn.disabled = false;
  if (activeNfcScanController) {
    btn.textContent = '🟢 NFC skener AKTIVNÍ — přiložte kartu (kliknutím zastavit)';
    btn.classList.add('btn-default');
    if (hint) hint.textContent = 'Přiložte NFC tag k zadní straně telefonu — pípnutí se vyhodnotí automaticky.';
  } else {
    btn.textContent = '📡 Spustit mobilní NFC skener (Web NFC)';
    btn.classList.remove('btn-default');
    if (hint) hint.textContent = 'Zapněte na Android mobilu u stolu a přikládejte karty účastníků.';
  }
}

/**
 * Starts or stops continuous Android Chrome Web NFC scanning in the active scanner mode.
 */
export async function toggleKioskWebNfcScanner() {
  if (activeNfcScanController) {
    stopKioskWebNfcScanner();
    return;
  }
  if (!hasWebNfcSupport()) {
    showActionToast('Web NFC není v tomto prohlížeči podporováno (použijte Android Chrome).', 'error');
    return;
  }

  try {
    const controller = new AbortController();
    const ndef = new window.NDEFReader();
    await ndef.scan({ signal: controller.signal });
    activeNfcScanController = controller;
    updateWebNfcScannerButtonUI();

    ndef.onreading = (event) => {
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
    activeNfcScanController = null;
    updateWebNfcScannerButtonUI();
    showActionToast(`Nepodařilo se spustit Web NFC: ${err.message}`, 'error');
  }
}

/**
 * Stops active Web NFC background scan if running.
 */
export function stopKioskWebNfcScanner() {
  if (activeNfcScanController) {
    try { activeNfcScanController.abort(); } catch {}
    activeNfcScanController = null;
  }
  updateWebNfcScannerButtonUI();
}

/**
 * Handles form submit from the USB HID reader / manual UID field in scanner mode.
 * @param {Event} [e]
 */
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
 * @param {string} nfcUid
 * @param {boolean} [force=false]
 */
export async function executeKioskModeScan(nfcUid, force = false) {
  const slug = adminState.kioskActiveView || 'checkin';
  if (slug === 'list') return null;

  try {
    const res = await apiFetch(`/api/admin/kiosk/modes/${encodeURIComponent(slug)}/scan`, {
      method: 'POST',
      body: JSON.stringify({ nfcUid, force })
    });
    const data = await res.json();
    if (!res.ok) {
      showActionToast(data?.error || 'Skenování selhalo.', 'error');
      return null;
    }

    lastIneligibleScan = data.status === 'ineligible' ? { nfcUid: data.nfcUid, modeSlug: slug } : null;
    renderKioskScanResultCard(data);

    const history = [
      { ...data, timeStr: new Date().toLocaleTimeString('cs-CZ', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) },
      ...(adminState.kioskScanHistory || [])
    ].slice(0, 15);
    updateAdminState({ kioskScanHistory: history });
    renderKioskScanHistory();

    if (data.status === 'ok') {
      loadKioskModes();
      loadKioskParticipants();
    }
    return data;
  } catch (err) {
    showActionToast(`Chyba skenování: ${err.message}`, 'error');
    return null;
  }
}

/**
 * Retries the last ineligible scan with force=true (manual staff override).
 */
export async function forceLastKioskModeScan() {
  if (!lastIneligibleScan?.nfcUid) return null;
  return executeKioskModeScan(lastIneligibleScan.nfcUid, true);
}

/**
 * Renders the large color-coded scan result card (green OK / orange already done / red ineligible).
 * @param {object|null} data
 */
export function renderKioskScanResultCard(data) {
  if (typeof document === 'undefined') return;
  const card = document.getElementById('kioskScanResultCard');
  if (!card) return;

  if (!data) {
    card.className = 'kiosk-scan-result-card scan-idle';
    card.innerHTML = `<div style="font-size: 28px;">📡</div><div style="font-size: 14px; font-weight: bold;">Připraveno ke skenování</div><div style="font-size: 11px; color: #555;">Přiložte NFC kartu účastníka nebo pípněte USB čtečkou.</div>`;
    return;
  }

  const paidBadge = data.paid
    ? `<span class="badge-tag badge-green">💰 Zaplaceno (${escapeHtml(data.paymentStatus || 'OK')})</span>`
    : `<span class="badge-tag badge-red">⚠️ Platba: ${escapeHtml(data.paymentStatus || 'Nezaplaceno')}</span>`;

  const tshirtHighlight =
    data.modeSlug === 'tshirt' && (data.tshirtSize || data.tshirtColor)
      ? `<div class="kiosk-tshirt-callout">👕 ${escapeHtml(data.tshirtSize || '?')} ${data.tshirtColor ? `— ${escapeHtml(data.tshirtColor)}` : ''}</div>`
      : '';

  if (data.status === 'ok') {
    card.className = 'kiosk-scan-result-card scan-ok';
    card.innerHTML = `
      <div style="font-size: 32px;">✅</div>
      <div style="font-size: 18px; font-weight: bold; color: #005500;">${escapeHtml(data.fullName)}</div>
      ${tshirtHighlight}
      <div style="font-size: 13px; font-weight: bold;">${escapeHtml(data.message)}</div>
      <div style="display:flex; flex-wrap:wrap; justify-content:center; gap:6px; margin-top:4px;">
        ${paidBadge}
        <span class="badge-tag badge-blue">🪪 ${escapeHtml(data.nfcUid)}</span>
        <span class="badge-tag badge-blue">🕒 ${escapeHtml(data.scannedAt || '')}</span>
      </div>`;
    return;
  }

  if (data.status === 'already_done') {
    card.className = 'kiosk-scan-result-card scan-warn';
    card.innerHTML = `
      <div style="font-size: 32px;">⚠️</div>
      <div style="font-size: 18px; font-weight: bold; color: #8a4b00;">${escapeHtml(data.fullName)} — UŽ ODBAVENO</div>
      ${tshirtHighlight}
      <div style="font-size: 13px; font-weight: bold;">${escapeHtml(data.message)}</div>
      <div style="display:flex; flex-wrap:wrap; justify-content:center; gap:6px; margin-top:4px;">
        ${paidBadge}
        <span class="badge-tag badge-yellow">🕒 Původní čas: ${escapeHtml(data.scannedAt || '')}</span>
      </div>`;
    return;
  }

  if (data.status === 'ineligible') {
    card.className = 'kiosk-scan-result-card scan-error';
    card.innerHTML = `
      <div style="font-size: 32px;">⛔</div>
      <div style="font-size: 18px; font-weight: bold; color: #8b0000;">${escapeHtml(data.fullName)}</div>
      <div style="font-size: 13px; font-weight: bold; color: #8b0000;">${escapeHtml(data.reason || data.message)}</div>
      <div style="display:flex; flex-wrap:wrap; justify-content:center; gap:6px; margin-top:4px;">${paidBadge}</div>
      <button type="button" class="win-btn btn-default" onclick="forceLastKioskModeScan()" style="margin-top:8px; padding:5px 12px; font-size:12px;">
        ⚠️ Přesto vydat / potvrdit (výjimka)
      </button>`;
    return;
  }

  card.className = 'kiosk-scan-result-card scan-error';
  card.innerHTML = `
    <div style="font-size: 32px;">❓</div>
    <div style="font-size: 16px; font-weight: bold; color: #8b0000;">Neznámá NFC karta</div>
    <div style="font-size: 12px;">${escapeHtml(data.message || 'Visačka není přiřazena žádnému účastníkovi.')}</div>`;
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

/**
 * 1-tap mobile pairing: generates/uses MC-XXXXXXXX, writes NDEF URL onto the NFC tag via Web NFC, and saves to DB.
 */
export async function pairSelectedParticipantNfcTag() {
  const p = getSelectedKioskParticipant();
  if (!p) {
    showActionToast('Nejprve vyberte účastníka v seznamu vlevo.', 'error');
    return null;
  }

  if (activeNfcPairController) {
    try { activeNfcPairController.abort(); } catch {}
    activeNfcPairController = null;
    setPairStatusBanner('');
    return null;
  }

  showKioskAdminError('');
  let uid = String(p.nfc_uid || '').trim();
  if (!uid) {
    try {
      const genRes = await apiFetch('/api/admin/kiosk/generate-uid', { method: 'POST', body: JSON.stringify({}) });
      const genData = await genRes.json();
      if (!genRes.ok) throw new Error(genData?.error || 'Nepodařilo se vygenerovat UID.');
      uid = genData.nfcUid;
    } catch (err) {
      showKioskAdminError(err.message);
      showActionToast(err.message, 'error');
      return null;
    }
  }

  const cardUrl = buildKioskCardUrl(uid);

  if (!hasWebNfcSupport()) {
    // Fallback for desktop / iPhone: save UID to DB immediately and show URL for NFC Tools / USB reader
    await savePairedUidToDb(p.id, uid);
    setPairStatusBanner(`ℹ️ Prohlížeč nepodporuje Web NFC zápis (vyžaduje Android Chrome). Kód ${uid} byl uložen k účastníkovi — URL si zkopírujte níže.`);
    return uid;
  }

  try {
    const controller = new AbortController();
    activeNfcPairController = controller;
    setPairStatusBanner(`📡 Přiložte prázdný NFC tag k telefonu… Zapíšu URL pro ${p.first_name || ''} ${p.last_name || ''} (${uid}). [Klikněte znovu pro zrušení]`);

    const ndef = new window.NDEFReader();
    await ndef.write({ records: [{ recordType: 'url', data: cardUrl }] }, { signal: controller.signal });

    activeNfcPairController = null;
    await savePairedUidToDb(p.id, uid);
    setPairStatusBanner(`✅ Hotovo! Tag zapsán (funguje i pro iPhone) a přiřazen jako ${uid}.`);
    showActionToast(`NFC tag zapsán a spárován (${uid})!`, 'success');
    return uid;
  } catch (err) {
    activeNfcPairController = null;
    if (err?.name === 'AbortError') {
      setPairStatusBanner('');
      return null;
    }
    setPairStatusBanner('');
    showKioskAdminError(`Zápis NFC tagu selhal: ${err.message}`);
    showActionToast(`Zápis NFC tagu selhal: ${err.message}`, 'error');
    return null;
  }
}

async function savePairedUidToDb(participantId, uid) {
  const res = await apiFetch(`/api/admin/kiosk/participants/${Number(participantId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ nfcUid: uid })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error || 'Uložení NFC UID selhalo.');
  await loadKioskParticipants();
  renderKioskAdminWindow();
}

function setPairStatusBanner(text) {
  if (typeof document === 'undefined') return;
  const el = document.getElementById('kioskPairStatusBanner');
  if (!el) return;
  el.style.display = text ? 'block' : 'none';
  el.textContent = text;
}

/**
 * Loads and renders the manual mode toggle chips inside the participant detail panel.
 * @param {number} participantId
 */
export async function loadSelectedParticipantModes(participantId) {
  if (!participantId || typeof document === 'undefined') return;
  const box = document.getElementById('kioskDetailModesBox');
  if (!box) return;
  try {
    const res = await apiFetch(`/api/admin/kiosk/participants/${Number(participantId)}/modes`);
    const data = await res.json();
    if (!res.ok) return;
    const logs = Array.isArray(data.modeLogs) ? data.modeLogs : [];
    const modes = adminState.kioskModes || [];
    const logMap = new Map(logs.map((l) => [l.slug, l]));
    const allModes = modes.length ? modes : logs;

    box.innerHTML = allModes
      .map((m) => {
        const st = logMap.get(m.slug);
        const done = Boolean(st?.completed);
        const slugEsc = escapeHtml(m.slug);
        const label = `${escapeHtml(m.icon || '📌')} ${escapeHtml(m.name)}${done && st?.scannedAt ? ` (${escapeHtml(st.scannedAt)})` : ''}`;
        return `<button type="button" class="win-btn ${done ? 'btn-default' : ''}" onclick="toggleParticipantModeManual(${Number(participantId)}, '${slugEsc}', ${!done})" style="font-size:11px; padding:3px 7px; ${done ? 'background:#d6f5d6; color:#005500;' : ''}">${done ? '✅ ' : '⬜ '}${label}</button>`;
      })
      .join('');
  } catch {}
}

/**
 * Manually toggles a mode status (Dorazil / Výdej trička / custom mode) for a participant.
 */
export async function toggleParticipantModeManual(participantId, modeSlug, completed) {
  try {
    const res = await apiFetch(`/api/admin/kiosk/participants/${Number(participantId)}/mode-toggle`, {
      method: 'POST',
      body: JSON.stringify({ modeSlug, completed: Boolean(completed) })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || 'Změna stavu selhala.');
    showActionToast(completed ? 'Stav označen jako dokončený.' : 'Označení zrušeno.', 'success');
    await Promise.all([loadKioskParticipants(), loadKioskModes(), loadSelectedParticipantModes(participantId)]);
  } catch (err) {
    showActionToast(err.message, 'error');
  }
}

export function openCreateKioskModeDialog() {
  if (!canManageCustomModes()) return showActionToast('Vlastní režimy může vytvářet pouze superadmin nebo servis.', 'error');
  const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; return el; };
  const el = document.getElementById('kioskCreateModeBackdrop');
  if (el) el.style.display = 'flex';
  setVal('kioskNewModeName', '')?.focus();
  const paidChk = document.getElementById('kioskNewModeRequirePaid');
  if (paidChk) paidChk.checked = true;
  setVal('kioskNewModeCheckField', '');
  setVal('kioskNewModeCheckExpected', '');
}

export function closeCreateKioskModeDialog() {
  const el = document.getElementById('kioskCreateModeBackdrop');
  if (el) el.style.display = 'none';
}

export async function submitCreateKioskMode(e) {
  if (e && typeof e.preventDefault === 'function') e.preventDefault();
  const payload = {
    name: document.getElementById('kioskNewModeName')?.value?.trim() || '',
    icon: document.getElementById('kioskNewModeIcon')?.value?.trim() || '📌',
    requirePaid: Boolean(document.getElementById('kioskNewModeRequirePaid')?.checked),
    checkField: document.getElementById('kioskNewModeCheckField')?.value || '',
    checkExpected: document.getElementById('kioskNewModeCheckExpected')?.value?.trim() || ''
  };
  try {
    const res = await apiFetch('/api/admin/kiosk/modes', { method: 'POST', body: JSON.stringify(payload) });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || 'Vytvoření režimu selhalo.');
    closeCreateKioskModeDialog();
    showActionToast(`Vlastní režim „${data.mode.name}“ vytvořen!`, 'success');
    await loadKioskModes();
    switchKioskView(data.mode.slug);
  } catch (err) {
    showActionToast(err.message, 'error');
  }
}

export async function deleteActiveCustomKioskMode() {
  const id = Number(document.getElementById('kioskScannerDeleteModeBtn')?.dataset?.modeId || 0);
  if (!id) return;
  try {
    const res = await apiFetch(`/api/admin/kiosk/modes/${id}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || 'Smazání režimu selhalo.');
    showActionToast('Vlastní režim byl smazán.', 'success');
    await loadKioskModes();
    switchKioskView('list');
  } catch (err) {
    showActionToast(err.message, 'error');
  }
}

if (typeof window !== 'undefined') {
  Object.assign(window, {
    loadKioskModes, switchKioskView, toggleKioskWebNfcScanner, stopKioskWebNfcScanner,
    submitKioskModeScan, executeKioskModeScan, forceLastKioskModeScan, pairSelectedParticipantNfcTag,
    loadSelectedParticipantModes, toggleParticipantModeManual, openCreateKioskModeDialog,
    closeCreateKioskModeDialog, submitCreateKioskMode, deleteActiveCustomKioskMode
  });
}
