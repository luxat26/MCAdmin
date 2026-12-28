// =============================================================================
//  Win98 Admin Module: Potvrzení hromadné rozesílky (společné pro Poštu a Poštu Live)
// =============================================================================

import { openModal, closeModal, onWindowLifecycle, whenNavSettled } from '../core/index.js';

const MODAL_ID = 'bulkSendConfirmBackdrop';

export const RECONFIRM_GUARD_MS = 600;

/** Resolver of the question being shown; null = no question is open. */
let settle = null;
let confirmBlockedUntil = 0;
let sendUnlockTimer = null;

function clearSendGuard() {
  if (sendUnlockTimer !== null) {
    clearTimeout(sendUnlockTimer);
    sendUnlockTimer = null;
  }
  confirmBlockedUntil = 0;
  const sendBtn = typeof document !== 'undefined' ? document.getElementById('bulkSendConfirmSend') : null;
  if (sendBtn) sendBtn.disabled = false;
}

/** Answers the open question; without one (or double-click / retry cooldown) nothing happens. */
export function answerBulkSend(isConfirmed, event = null) {
  if (isConfirmed) {
    if (event?.detail > 1) return;
    const sendBtn = typeof document !== 'undefined' ? document.getElementById('bulkSendConfirmSend') : null;
    if (Date.now() < confirmBlockedUntil || sendBtn?.disabled) return;
  }
  const done = settle;
  settle = null;
  if (!done) return;
  clearSendGuard();
  closeModal(MODAL_ID);
  done(isConfirmed);
}

onWindowLifecycle(MODAL_ID, { onHide: () => answerBulkSend(false) });

/**
 * Asks before a bulk send. Every way of closing the dialog other than „Odeslat“ means no.
 * @param {{ windowName: string, templateName?: string, subject?: string, count: number, isSimulated?: boolean, isRetry?: boolean }} params `isSimulated` undefined = no badge
 * @returns {Promise<boolean>}
 */
export async function confirmBulkSend({ windowName, templateName = '', subject = '', count, isSimulated, isRetry = false }) {
  await whenNavSettled(); // na mobilu by doběhnutí kroku zpět nový dialog hned zavřelo
  answerBulkSend(false);
  clearSendGuard();
  const setRow = (id, text) => {
    document.getElementById(id).textContent = text;
    document.getElementById(`${id}Row`).style.display = text ? 'block' : 'none';
  };
  document.getElementById('bulkSendConfirmTitle').textContent = `Hromadné odeslání – ${windowName}`;
  document.getElementById('bulkSendConfirmCount').textContent = String(count);
  const badge = document.getElementById('bulkSendConfirmSimulation');
  badge.textContent = isSimulated ? '🧪 Simulace' : '📤 Ostré odeslání';
  badge.className = `badge-tag ${isSimulated ? 'badge-yellow' : 'badge-red'}`;
  badge.style.display = isSimulated === undefined ? 'none' : 'inline-block';
  setRow('bulkSendConfirmTemplate', templateName || (subject ? '' : 'Vlastní zpráva'));
  setRow('bulkSendConfirmSubject', subject);
  return new Promise((resolve) => {
    settle = resolve;
    if (isRetry) {
      const sendBtn = typeof document !== 'undefined' ? document.getElementById('bulkSendConfirmSend') : null;
      confirmBlockedUntil = Date.now() + RECONFIRM_GUARD_MS;
      if (sendBtn) sendBtn.disabled = true;
      sendUnlockTimer = setTimeout(() => {
        sendUnlockTimer = null;
        confirmBlockedUntil = 0;
        if (sendBtn) sendBtn.disabled = false;
      }, RECONFIRM_GUARD_MS);
    }
    openModal(MODAL_ID);
    document.getElementById('bulkSendConfirmCancel').focus(); // Enter hned po otevření nesmí odeslat
  });
}

if (typeof window !== 'undefined') {
  window.answerBulkSend = answerBulkSend;
}
