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
  const isWarning = type === 'warning';
  toastTimeout = setTimeout(() => {
    toast.innerHTML = `
      <div class="action-toast-icon" style="color: ${isError ? '#b00000' : isWarning ? '#806000' : '#008000'};">${isError ? '❌' : isWarning ? '⚠️' : '✔'}</div>
      <div class="action-toast-text">${escapeHtml(text)}</div>
    `;
    // Phase 3: Fast smooth fade out (varování necháme déle, ať se dá přečíst)
    toastTimeout = setTimeout(() => {
      toast.classList.remove('show');
    }, isWarning ? 3500 : isError ? 1100 : 450);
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

/**
 * Builds XSS-safe Win98 hover popover HTML for an internal admin note.
 * @param {string} noteText
 * @param {boolean} [_canEdit=false]
 * @returns {string}
 */
export function buildNoteHoverTooltipHtml(noteText, _canEdit = false) {
  const clean = String(noteText ?? '').trim();
  const bodyHtml = clean
    ? `<div class="win-hover-tooltip-note">${escapeHtml(clean).replace(/\r?\n/g, '<br>')}</div>`
    : '<div class="win-hover-tooltip-empty">Bez poznámky.</div>';
  return `
    <div class="win-hover-tooltip-header">💬 Poznámka</div>
    <div class="win-hover-tooltip-body">${bodyHtml}</div>
  `;
}

/**
 * Builds XSS-safe Win98 hover popover HTML for a participant's email history preview.
 * @param {{ email_count?: number, email_preview?: Array<{ subject?: string, sent_at?: string, simulated?: boolean }> } | null | undefined} row
 * @returns {string}
 */
export function buildEmailHoverTooltipHtml(row) {
  const count = Number(row?.email_count || 0);
  const list = Array.isArray(row?.email_preview) ? row.email_preview : [];
  let bodyHtml = '';
  if (!count || !list.length) {
    bodyHtml = '<div class="win-hover-tooltip-empty">Žádný odeslaný e-mail.</div>';
  } else {
    bodyHtml = list.map((item) => {
      const simBadge = item.simulated ? '<span class="win-hover-tooltip-sim">Simulace</span>' : '';
      return `
        <div class="win-hover-tooltip-mail-row">
          <div class="win-hover-tooltip-mail-subj">${escapeHtml(item.subject || item.template_name || 'Odeslaný e-mail')} ${simBadge}</div>
          <div class="win-hover-tooltip-mail-meta">🕒 ${escapeHtml(item.sent_at || '')}</div>
        </div>
      `;
    }).join('');
    if (count > list.length) {
      bodyHtml += `<div class="win-hover-tooltip-more">… a dalších ${count - list.length}</div>`;
    }
  }
  return `
    <div class="win-hover-tooltip-header">✉️ Pošta (${count})</div>
    <div class="win-hover-tooltip-body">${bodyHtml}</div>
  `;
}

/**
 * Builds XSS-safe Win98 hover popover HTML for a participant's Live Mail history preview.
 * @param {{ live_mail_count?: number, live_mail_preview?: Array<{ subject?: string, body?: string, sent_at?: string }> } | null | undefined} row
 * @returns {string}
 */
export function buildLiveMailHoverTooltipHtml(row) {
  const count = Number(row?.live_mail_count || 0);
  const list = Array.isArray(row?.live_mail_preview) ? row.live_mail_preview : [];
  let bodyHtml = '';
  if (!count || !list.length) {
    bodyHtml = '<div class="win-hover-tooltip-empty">Žádná odeslaná Live zpráva.</div>';
  } else {
    bodyHtml = list.map((item) => {
      const rawBody = String(item.body || '').trim();
      const snippet = rawBody.length > 80 ? `${rawBody.slice(0, 77)}…` : rawBody;
      return `
        <div class="win-hover-tooltip-mail-row">
          <div class="win-hover-tooltip-mail-subj">${escapeHtml(item.subject || item.template_name || 'Live zpráva')}</div>
          ${snippet ? `<div style="font-size: 10px; color: #333; margin-top: 1px;">${escapeHtml(snippet)}</div>` : ''}
          <div class="win-hover-tooltip-mail-meta">🕒 ${escapeHtml(item.sent_at || '')}</div>
        </div>
      `;
    }).join('');
    if (count > list.length) {
      bodyHtml += `<div class="win-hover-tooltip-more">… a dalších ${count - list.length}</div>`;
    }
  }
  return `
    <div class="win-hover-tooltip-header">📡 Pošta Live (${count})</div>
    <div class="win-hover-tooltip-body">${bodyHtml}</div>
  `;
}

function positionWinHoverTooltip(tooltip, event) {
  if (!tooltip || typeof window === 'undefined') return;
  const pad = 12;
  let anchorX = typeof event?.clientX === 'number' ? event.clientX : null;
  let anchorY = typeof event?.clientY === 'number' ? event.clientY : null;
  if (anchorX === null || anchorY === null) {
    const rect = event?.currentTarget?.getBoundingClientRect?.() || event?.target?.getBoundingClientRect?.();
    if (rect) {
      anchorX = rect.left + Math.min(20, rect.width / 2);
      anchorY = rect.bottom;
    } else {
      anchorX = 24;
      anchorY = 24;
    }
  }
  const tipW = tooltip.offsetWidth || 260;
  const tipH = tooltip.offsetHeight || 110;
  const maxLeft = Math.max(pad, (window.innerWidth || 1024) - tipW - pad);
  const maxTop = Math.max(pad, (window.innerHeight || 768) - tipH - pad);
  let left = anchorX + 14;
  let top = anchorY + 14;
  if (left > maxLeft) left = Math.max(pad, anchorX - tipW - 10);
  if (top > maxTop) top = Math.max(pad, anchorY - tipH - 10);
  tooltip.style.left = `${Math.round(Math.min(maxLeft, Math.max(pad, left)))}px`;
  tooltip.style.top = `${Math.round(Math.min(maxTop, Math.max(pad, top)))}px`;
}

/**
 * Displays or updates the floating Win98 hover popover (#winHoverTooltip).
 * @param {string} html
 * @param {MouseEvent|FocusEvent|object} [event]
 * @returns {HTMLElement|null}
 */
export function showWinHoverTooltip(html, event) {
  if (typeof document === 'undefined') return null;
  let tooltip = document.getElementById('winHoverTooltip');
  if (!tooltip) {
    tooltip = document.createElement('div');
    tooltip.id = 'winHoverTooltip';
    tooltip.className = 'win-hover-tooltip';
    document.body.appendChild(tooltip);
  }
  tooltip.innerHTML = html;
  tooltip.style.display = 'block';
  positionWinHoverTooltip(tooltip, event);
  return tooltip;
}

/**
 * Repositions the currently visible Win98 hover popover as the cursor moves.
 * @param {MouseEvent|object} event
 */
export function moveWinHoverTooltip(event) {
  if (typeof document === 'undefined') return;
  const tooltip = document.getElementById('winHoverTooltip');
  if (!tooltip || tooltip.style.display !== 'block') return;
  positionWinHoverTooltip(tooltip, event);
}

/**
 * Hides the floating Win98 hover popover (#winHoverTooltip).
 */
export function hideWinHoverTooltip() {
  if (typeof document === 'undefined') return;
  const tooltip = document.getElementById('winHoverTooltip');
  if (tooltip) tooltip.style.display = 'none';
}
