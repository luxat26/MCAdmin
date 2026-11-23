// =============================================================================
//  Win98 Admin Window: NFC Kiosek & Prezence (ADR-005, public/AGENTS.md)
// =============================================================================

import {
  apiFetch, escapeHtml, showActionToast, adminState, updateAdminState, openModal, closeModal, pushNavStep
} from '../core/index.js';

let kioskLoadSeq = 0;

/**
 * Extracts a clean NFC UID from raw keyboard/scanner input or a full `/kiosk?uid=...` URL.
 * @param {unknown} rawInput
 * @returns {string}
 */
export function extractKioskUidInput(rawInput) {
  const str = String(rawInput ?? '').trim();
  if (!str) return '';
  const match = str.match(/[?&]uid=([^&#\s]+)/i);
  if (match && match[1]) {
    try {
      return decodeURIComponent(match[1]).trim();
    } catch {
      return match[1].trim();
    }
  }
  return str;
}

/**
 * Builds the exact URL to write onto an NFC card for a participant's `nfc_uid`.
 * @param {string} nfcUid
 * @param {string} [origin]
 * @returns {string}
 */
export function buildKioskCardUrl(nfcUid, origin) {
  const cleanUid = String(nfcUid ?? '').trim();
  if (!cleanUid) return '';
  const baseOrigin =
    origin || (typeof window !== 'undefined' && window.location?.origin ? window.location.origin : 'http://localhost:3000');
  return `${baseOrigin}/kiosk?uid=${encodeURIComponent(cleanUid)}`;
}

/**
 * Returns the currently selected participant object from `adminState.kioskParticipants`, or `null`.
 * @returns {object|null}
 */
export function getSelectedKioskParticipant() {
  const list = Array.isArray(adminState.kioskParticipants) ? adminState.kioskParticipants : [];
  if (!list.length) return null;
  if (adminState.kioskSelectedId !== null && adminState.kioskSelectedId !== undefined) {
    return list.find((p) => Number(p.id) === Number(adminState.kioskSelectedId)) || null;
  }
  return null;
}

/**
 * Displays or hides the Czech error message banner inside the NFC Kiosk admin window.
 * @param {string} message
 */
export function showKioskAdminError(message = '') {
  if (typeof document === 'undefined') return;
  const cleanMsg = String(message || '').trim();
  for (const id of ['kioskAdminErrorBanner', 'kioskDetailErrorBox']) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.style.display = cleanMsg ? 'block' : 'none';
    el.textContent = cleanMsg ? `⚠️ ${cleanMsg}` : '';
  }
}

/**
 * Renders the KPI summary counters and active filter buttons in the NFC Kiosk admin window.
 */
export function renderKioskSummaryAndFilters() {
  if (typeof document === 'undefined') return;
  const s = adminState.kioskSummary || { total: 0, paired: 0, unpaired: 0, checkedIn: 0, withMessage: 0 };
  const setTxt = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = String(val ?? 0);
  };
  setTxt('kioskKpiTotal', s.total);
  setTxt('kioskKpiPaired', s.paired);
  setTxt('kioskKpiUnpaired', s.unpaired);
  setTxt('kioskKpiCheckedIn', s.checkedIn);
  setTxt('kioskKpiWithMessage', s.withMessage);

  const activeFilter = adminState.kioskFilter || 'all';
  if (typeof document.querySelectorAll === 'function') {
    document.querySelectorAll('[data-kiosk-filter]').forEach((btn) => {
      const f = btn.getAttribute ? btn.getAttribute('data-kiosk-filter') : btn.dataset?.kioskFilter;
      if (f === activeFilter) btn.classList?.add('active-preset');
      else btn.classList?.remove('active-preset');
    });
  }
}

/**
 * Renders the participants table inside the NFC Kiosk admin window.
 */
export function renderKioskParticipantsTable() {
  if (typeof document === 'undefined') return;
  const tbody = document.getElementById('kioskParticipantsTableBody');
  const countEl = document.getElementById('kioskParticipantsCountText');
  const rows = Array.isArray(adminState.kioskParticipants) ? adminState.kioskParticipants : [];
  if (countEl) countEl.textContent = `Zobrazeno účastníků: ${rows.length}`;
  if (!tbody) return;

  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="5" style="text-align: center; padding: 14px; color: #555;">Žádní účastníci neodpovídají zvolenému filtru nebo hledání.</td></tr>';
    return;
  }

  const selectedId = Number(adminState.kioskSelectedId);
  tbody.innerHTML = rows
    .map((p) => {
      const isSelected = Number(p.id) === selectedId;
      const fullName = `${p.first_name || ''} ${p.last_name || ''}`.trim() || `Účastník #${p.seq_id || p.id}`;
      const uid = String(p.nfc_uid || '').trim();
      const checkedIn = Boolean(String(p.checked_in_at || '').trim());
      const msgCount = Number(p.live_message_count || (String(p.kiosk_message || '').trim() ? 1 : 0));
      return `<tr class="kiosk-participant-row ${isSelected ? 'selected' : ''}" data-kiosk-id="${Number(p.id)}" onclick="selectKioskParticipant(${Number(p.id)})" style="cursor: pointer;">
        <td style="font-weight: bold;">#${escapeHtml(p.seq_id || p.id)}</td>
        <td><b>${escapeHtml(fullName)}</b></td>
        <td style="font-family: var(--w98-font-mono); font-size: 11px;">${uid ? `<span style="color: #000080; font-weight: bold;">🪪 ${escapeHtml(uid)}</span>` : '<span style="color: #777;">— Nespárováno —</span>'}</td>
        <td>${checkedIn ? `<span style="color: #006400; font-weight: bold;">✅ Dorazil (${escapeHtml(p.checked_in_at)})</span>` : '<span style="color: #666;">⏳ Nepotvrzeno</span>'}</td>
        <td style="text-align: center;">${msgCount > 0 ? `<span title="Počet zpráv na kartě: ${msgCount}">📣 ${msgCount === 1 ? 'Ano' : msgCount}</span>` : '—'}</td>
      </tr>`;
    })
    .join('');
}

/**
 * Renders the right-hand detail & editor panel for the currently selected participant.
 */
export function renderKioskParticipantDetail() {
  if (typeof document === 'undefined') return;
  const emptyBox = document.getElementById('kioskDetailEmptyBox');
  const detailPanel = document.getElementById('kioskDetailPanel');
  const p = getSelectedKioskParticipant();

  if (!p) {
    if (emptyBox) emptyBox.style.display = 'block';
    if (detailPanel) detailPanel.style.display = 'none';
    return;
  }
  if (emptyBox) emptyBox.style.display = 'none';
  if (detailPanel) detailPanel.style.display = 'flex';

  const fullName = `${p.first_name || ''} ${p.last_name || ''}`.trim() || `Účastník #${p.seq_id || p.id}`;
  const titleEl = document.getElementById('kioskDetailTitleName');
  if (titleEl) titleEl.textContent = `${fullName} (#${p.seq_id || p.id})`;

  const checkedIn = Boolean(String(p.checked_in_at || '').trim());
  const uid = String(p.nfc_uid || '').trim();
  const badgesEl = document.getElementById('kioskDetailBadgesBox');
  if (badgesEl) {
    const payInfo = p.payment_status ? ` • 💰 ${escapeHtml(p.payment_status)}` : '';
    const tshirtInfo = p.tshirt_size || p.tshirt_color ? ` • 👕 ${escapeHtml(p.tshirt_size || '')} ${escapeHtml(p.tshirt_color || '')}` : '';
    badgesEl.innerHTML = `<span>${checkedIn ? `✅ <b>Přítomen</b> (${escapeHtml(p.checked_in_at)})` : '⏳ <b>Nepotvrzeno</b>'}</span> • <span>${uid ? `🪪 <b>UID:</b> <code>${escapeHtml(uid)}</code>` : '⚪ <b>Bez NFC visačky</b>'}</span>${payInfo}${tshirtInfo}`;
  }

  const checkInBtn = document.getElementById('kioskDetailCheckInToggleBtn');
  if (checkInBtn) checkInBtn.textContent = checkedIn ? '⏳ Zrušit příchod' : '✅ Dorazil';
  const uidInput = document.getElementById('kioskDetailUidInput');
  if (uidInput && document.activeElement !== uidInput) uidInput.value = uid;
  const urlInput = document.getElementById('kioskDetailCardUrlInput');
  if (urlInput) urlInput.value = uid ? buildKioskCardUrl(uid) : '';
  const msgInput = document.getElementById('kioskDetailMessageInput');
  if (msgInput && document.activeElement !== msgInput) msgInput.value = p.kiosk_message || '';
  if (typeof window !== 'undefined') window.loadSelectedParticipantModes?.(p.id);
}

/**
 * Renders the entire NFC Kiosk & Attendance admin window from `adminState`.
 */
export function renderKioskAdminWindow() {
  renderKioskSummaryAndFilters();
  renderKioskParticipantsTable();
  renderKioskParticipantDetail();
}

/**
 * Loads participants and summary KPI counts from `GET /api/admin/kiosk/participants` via `apiFetch()`.
 * @param {{ formId?: number|string|null, filter?: string, search?: string }} [options={}]
 * @returns {Promise<object|null>}
 */
export async function loadKioskParticipants(options = {}) {
  const formSelectEl = typeof document !== 'undefined' ? document.getElementById('adminFormSelect') : null;
  const resolvedFormId =
    options.formId !== undefined
      ? options.formId
      : adminState.currentFormId ?? (formSelectEl && formSelectEl.value ? formSelectEl.value : '');
  const resolvedFilter = options.filter !== undefined ? options.filter : adminState.kioskFilter || 'all';
  const resolvedSearch = options.search !== undefined ? options.search : adminState.kioskSearch || '';

  const qs = new URLSearchParams();
  if (resolvedFormId) qs.set('formId', String(resolvedFormId));
  if (resolvedFilter) qs.set('filter', String(resolvedFilter));
  if (resolvedSearch) qs.set('q', String(resolvedSearch));

  const seq = ++kioskLoadSeq;
  try {
    const res = await apiFetch(`/api/admin/kiosk/participants?${qs.toString()}`);
    if (seq !== kioskLoadSeq) return null;
    const data = await res.json();
    if (!res.ok) {
      const errMsg = data?.error || 'Nepodařilo se načíst seznam účastníků pro NFC kiosek.';
      showKioskAdminError(errMsg);
      showActionToast(errMsg, 'error');
      return null;
    }

    const participants = Array.isArray(data.participants) ? data.participants : [];
    let selectedId = adminState.kioskSelectedId;
    if (!participants.some((p) => Number(p.id) === Number(selectedId))) {
      selectedId = participants.length > 0 ? participants[0].id : null;
    }

    updateAdminState({
      kioskParticipants: participants,
      kioskSummary: data.summary || null,
      kioskSelectedId: selectedId,
      kioskFilter: resolvedFilter,
      kioskSearch: resolvedSearch
    });
    renderKioskAdminWindow();
    return data;
  } catch (err) {
    showKioskAdminError(err.message);
    showActionToast(`Chyba načtení NFC kiosku: ${err.message}`, 'error');
    return null;
  }
}

/**
 * Opens the Win98 "NFC Kiosek & Prezence" modal window and loads participant data.
 * @returns {Promise<void>}
 */
export async function openNfcKioskWindow() {
  showKioskAdminError('');
  openModal('kioskAdminModalBackdrop');
  if (typeof window !== 'undefined') { window.loadKioskModes?.(); window.startKioskLiveSync?.(); }
  if (Array.isArray(adminState.kioskParticipants) && adminState.kioskParticipants.length > 0) renderKioskAdminWindow();
  await loadKioskParticipants();
}

export function closeNfcKioskWindow() {
  if (typeof window !== 'undefined') { window.stopKioskWebNfcScanner?.(); window.stopKioskLiveSync?.(); }
  closeModal('kioskAdminModalBackdrop');
}

/**
 * Switches the active status filter in the NFC Kiosk window and reloads participants.
 * @param {string} filter
 * @returns {Promise<object|null>}
 */
export async function setKioskFilter(filter = 'all') {
  updateAdminState({ kioskFilter: filter });
  return loadKioskParticipants({ filter });
}

/**
 * Updates the search query in the NFC Kiosk window and reloads participants.
 * @param {string} query
 * @returns {Promise<object|null>}
 */
export async function onKioskSearchInput(query = '') {
  updateAdminState({ kioskSearch: String(query ?? '') });
  return loadKioskParticipants({ search: String(query ?? '') });
}

/**
 * Clears the search input in the NFC Kiosk window and reloads participants.
 * @returns {Promise<object|null>}
 */
export async function clearKioskSearch() {
  if (typeof document !== 'undefined') {
    const inputEl = document.getElementById('kioskSearchInput');
    if (inputEl) inputEl.value = '';
  }
  updateAdminState({ kioskSearch: '' });
  return loadKioskParticipants({ search: '' });
}

/**
 * Selects a participant row by ID and refreshes the detail editor panel.
 * @param {number} id
 */
export function selectKioskParticipant(id) {
  showKioskAdminError('');
  const numId = Number(id);
  updateAdminState({ kioskSelectedId: numId });
  const tbody = typeof document !== 'undefined' ? document.getElementById('kioskParticipantsTableBody') : null;
  if (tbody && typeof tbody.querySelectorAll === 'function') {
    tbody.querySelectorAll('tr[data-kiosk-id]').forEach((tr) => {
      tr.classList.toggle('selected', Number(tr.getAttribute('data-kiosk-id')) === numId);
    });
  } else {
    renderKioskParticipantsTable();
  }
  if (typeof document !== 'undefined') document.getElementById('kioskAdminSplitGrid')?.classList?.add('mobile-detail-open');
  pushNavStep('kiosk:mobile-detail', () => window.closeKioskMobileDetail?.());
  renderKioskParticipantDetail();
}

/**
 * Live-updates the NFC card URL preview input when the user edits `#kioskDetailUidInput`.
 * @param {string} [rawVal]
 */
export function onKioskDetailUidInput(rawVal) {
  if (typeof document === 'undefined') return;
  const uidInput = document.getElementById('kioskDetailUidInput');
  const urlInput = document.getElementById('kioskDetailCardUrlInput');
  const val = rawVal !== undefined ? rawVal : uidInput?.value || '';
  const cleanUid = extractKioskUidInput(val);
  if (urlInput) urlInput.value = cleanUid ? buildKioskCardUrl(cleanUid) : '';
}

/**
 * Saves NFC UID, personal kiosk message, or check-in state for the selected participant via `PATCH /api/admin/kiosk/participants/:id`.
 * @param {object} patch
 * @param {string} [successToastText='Změny uloženy!']
 * @returns {Promise<object|null>}
 */
export async function saveSelectedKioskParticipant(patch = {}, successToastText = 'Změny uloženy!') {
  const selected = getSelectedKioskParticipant();
  const targetId = selected ? selected.id : adminState.kioskSelectedId;
  if (!targetId) {
    showActionToast('Nejprve vyberte účastníka ze seznamu.', 'error');
    return null;
  }

  showKioskAdminError('');
  try {
    const res = await apiFetch(`/api/admin/kiosk/participants/${encodeURIComponent(targetId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch)
    });
    const data = await res.json();
    if (!res.ok) {
      const errMsg = data?.error || 'Uložení změn v NFC kiosku selhalo.';
      showKioskAdminError(errMsg);
      showActionToast(errMsg, 'error');
      return null;
    }

    showActionToast(successToastText, 'success');
    await loadKioskParticipants();
    return data.participant || null;
  } catch (err) {
    showKioskAdminError(err.message);
    showActionToast(`Chyba: ${err.message}`, 'error');
    return null;
  }
}

/**
 * Generates a unique NFC UID via `POST /api/admin/kiosk/generate-uid` and pairs it with the selected participant.
 * @returns {Promise<string|null>}
 */
export async function generateKioskUidForSelected() {
  showKioskAdminError('');
  try {
    const res = await apiFetch('/api/admin/kiosk/generate-uid', { method: 'POST' });
    const data = await res.json();
    if (!res.ok || !data?.nfcUid) {
      const errMsg = data?.error || 'Nepodařilo se vygenerovat NFC UID.';
      showKioskAdminError(errMsg);
      showActionToast(errMsg, 'error');
      return null;
    }

    const nfcUid = data.nfcUid;
    if (typeof document !== 'undefined') {
      const uidInput = document.getElementById('kioskDetailUidInput');
      if (uidInput) uidInput.value = nfcUid;
      onKioskDetailUidInput(nfcUid);
    }

    if (adminState.kioskSelectedId) {
      await saveSelectedKioskParticipant({ nfcUid }, `Vygenerováno a uloženo NFC UID: ${nfcUid}`);
    } else {
      showActionToast(`Vygenerováno NFC UID: ${nfcUid}`, 'success');
    }
    return nfcUid;
  } catch (err) {
    showKioskAdminError(err.message);
    showActionToast(`Chyba: ${err.message}`, 'error');
    return null;
  }
}

/**
 * Saves the NFC UID entered in `#kioskDetailUidInput` for the selected participant.
 * @returns {Promise<object|null>}
 */
export async function saveSelectedKioskUid() {
  const uidInput = typeof document !== 'undefined' ? document.getElementById('kioskDetailUidInput') : null;
  const cleanUid = extractKioskUidInput(uidInput ? uidInput.value : '');
  return saveSelectedKioskParticipant(
    { nfcUid: cleanUid },
    cleanUid ? `NFC visačka (${cleanUid}) spárována!` : 'NFC visačka odpárována.'
  );
}

/**
 * Unpairs (clears) the NFC UID for the selected participant without blocking confirm().
 * @returns {Promise<object|null>}
 */
export async function clearSelectedKioskUid() {
  if (typeof document !== 'undefined') {
    const uidInput = document.getElementById('kioskDetailUidInput');
    if (uidInput) uidInput.value = '';
    onKioskDetailUidInput('');
  }
  return saveSelectedKioskParticipant({ nfcUid: '' }, 'NFC UID bylo vymazáno.');
}

/**
 * Toggles the attendance Check-in status for the selected participant.
 * @returns {Promise<object|null>}
 */
export async function toggleSelectedKioskCheckIn() {
  const selected = getSelectedKioskParticipant();
  const nextState = !Boolean(String(selected?.checked_in_at || '').trim());
  return saveSelectedKioskParticipant(
    { checkedIn: nextState },
    nextState ? '✅ Prezence potvrzena: Dorazil na akci!' : '⏳ Prezence Check-in byla zrušena.'
  );
}

/**
 * Saves the personal kiosk message (`kiosk_message`) for the selected participant.
 * @returns {Promise<object|null>}
 */
export async function saveSelectedKioskMessage() {
  const msgInput = typeof document !== 'undefined' ? document.getElementById('kioskDetailMessageInput') : null;
  const message = String(msgInput ? msgInput.value : '').trim();
  return saveSelectedKioskParticipant(
    { kioskMessage: message },
    message ? '📣 Osobní vzkaz na kiosek uložen!' : 'Osobní vzkaz vymazán.'
  );
}

/**
 * Clears the personal kiosk message (`kiosk_message`) for the selected participant.
 * @returns {Promise<object|null>}
 */
export async function clearSelectedKioskMessage() {
  if (typeof document !== 'undefined') {
    const msgInput = document.getElementById('kioskDetailMessageInput');
    if (msgInput) msgInput.value = '';
  }
  return saveSelectedKioskParticipant({ kioskMessage: '' }, '🧹 Osobní vzkaz na kiosek vymazán.');
}

/**
 * Copies the NFC card URL (`/kiosk?uid=...`) of the selected participant to the clipboard.
 * @returns {Promise<string>}
 */
export async function copySelectedKioskCardUrl() {
  const uidInput = typeof document !== 'undefined' ? document.getElementById('kioskDetailUidInput') : null;
  const selected = getSelectedKioskParticipant();
  const uid = extractKioskUidInput(uidInput?.value || selected?.nfc_uid || '');
  if (!uid) {
    showActionToast('Nejprve vygenerujte nebo zadejte NFC UID.', 'error');
    return '';
  }

  const url = buildKioskCardUrl(uid);
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(url);
    } else if (typeof document !== 'undefined') {
      const temp = document.createElement('input');
      temp.value = url;
      document.body.appendChild(temp);
      temp.select?.();
      document.execCommand?.('copy');
      document.body.removeChild?.(temp);
    }
    showActionToast('📋 URL pro NFC kartu zkopírována do schránky!', 'success');
  } catch {
    showActionToast('📋 URL připravena ke zkopírování.', 'success');
  }
  return url;
}

/**
 * Opens a live preview of `/kiosk?uid=<nfc_uid>` for the selected participant in a new browser tab.
 */
export function openSelectedKioskCardPreview() {
  const uidInput = typeof document !== 'undefined' ? document.getElementById('kioskDetailUidInput') : null;
  const selected = getSelectedKioskParticipant();
  const uid = extractKioskUidInput(uidInput?.value || selected?.nfc_uid || '');
  if (!uid) {
    showActionToast('Nejprve vygenerujte nebo zadejte NFC UID.', 'error');
    return;
  }
  if (typeof window !== 'undefined' && typeof window.open === 'function') {
    window.open(`/kiosk?uid=${encodeURIComponent(uid)}&preview=1`, '_blank');
  }
  showActionToast('🖥️ Otevřen živý náhled karty účastníka', 'success');
}

/**
 * Opens the public `/kiosk` welcome terminal in a new browser tab.
 */
export function openPublicKioskTerminal() {
  if (typeof window !== 'undefined' && typeof window.open === 'function') {
    window.open('/kiosk', '_blank');
  }
}

/**
 * Reception desk quick Check-in scanner (`POST /api/admin/kiosk/scan`).
 * @param {Event} [event]
 * @returns {Promise<object|null>}
 */
export async function submitKioskQuickScan(event) {
  if (event && typeof event.preventDefault === 'function') event.preventDefault();
  const scanInput = typeof document !== 'undefined' ? document.getElementById('kioskQuickScanInput') : null;
  const resultBox = typeof document !== 'undefined' ? document.getElementById('kioskQuickScanResultBox') : null;
  const uid = extractKioskUidInput(scanInput ? scanInput.value : '');
  if (!uid) {
    showActionToast('Pípněte visačkou nebo zadejte NFC UID pro Check-in.', 'error');
    return null;
  }

  showKioskAdminError('');
  try {
    const res = await apiFetch('/api/admin/kiosk/scan', {
      method: 'POST',
      body: JSON.stringify({ uid })
    });
    const data = await res.json();
    if (!res.ok) {
      const errMsg = data?.error || 'Visačka nebyla rozpoznána.';
      showKioskAdminError(errMsg);
      if (resultBox) {
        resultBox.style.display = 'block';
        resultBox.innerHTML = `<span style="color: #800000; font-weight: bold;">❌ ${escapeHtml(errMsg)}</span>`;
      }
      showActionToast(errMsg, 'error');
      return null;
    }

    const p = data.participant || {};
    const fullName = `${p.first_name || ''} ${p.last_name || ''}`.trim() || `#${p.seq_id || p.id}`;
    showActionToast(
      data.alreadyCheckedIn ? `ℹ️ ${fullName} je již odbaven (${p.checked_in_at})` : `✅ Check-in potvrzen: ${fullName} dorazil na akci!`,
      'success'
    );

    if (scanInput) scanInput.value = '';
    if (resultBox) {
      resultBox.style.display = 'block';
      resultBox.innerHTML = `<div style="display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px;">
        <div>
          <b style="color: #006400; font-size: 12px;">${data.alreadyCheckedIn ? 'ℹ️ Již odbaven:' : '✅ Právě odbaven:'} ${escapeHtml(fullName)} (#${escapeHtml(p.seq_id || p.id)})</b>
          <span style="margin-left: 8px;">💰 Platba: <b>${escapeHtml(p.payment_status || '—')}</b></span>
          <span style="margin-left: 8px;">👕 Tričko: <b>${escapeHtml(p.tshirt_size || '—')} (${escapeHtml(p.tshirt_color || '—')})</b></span>
          <span style="margin-left: 8px;">🛏️ Ubytování: <b>${escapeHtml(p.accommodation_house || '—')} ${escapeHtml(p.accommodation_bed || '')}</b></span>
        </div>
        <span style="font-family: var(--w98-font-mono); font-size: 11px;">🪪 ${escapeHtml(p.nfc_uid || uid)}</span>
      </div>`;
    }

    updateAdminState({ kioskSelectedId: p.id });
    await loadKioskParticipants();
    return data;
  } catch (err) {
    showKioskAdminError(err.message);
    showActionToast(`Chyba skeneru: ${err.message}`, 'error');
    return null;
  }
}

if (typeof window !== 'undefined') {
  window.openNfcKioskWindow = openNfcKioskWindow;
  window.closeNfcKioskWindow = closeNfcKioskWindow;
  window.loadKioskParticipants = loadKioskParticipants;
  window.setKioskFilter = setKioskFilter;
  window.onKioskSearchInput = onKioskSearchInput;
  window.clearKioskSearch = clearKioskSearch;
  window.selectKioskParticipant = selectKioskParticipant;
  window.onKioskDetailUidInput = onKioskDetailUidInput;
  window.generateKioskUidForSelected = generateKioskUidForSelected;
  window.saveSelectedKioskUid = saveSelectedKioskUid;
  window.clearSelectedKioskUid = clearSelectedKioskUid;
  window.toggleSelectedKioskCheckIn = toggleSelectedKioskCheckIn;
  window.saveSelectedKioskMessage = saveSelectedKioskMessage;
  window.clearSelectedKioskMessage = clearSelectedKioskMessage;
  window.copySelectedKioskCardUrl = copySelectedKioskCardUrl;
  window.openSelectedKioskCardPreview = openSelectedKioskCardPreview;
  window.openPublicKioskTerminal = openPublicKioskTerminal;
  window.submitKioskQuickScan = submitKioskQuickScan;
}
