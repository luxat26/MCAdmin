// ==========================================================================
//  MCAdmin Core: Central Barrel Module (ES6 + Retro Win98 window globals)
// ==========================================================================

import {
  escapeHtml,
  apiFetch,
  api,
  fmtDate,
  isRootOwnerUser,
  applyRootOwnerBadge,
  formatDesktopUserRoleLabel,
  applyDesktopUserWindow
} from './api.js';
import {
  showActionToast,
  showToast,
  clearActionToast,
  buildNoteHoverTooltipHtml,
  buildEmailHoverTooltipHtml,
  buildLiveMailHoverTooltipHtml,
  showWinHoverTooltip,
  moveWinHoverTooltip,
  hideWinHoverTooltip
} from './toast.js';
import { adminState, updateAdminState, resetViewSelectionState } from './state.js';
import {
  isAdminMinimized,
  isAdminMaximized,
  setIsAdminMinimized,
  setIsAdminMaximized,
  getAdminWindowState,
  updateTrayClock,
  startTrayClock,
  minimizeAdminWindow,
  restoreAdminWindow,
  toggleAdminMinimize,
  toggleMaximizeAdminWindow,
  closeAdminWindow,
  openAdminWindow,
  dismissClosedDialog,
  toggleStartMenu,
  showAboutDialog,
  closeAboutDialog,
  openModal,
  closeModal,
  bringToFront,
  openWin,
  closeWin,
  minimizeWin,
  maximizeWin
} from './window-manager.js';

export * from './api.js';
export * from './toast.js';
export * from './state.js';
export * from './window-manager.js';
export * from './mobile-history.js';
import './table-sort.js';
import './keyboard-nav.js';

export const MCAdminCore = {
  adminState,
  updateAdminState,
  resetViewSelectionState,
  escapeHtml,
  apiFetch,
  api,
  fmtDate,
  isRootOwnerUser,
  applyRootOwnerBadge,
  formatDesktopUserRoleLabel,
  applyDesktopUserWindow,
  showActionToast,
  showToast,
  clearActionToast,
  buildNoteHoverTooltipHtml,
  buildEmailHoverTooltipHtml,
  buildLiveMailHoverTooltipHtml,
  showWinHoverTooltip,
  moveWinHoverTooltip,
  hideWinHoverTooltip,
  isAdminMinimized,
  isAdminMaximized,
  setIsAdminMinimized,
  setIsAdminMaximized,
  getAdminWindowState,
  updateTrayClock,
  startTrayClock,
  minimizeAdminWindow,
  restoreAdminWindow,
  toggleAdminMinimize,
  toggleMaximizeAdminWindow,
  closeAdminWindow,
  openAdminWindow,
  dismissClosedDialog,
  toggleStartMenu,
  showAboutDialog,
  closeAboutDialog,
  openModal,
  closeModal,
  bringToFront,
  openWin,
  closeWin,
  minimizeWin,
  maximizeWin
};

// Expose on global window object for retro HTML onclick inline handlers and legacy callers
if (typeof window !== 'undefined') {
  window.MCAdminCore = MCAdminCore;
  window.adminState = adminState;
  window.updateAdminState = updateAdminState;
  window.resetViewSelectionState = resetViewSelectionState;
  window.escapeHtml = escapeHtml;
  window.apiFetch = apiFetch;
  window.api = api;
  window.fmtDate = fmtDate;
  window.isRootOwnerUser = isRootOwnerUser;
  window.applyRootOwnerBadge = applyRootOwnerBadge;
  window.formatDesktopUserRoleLabel = formatDesktopUserRoleLabel;
  window.applyDesktopUserWindow = applyDesktopUserWindow;
  window.showActionToast = showActionToast;
  window.showToast = showToast;
  window.clearActionToast = clearActionToast;
  window.buildNoteHoverTooltipHtml = buildNoteHoverTooltipHtml;
  window.buildEmailHoverTooltipHtml = buildEmailHoverTooltipHtml;
  window.buildLiveMailHoverTooltipHtml = buildLiveMailHoverTooltipHtml;
  window.showWinHoverTooltip = showWinHoverTooltip;
  window.moveWinHoverTooltip = moveWinHoverTooltip;
  window.hideWinHoverTooltip = hideWinHoverTooltip;
  window.updateTrayClock = updateTrayClock;
  window.startTrayClock = startTrayClock;
  window.minimizeAdminWindow = minimizeAdminWindow;
  window.restoreAdminWindow = restoreAdminWindow;
  window.toggleAdminMinimize = toggleAdminMinimize;
  window.toggleMaximizeAdminWindow = toggleMaximizeAdminWindow;
  window.closeAdminWindow = closeAdminWindow;
  window.openAdminWindow = openAdminWindow;
  window.dismissClosedDialog = dismissClosedDialog;
  window.toggleStartMenu = toggleStartMenu;
  window.showAboutDialog = showAboutDialog;
  window.closeAboutDialog = closeAboutDialog;
  window.openModal = openModal;
  window.closeModal = closeModal;
  window.bringToFront = bringToFront;
  window.openWin = openWin;
  window.closeWin = closeWin;
  window.minimizeWin = minimizeWin;
  window.maximizeWin = maximizeWin;
}

export default MCAdminCore;
