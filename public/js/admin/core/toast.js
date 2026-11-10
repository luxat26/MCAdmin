// ==========================================================================
//  MCAdmin Core: Win98 Action Toast Notification
// ==========================================================================

import { escapeHtml } from './api.js';

let toastTimeout = null;

/**
 * Displays a non-blocking retro Win98 centered toast notification (#winActionToast).
 * Phase 1: fast loading spinner (~150ms)
 * Phase 2: green checkmark (or red cross on error)
 * Phase 3: smooth fade out
 *
 * @param {string} [text='Uloženo!']
 * @param {'success'|'error'|'info'} [type='success']
 * @returns {HTMLElement|null}
 */
export function showActionToast(text = 'Uloženo!', type = 'success') {
  if (typeof document === 'undefined') return null;

  let toast = document.getElementById('winActionToast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'winActionToast';
    toast.className = 'action-toast-overlay';
    document.body.appendChild(toast);
  }

  if (toastTimeout) clearTimeout(toastTimeout);

  // Phase 1: Fast loading spinner (~150ms)
  toast.innerHTML = `
    <div class="action-toast-spinner"></div>
    <div class="action-toast-text">${escapeHtml(text)}</div>
  `;
  toast.classList.add('show');

  // Phase 2: Rapid switch to green checkmark (or red X on error)
  const isError = type === 'error';
  toastTimeout = setTimeout(() => {
    toast.innerHTML = `
      <div class="action-toast-icon" style="color: ${isError ? '#b00000' : '#008000'};">${isError ? '❌' : '✔'}</div>
      <div class="action-toast-text">${escapeHtml(text)}</div>
    `;
    // Phase 3: Fast smooth fade out
    toastTimeout = setTimeout(() => {
      toast.classList.remove('show');
    }, isError ? 1100 : 450);
  }, 180);

  return toast;
}

/**
 * Alias for showActionToast for backward compatibility
 */
export function showToast(text, type) {
  return showActionToast(text, type);
}

/**
 * Clears any active toast notification immediately.
 */
export function clearActionToast() {
  if (toastTimeout) {
    clearTimeout(toastTimeout);
    toastTimeout = null;
  }
  if (typeof document !== 'undefined') {
    const toast = document.getElementById('winActionToast');
    if (toast) toast.classList.remove('show');
  }
}
