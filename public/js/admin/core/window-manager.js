// ==========================================================================
//  MCAdmin Core: Win98 Window & Dialog Manager
// ==========================================================================

import { pushNavStep, dropNavStep } from './mobile-history.js';

export let isAdminMinimized = false;
export let isAdminMaximized = true;
let isServiceMinimized = true;

/**
 * Updates the minimized state tracker.
 * @param {boolean} val
 */
export function setIsAdminMinimized(val) {
  isAdminMinimized = !!val;
}

/**
 * Updates the maximized state tracker.
 * @param {boolean} val
 */
export function setIsAdminMaximized(val) {
  isAdminMaximized = !!val;
}

/**
 * Returns current main window state.
 * @returns {{ isAdminMinimized: boolean, isAdminMaximized: boolean }}
 */
export function getAdminWindowState() {
  return { isAdminMinimized, isAdminMaximized };
}

/**
 * Returns current Service window state.
 * @returns {{ isServiceMinimized: boolean }}
 */
function getServiceWindowState() {
  return { isServiceMinimized };
}

/**
 * Minimizes the main Admin window.
 */
export function minimizeAdminWindow() {
  if (typeof document === 'undefined') return;
  const win = document.getElementById('adminWindow');
  if (win) win.style.display = 'none';
  isAdminMinimized = true;
  dropNavStep('win:adminWindow');
}

/**
 * Restores and brings to front the main Admin window.
 */
export function restoreAdminWindow() {
  if (typeof document === 'undefined') return;
  const win = document.getElementById('adminWindow');
  if (win) {
    win.style.display = 'flex';
    bringToFront(win);
  }
  isAdminMinimized = false;
  pushNavStep('win:adminWindow', minimizeAdminWindow);
}

/**
 * Toggles minimize/restore of the main Admin window.
 */
export function toggleAdminMinimize() {
  if (typeof document === 'undefined') return;
  const win = document.getElementById('adminWindow');
  if (!win) return;
  if (isAdminMinimized || win.style.display === 'none') {
    restoreAdminWindow();
  } else {
    minimizeAdminWindow();
  }
}

/**
 * Toggles maximize state of the main Admin window.
 */
export function toggleMaximizeAdminWindow() {
  isAdminMaximized = !isAdminMaximized;
}

/**
 * Closes the main Admin window.
 */
export function closeAdminWindow() {
  if (typeof document === 'undefined') return;
  const win = document.getElementById('adminWindow');
  if (win) win.style.display = 'none';
  isAdminMinimized = true;
  dropNavStep('win:adminWindow');
}

/**
 * Alias for restoreAdminWindow to open or bring Admin window to front.
 */
export function openAdminWindow() {
  restoreAdminWindow();
}

/**
 * Opens or restores the standalone Service window (#serviceWindow).
 */
export function openServiceWindowDom() {
  if (typeof document === 'undefined') return;
  const win = document.getElementById('serviceWindow');
  if (win) {
    win.style.display = 'flex';
    bringToFront(win);
  }
  isServiceMinimized = false;
  pushNavStep('win:serviceWindow', minimizeServiceWindowDom);
}

/**
 * Minimizes the standalone Service window (#serviceWindow).
 */
export function minimizeServiceWindowDom() {
  if (typeof document === 'undefined') return;
  const win = document.getElementById('serviceWindow');
  if (win) win.style.display = 'none';
  isServiceMinimized = true;
  dropNavStep('win:serviceWindow');
}

/**
 * Closes the standalone Service window (#serviceWindow).
 */
export function closeServiceWindowDom() {
  if (typeof document === 'undefined') return;
  const win = document.getElementById('serviceWindow');
  if (win) win.style.display = 'none';
  isServiceMinimized = true;
  dropNavStep('win:serviceWindow');
}

/**
 * Shows the clean Win98 desktop by hiding/minimizing open windows and modals.
 */
export function showDesktop() {
  if (typeof document === 'undefined') return;
  // Modals first, so their nav steps are dropped before the windows below them.
  for (const id of ['kioskAdminModalBackdrop', 'formsManagerModalBackdrop']) {
    closeModal(id);
  }
  minimizeAdminWindow();
  minimizeServiceWindowDom();
}

/**
 * Shows the "About" dialog modal (#aboutModalBackdrop).
 */
export function showAboutDialog() {
  if (typeof document === 'undefined') return;
  const modal = document.getElementById('aboutModalBackdrop');
  if (modal) modal.style.display = 'flex';
  pushNavStep('modal:aboutModalBackdrop', closeAboutDialog);
}

/**
 * Closes the "About" dialog modal (#aboutModalBackdrop).
 */
export function closeAboutDialog() {
  if (typeof document === 'undefined') return;
  const modal = document.getElementById('aboutModalBackdrop');
  if (modal) modal.style.display = 'none';
  dropNavStep('modal:aboutModalBackdrop');
}

const modalReturnFocus = new Map();
const MODAL_FOCUS_SELECTOR = 'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not(:disabled), select:not(:disabled), textarea:not(:disabled)';

/**
 * Generic helper to show a modal window backdrop by DOM ID.
 * @param {string} modalId
 */
export function openModal(modalId) {
  if (typeof document === 'undefined') return;
  const modal = document.getElementById(modalId);
  const prev = document?.activeElement;
  if (prev && !(typeof modal?.contains === 'function' && modal.contains(prev))) {
    modalReturnFocus.set(modalId, prev);
  }
  if (modal) modal.style.display = 'flex';
  pushNavStep(`modal:${modalId}`, () => closeModal(modalId));
  if (modal && !modal?.classList?.contains?.('fullscreen-modal-backdrop') && typeof modal?.querySelector === 'function') {
    queueMicrotask(() => {
      if (modal?.style?.display === 'none') return;
      const active = document?.activeElement;
      if (active && typeof modal?.contains === 'function' && modal.contains(active)) return;
      const list = modal?.querySelectorAll
        ? [...modal.querySelectorAll(MODAL_FOCUS_SELECTOR), ...modal.querySelectorAll('.btn-default:not(:disabled)')]
        : [modal?.querySelector?.(MODAL_FOCUS_SELECTOR) || modal?.querySelector?.('.btn-default:not(:disabled)')].filter(Boolean);
      const target = list.find((el) => el && el?.style?.display !== 'none' && !el?.closest?.('[style*="display: none"],[style*="display:none"],[hidden]'));
      target?.focus?.();
    });
  }
}

/**
 * Generic helper to close a modal window backdrop by DOM ID.
 * @param {string} modalId
 */
export function closeModal(modalId) {
  if (typeof document === 'undefined') return;
  const modal = document.getElementById(modalId);
  if (modal) modal.style.display = 'none';
  dropNavStep(`modal:${modalId}`);
  const prev = modalReturnFocus.get(modalId);
  modalReturnFocus.delete(modalId);
  if (prev && prev?.isConnected !== false && typeof prev?.focus === 'function') {
    prev.focus();
  }
}

let topZIndex = 100;

/**
 * Brings a window or dialog element to front by elevating its zIndex.
 * @param {HTMLElement|string} elOrId
 */
export function bringToFront(elOrId) {
  if (typeof document === 'undefined') return;
  const el = typeof elOrId === 'string' ? document.getElementById(elOrId) : elOrId;
  if (el) {
    topZIndex += 1;
    el.style.zIndex = String(topZIndex);
  }
}

/**
 * Opens and brings to front a desktop window.
 * @param {string} winId
 */
export function openWin(winId) {
  if (typeof document === 'undefined') return;
  const win = document.getElementById(winId);
  if (win) {
    win.style.display = 'flex';
    bringToFront(win);
  }
  pushNavStep(`win:${winId}`, () => closeWin(winId));
}

/**
 * Closes a desktop window by ID.
 * @param {string} winId
 */
export function closeWin(winId) {
  if (typeof document === 'undefined') return;
  const win = document.getElementById(winId);
  if (win) win.style.display = 'none';
  dropNavStep(`win:${winId}`);
}

/**
 * Minimizes a desktop window by ID.
 * @param {string} winId
 */
export function minimizeWin(winId) {
  closeWin(winId);
}

/**
 * Maximizes a desktop window by ID.
 * @param {string} winId
 */
export function maximizeWin(winId) {
  bringToFront(winId);
}

// Register new desktop helpers on window
if (typeof window !== 'undefined') {
  window.showDesktop = showDesktop;
  window.openServiceWindowDom = openServiceWindowDom;
  window.minimizeServiceWindowDom = minimizeServiceWindowDom;
  window.closeServiceWindowDom = closeServiceWindowDom;
}
