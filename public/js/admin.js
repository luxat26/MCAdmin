// ==========================================================================
//  Client logic for Win98 Admin Interface (Rock-Solid & Authentic Retro)
//  Composition root: imports the window modules, wires tabs & table events,
//  exposes the `window.*` bridge for inline handlers and boots the session.
// ==========================================================================

import {
  showActionToast,
  hideWinHoverTooltip,
  minimizeAdminWindow,
  restoreAdminWindow,
  toggleAdminMinimize,
  toggleMaximizeAdminWindow,
  closeAdminWindow,
  showAboutDialog,
  closeAboutDialog,
  showDesktop,
  adminState,
  initMobileHistoryNav,
  pushNavStep,
  getNavStackKeys
} from './admin/core/index.js';
import {
  getUserPermissionsFlags,
  openAdminWorkspace,
  reloadAdminDataIfLoaded,
  checkAuth,
  devSwitchTo,
  onRoleSwitcherChange,
  logout,
  switchToTab
} from './admin/windows/auth-session.js';
import {
  loadAdminForms,
  getCurrentAdminFormObj,
  openAdminFormStudio,
  copyAdminParticipantLink,
  openAdminParticipantPreview,
  onAdminFormChange,
  openCreateFormModal,
  closeCreateFormModal,
  autoGenerateSlug,
  submitCreateForm,
  openFormsManagerModal,
  closeFormsManagerModal,
  openRenameFormBox,
  closeRenameFormBox,
  submitRenameForm,
  deleteAdminForm,
  setCurrentEdition,
  selectFormFromManager
} from './admin/windows/forms-manager.js';
import {
  toggleTableSwitch,
  onSearchInput,
  clearSearch,
  loadRegistrations,
  showRegistrationHoverTooltip,
  moveRegistrationHoverTooltip,
  changeSort,
  changePageSize,
  prevPage,
  nextPage,
  runSearchNow
} from './admin/windows/registrations-grid.js';
import {
  toggleRowSelection,
  toggleSelectAllVisibleRows,
  clearManualSelection,
  toggleOnlySelectedFilter,
  updateManualSelectionUI,
  openMailForSelected,
  exportSelectedData,
  deleteSelectedRegistrations
} from './admin/windows/registrations-selection.js';
import { toggleFastEditMode, startInlineEdit, deleteRow } from './admin/windows/fast-cell-edit.js';
import {
  getActiveFiltersPayload,
  getColFilterSummary,
  removeSingleColumnFilter,
  clearAllColumnFilters,
  openColumnSelectorModal,
  closeColumnSelectorModal,
  onToggleDraftColVisible,
  toggleExpandColFilter,
  onEmailHistoryFilterModeChange,
  onLiveMailHistoryFilterModeChange,
  onToggleDraftColValue,
  onToggleDraftChipValue,
  onDraftColTextModeChange,
  onToggleDraftColEmpty,
  onToggleDraftRangeMode,
  onDraftRangeChange,
  onDraftColTextChange,
  selectAllDraftColValues,
  clearDraftColFilter,
  clearAllDraftColumnFilters,
  setColPreset,
  applyColumnSelection
} from './admin/windows/column-filters-modal.js';
import {
  applyColumnPreset,
  onSelectView,
  openSaveViewModal,
  closeSaveViewModal,
  confirmSaveView,
  deleteCurrentView
} from './admin/windows/saved-views.js';
import {
  initModalFormTabs,
  openNewRegistrationModal,
  openRecordEditModal,
  closeFormModal,
  saveRecordForm,
  openInternalNoteModal
} from './admin/windows/form-modal.js';
import {
  setExportContext,
  toggleExportMenu,
  closeExportMenu,
  exportData,
  openExportSheetsModal,
  closeExportSheetsModal,
  submitExportSheets
} from './admin/windows/export.js';
import { loadEmailModule, initEmailSubTabs } from './admin/windows/email.js';
import { initVariableFieldFocusTracking, initLiveMailSubTabs, loadLiveMailModule } from './admin/windows/live-mail.js';
import { loadStats, initStatsSubTabs } from './admin/windows/stats.js';
import { loadPaymentsModule } from './admin/windows/payments.js';
import { openUserPermModal, deleteUser } from './admin/windows/users.js';
import './admin/windows/nfc-kiosk.js';
import './admin/windows/catalogs.js';
import './admin/windows/workshop-logistics.js';

// ------------------------------------------------------------- Tabs ----
// True while a tab is being restored by the mobile Back button, so restoring
// does not register another history step (Issue #83).
let restoringTabFromHistory = false;
let tabNavStepSeq = 0;

function initTabs() {
  document.querySelectorAll('#adminTabs .win-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      const prevView = document.querySelector('#adminTabs .win-tab.active')?.dataset?.view || null;
      document.querySelectorAll('#adminTabs .win-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      const view = tab.dataset.view;
      // Jen jeden krok historie na celou sérii přepnutí záložek: bez toho by
      // přeskakování mezi 4 záložkami vyrobilo desítky stisků Zpět, než by se
      // uživatel dostal z /admin. Zpět vrátí na záložku, kde série začala.
      const navKeys = getNavStackKeys();
      const topIsTabStep = String(navKeys[navKeys.length - 1] || '').startsWith('tab:');
      if (!restoringTabFromHistory && prevView && prevView !== view && !topIsTabStep) {
        tabNavStepSeq += 1;
        pushNavStep(`tab:${tabNavStepSeq}:${prevView}>${view}`, () => {
          restoringTabFromHistory = true;
          try {
            document.querySelector(`#adminTabs .win-tab[data-view="${prevView}"]`)?.click();
          } finally {
            restoringTabFromHistory = false;
          }
        });
      }
      document.querySelectorAll('#adminWindow .view-panel').forEach((p) => (p.style.display = 'none'));
      const panel = document.getElementById(`view-${view}`);
      if (panel) panel.style.display = 'flex';

      if (view === 'registrations') loadRegistrations();
      if (view === 'stats') loadStats();
      if (view === 'email') loadEmailModule();
      if (view === 'payments') loadPaymentsModule();
      if (view === 'live-mail') loadLiveMailModule();
      else window.stopLiveMailHistoryLiveSync?.();
    });
  });
}

function refreshCurrentTab() {
  const activeTab = document.querySelector('#adminTabs .win-tab.active');
  if (activeTab) activeTab.click();
}

// Pomocné funkce pro windows/export.js (stav tabulky čte přímo z adminState).
setExportContext(() => ({ getCurrentAdminFormObj, getActiveFiltersPayload, getColFilterSummary }));

// ------------------------------------------------ Event Listeners Wire-up ----
function initEventListeners() {
  initTabs();
  initModalFormTabs();
  initEmailSubTabs();
  initLiveMailSubTabs();
  initStatsSubTabs();
  initVariableFieldFocusTracking();

  const tableContainer = document.getElementById('tableContainer');
  if (tableContainer) {
    tableContainer.addEventListener('scroll', hideWinHoverTooltip, { passive: true });
  }

  // Search input Enter key
  const searchInput = document.getElementById('searchInput');
  if (searchInput) {
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') runSearchNow();
    });
  }

  // Data table event delegation for inline edit & row buttons
  const dataTable = document.getElementById('dataTable');
  if (dataTable) {
    // 1-click in Fast Edit Mode
    dataTable.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-action]');
      if (btn) {
        const action = btn.dataset.action;
        const id = Number(btn.dataset.id);
        if (action === 'edit-record') openRecordEditModal(id);
        else if (action === 'delete-record') deleteRow(id);
        return;
      }

      // 1-click inline editing ONLY if Fast Edit is ON and user has canEdit permission
      if (!adminState.fastCellEditActive || (!adminState.currentUser?.permissions?.canEdit && !adminState.currentUser?.permissions?.superadmin)) return;

      const td = e.target.closest('td.cell-editable');
      if (td && !td.querySelector('input') && !td.querySelector('select')) {
        const tr = td.closest('tr');
        const id = Number(tr.dataset.id);
        const field = td.dataset.field;
        if (id && field) startInlineEdit(id, field, td);
      }
    });

    // Double-click handler:
    // If Fast Edit is ON -> edit cell; otherwise double-click opens Karta účastníka!
    dataTable.addEventListener('dblclick', (e) => {
      if (adminState.fastCellEditActive && (adminState.currentUser?.permissions?.canEdit || adminState.currentUser?.permissions?.superadmin)) {
        const td = e.target.closest('td.cell-editable');
        if (td && !td.querySelector('input') && !td.querySelector('select')) {
          const tr = td.closest('tr');
          const id = Number(tr.dataset.id);
          const field = td.dataset.field;
          if (id && field) return startInlineEdit(id, field, td);
        }
      }

      const tr = e.target.closest('tr[data-id]');
      if (tr) {
        const id = Number(tr.dataset.id);
        if (id) openRecordEditModal(id);
      }
    });
  }

  // Users table event delegation
  const usersTable = document.getElementById('usersTable');
  if (usersTable) {
    usersTable.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      const uid = Number(btn.dataset.userId);
      if (action === 'edit-perm') openUserPermModal(uid, false);
      else if (action === 'approve-user') openUserPermModal(uid, true);
      else if (action === 'delete-user') deleteUser(uid);
    });
  }

  // Close export dropdown when clicking elsewhere
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#exportBtnGroup')) {
      closeExportMenu();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeExportMenu();
    }
  });
}

// ------------------------------------------------ Window Global Exports ----
window.checkAuth = checkAuth;
window.logout = logout;
window.devSwitchTo = devSwitchTo;
window.onRoleSwitcherChange = onRoleSwitcherChange;
window.refreshCurrentTab = refreshCurrentTab;
window.loadRegistrations = loadRegistrations;
window.loadAdminForms = loadAdminForms;
window.onAdminFormChange = onAdminFormChange;
window.openCreateFormModal = openCreateFormModal;
window.closeCreateFormModal = closeCreateFormModal;
window.autoGenerateSlug = autoGenerateSlug;
window.submitCreateForm = submitCreateForm;
window.openFormsManagerModal = openFormsManagerModal;
window.closeFormsManagerModal = closeFormsManagerModal;
window.selectFormFromManager = selectFormFromManager;
window.changeSort = changeSort;
window.changePageSize = changePageSize;
window.prevPage = prevPage;
window.nextPage = nextPage;
window.onSearchInput = onSearchInput;
window.clearSearch = clearSearch;
window.toggleFastEditMode = toggleFastEditMode;
window.startInlineEdit = startInlineEdit;
window.deleteRow = deleteRow;
window.openRecordEditModal = openRecordEditModal;
window.openNewRegistrationModal = openNewRegistrationModal;
window.closeFormModal = closeFormModal;
window.saveRecordForm = saveRecordForm;
window.openColumnSelectorModal = openColumnSelectorModal;
window.closeColumnSelectorModal = closeColumnSelectorModal;
window.setColPreset = setColPreset;
window.applyColumnSelection = applyColumnSelection;
window.openSaveViewModal = openSaveViewModal;
window.closeSaveViewModal = closeSaveViewModal;
window.confirmSaveView = confirmSaveView;
window.deleteCurrentView = deleteCurrentView;
window.onSelectView = onSelectView;
window.exportData = exportData;
window.minimizeAdminWindow = minimizeAdminWindow;
window.restoreAdminWindow = restoreAdminWindow;
window.toggleAdminMinimize = toggleAdminMinimize;
window.toggleMaximizeAdminWindow = toggleMaximizeAdminWindow;
window.closeAdminWindow = closeAdminWindow;
window.openAdminWindow = openAdminWorkspace;
window.showDesktop = showDesktop;
window.reloadAdminDataIfLoaded = reloadAdminDataIfLoaded;
window.switchToTab = switchToTab;
window.showAboutDialog = showAboutDialog;
window.closeAboutDialog = closeAboutDialog;
window.showActionToast = showActionToast;
window.openAdminFormStudio = openAdminFormStudio;
window.copyAdminParticipantLink = copyAdminParticipantLink;
window.openAdminParticipantPreview = openAdminParticipantPreview;
window.openRenameFormBox = openRenameFormBox;
window.closeRenameFormBox = closeRenameFormBox;
window.submitRenameForm = submitRenameForm;
window.deleteAdminForm = deleteAdminForm;
window.setCurrentEdition = setCurrentEdition;
window.removeSingleColumnFilter = removeSingleColumnFilter;
window.clearAllColumnFilters = clearAllColumnFilters;
window.clearAllDraftColumnFilters = clearAllDraftColumnFilters;
window.onToggleDraftColVisible = onToggleDraftColVisible;
window.toggleExpandColFilter = toggleExpandColFilter;
window.onToggleDraftColValue = onToggleDraftColValue;
window.onToggleDraftChipValue = onToggleDraftChipValue;
window.onDraftColTextModeChange = onDraftColTextModeChange;
window.onToggleDraftColEmpty = onToggleDraftColEmpty;
window.onToggleDraftRangeMode = onToggleDraftRangeMode;
window.onDraftRangeChange = onDraftRangeChange;
window.onEmailHistoryFilterModeChange = onEmailHistoryFilterModeChange;
window.onLiveMailHistoryFilterModeChange = onLiveMailHistoryFilterModeChange;
window.onDraftColTextChange = onDraftColTextChange;
window.selectAllDraftColValues = selectAllDraftColValues;
window.clearDraftColFilter = clearDraftColFilter;
window.toggleExportMenu = toggleExportMenu;
window.closeExportMenu = closeExportMenu;
window.openExportSheetsModal = openExportSheetsModal;
window.closeExportSheetsModal = closeExportSheetsModal;
window.submitExportSheets = submitExportSheets;
window.toggleRowSelection = toggleRowSelection;
window.toggleSelectAllVisibleRows = toggleSelectAllVisibleRows;
window.clearManualSelection = clearManualSelection;
window.toggleOnlySelectedFilter = toggleOnlySelectedFilter;
window.openMailForSelected = openMailForSelected;
window.exportSelectedData = exportSelectedData;
window.deleteSelectedRegistrations = deleteSelectedRegistrations;
window.updateManualSelectionUI = updateManualSelectionUI;
window.applyColumnPreset = applyColumnPreset;
window.toggleTableSwitch = toggleTableSwitch;
window.showRegistrationHoverTooltip = showRegistrationHoverTooltip;
window.moveRegistrationHoverTooltip = moveRegistrationHoverTooltip;
window.openInternalNoteModal = openInternalNoteModal;

// Automatické tiché obnovování tabulky na pozadí (každých 15 s), aby změny z Google Sheets byly hned vidět
setInterval(() => {
  if (!adminState.currentUser || adminState.currentUser.status !== 'active') return;
  if (!getUserPermissionsFlags().accessAdmin) return;
  const adminWin = document.getElementById('adminWindow');
  if (!adminWin || adminWin.style.display === 'none') return;
  const regView = document.getElementById('view-registrations');
  if (!regView || regView.style.display === 'none') return;
  // Nepřekreslovat, pokud uživatel zrovna upravuje buňku v tabulce
  if (document.querySelector('#dataTable .inline-edit-input')) return;
  loadRegistrations(false);
}, 15000);

// ------------------------------------------------ Boot Initialization ----
if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', () => {
    initMobileHistoryNav();
    initEventListeners();
    checkAuth();
  });
} else {
  initMobileHistoryNav();
  initEventListeners();
  checkAuth();
}
