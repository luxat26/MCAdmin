// =============================================================================
//  Win98 Admin Window: NFC Kiosk Modes, Web NFC 1-Tap Pairing & Live Scanner
// =============================================================================

import {
  apiFetch, escapeHtml, showActionToast, adminState, updateAdminState,
  dropNavStep, openModal, closeModal
} from '../core/index.js';
import {
  extractKioskUidInput, buildKioskCardUrl, getSelectedKioskParticipant,
  showKioskAdminError, loadKioskParticipants, renderKioskAdminWindow, selectKioskParticipant
} from './nfc-kiosk.js';

let activeNfcScanController = null;
let activeNfcPairController = null;
let activeNfcGuardController = null;
let pairSuccessTimer = null;
let lastScannedUid = '';
let lastScannedAtMs = 0;
let lastIneligibleScan = null;

function vibrateNfc(pattern) {
  try { if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate(pattern); } catch {}
}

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

/** Loads built-in + custom kiosk scan modes from GET /api/admin/kiosk/modes. */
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

/** Renders the top mode switcher bar (Seznam & Párování + Dorazil + Výdej trička + custom modes). */
export function renderKioskModeTabs() {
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
    })
  ].join('');

  const addBtn = canManageCustomModes()
    ? `<button type="button" class="win-btn" id="kioskAddModeBtn" onclick="openCreateKioskModeDialog()" style="padding:2px 8px; font-size:11px; font-weight:bold;">➕ Nový režim</button>`
    : '';
  const kioskBtn = `<button type="button" class="win-btn btn-default" id="kioskOpenPublicTerminalBtn" onclick="openPublicKioskTerminal()" style="padding:2px 8px; font-size:11px; font-weight:bold;" title="Otevřít veřejný terminál (/kiosk)">🖥️ Kiosek</button>`;

  bar.innerHTML = `<div class="kiosk-mode-tabs-scroll">${tabsHtml}</div><div class="kiosk-mode-bar-actions">${addBtn}${kioskBtn}</div>`;
}

/** Updates the active scanner mode header (title, rules badges, delete button for custom modes). */
export function renderKioskScannerHeader() {
  if (typeof document === 'undefined') return;
  const activeView = adminState.kioskActiveView || 'list';
  if (activeView === 'list') return;

  const mode = (adminState.kioskModes || []).find((m) => m.slug === activeView);
  const titleEl = document.getElementById('kioskScannerModeTitle');
  const rulesEl = document.getElementById('kioskScannerModeRules');
  const delBtn = document.getElementById('kioskScannerDeleteModeBtn');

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
    btn.textContent = '📱 Jen Android Chrome';
    if (hint) hint.textContent = 'iPhone: použij tlačítko „iPhone skener“ • PC: USB čtečka';
    return;
  }
  btn.disabled = false;
  if (activeNfcScanController) {
    btn.textContent = '🟢 Skener aktivní (zastavit)';
    btn.classList.add('btn-default');
    if (hint) hint.textContent = 'Přikládej NFC karty k telefonu.';
  } else {
    btn.textContent = '📡 Spustit skener';
    btn.classList.remove('btn-default');
    if (hint) hint.textContent = 'Android: Spustit skener • iPhone: iPhone skener • PC: USB čtečka';
  }
}

export function activateIphoneStaffMode() {
  const slug = adminState.kioskActiveView && adminState.kioskActiveView !== 'list' ? adminState.kioskActiveView : 'checkin';
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem('mc_kiosk_staff_mode', slug);
  } catch {}
  showActionToast('iPhone skener zapnut — otevři /kiosk a přikládej karty.', 'success');
  if (typeof window !== 'undefined') window.location.href = '/kiosk';
}

/** Starts or stops continuous Android Chrome Web NFC scanning in the active scanner mode. */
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

/** Stops active Web NFC background scan if running. */
export function stopKioskWebNfcScanner() {
  if (activeNfcScanController) {
    try { activeNfcScanController.abort(); } catch {}
    activeNfcScanController = null;
  }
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

/** Calls POST /api/admin/kiosk/modes/:slug/scan and updates the big color result card + history. */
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
    if (data.status === 'ok') vibrateNfc(75);
    else if (data.status === 'already_done') vibrateNfc([60, 50, 60]);
    else vibrateNfc([140, 60, 140]);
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

/** Retries the last ineligible scan with force=true (manual staff override). */
export async function forceLastKioskModeScan() {
  if (!lastIneligibleScan?.nfcUid) return null;
  return executeKioskModeScan(lastIneligibleScan.nfcUid, true);
}

export function renderKioskScanResultCard(data) {
  if (typeof document === 'undefined') return;
  const card = document.getElementById('kioskScanResultCard');
  if (!card) return;
  if (!data) {
    card.className = 'kiosk-scan-result-card scan-idle';
    card.innerHTML = '<div style="font-size:28px;">📡</div><div style="font-size:14px;font-weight:bold;">Připraveno</div><div style="font-size:11px;color:#555;">Přilož kartu.</div>';
    return;
  }
  const paidBadge = data.paid
    ? `<span class="badge-tag badge-green">💰 Zaplaceno (${escapeHtml(data.paymentStatus || 'OK')})</span>`
    : `<span class="badge-tag badge-red">⚠️ Platba: ${escapeHtml(data.paymentStatus || 'Nezaplaceno')}</span>`;
  const tshirt = data.modeSlug === 'tshirt' && (data.tshirtSize || data.tshirtColor)
    ? `<div class="kiosk-tshirt-callout">👕 ${escapeHtml(data.tshirtSize || '?')} ${data.tshirtColor ? `— ${escapeHtml(data.tshirtColor)}` : ''}</div>` : '';
  const badgesWrap = (inner) => `<div style="display:flex;flex-wrap:wrap;justify-content:center;gap:6px;margin-top:4px;">${inner}</div>`;
  if (data.status === 'ok') {
    card.className = 'kiosk-scan-result-card scan-ok';
    card.innerHTML = `<div style="font-size:32px;">✅</div><div style="font-size:18px;font-weight:bold;color:#005500;">${escapeHtml(data.fullName)}</div>${tshirt}<div style="font-size:13px;font-weight:bold;">${escapeHtml(data.message)}</div>${badgesWrap(`${paidBadge}<span class="badge-tag badge-blue">🪪 ${escapeHtml(data.nfcUid)}</span><span class="badge-tag badge-blue">🕒 ${escapeHtml(data.scannedAt || '')}</span>`)}`;
  } else if (data.status === 'already_done') {
    card.className = 'kiosk-scan-result-card scan-warn';
    card.innerHTML = `<div style="font-size:32px;">⚠️</div><div style="font-size:18px;font-weight:bold;color:#8a4b00;">${escapeHtml(data.fullName)} — UŽ ODBAVENO</div>${tshirt}<div style="font-size:13px;font-weight:bold;">${escapeHtml(data.message)}</div>${badgesWrap(`${paidBadge}<span class="badge-tag badge-yellow">🕒 Původní čas: ${escapeHtml(data.scannedAt || '')}</span>`)}`;
  } else if (data.status === 'ineligible') {
    card.className = 'kiosk-scan-result-card scan-error';
    card.innerHTML = `<div style="font-size:32px;">⛔</div><div style="font-size:18px;font-weight:bold;color:#8b0000;">${escapeHtml(data.fullName)}</div><div style="font-size:13px;font-weight:bold;color:#8b0000;">${escapeHtml(data.reason || data.message)}</div>${badgesWrap(paidBadge)}<button type="button" class="win-btn btn-default" onclick="forceLastKioskModeScan()" style="margin-top:8px;padding:6px 12px;font-size:12px;">⚠️ Přesto vydat</button>`;
  } else {
    card.className = 'kiosk-scan-result-card scan-error';
    card.innerHTML = `<div style="font-size:32px;">❓</div><div style="font-size:16px;font-weight:bold;color:#8b0000;">Neznámá NFC karta</div><div style="font-size:12px;">${escapeHtml(data.message || 'Visačka není přiřazena žádnému účastníkovi.')}</div>`;
  }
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

/** 1-tap mobile pairing: generates/uses MC-XXXXXXXX, writes NDEF URL onto the NFC tag via Web NFC, and saves to DB. */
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
    showPairSuccessFlash(false);
    setPairStatusBanner(`📡 Přiložte NFC tag k mobilu… Zapíšu URL pro ${p.first_name || ''} ${p.last_name || ''} (${uid}). [Klikněte znovu pro zrušení]`);

    // Foreground dispatch guard: drží NFC čtečku v aplikaci před i 4s po zápisu, aby Android hned neotevřel zapsanou URL
    if (activeNfcGuardController) { try { activeNfcGuardController.abort(); } catch {} }
    const guardCtrl = new AbortController();
    activeNfcGuardController = guardCtrl;
    const ndef = new window.NDEFReader();
    ndef.onreading = () => {};
    try { await ndef.scan({ signal: guardCtrl.signal }); } catch {}

    await ndef.write({ records: [{ recordType: 'url', data: cardUrl }] }, { signal: controller.signal });

    activeNfcPairController = null;
    vibrateNfc([90, 50, 150]);
    setTimeout(() => {
      if (activeNfcGuardController === guardCtrl) {
        try { guardCtrl.abort(); } catch {}
        activeNfcGuardController = null;
      }
    }, 4000);

    await savePairedUidToDb(p.id, uid);
    setPairStatusBanner('');
    showPairSuccessFlash(true, `Tag zapsán (${uid}) — můžete oddálit kartu, web se sám neotevře.`);
    showActionToast(`✅ NFC tag zapsán a spárován (${uid})!`, 'success');
    return uid;
  } catch (err) {
    activeNfcPairController = null;
    if (activeNfcGuardController) { try { activeNfcGuardController.abort(); } catch {} activeNfcGuardController = null; }
    if (err?.name === 'AbortError') { setPairStatusBanner(''); return null; }
    setPairStatusBanner('');
    vibrateNfc([140, 60, 140]);
    showKioskAdminError(`Zápis NFC tagu selhal: ${err.message}`);
    showActionToast(`Zápis NFC tagu selhal: ${err.message}`, 'error');
    return null;
  }
}

function showPairSuccessFlash(visible, subText = '') {
  if (typeof document === 'undefined') return;
  const el = document.getElementById('kioskPairSuccessFlash');
  const sub = document.getElementById('kioskPairSuccessSub');
  if (pairSuccessTimer) { clearTimeout(pairSuccessTimer); pairSuccessTimer = null; }
  if (!el) return;
  el.style.display = visible ? 'flex' : 'none';
  if (sub && subText) sub.textContent = subText;
  if (visible) {
    pairSuccessTimer = setTimeout(() => { el.style.display = 'none'; }, 4000);
  }
}

export function closeKioskMobileDetail() {
  if (typeof document === 'undefined') return;
  document.getElementById('kioskAdminSplitGrid')?.classList?.remove('mobile-detail-open');
  dropNavStep('kiosk:mobile-detail');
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

/** Loads and renders the manual mode toggle chips inside the participant modes modal. */
export async function loadSelectedParticipantModes(participantId) {
  if (!participantId || typeof document === 'undefined') return;
  const box = document.getElementById('kioskParticipantModesList');
  if (!box) return;
  try {
    const res = await apiFetch(`/api/admin/kiosk/participants/${Number(participantId)}/modes`);
    const data = await res.json();
    if (!res.ok) {
      box.innerHTML = `<span style="color:#800000;">${escapeHtml(data?.error || 'Nepodařilo se načíst režimy.')}</span>`;
      return;
    }
    const logs = Array.isArray(data.modeLogs) ? data.modeLogs : [];
    const modes = adminState.kioskModes || [];
    const logMap = new Map(logs.map((l) => [l.slug, l]));
    const allModes = modes.length ? modes : logs;

    box.innerHTML = allModes.length
      ? allModes
          .map((m) => {
            const st = logMap.get(m.slug);
            const done = Boolean(st?.completed);
            const slugEsc = escapeHtml(m.slug);
            const label = `${escapeHtml(m.icon || '📌')} ${escapeHtml(m.name)}${done && st?.scannedAt ? ` (${escapeHtml(st.scannedAt)})` : ''}`;
            return `<button type="button" class="win-btn ${done ? 'btn-default' : ''}" onclick="toggleParticipantModeManual(${Number(participantId)}, '${slugEsc}', ${!done})" style="font-size:11px; padding:3px 7px; ${done ? 'background:#d6f5d6; color:#005500;' : ''}">${done ? '✅ ' : '⬜ '}${label}</button>`;
          })
          .join('')
      : '<span style="color:#666;">Žádné režimy k zobrazení.</span>';
  } catch {
    box.innerHTML = '<span style="color:#800000;">Nepodařilo se načíst režimy.</span>';
  }
}

/** Opens the Win98 modal with mode toggles for the given participant (triggered on row double-click). */
export async function openKioskParticipantModesModal(participantId) {
  const numId = Number(participantId || adminState.kioskSelectedId);
  if (!numId) return;
  selectKioskParticipant(numId);
  if (typeof document !== 'undefined') {
    const p = getSelectedKioskParticipant();
    const fullName = p ? (`${p.first_name || ''} ${p.last_name || ''}`.trim() || `Účastník #${p.seq_id || p.id}`) : `Účastník #${numId}`;
    const subEl = document.getElementById('kioskParticipantModesSubtitle');
    if (subEl) subEl.textContent = p ? `${fullName} (#${p.seq_id || p.id})` : fullName;
    const listEl = document.getElementById('kioskParticipantModesList');
    if (listEl) listEl.innerHTML = '<span style="color:#666;">Načítám režimy…</span>';
  }
  openModal('kioskParticipantModesModalBackdrop');
  await loadSelectedParticipantModes(numId);
}

/** Closes the participant kiosk modes modal. */
export function closeKioskParticipantModesModal() {
  closeModal('kioskParticipantModesModalBackdrop');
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
  openModal('kioskCreateModeBackdrop');
  setVal('kioskNewModeName', '')?.focus();
  const paidChk = document.getElementById('kioskNewModeRequirePaid');
  if (paidChk) paidChk.checked = true;
  setVal('kioskNewModeCheckField', '');
  setVal('kioskNewModeCheckExpected', '');
}

export function closeCreateKioskModeDialog() {
  closeModal('kioskCreateModeBackdrop');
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
    loadSelectedParticipantModes, openKioskParticipantModesModal, closeKioskParticipantModesModal,
    toggleParticipantModeManual, openCreateKioskModeDialog,
    closeCreateKioskModeDialog, submitCreateKioskMode, deleteActiveCustomKioskMode, closeKioskMobileDetail,
    activateIphoneStaffMode
  });
}
