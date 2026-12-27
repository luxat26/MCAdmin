// =============================================================================
//  Win98 Admin Module: Potvrzení hromadné rozesílky (společné pro Poštu a Poštu Live)
// =============================================================================

import { openModal, closeModal, onWindowLifecycle, whenNavSettled } from '../core/index.js';

const MODAL_ID = 'bulkSendConfirmBackdrop';

/** Resolver of the question being shown; null = no question is open. */
let settle = null;

/** Answers the open question; without one (second click of a double-click) nothing happens. */
export function answerBulkSend(isConfirmed) {
  const done = settle;
  settle = null;
  if (!done) return;
  closeModal(MODAL_ID);
  done(isConfirmed);
}

onWindowLifecycle(MODAL_ID, { onHide: () => answerBulkSend(false) });

/**
 * Asks before a bulk send. Every way of closing the dialog other than „Odeslat“ means no.
 * @param {{ windowName: string, templateName?: string, subject?: string, count: number, isSimulated?: boolean }} params
 * @returns {Promise<boolean>}
 */
export async function confirmBulkSend({ windowName, templateName = '', subject = '', count, isSimulated = false }) {
  await whenNavSettled(); // na mobilu by doběhnutí kroku zpět nový dialog hned zavřelo
  answerBulkSend(false);
  const setRow = (id, text) => {
    document.getElementById(id).textContent = text;
    document.getElementById(`${id}Row`).style.display = text ? 'block' : 'none';
  };
  document.getElementById('bulkSendConfirmTitle').textContent = `Hromadné odeslání – ${windowName}`;
  document.getElementById('bulkSendConfirmCount').textContent = String(count);
  document.getElementById('bulkSendConfirmSimulation').style.display = isSimulated ? 'inline-block' : 'none';
  setRow('bulkSendConfirmTemplate', templateName || (subject ? '' : 'Vlastní zpráva'));
  setRow('bulkSendConfirmSubject', subject);
  return new Promise((resolve) => {
    settle = resolve;
    openModal(MODAL_ID);
    document.getElementById('bulkSendConfirmCancel').focus(); // Enter hned po otevření nesmí odeslat
  });
}

if (typeof window !== 'undefined') {
  window.answerBulkSend = answerBulkSend;
}
