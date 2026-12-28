// =============================================================================
//  Win98 Admin Window: NFC Tag Pairing, UID Management & Mobile Detail
// =============================================================================

import {
  apiFetch, showActionToast, adminState, dropNavStep, onWindowLifecycle
} from '../core/index.js';
import {
  extractKioskUidInput, buildKioskCardUrl, getSelectedKioskParticipant,
  showKioskAdminError, saveSelectedKioskParticipant, loadKioskParticipants
} from './nfc-kiosk.js';

let activeNfcPairController = null;
let activeNfcGuardController = null;
let pairSuccessTimer = null;
let pairGuardTimer = null;
let pairRunSeq = 0;
let pairInFlight = null;
let uidGenerating = false;
/** UIDs handed out but not saved yet: another attempt must reuse the code a tag may already carry. */
const unsavedPairUids = new Map();

/**
 * Triggers short device haptic feedback when supported by the browser.
 * @param {number|number[]} pattern
 */
export function vibrateNfc(pattern) {
  try { if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate(pattern); } catch {}
}

/**
 * Returns whether the current browser supports Web NFC (`NDEFReader`).
 * @returns {boolean}
 */
export function hasWebNfcSupport() {
  return typeof window !== 'undefined' && typeof window.NDEFReader === 'function';
}

/**
 * Extracts an NFC UID from a Web NFC reading event (URL/text NDEF record or tag serial).
 * @param {object} event
 * @returns {string}
 */
export function extractUidFromNdefEvent(event) {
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
 * Generates a unique NFC UID via `POST /api/admin/kiosk/generate-uid` and pairs it with the selected participant.
 * @returns {Promise<string|null>}
 */
export async function generateKioskUidForSelected() {
  if (uidGenerating) return null;
  uidGenerating = true;
  const targetId = adminState.kioskSelectedId;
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
    if (typeof document !== 'undefined' && adminState.kioskSelectedId === targetId) {
      const uidInput = document.getElementById('kioskDetailUidInput');
      if (uidInput) uidInput.value = nfcUid;
      onKioskDetailUidInput(nfcUid);
    }

    if (targetId) {
      await saveSelectedKioskParticipant({ nfcUid }, `Vygenerováno a uloženo NFC UID: ${nfcUid}`, targetId);
    } else {
      showActionToast(`Vygenerováno NFC UID: ${nfcUid}`, 'success');
    }
    return nfcUid;
  } catch (err) {
    showKioskAdminError(err.message);
    showActionToast(`Chyba: ${err.message}`, 'error');
    return null;
  } finally {
    uidGenerating = false;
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
 * Unpairs (clears) the NFC UID for the selected participant without a blocking confirmation dialog.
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

export const AUTO_ADVANCE_PAIR_GUARD_MS = 500;
let autoAdvancedUntil = 0;

/** Marks that selection auto-advanced (e.g. after leaving unpaired filter) to ignore a trailing click. */
export function markKioskSelectionAutoAdvanced() {
  autoAdvancedUntil = Date.now() + AUTO_ADVANCE_PAIR_GUARD_MS;
}

/** Clears the auto-advance guard when the user explicitly selects a participant row. */
export function clearKioskSelectionAutoAdvance() {
  autoAdvancedUntil = 0;
}

/**
 * 1-tap mobile pairing: generates/uses MC-XXXXXXXX, writes NDEF URL onto the NFC tag via Web NFC, and saves to DB.
 * @param {Event|null} [event=null]
 * @returns {Promise<string|null>}
 */
export async function pairSelectedParticipantNfcTag(event = null) {
  if (event?.detail > 1) return null;
  if (Date.now() < autoAdvancedUntil) return null;

  const p = getSelectedKioskParticipant();
  if (!p) {
    showActionToast('Nejprve vyberte účastníka v seznamu vlevo.', 'error');
    return null;
  }

  if (activeNfcPairController) {
    cancelPendingNfcPairing();
    return null;
  }
  if (pairInFlight && (!hasWebNfcSupport() || (pairInFlight.run === pairRunSeq && pairInFlight.id === p.id))) return null;

  const run = ++pairRunSeq;
  pairInFlight = { run, id: p.id };
  try {
    return await runNfcPairing(p, run);
  } finally {
    if (pairInFlight?.run === run) pairInFlight = null;
  }
}

async function runNfcPairing(p, run) {
  showKioskAdminError('');
  const name = `${p.first_name || ''} ${p.last_name || ''}`.trim() || `#${p.seq_id || p.id}`;
  let uid = String(p.nfc_uid || '').trim() || unsavedPairUids.get(p.id) || '';
  if (!uid) {
    try {
      const genRes = await apiFetch('/api/admin/kiosk/generate-uid', { method: 'POST', body: JSON.stringify({}) });
      const genData = await genRes.json();
      if (!genRes.ok) throw new Error(genData?.error || 'Nepodařilo se vygenerovat UID.');
      uid = genData.nfcUid;
    } catch (err) {
      if (run !== pairRunSeq) return null;
      showKioskAdminError(err.message);
      showActionToast(err.message, 'error');
      return null;
    }
  }

  if (run !== pairRunSeq) return null;
  const cardUrl = buildKioskCardUrl(uid);

  if (!hasWebNfcSupport()) {
    // Fallback for desktop / iPhone: save UID to DB immediately and show URL for NFC Tools / USB reader
    if (!await savePairedUid(p, uid, `Kód ${uid} se k účastníkovi ${name} nepodařilo uložit`)) return null;
    if (run === pairRunSeq) setPairStatusBanner(`ℹ️ Prohlížeč nepodporuje Web NFC zápis (vyžaduje Android Chrome). Kód ${uid} byl uložen k účastníkovi ${name} — URL si zkopírujte níže.`);
    await loadKioskParticipants();
    return uid;
  }

  const controller = new AbortController();
  let guardCtrl = null;
  try {
    activeNfcPairController = controller;
    showPairSuccessFlash(false);
    setPairStatusBanner(`📡 Přiložte NFC tag k mobilu… Zapíšu URL pro ${name} (${uid}). [Klikněte znovu pro zrušení]`);

    // Foreground dispatch guard: drží NFC čtečku v aplikaci před i 4s po zápisu, aby Android hned neotevřel zapsanou URL
    stopNfcGuard();
    guardCtrl = new AbortController();
    activeNfcGuardController = guardCtrl;
    const ndef = new window.NDEFReader();
    ndef.onreading = () => {};
    try { await ndef.scan({ signal: guardCtrl.signal }); } catch {}

    await ndef.write({ records: [{ recordType: 'url', data: cardUrl }] }, { signal: controller.signal });

    if (activeNfcPairController === controller) {
      activeNfcPairController = null;
      setPairStatusBanner('');
    }
    vibrateNfc([90, 50, 150]);
    if (activeNfcGuardController === guardCtrl) pairGuardTimer = setTimeout(stopNfcGuard, 4000);
  } catch (err) {
    if (controller.signal.aborted) return null;
    if (activeNfcPairController === controller) {
      activeNfcPairController = null;
      setPairStatusBanner('');
    }
    if (activeNfcGuardController === guardCtrl) stopNfcGuard();
    if (err?.name === 'AbortError') return null;
    vibrateNfc([140, 60, 140]);
    showKioskAdminError(`Zápis NFC tagu selhal: ${err.message}`);
    showActionToast(`Zápis NFC tagu selhal: ${err.message}`, 'error');
    return null;
  }

  // The tag carries the code from here on, whatever happens to the request.
  if (!await savePairedUid(p, uid, `Tag je zapsaný (${uid}), ale k účastníkovi ${name} se ho nepodařilo uložit`)) return null;
  if (run === pairRunSeq) showPairSuccessFlash(true, `Tag zapsán (${uid}) — můžete oddálit kartu, web se sám neotevře.`);
  showActionToast(`✅ NFC tag zapsán a spárován (${uid})!`, 'success');
  await loadKioskParticipants();
  return uid;
}

function stopNfcGuard() {
  if (pairGuardTimer) { clearTimeout(pairGuardTimer); pairGuardTimer = null; }
  if (activeNfcGuardController) { try { activeNfcGuardController.abort(); } catch {} activeNfcGuardController = null; }
}

/** Cancels a pairing that has not written its tag yet; a tag already written still gets saved. */
export function cancelPendingNfcPairing() {
  pairRunSeq += 1;
  if (!activeNfcPairController) return;
  try { activeNfcPairController.abort(); } catch {}
  activeNfcPairController = null;
  stopNfcGuard();
  setPairStatusBanner('');
}

/** Stops everything pairing keeps running: pending write, read guard and success flash timer. */
function abortActiveNfcPairing() {
  cancelPendingNfcPairing();
  stopNfcGuard();
  showPairSuccessFlash(false);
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

/**
 * Closes the mobile slide-over participant detail panel in the NFC Kiosk window.
 */
export function closeKioskMobileDetail() {
  if (typeof document === 'undefined') return;
  cancelPendingNfcPairing();
  document.getElementById('kioskAdminSplitGrid')?.classList?.remove('mobile-detail-open');
  dropNavStep('kiosk:mobile-detail');
}

/** Saves the UID to the participant; a failure is reported as a failed save, never as a failed tag write. */
async function savePairedUid(p, uid, failureText) {
  unsavedPairUids.set(p.id, uid);
  let status = 0;
  try {
    const res = await apiFetch(`/api/admin/kiosk/participants/${Number(p.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ nfcUid: uid })
    });
    status = res.status;
    if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || `chyba serveru (HTTP ${status})`);
  } catch (err) {
    if (status === 409) unsavedPairUids.delete(p.id); // the code belongs to somebody else
    const message = `${failureText}: ${err.message}`;
    vibrateNfc([140, 60, 140]);
    showKioskAdminError(message);
    showActionToast(message, 'error');
    return false;
  }
  unsavedPairUids.delete(p.id);
  const row = (adminState.kioskParticipants || []).find((r) => Number(r.id) === Number(p.id));
  if (row) row.nfc_uid = uid;
  return true;
}

function setPairStatusBanner(text) {
  if (typeof document === 'undefined') return;
  const el = document.getElementById('kioskPairStatusBanner');
  if (!el) return;
  el.style.display = text ? 'block' : 'none';
  el.textContent = text;
}

onWindowLifecycle('kioskAdminModalBackdrop', { onHide: abortActiveNfcPairing });

if (typeof window !== 'undefined') {
  Object.assign(window, {
    onKioskDetailUidInput,
    generateKioskUidForSelected,
    saveSelectedKioskUid,
    clearSelectedKioskUid,
    copySelectedKioskCardUrl,
    openSelectedKioskCardPreview,
    pairSelectedParticipantNfcTag,
    closeKioskMobileDetail
  });
}
