// ==========================================================================
//  MCAdmin Core: Win98 Window & Dialog Manager
// ==========================================================================

import { pushNavStep, dropNavStep } from './mobile-history.js';

export const DESKTOP_MODULE_PATHS = new Set(['/', '/admin', '/databases', '/catalogs', '/nfc-kiosk', '/service']);

const PATH_TO_MODULE = {
  '/admin': 'admin',
  '/databases': 'databases',
  '/catalogs': 'catalogs',
  '/nfc-kiosk': 'nfc-kiosk',
  '/service': 'service'
};

let moduleUrlSyncEnabled = false;

function normalizeDesktopPath(pathname = '') {
  const raw = String(pathname || '/');
  if (raw === '/') return '/';
  return raw.replace(/\/+$/, '') || '/';
}

/**
 * Enables or disables automatic desktop URL synchronization via history.replaceState.
 * @param {boolean} enabled
 */
export function setModuleUrlSyncEnabled(enabled) {
  moduleUrlSyncEnabled = Boolean(enabled);
}

/**
 * Resolves the requested desktop module key from URL pathname and legacy ?open= query param.
 * @param {string} [pathname='']
 * @param {string} [search='']
 * @returns {'admin'|'databases'|'catalogs'|'nfc-kiosk'|'service'|null}
 */
export function resolveModuleFromLocation(pathname = '', search = '') {
  const norm = normalizeDesktopPath(pathname);
  if (PATH_TO_MODULE[norm]) return PATH_TO_MODULE[norm];
  if (norm === '/') {
    const params = new URLSearchParams(String(search || ''));
    const open = params.get('open');
    if (open === 'kiosk' || open === 'nfc-kiosk') return 'nfc-kiosk';
    if (open === 'admin' || open === 'databases' || open === 'catalogs' || open === 'service') return open;
  }
  return null;
}

/**
 * Computes the canonical desktop route matching the currently visible top-level window/modal.
 * @returns {'/'|'/admin'|'/databases'|'/catalogs'|'/nfc-kiosk'|'/service'}
 */
export function computeActiveDesktopPath() {
  if (typeof document === 'undefined') return '/';
  const isVisible = (id) => {
    const el = document.getElementById(id);
    return Boolean(el && el.style && el.style.display && el.style.display !== 'none');
  };
  if (isVisible('loginScreen')) return '/';
  if (isVisible('catalogsModalBackdrop') || isVisible('workshopPlannerBackdrop')) return '/catalogs';
  if (isVisible('kioskAdminModalBackdrop')) return '/nfc-kiosk';
  if (isVisible('formsManagerModalBackdrop') || isVisible('createFormModalBackdrop')) return '/databases';
  const serviceVisible = isVisible('serviceWindow');
  const adminVisible = isVisible('adminWindow');
  if (serviceVisible && adminVisible) {
    const serviceZ = Number(document.getElementById('serviceWindow')?.style?.zIndex) || 0;
    const adminZ = Number(document.getElementById('adminWindow')?.style?.zIndex) || 0;
    return serviceZ > adminZ ? '/service' : '/admin';
  }
  if (serviceVisible) return '/service';
  if (adminVisible) return '/admin';
  return '/';
}

/**
 * Synchronizes browser URL path with the currently active desktop module using replaceState.
 */
export function syncDesktopModuleUrl() {
  if (!moduleUrlSyncEnabled || typeof window === 'undefined' || !window.history?.replaceState || !window.location) {
    return;
  }
  const currentNorm = normalizeDesktopPath(window.location.pathname);
  if (!DESKTOP_MODULE_PATHS.has(currentNorm)) return;
  const nextPath = computeActiveDesktopPath();
  if (window.location.pathname !== nextPath || window.location.search) {
    window.history.replaceState(window.history.state ?? {}, '', nextPath);
  }
}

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

/** @type {Map<string, Array<{ onHide?: () => void, onShow?: () => void }>>} */
const windowLifecycle = new Map();

/**
 * Registers what a window stops when it is hidden and resumes when it is shown again. Runs for
 * every way of closing (X, Escape, Back, showDesktop, minimize, logout), so live streams, timers
 * and scanners belong here and not in one particular close handler. Handlers must be idempotent.
 * @param {string} id DOM ID of the window or modal backdrop.
 * @param {{ onHide?: () => void, onShow?: () => void }} handlers
 */
export function onWindowLifecycle(id, handlers) {
  windowLifecycle.set(id, [...(windowLifecycle.get(id) || []), handlers]);
}

function runWindowLifecycle(id, phase) {
  for (const handlers of windowLifecycle.get(id) || []) {
    try {
      handlers[phase]?.();
    } catch (err) {
      console.error('[window-manager]', phase, id, err);
    }
  }
}

/**
 * Minimizes the main Admin window.
 */
export function minimizeAdminWindow() {
  if (typeof document === 'undefined') return;
  const win = document.getElementById('adminWindow');
  if (win) win.style.display = 'none';
  isAdminMinimized = true;
  runWindowLifecycle('adminWindow', 'onHide');
  dropNavStep('win:adminWindow');
  syncDesktopModuleUrl();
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
  runWindowLifecycle('adminWindow', 'onShow');
  pushNavStep('win:adminWindow', minimizeAdminWindow);
  syncDesktopModuleUrl();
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
  runWindowLifecycle('adminWindow', 'onHide');
  dropNavStep('win:adminWindow');
  syncDesktopModuleUrl();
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
  syncDesktopModuleUrl();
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
  syncDesktopModuleUrl();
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
  syncDesktopModuleUrl();
}

// Every modal of admin.html; dialogs open above the fullscreen modules, so they are closed first.
const DIALOG_IDS = [
  'bulkSendConfirmBackdrop', 'catalogDialogBackdrop', 'fbImageModalBackdrop', 'paymentAssignModalBackdrop', 'formModalBackdrop', 'colModalBackdrop',
  'saveViewModalBackdrop', 'exportSheetsModalBackdrop', 'userPermModalBackdrop', 'createFormModalBackdrop',
  'kioskCreateModeBackdrop', 'kioskLinksModalBackdrop', 'kioskParticipantModesModalBackdrop',
];
const FULLSCREEN_MODAL_IDS = ['workshopPlannerBackdrop', 'printCenterBackdrop', 'catalogsModalBackdrop', 'kioskAdminModalBackdrop', 'formsManagerModalBackdrop'];

/**
 * Shows the clean Win98 desktop by hiding/minimizing open windows and modals.
 */
export function showDesktop() {
  if (typeof document === 'undefined') return;
  // Modals first, so their nav steps are dropped before the windows below them.
  for (const id of [...DIALOG_IDS, ...FULLSCREEN_MODAL_IDS]) closeModal(id);
  minimizeAdminWindow();
  minimizeServiceWindowDom();
  syncDesktopModuleUrl();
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
  if (modal) {
    modal.style.display = 'flex';
    if (FULLSCREEN_MODAL_IDS.includes(modalId)) raiseZIndex(modal); // shares the stacking of the desktop windows
    const dialog = modal.querySelector?.('.modal-content-window, .win-window') || modal;
    dialog.setAttribute?.('role', 'dialog');
    dialog.setAttribute?.('aria-modal', 'true');
    modal.querySelectorAll?.('.win-btn-control').forEach((button) => {
      if (!button.getAttribute?.('aria-label')) button.setAttribute?.('aria-label', 'Zavřít');
      if (!button.getAttribute?.('type')) button.setAttribute?.('type', 'button');
    });
  }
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
  syncDesktopModuleUrl();
}

/**
 * Generic helper to close a modal window backdrop by DOM ID.
 * @param {string} modalId
 */
export function closeModal(modalId) {
  if (typeof document === 'undefined') return;
  const modal = document.getElementById(modalId);
  if (modal) modal.style.display = 'none';
  runWindowLifecycle(modalId, 'onHide');
  dropNavStep(`modal:${modalId}`);
  const prev = modalReturnFocus.get(modalId);
  modalReturnFocus.delete(modalId);
  if (prev && prev?.isConnected !== false && typeof prev?.focus === 'function') {
    prev.focus();
  }
  syncDesktopModuleUrl();
}

// Desktop windows and fullscreen modules stack between 101 and 899, always below the dialogs (CSS z-index 1000+).
const BASE_Z_INDEX = 100;
const MAX_WINDOW_Z_INDEX = 899;
let topZIndex = BASE_Z_INDEX;
const raisedElements = new Set();

function raiseZIndex(el) {
  if (topZIndex >= MAX_WINDOW_Z_INDEX) {
    const ordered = [...raisedElements].filter((item) => item.isConnected !== false).sort((a, b) => Number(a.style.zIndex) - Number(b.style.zIndex));
    raisedElements.clear();
    topZIndex = BASE_Z_INDEX;
    for (const item of ordered) { item.style.zIndex = String(++topZIndex); raisedElements.add(item); }
  }
  raisedElements.add(el);
  el.style.zIndex = String(++topZIndex);
}

/**
 * Brings a window or dialog element to front by elevating its zIndex.
 * @param {HTMLElement|string} elOrId
 */
export function bringToFront(elOrId) {
  if (typeof document === 'undefined') return;
  const el = typeof elOrId === 'string' ? document.getElementById(elOrId) : elOrId;
  if (el) raiseZIndex(el);
  syncDesktopModuleUrl();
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
