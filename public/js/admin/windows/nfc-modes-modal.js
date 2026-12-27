// =============================================================================
//  Win98 Admin Window: NFC Kiosk Participant Modes & Custom Mode Modals
// =============================================================================

import {
  apiFetch, escapeHtml, showActionToast, adminState, openModal, closeModal, onWindowLifecycle
} from '../core/index.js';
import {
  getSelectedKioskParticipant, loadKioskParticipants, selectKioskParticipant
} from './nfc-kiosk.js';
import { loadKioskModes, switchKioskView } from './nfc-scanner.js';

let modesModalParticipantId = null;
let modesListSeq = 0;
const togglesInFlight = new Set();
let createDialogSeq = 0;
let creatingSeq = null;
let deletingModeId = 0;

/**
 * Returns whether the current admin user may create or delete custom kiosk scan modes.
 * @returns {boolean}
 */
export function canManageCustomModes() {
  const perms = adminState.currentUser?.permissions || {};
  return Boolean(perms.superadmin || perms.canService);
}

/**
 * Loads and renders the manual mode toggle chips inside the participant modes modal.
 * @param {number|string} [participantId] defaults to the participant the modal was opened for
 * @returns {Promise<void>}
 */
export async function loadSelectedParticipantModes(participantId = modesModalParticipantId) {
  if (!participantId || typeof document === 'undefined') return;
  const box = document.getElementById('kioskParticipantModesList');
  if (!box) return;
  const seq = ++modesListSeq;
  try {
    const res = await apiFetch(`/api/admin/kiosk/participants/${Number(participantId)}/modes`);
    const data = await res.json();
    if (seq !== modesListSeq) return;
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
    if (seq !== modesListSeq) return;
    box.innerHTML = '<span style="color:#800000;">Nepodařilo se načíst režimy.</span>';
  }
}

/**
 * Opens the Win98 modal with mode toggles for the given participant (triggered on row double-click).
 * @param {number|string} [participantId]
 * @returns {Promise<void>}
 */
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
  modesModalParticipantId = numId;
  await loadSelectedParticipantModes(numId);
}

/**
 * Closes the participant kiosk modes modal.
 */
export function closeKioskParticipantModesModal() {
  closeModal('kioskParticipantModesModalBackdrop');
}

/**
 * Manually toggles a mode status (Dorazil / Výdej trička / custom mode) for a participant.
 * @param {number|string} participantId
 * @param {string} modeSlug
 * @param {boolean} completed
 * @returns {Promise<void>}
 */
export async function toggleParticipantModeManual(participantId, modeSlug, completed) {
  const key = `${participantId}:${modeSlug}`;
  if (togglesInFlight.has(key)) return;
  togglesInFlight.add(key);
  try {
    const res = await apiFetch(`/api/admin/kiosk/participants/${Number(participantId)}/mode-toggle`, {
      method: 'POST',
      body: JSON.stringify({ modeSlug, completed: Boolean(completed) })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || 'Změna stavu selhala.');
    showActionToast(completed ? 'Stav označen jako dokončený.' : 'Označení zrušeno.', 'success');
    await Promise.all([loadKioskParticipants(), loadKioskModes(), loadSelectedParticipantModes()]);
  } catch (err) {
    showActionToast(err.message, 'error');
  } finally {
    togglesInFlight.delete(key);
  }
}

/**
 * Opens the dialog to create a new custom kiosk scan mode.
 */
export function openCreateKioskModeDialog() {
  if (!canManageCustomModes()) return showActionToast('Vlastní režimy může vytvářet pouze superadmin nebo servis.', 'error');
  const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; return el; };
  openModal('kioskCreateModeBackdrop');
  createDialogSeq += 1;
  setCreateModeSubmitEnabled(true);
  setVal('kioskNewModeName', '')?.focus();
  const paidChk = document.getElementById('kioskNewModeRequirePaid');
  if (paidChk) paidChk.checked = true;
  setVal('kioskNewModeCheckField', '');
  setVal('kioskNewModeCheckExpected', '');
}

/**
 * Closes the custom kiosk mode creation dialog.
 */
export function closeCreateKioskModeDialog() {
  closeModal('kioskCreateModeBackdrop');
}

function setCreateModeSubmitEnabled(enabled) {
  const btn = document.getElementById('kioskCreateModeSubmitBtn');
  if (btn) btn.disabled = !enabled;
}

/**
 * Submits the custom kiosk scan mode form (`POST /api/admin/kiosk/modes`).
 * @param {Event} [e]
 * @returns {Promise<void>}
 */
export async function submitCreateKioskMode(e) {
  if (e && typeof e.preventDefault === 'function') e.preventDefault();
  const seq = createDialogSeq;
  if (creatingSeq === seq) return;
  creatingSeq = seq;
  setCreateModeSubmitEnabled(false);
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
    const isOpen = seq === createDialogSeq;
    if (isOpen) closeCreateKioskModeDialog();
    showActionToast(`Vlastní režim „${data.mode.name}“ vytvořen!`, 'success');
    await loadKioskModes();
    if (isOpen) switchKioskView(data.mode.slug);
  } catch (err) {
    showActionToast(err.message, 'error');
  } finally {
    if (creatingSeq === seq) creatingSeq = null;
    if (seq === createDialogSeq) setCreateModeSubmitEnabled(true);
  }
}

/**
 * Deletes the currently selected custom kiosk scan mode (`DELETE /api/admin/kiosk/modes/:id`).
 * @returns {Promise<void>}
 */
export async function deleteActiveCustomKioskMode() {
  const btn = document.getElementById('kioskScannerDeleteModeBtn');
  const id = Number(btn?.dataset?.modeId || 0);
  if (!id || deletingModeId) return;
  deletingModeId = id;
  btn.disabled = true;
  const view = adminState.kioskActiveView;
  try {
    const res = await apiFetch(`/api/admin/kiosk/modes/${id}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || 'Smazání režimu selhalo.');
    showActionToast('Vlastní režim byl smazán.', 'success');
    await loadKioskModes();
    if (adminState.kioskActiveView === view) switchKioskView('list');
  } catch (err) {
    showActionToast(err.message, 'error');
  } finally {
    deletingModeId = 0;
    btn.disabled = false;
  }
}

onWindowLifecycle('kioskParticipantModesModalBackdrop', { onHide: () => { modesModalParticipantId = null; modesListSeq += 1; } });
onWindowLifecycle('kioskCreateModeBackdrop', { onHide: () => { createDialogSeq += 1; } });

if (typeof window !== 'undefined') {
  Object.assign(window, {
    loadSelectedParticipantModes,
    openKioskParticipantModesModal,
    closeKioskParticipantModesModal,
    toggleParticipantModeManual,
    openCreateKioskModeDialog,
    closeCreateKioskModeDialog,
    submitCreateKioskMode,
    deleteActiveCustomKioskMode
  });
}
