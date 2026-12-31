// =============================================================================
//  Win98 Admin Module: Přihlášení, odhlášení, oprávnění modulů a otevření pracovní plochy Administrativa
// =============================================================================

import {
  apiFetch,
  applyDesktopUserWindow,
  showActionToast,
  restoreAdminWindow,
  closeAdminWindow,
  adminState,
  clearNavSteps,
  resolveModuleFromLocation,
  setModuleUrlSyncEnabled,
  syncDesktopModuleUrl
} from '../core/index.js';
import { openServiceWindow, closeServiceWindow } from './service-window.js';
import { populateTableVariableSelects, initVariableFieldFocusTracking } from './live-mail.js';
import { loadAdminForms, openFormsManagerModal, closeFormsManagerModal } from './forms-manager.js';
import { syncTableSwitchesUI, loadRegistrations } from './registrations-grid.js';
import { updateManualSelectionUI } from './registrations-selection.js';
import { updateVisibleColBadge } from './column-filters-modal.js';
import { COLUMN_PRESETS, loadSavedViews } from './saved-views.js';

let adminWorkspaceLoaded = false;

export function isAdminWorkspaceLoaded() {
  return adminWorkspaceLoaded;
}

export function getUserPermissionsFlags(user = adminState.currentUser) {
  const perms = user?.permissions || {};
  const isSuper = !!perms.superadmin;
  return {
    isSuper,
    accessAdmin: isSuper || (perms.accessAdmin !== undefined ? !!perms.accessAdmin : true),
    canService: isSuper || !!perms.canService,
    accessDatabases: isSuper || (perms.accessDatabases !== undefined ? !!perms.accessDatabases : true),
    accessStudio: isSuper || (perms.accessStudio !== undefined ? !!perms.accessStudio : true),
    accessKiosk: isSuper || (perms.accessKiosk !== undefined ? !!perms.accessKiosk : true),
    canManageDatabases: isSuper || (perms.canManageDatabases !== undefined ? !!perms.canManageDatabases : Boolean(perms.canCreate || perms.canEdit || perms.canDelete)),
    canManageStudio: isSuper || (perms.canManageStudio !== undefined ? !!perms.canManageStudio : Boolean(perms.canCreate || perms.canEdit)),
    canEditKiosk: isSuper || (perms.canEditKiosk !== undefined ? !!perms.canEditKiosk : !!perms.canEdit),
    canCreate: isSuper || !!perms.canCreate,
    canEdit: isSuper || !!perms.canEdit,
    canDelete: isSuper || !!perms.canDelete,
    canExport: isSuper || !!perms.canExport,
    canStats: isSuper || !!perms.canStats,
    canEmail: isSuper || !!perms.canEmail,
    canLiveMail: isSuper || !!perms.canLiveMail,
    canPayments: isSuper || !!perms.canPayments,
    canCatalogs: isSuper || !!perms.canCatalogs,
    canPrint: isSuper || !!perms.canPrint
  };
}

export async function openAdminWorkspace() {
  const flags = getUserPermissionsFlags();
  if (!flags.accessAdmin) {
    showActionToast('Nemáte oprávnění k modulu Administrativa.', 'error');
    return false;
  }
  restoreAdminWindow();
  updateVisibleColBadge();
  updateManualSelectionUI();
  if (!adminWorkspaceLoaded) {
    adminWorkspaceLoaded = true;
    await Promise.all([
      adminState.savedViews.length ? Promise.resolve() : loadSavedViews(),
      (async () => {
        // Ročník (currentFormId) musí být známý dřív, jinak registrace přijdou bez formId za všechny ročníky.
        if (!adminState.adminForms.length) await loadAdminForms();
        await loadRegistrations();
      })()
    ]);
    updateVisibleColBadge();
    updateManualSelectionUI();
  }
  return true;
}

export async function reloadAdminDataIfLoaded() {
  const flags = getUserPermissionsFlags();
  if (flags.accessAdmin || flags.accessDatabases || flags.canCatalogs) {
    await loadAdminForms();
  }
  if (flags.accessAdmin && adminWorkspaceLoaded) {
    await loadRegistrations(false);
  }
}

// ------------------------------------------------------------- Auth ----
function syncDesktopUserWindow(user) {
  applyDesktopUserWindow({
    winEl: document.getElementById('desktopUserWindow'),
    badgeEl: document.getElementById('desktopUserBadge'),
    roleEl: document.getElementById('desktopUserRole'),
    user
  });
  window?.syncDesktopFeedbackWindow?.(user);
}

export async function checkAuth() {
  try {
    adminWorkspaceLoaded = false;
    setModuleUrlSyncEnabled(false);
    const requestedModule = resolveModuleFromLocation(window.location?.pathname, window.location?.search);
    const res = await fetch(`/api/me?_t=${Date.now()}`, {
      headers: { 'X-Requested-With': 'fetch' }
    });
    const data = await res.json();
    adminState.allMetaColumns = data.columns || [];
    adminState.metaGroups = data.groups || {};
    adminState.currentEditionFormId = Number(data.currentEditionFormId) || 1;

    const deskIcons = document.getElementById('desktopIcons');
    const devLoginAvailable = Boolean(data.devLogin);
    const devLoginBox = document.getElementById('devLoginBox');
    if (devLoginBox) devLoginBox.style.display = devLoginAvailable ? 'block' : 'none';
    const roleSwitcherBar = document.getElementById('roleSwitcherBar');
    if (roleSwitcherBar) roleSwitcherBar.style.display = devLoginAvailable ? 'inline-flex' : 'none';
    const pendingDevSwitchBtn = document.getElementById('pendingDevSwitchBtn');
    if (pendingDevSwitchBtn) pendingDevSwitchBtn.style.display = devLoginAvailable ? 'inline-block' : 'none';

    const urlParams = new URLSearchParams(window.location.search);
    const loginErr = urlParams.get('login_error');
    const loginErrBox = document.getElementById('loginErrorAlert');
    if (loginErrBox) {
      if (loginErr) {
        const errMap = {
          access_denied: 'Přihlášení přes Google bylo zrušeno uživatelem.',
          invalid_state: 'Platnost přihlašovací relace vypršela (neplatný OAuth stav). Zkuste se přihlásit znovu.',
          missing_code: 'Google nevrátil autorizační kód. Zkuste se přihlásit znovu.',
          email_unverified: 'E-mail tohoto Google účtu není ověřený.'
        };
        const readable = errMap[loginErr] || `Přihlášení přes Google selhalo: ${loginErr}`;
        loginErrBox.textContent = `⚠️ ${readable}`;
        loginErrBox.style.display = 'block';
      } else {
        loginErrBox.style.display = 'none';
      }
    }

    if (!data.user) {
      // Not logged in -> show login screen, hide desktop icons & user window
      if (deskIcons) deskIcons.style.display = 'none';
      syncDesktopUserWindow(null);
      closeAdminWindow();
      closeServiceWindow();
      document.getElementById('loginScreen').style.display = 'flex';
      const googleSec = document.getElementById('googleLoginSection');
      if (googleSec) {
        googleSec.style.display = 'block';
        if (!data.googleLogin) {
          googleSec.innerHTML = '<div style="background:#fff4cc;border:1px solid #b58900;padding:8px;font-size:11px;color:#6b4400;">⚠️ Google OAuth přihlášení není na tomto serveru nakonfigurováno (chybí GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET).</div>';
        }
      }
      setModuleUrlSyncEnabled(true);
      syncDesktopModuleUrl();
      return;
    }

    adminState.currentUser = data.user;

    // Pending approval state
    if (adminState.currentUser.status === 'pending') {
      if (deskIcons) deskIcons.style.display = 'none';
      syncDesktopUserWindow(null);
      closeAdminWindow();
      closeServiceWindow();
      document.getElementById('loginScreen').style.display = 'flex';
      document.getElementById('pendingAlert').style.display = 'block';
      document.getElementById('googleLoginSection').style.display = 'none';
      setModuleUrlSyncEnabled(true);
      syncDesktopModuleUrl();
      return;
    }

    if (adminState.currentUser.status === 'disabled') {
      syncDesktopUserWindow(null);
      showActionToast('Účet byl zablokován správcem', 'error');
      logout();
      return;
    }

    // Authenticated active session
    if (deskIcons) deskIcons.style.display = 'flex';
    document.getElementById('loginScreen').style.display = 'none';
    closeAdminWindow();
    closeServiceWindow();
    syncDesktopUserWindow(adminState.currentUser);

    // Clean module window titles (user info belongs only on main desktop)
    const adminTitleEl = document.getElementById('adminTitle');
    if (adminTitleEl) adminTitleEl.textContent = 'Administrativa';
    const serviceTitleEl = document.getElementById('serviceWindowTitle');
    if (serviceTitleEl) serviceTitleEl.textContent = 'Servis';
    const formsTitleEl = document.getElementById('adminFormsManagerTitle');
    if (formsTitleEl) formsTitleEl.textContent = 'Databáze';

    // Role switcher dropdown state
    const roleSel = document.getElementById('roleSwitcherSelect');
    if (roleSel) roleSel.value = adminState.currentUser.email;

    // Permissions setup
    adminState.availableColumns = adminState.currentUser.permissions.columns || [];
    const defaultCols = COLUMN_PRESETS.general.filter((k) => adminState.availableColumns.includes(k));
    adminState.selectedColumns = defaultCols.length > 0 ? defaultCols : [...adminState.availableColumns];

    const flags = getUserPermissionsFlags(adminState.currentUser);

    // Desktop icons visibility
    const setVisibleFlex = (id, visible) => {
      const el = document.getElementById(id);
      if (el) el.style.display = visible ? 'flex' : 'none';
    };
    setVisibleFlex('desktopIconReg', flags.accessStudio && flags.canManageStudio);
    setVisibleFlex('desktopIconForms', flags.accessDatabases);
    setVisibleFlex('desktopIconAdmin', flags.accessAdmin);
    setVisibleFlex('kioskDesktopIcon', flags.accessKiosk);
    setVisibleFlex('desktopIconService', flags.canService);
    setVisibleFlex('desktopIconCatalogs', flags.canCatalogs);
    setVisibleFlex('desktopIconPrint', flags.canPrint);

    // Controls inside Administrativa window
    const exportGroup = document.getElementById('exportBtnGroup');
    if (exportGroup) exportGroup.style.display = flags.canExport ? 'inline-flex' : 'none';
    const newRegBtn = document.getElementById('newRegToolbarBtn');
    if (newRegBtn) newRegBtn.style.display = flags.canCreate ? 'inline-block' : 'none';
    const fastEditBtn = document.getElementById('toggleFastEditBtn');
    if (fastEditBtn) fastEditBtn.style.display = flags.canEdit ? 'inline-block' : 'none';

    if (!flags.canEdit) {
      adminState.fastCellEditActive = false;
      const tc = document.getElementById('tableContainer');
      if (tc) tc.classList.remove('edit-mode-active');
      const feText = document.getElementById('fastEditStatusText');
      if (feText) feText.textContent = 'VYP';
      if (fastEditBtn) fastEditBtn.classList.remove('btn-fast-edit-active');
    }

    const mgrNewFormBtn = document.getElementById('mgrNewFormBtn');
    if (mgrNewFormBtn) mgrNewFormBtn.style.display = flags.canManageDatabases ? 'inline-block' : 'none';

    const tabStats = document.querySelector('#adminTabs [data-view="stats"]');
    if (tabStats) tabStats.style.display = flags.canStats ? 'inline-block' : 'none';
    const tabEmail = document.querySelector('#adminTabs [data-view="email"]');
    if (tabEmail) tabEmail.style.display = flags.canEmail ? 'inline-block' : 'none';
    const tabLiveMail = document.querySelector('#adminTabs [data-view="live-mail"]');
    if (tabLiveMail) tabLiveMail.style.display = flags.canLiveMail ? 'inline-block' : 'none';
    const tabPayments = document.querySelector('#adminTabs [data-view="payments"]');
    if (tabPayments) tabPayments.style.display = flags.canPayments ? 'inline-block' : 'none';
    populateTableVariableSelects();
    initVariableFieldFocusTracking();
    syncTableSwitchesUI();

    // Drive OAuth return toast notifications
    const driveConnected = urlParams.get('drive_connected');
    const driveError = urlParams.get('drive_error');
    if (driveConnected === '1') {
      showActionToast('Google Disk byl úspěšně připojen k zálohám!', 'success');
    } else if (driveError) {
      showActionToast(`Připojení Google Disku selhalo: ${driveError}`, 'error');
    }

    const tabParam = urlParams.get('tab');

    // Parallel non-blocking prefetch so Databáze / Administrativa open instantaneously
    const prefetchBaseData = () => {
      const tasks = [];
      const formsTask = (flags.accessAdmin || flags.accessDatabases || flags.canCatalogs)
        ? loadAdminForms()
        : Promise.resolve();
      tasks.push(formsTask);
      if (flags.accessAdmin || flags.accessDatabases) {
        tasks.push(loadSavedViews());
      }
      if (flags.accessAdmin && !adminWorkspaceLoaded) {
        adminWorkspaceLoaded = true;
        tasks.push(formsTask.then(() => loadRegistrations()));
      }
      return Promise.all(tasks);
    };

    if (requestedModule === 'service') {
      if (flags.canService) {
        openServiceWindow(tabParam || 'logs');
      } else {
        showActionToast('Nemáte oprávnění k modulu Servis.', 'error');
      }
      prefetchBaseData();
    } else if (requestedModule === 'nfc-kiosk') {
      if (flags.accessKiosk) {
        window.openNfcKioskWindow?.();
      } else {
        showActionToast('Nemáte oprávnění k modulu NFC Kiosek.', 'error');
      }
      prefetchBaseData();
    } else if (requestedModule === 'catalogs') {
      if (flags.canCatalogs) {
        window.openCatalogsWindow?.();
      } else {
        showActionToast('Nemáte oprávnění k modulu Číselníky.', 'error');
      }
      prefetchBaseData();
    } else if (requestedModule === 'databases') {
      if (flags.accessDatabases) {
        openFormsManagerModal();
      } else {
        showActionToast('Nemáte oprávnění k modulu Databáze.', 'error');
      }
      prefetchBaseData();
    } else if (requestedModule === 'admin') {
      if (flags.accessAdmin) {
        await openAdminWorkspace();
      } else {
        showActionToast('Nemáte oprávnění k modulu Administrativa.', 'error');
        prefetchBaseData();
      }
    } else {
      prefetchBaseData();
    }

    setModuleUrlSyncEnabled(true);
    syncDesktopModuleUrl();
  } catch (err) {
    console.error('checkAuth error:', err);
  }
}

// 1-Click Role Switcher
export async function devSwitchTo(email) {
  try {
    const res = await apiFetch('/auth/dev/switch', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
    if (res.ok) {
      location.href = `/?_t=${Date.now()}`;
    } else {
      const err = await res.json().catch(() => ({}));
      showActionToast('Chyba přepnutí role: ' + (err.error || `server vrátil HTTP ${res.status}`), 'error');
    }
  } catch (e) {
    showActionToast('Chyba připojení: ' + e.message, 'error');
  }
}

export function onRoleSwitcherChange(email) {
  if (email) devSwitchTo(email);
}

// Bulletproof Logout
export async function logout() {
  adminState.currentUser = null;
  clearNavSteps();
  adminWorkspaceLoaded = false;
  document.cookie = 'mc_sid=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT;';
  closeAdminWindow();
  closeServiceWindow();
  closeFormsManagerModal();
  window.closeNfcKioskWindow?.();
  window.closeCatalogsWindow?.();
  window.closePrintCenter?.();
  window.closeWorkshopPlanner?.();
  syncDesktopUserWindow(null);
  const deskIcons = document.getElementById('desktopIcons');
  if (deskIcons) deskIcons.style.display = 'none';
  const loginScr = document.getElementById('loginScreen');
  if (loginScr) loginScr.style.display = 'flex';
  const pendAlert = document.getElementById('pendingAlert');
  if (pendAlert) pendAlert.style.display = 'none';
  const googleSec = document.getElementById('googleLoginSection');
  if (googleSec) googleSec.style.display = 'block';

  try {
    await fetch(`/auth/logout?_t=${Date.now()}`, {
      method: 'POST',
      headers: { 'X-Requested-With': 'fetch' }
    });
  } catch (e) {
    console.warn('Logout fetch notice:', e);
  }
  // Hard navigation ensuring cookies are cleared on server redirect
  window.location.href = `/auth/logout?redirect=1&_t=${Date.now()}`;
}

export async function switchToTab(view) {
  if (['service', 'logs', 'users', 'sync', 'backups', 'audit'].includes(view)) {
    openServiceWindow(view === 'service' ? 'logs' : view);
    return true;
  }
  const ok = await openAdminWorkspace();
  if (!ok) return false;
  const tab = document.querySelector(`#adminTabs .win-tab[data-view="${view}"]`);
  if (tab) tab.click();
  return true;
}
