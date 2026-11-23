// ==========================================================================
//  Client logic for Win98 Admin Interface (Rock-Solid & Authentic Retro)
// ==========================================================================

import {
  escapeHtml,
  apiFetch,
  api,
  fmtDate,
  isRootOwnerUser,
  applyRootOwnerBadge,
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
  updateTrayClock,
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
  maximizeWin,
  showDesktop,
  isAdminMinimized,
  isAdminMaximized,
  setIsAdminMinimized,
  updateAdminState
} from './admin/core/index.js';
import './admin/windows/nfc-kiosk.js';
import { loadServiceLogs } from './admin/windows/service-logs.js';
import {
  openServiceWindow,
  closeServiceWindow,
  minimizeServiceWindow,
  toggleServiceMinimize,
  switchServiceTab,
  loadDriveBackupStatus
} from './admin/windows/service-window.js';
import {
  loadEmailHistoryCampaigns,
  renderParticipantEmailHistory,
  countAlreadySentForCompose
} from './admin/windows/email-history.js';
import {
  renderParticipantLiveMailHistory
} from './admin/windows/live-mail-history.js';
import {
  populateTableVariableSelects,
  initVariableFieldFocusTracking,
  insertEmailVariableSmart,
  initLiveMailSubTabs,
  loadLiveMailModule,
  updateLiveMailRecipientTargets
} from './admin/windows/live-mail.js';
import {
  getClientFilterKind,
  normalizeClientFiltersState,
  buildActiveFiltersPayload,
  formatClientFilterSummary,
  renderExpandedColumnFilterPanel,
  hydrateExpandedRangeSliders
} from './admin/core/filter-controls.js?v=37';

let currentUser = null;
let allMetaColumns = [];
let availableColumns = []; // Columns permitted for current user
let selectedColumns = [];  // Columns currently visible in table
let currentRegistrations = [];
let currentFormId = null;
let adminForms = [];
let currentPage = 1;
let totalPages = 1;
let currentPageSize = 50;
let currentSort = 'id';
let currentDir = 'asc';
let searchDebounce = null;
let lastRenderedCols = [];

const TABLE_SWITCHES_STORAGE_KEY = 'mc_admin_switches_v1';
const PAYMENT_COLOR_OPTIONS = [
  { value: 'green', label: '🟢 Zaplaceno' },
  { value: 'orange', label: '🟠 Do 7 dnů' },
  { value: 'red', label: '🔴 Nad 7 dnů' },
];
const PAYMENT_COLOR_LABEL_MAP = Object.fromEntries(PAYMENT_COLOR_OPTIONS.map((o) => [o.value, o.label]));

let tableSwitches = loadTableSwitches();

function loadTableSwitches() {
  const defaults = { showNotes: false, paymentColors: false, showEmails: false, showLiveMail: false };
  try {
    const raw = localStorage.getItem(TABLE_SWITCHES_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    return {
      showNotes: Boolean(parsed?.showNotes),
      paymentColors: Boolean(parsed?.paymentColors),
      showEmails: Boolean(parsed?.showEmails),
      showLiveMail: Boolean(parsed?.showLiveMail),
    };
  } catch {
    return defaults;
  }
}

function saveTableSwitches() {
  try {
    localStorage.setItem(TABLE_SWITCHES_STORAGE_KEY, JSON.stringify(tableSwitches));
  } catch {}
}

function syncTableSwitchesUI() {
  const showNotesEl = document.getElementById('switchShowNotes');
  if (showNotesEl) showNotesEl.checked = Boolean(tableSwitches.showNotes);

  const canSeePayment = availableColumns.includes('payment_status');
  const payWrap = document.getElementById('switchPaymentColorsWrap');
  if (payWrap) payWrap.style.display = canSeePayment ? 'inline-flex' : 'none';
  const payEl = document.getElementById('switchPaymentColors');
  if (payEl) payEl.checked = canSeePayment && Boolean(tableSwitches.paymentColors);

  const canSeeEmail = Boolean(currentUser?.permissions?.canEmail || currentUser?.permissions?.superadmin);
  const emailWrap = document.getElementById('switchEmailHistoryWrap');
  if (emailWrap) emailWrap.style.display = canSeeEmail ? 'inline-flex' : 'none';
  const emailEl = document.getElementById('switchEmailHistory');
  if (emailEl) emailEl.checked = canSeeEmail && Boolean(tableSwitches.showEmails);

  const canSeeLiveMail = Boolean(currentUser?.permissions?.canLiveMail || currentUser?.permissions?.superadmin);
  const liveWrap = document.getElementById('switchLiveMailHistoryWrap');
  if (liveWrap) liveWrap.style.display = canSeeLiveMail ? 'inline-flex' : 'none';
  const liveEl = document.getElementById('switchLiveMailHistory');
  if (liveEl) liveEl.checked = canSeeLiveMail && Boolean(tableSwitches.showLiveMail);
}

function toggleTableSwitch(key, isChecked) {
  if (!Object.prototype.hasOwnProperty.call(tableSwitches, key)) return;
  tableSwitches[key] = Boolean(isChecked);
  saveTableSwitches();
  syncTableSwitchesUI();
  const colsToRender = lastRenderedCols.length ? lastRenderedCols : selectedColumns;
  renderTableHeaders(colsToRender);
  renderTableRows(currentRegistrations, colsToRender);
}
let savedViews = [];
let currentViewId = null;
let fastCellEditActive = false;
const selectedRegistrationIds = new Set();
let onlySelectedFilterActive = false;
let lastCheckedIndex = null;

// Column content filters state: { [colKey]: { values: string[], text: string } }
let columnFilters = {};
let draftSelectedColumns = [];
let draftColumnFilters = {};
let columnDistinctValues = {};
let columnFilterMeta = {};
let expandedFilterColKey = null;
let lastTotalMatchedRows = 0;
let exportSheetsDefaults = null;

// Mission Camp 2026 Column Presets for quick switching
const COLUMN_PRESETS = {
  general: ['first_name', 'last_name', 'email', 'phone', 'participant_group', 'church_association', 'church_congregation', 'total_price', 'payment_status'],
  catering: ['first_name', 'last_name', 'diet', 'lunch_friday', 'lunch_sunday', 'meals', 'sobotar_meals', 'allergies'],
  accommodation: ['first_name', 'last_name', 'gender', 'accommodation_house', 'accommodation_bed', 'stay_dates'],
  workshops: ['first_name', 'last_name', 'workshop_group', 'stay_afternoon_saturday', 'ws_block1', 'ws_block2', 'ws_block3', 'ws_block4', 'ws_block5', 'ws_block6', 'ws_block7', 'ws_block8', 'ws_block9'],
  finance: ['first_name', 'last_name', 'team_role', 'discounts', 'tshirt_wanted', 'tshirt_size', 'tshirt_color', 'hall_donation', 'sponsor_support', 'total_price', 'payment_status', 'variable_symbol'],
  all: null,
};

// Window state



// Google Sheets sync countdown state
let syncIntervalSec = 60;
let syncCountdownRemaining = 60;
let syncTimerHandle = null;
let adminWorkspaceLoaded = false;
let lastLoadedBackups = [];

function getUserPermissionsFlags(user = currentUser) {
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
    canLiveMail: isSuper || !!perms.canLiveMail
  };
}

async function openAdminWorkspace() {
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
      adminForms.length ? Promise.resolve() : loadAdminForms(),
      savedViews.length ? Promise.resolve() : loadSavedViews(),
      loadRegistrations()
    ]);
    updateVisibleColBadge();
    updateManualSelectionUI();
  }
  return true;
}

async function reloadAdminDataIfLoaded() {
  const flags = getUserPermissionsFlags();
  if (flags.accessAdmin || flags.accessDatabases) {
    await loadAdminForms();
  }
  if (flags.accessAdmin && adminWorkspaceLoaded) {
    await loadRegistrations(false);
  }
}

// Win98 core utilities (updateTrayClock, showActionToast, apiFetch) imported from ./admin/core/index.js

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

async function checkAuth() {
  try {
    adminWorkspaceLoaded = false;
    const res = await fetch(`/api/me?_t=${Date.now()}`, {
      headers: { 'X-Requested-With': 'fetch' }
    });
    const data = await res.json();
    allMetaColumns = data.columns || [];
    renderModalCustomFields();

    const deskIcons = document.getElementById('desktopIcons');
    const taskbar = document.getElementById('winTaskbar');
    const startMenu = document.getElementById('startMenu');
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
      if (taskbar) taskbar.style.display = 'none';
      if (startMenu) startMenu.style.display = 'none';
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
      return;
    }

    currentUser = data.user;

    // Pending approval state
    if (currentUser.status === 'pending') {
      if (deskIcons) deskIcons.style.display = 'none';
      if (taskbar) taskbar.style.display = 'none';
      if (startMenu) startMenu.style.display = 'none';
      syncDesktopUserWindow(null);
      closeAdminWindow();
      closeServiceWindow();
      document.getElementById('loginScreen').style.display = 'flex';
      document.getElementById('pendingAlert').style.display = 'block';
      document.getElementById('googleLoginSection').style.display = 'none';
      return;
    }

    if (currentUser.status === 'disabled') {
      syncDesktopUserWindow(null);
      showActionToast('Účet byl zablokován správcem', 'error');
      logout();
      return;
    }

    // Authenticated active session
    if (deskIcons) deskIcons.style.display = 'flex';
    if (taskbar) taskbar.style.display = 'flex';
    document.getElementById('loginScreen').style.display = 'none';
    closeAdminWindow();
    closeServiceWindow();
    syncDesktopUserWindow(currentUser);

    // Clean module window titles (user info belongs only on main desktop)
    const adminTitleEl = document.getElementById('adminTitle');
    if (adminTitleEl) adminTitleEl.textContent = 'Administrativa';
    const serviceTitleEl = document.getElementById('serviceWindowTitle');
    if (serviceTitleEl) serviceTitleEl.textContent = 'Servis';
    const formsTitleEl = document.getElementById('adminFormsManagerTitle');
    if (formsTitleEl) formsTitleEl.textContent = 'Databáze';

    // Role switcher dropdown state
    const roleSel = document.getElementById('roleSwitcherSelect');
    if (roleSel) roleSel.value = currentUser.email;

    // Permissions setup
    availableColumns = currentUser.permissions.columns || [];
    const defaultCols = COLUMN_PRESETS.general.filter((k) => availableColumns.includes(k));
    selectedColumns = defaultCols.length > 0 ? defaultCols : [...availableColumns];
    updateAdminState({
      currentUser,
      allMetaColumns,
      availableColumns,
      selectedColumns
    });

    const flags = getUserPermissionsFlags(currentUser);

    // 5 Desktop icons & Start menu visibility
    const setVisibleFlex = (id, visible) => {
      const el = document.getElementById(id);
      if (el) el.style.display = visible ? 'flex' : 'none';
    };
    setVisibleFlex('desktopIconReg', flags.accessStudio);
    setVisibleFlex('startMenuStudioItem', flags.accessStudio);
    setVisibleFlex('desktopIconForms', flags.accessDatabases);
    setVisibleFlex('startMenuDatabasesItem', flags.accessDatabases);
    setVisibleFlex('desktopIconAdmin', flags.accessAdmin);
    setVisibleFlex('startMenuAdminItem', flags.accessAdmin);
    setVisibleFlex('kioskDesktopIcon', flags.accessKiosk);
    setVisibleFlex('startMenuKioskItem', flags.accessKiosk);
    setVisibleFlex('desktopIconService', flags.canService);
    setVisibleFlex('startMenuServiceItem', flags.canService);

    // Controls inside Administrativa window
    const exportGroup = document.getElementById('exportBtnGroup');
    if (exportGroup) exportGroup.style.display = flags.canExport ? 'inline-flex' : 'none';
    const newRegBtn = document.getElementById('newRegToolbarBtn');
    if (newRegBtn) newRegBtn.style.display = flags.canCreate ? 'inline-block' : 'none';
    const fastEditBtn = document.getElementById('toggleFastEditBtn');
    if (fastEditBtn) fastEditBtn.style.display = flags.canEdit ? 'inline-block' : 'none';

    if (!flags.canEdit) {
      fastCellEditActive = false;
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

    const openParam = urlParams.get('open');
    const tabParam = urlParams.get('tab');

    // Parallel non-blocking prefetch so Databáze / Administrativa open instantaneously
    const prefetchBaseData = () => {
      const tasks = [];
      if (flags.accessAdmin || flags.accessDatabases) {
        tasks.push(loadAdminForms());
        tasks.push(loadSavedViews());
      }
      if (flags.accessAdmin && !adminWorkspaceLoaded) {
        adminWorkspaceLoaded = true;
        tasks.push(loadRegistrations());
      }
      return Promise.all(tasks);
    };

    if (openParam === 'service' && flags.canService) {
      openServiceWindow(tabParam || 'logs');
      prefetchBaseData();
    } else if (openParam === 'kiosk' && flags.accessKiosk) {
      window.openNfcKioskWindow?.();
      prefetchBaseData();
    } else if (openParam === 'admin' && flags.accessAdmin) {
      await openAdminWorkspace();
    } else {
      const enabledCount = [
        flags.accessAdmin,
        flags.canService,
        flags.accessDatabases,
        flags.accessStudio,
        flags.accessKiosk
      ].filter(Boolean).length;

      if (enabledCount === 1 && flags.accessAdmin) {
        await openAdminWorkspace();
      } else if (enabledCount === 1 && flags.canService) {
        openServiceWindow('logs');
      } else {
        // 2+ modules: show desktop immediately and warm up data in parallel in background
        prefetchBaseData();
      }
    }

    if ((driveConnected || driveError || openParam || tabParam || loginErr || urlParams.get('unauthorized') || urlParams.get('logout')) && window.history?.replaceState) {
      window.history.replaceState({}, '', '/admin');
    }
  } catch (err) {
    console.error('checkAuth error:', err);
  }
}

// 1-Click Role Switcher
async function devSwitchTo(email) {
  try {
    const res = await apiFetch('/auth/dev/switch', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
    if (res.ok) {
      location.href = `/admin?_t=${Date.now()}`;
    } else {
      const err = await res.json();
      showActionToast('Chyba přepnutí role: ' + (err.error || 'Neznámá'), 'error');
    }
  } catch (e) {
    showActionToast('Chyba připojení: ' + e.message, 'error');
  }
}

function onRoleSwitcherChange(email) {
  if (email) devSwitchTo(email);
}

// Bulletproof Logout
async function logout() {
  currentUser = null;
  adminWorkspaceLoaded = false;
  document.cookie = 'mc_sid=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT;';
  closeAdminWindow();
  closeServiceWindow();
  closeFormsManagerModal();
  window.closeNfcKioskWindow?.();
  syncDesktopUserWindow(null);
  const deskIcons = document.getElementById('desktopIcons');
  if (deskIcons) deskIcons.style.display = 'none';
  const taskbar = document.getElementById('winTaskbar');
  if (taskbar) taskbar.style.display = 'none';
  const startMenu = document.getElementById('startMenu');
  if (startMenu) startMenu.style.display = 'none';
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

// Win98 window management functions imported from ./admin/core/index.js

async function switchToTab(view) {
  if (['service', 'logs', 'users', 'sync', 'backups', 'audit'].includes(view)) {
    openServiceWindow(view === 'service' ? 'logs' : view);
    return;
  }
  const ok = await openAdminWorkspace();
  if (!ok) return;
  const tab = document.querySelector(`#adminTabs .win-tab[data-view="${view}"]`);
  if (tab) tab.click();
}

// ------------------------------------------------------------- Tabs ----
function initTabs() {
  document.querySelectorAll('#adminTabs .win-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('#adminTabs .win-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      const view = tab.dataset.view;
      document.querySelectorAll('#adminWindow .view-panel').forEach((p) => (p.style.display = 'none'));
      const panel = document.getElementById(`view-${view}`);
      if (panel) panel.style.display = 'flex';

      if (view === 'registrations') loadRegistrations();
      if (view === 'stats') loadStats();
      if (view === 'email') loadEmailModule();
      if (view === 'live-mail') loadLiveMailModule();
      else window.stopLiveMailHistoryLiveSync?.();
    });
  });
}

function refreshCurrentTab() {
  const activeTab = document.querySelector('#adminTabs .win-tab.active');
  if (activeTab) activeTab.click();
}

// ------------------------------------------------ Form & Database Switcher ----
async function loadAdminForms() {
  try {
    let forms = [];
    if (currentUser) {
      try {
        const res = await fetch(`/api/admin/forms?_t=${Date.now()}`, {
          headers: { 'X-Requested-With': 'fetch' }
        });
        if (res.ok) {
          forms = await res.json();
        }
      } catch (e) {
        console.warn('Admin forms fetch error, falling back:', e);
      }
    }
    if (!forms || !forms.length) {
      const pubRes = await fetch(`/api/forms?_t=${Date.now()}`);
      if (pubRes.ok) {
        forms = await pubRes.json();
      }
    }
    adminForms = Array.isArray(forms) ? forms : [];

    if (!currentFormId && adminForms.length) {
      const active = adminForms.find((f) => f.is_active) || adminForms[0];
      currentFormId = active ? active.id : null;
    }
    updateAdminState({ adminForms, currentFormId });

    const select = document.getElementById('adminFormSelect');
    if (select && adminForms.length) {
      select.innerHTML = adminForms.map((f) => {
        const cnt = f.registration_count ?? f.reg_count ?? 0;
        return `
          <option value="${f.id}" ${f.id === currentFormId ? 'selected' : ''}>
            ${escapeHtml(f.title)} (${cnt} reg. ${f.is_active ? '🟢' : '🔴'})
          </option>
        `;
      }).join('');
    }

    renderFormsManagerTable();
  } catch (err) {
    console.error('loadAdminForms error:', err);
    renderFormsManagerTable();
  }
}

function getCurrentAdminFormObj() {
  return adminForms.find((f) => f.id === Number(currentFormId)) || adminForms[0] || null;
}

function openAdminFormStudio(customSlug) {
  const f = customSlug ? adminForms.find((x) => x.slug === customSlug) : getCurrentAdminFormObj();
  const slug = customSlug || f?.slug || 'hlavni-2026';
  window.location.href = `/?form=${encodeURIComponent(slug)}&mode=builder`;
}

async function copyAdminParticipantLink(customSlug) {
  const f = customSlug ? adminForms.find((x) => x.slug === customSlug) : getCurrentAdminFormObj();
  const slug = customSlug || f?.slug || 'hlavni-2026';
  const url = `${window.location.origin}/f/${slug}`;
  try {
    await navigator.clipboard.writeText(url);
    showActionToast('Odkaz pro účastníky zkopírován!');
  } catch {
    const temp = document.createElement('input');
    temp.value = url;
    document.body.appendChild(temp);
    temp.select();
    document.execCommand('copy');
    document.body.removeChild(temp);
    showActionToast('Odkaz pro účastníky zkopírován!');
  }
}

function openAdminParticipantPreview(customSlug) {
  const f = customSlug ? adminForms.find((x) => x.slug === customSlug) : getCurrentAdminFormObj();
  const slug = customSlug || f?.slug || 'hlavni-2026';
  window.open(`/f/${encodeURIComponent(slug)}`, '_blank');
  showActionToast('Otevřen náhled účastnického webu');
}

function renderModalCustomFields() {
  const grid = document.getElementById('modalCustomFieldsGrid');
  if (!grid) return;
  const customCols = (allMetaColumns || []).filter((c) => c.isCustom);
  if (!customCols.length) {
    grid.innerHTML = '';
    return;
  }
  grid.innerHTML = customCols.map((c) => {
    if (c.type === 'bool') {
      return `
        <div class="form-group" data-col="${escapeHtml(c.key)}" style="grid-column: 1 / -1;">
          <label class="win-checkbox-label">
            <input type="checkbox" class="win-checkbox" id="m_${escapeHtml(c.key)}" name="${escapeHtml(c.key)}" value="Ano">
            <span>${escapeHtml(c.formLabel || c.label)}</span>
          </label>
        </div>
      `;
    }
    if (c.type === 'select') {
      const opts = (c.options || []).map((o) => `<option value="${escapeHtml(o)}">${escapeHtml(o)}</option>`).join('');
      return `
        <div class="form-group" data-col="${escapeHtml(c.key)}">
          <label style="font-weight: bold; font-size: 11px;">${escapeHtml(c.label)}:</label>
          <select class="win-select" id="m_${escapeHtml(c.key)}" name="${escapeHtml(c.key)}">
            <option value="">-- Vyberte --</option>
            ${opts}
          </select>
        </div>
      `;
    }
    if (c.type === 'textarea') {
      return `
        <div class="form-group" data-col="${escapeHtml(c.key)}" style="grid-column: 1 / -1;">
          <label style="font-weight: bold; font-size: 11px;">${escapeHtml(c.label)}:</label>
          <textarea class="win-textarea" id="m_${escapeHtml(c.key)}" name="${escapeHtml(c.key)}" rows="2"></textarea>
        </div>
      `;
    }
    const tAttr = c.type === 'date' ? 'date' : c.type === 'number' ? 'number' : 'text';
    return `
      <div class="form-group" data-col="${escapeHtml(c.key)}">
        <label style="font-weight: bold; font-size: 11px;">${escapeHtml(c.label)}:</label>
        <input class="win-input" id="m_${escapeHtml(c.key)}" name="${escapeHtml(c.key)}" type="${tAttr}">
      </div>
    `;
  }).join('');
}

function onAdminFormChange(formId) {
  currentFormId = formId ? Number(formId) : null;
  updateAdminState({ currentFormId });
  currentPage = 1;
  loadRegistrations();
  showActionToast('Databáze přepnuta');
}

function openCreateFormModal() {
  closeFormsManagerModal();
  const tInput = document.getElementById('newFormTitle');
  const sInput = document.getElementById('newFormSlug');
  const tabInput = document.getElementById('newFormSheetTab');
  const dInput = document.getElementById('newFormDesc');
  if (tInput) tInput.value = '';
  if (sInput) sInput.value = '';
  if (tabInput) tabInput.value = '';
  if (dInput) dInput.value = '';
  document.getElementById('createFormModalBackdrop').style.display = 'flex';
  if (tInput) tInput.focus();
}

function closeCreateFormModal(reopenManager = true) {
  document.getElementById('createFormModalBackdrop').style.display = 'none';
  if (reopenManager) {
    openFormsManagerModal();
  }
}

function autoGenerateSlug(title) {
  const slugInput = document.getElementById('newFormSlug');
  const tabInput = document.getElementById('newFormSheetTab');
  if (!slugInput || !tabInput) return;
  const slug = title
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  slugInput.value = slug;
  if (!tabInput.value) {
    tabInput.value = title.trim();
  }
}

async function submitCreateForm(e) {
  e.preventDefault();
  const title = document.getElementById('newFormTitle').value.trim();
  const slug = document.getElementById('newFormSlug').value.trim();
  const sheetTab = document.getElementById('newFormSheetTab').value.trim();
  const description = document.getElementById('newFormDesc').value.trim();

  if (!title || !slug || !sheetTab) {
    showActionToast('Vyplňte název, kód a list v Google Sheets', 'error');
    return;
  }

  const btn = document.getElementById('submitCreateFormBtn');
  btn.disabled = true;
  btn.textContent = '⏳ Vytvářím DB a Sheets tab...';

  try {
    const res = await apiFetch('/api/admin/forms', {
      method: 'POST',
      body: JSON.stringify({ title, slug, sheetTab, description }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Chyba při vytváření formuláře');

    showActionToast(`Formulář „${title}“ byl vytvořen`);
    closeCreateFormModal(false);
    await loadAdminForms();
    currentFormId = data.form?.id || data.id;
    const select = document.getElementById('adminFormSelect');
    if (select) select.value = currentFormId;
    if (getUserPermissionsFlags().accessAdmin && adminWorkspaceLoaded) {
      await loadRegistrations();
    }
    openFormsManagerModal();
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = '💾 Vytvořit';
  }
}

function openFormsManagerModal() {
  const modal = document.getElementById('formsManagerModalBackdrop');
  if (modal) modal.style.display = 'flex';

  const titleEl = document.getElementById('adminFormsManagerTitle');
  if (titleEl) titleEl.textContent = 'Databáze';

  const newBtn = document.getElementById('mgrNewFormBtn');
  if (newBtn) {
    newBtn.style.display = getUserPermissionsFlags().canManageDatabases ? 'inline-block' : 'none';
  }

  if (adminForms.length > 0) renderFormsManagerTable();
  loadAdminForms();
}

function closeFormsManagerModal() {
  closeRenameFormBox();
  const modal = document.getElementById('formsManagerModalBackdrop');
  if (modal) modal.style.display = 'none';
}

function renderFormsManagerTable() {
  const tbody = document.getElementById('formsManagerTableBody');
  if (!tbody) return;
  if (!adminForms || !adminForms.length) {
    tbody.innerHTML = '<tr><td colspan="7" style="text-align: center; padding: 14px; color: #666;">Žádné databáze k dispozici.</td></tr>';
    return;
  }
  const flags = getUserPermissionsFlags();
  const canManageDb = flags.canManageDatabases;
  const canSwitchToAdmin = flags.accessAdmin;

  tbody.innerHTML = adminForms.map((f) => {
    const cnt = f.registration_count ?? f.reg_count ?? 0;
    return `
      <tr style="${f.id === currentFormId ? 'background: #ffffcc; font-weight: bold;' : ''}">
        <td style="text-align: center;">${f.id}</td>
        <td><b>${escapeHtml(f.title)}</b></td>
        <td><code>/f/${escapeHtml(f.slug)}</code></td>
        <td>📊 <b>${escapeHtml(f.sheet_tab)}</b></td>
        <td style="text-align: center;"><span class="badge-tag badge-blue">${cnt}</span></td>
        <td style="text-align: center;">
          ${f.is_active ? '<span class="badge-tag badge-green">Otevřeno</span>' : '<span class="badge-tag badge-red">Uzavřeno</span>'}
        </td>
        <td style="white-space: nowrap; text-align: center;">
          ${canSwitchToAdmin ? `
            <button class="win-btn" style="padding: 1px 6px; font-size: 11px;" onclick="selectFormFromManager(${f.id})">
              ${f.id === currentFormId ? '✔ Zvoleno' : 'Přepnout'}
            </button>
          ` : ''}
          ${canManageDb ? `
            <button class="win-btn" style="padding: 1px 5px; font-size: 11px; margin-left: 2px;" onclick="openRenameFormBox(${f.id})" title="Přejmenovat databázi, URL nebo list v Sheets">
              ✏️ Přejmenovat
            </button>
          ` : ''}
          ${canManageDb && f.id !== 1 ? `
            <button class="win-btn" style="padding: 1px 5px; font-size: 11px; margin-left: 2px; color: #a00;" onclick="deleteAdminForm(${f.id})" title="Smazat tuto databázi a její formulář">
              🗑️ Smazat
            </button>
          ` : ''}
        </td>
      </tr>
    `;
  }).join('');
}

function openRenameFormBox(formId) {
  const f = adminForms.find((x) => x.id === Number(formId));
  if (!f) return;
  document.getElementById('renameFormId').value = f.id;
  document.getElementById('renameFormTitle').value = f.title || '';
  document.getElementById('renameFormSlug').value = f.slug || '';
  document.getElementById('renameFormSheetTab').value = f.sheet_tab || '';
  const box = document.getElementById('renameFormBox');
  if (box) box.style.display = 'block';
  document.getElementById('renameFormTitle')?.focus();
}

function closeRenameFormBox() {
  const box = document.getElementById('renameFormBox');
  if (box) box.style.display = 'none';
}

async function submitRenameForm() {
  const id = Number(document.getElementById('renameFormId').value);
  const title = document.getElementById('renameFormTitle').value.trim();
  const slug = document.getElementById('renameFormSlug').value.trim();
  const sheetTab = document.getElementById('renameFormSheetTab').value.trim();
  if (!id || !title || !slug || !sheetTab) {
    showActionToast('Vyplňte název, URL kód i list v Sheets', 'error');
    return;
  }
  try {
    const res = await apiFetch(`/api/admin/forms/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ title, slug, sheetTab }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Chyba při přejmenování databáze');
    closeRenameFormBox();
    await loadAdminForms();
    showActionToast(`Databáze „${data.form.title}“ upravena`);
  } catch (err) {
    showActionToast(err.message, 'error');
  }
}

async function deleteAdminForm(formId) {
  const f = adminForms.find((x) => x.id === Number(formId));
  if (!f) return;
  const cnt = f.registration_count ?? f.reg_count ?? 0;
  if (!confirm(`Opravdu chcete trvale smazat databázi a formulář „${f.title}“ (#${f.id}) včetně jejích ${cnt} registrací?`)) {
    return;
  }
  try {
    const res = await apiFetch(`/api/admin/forms/${f.id}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Chyba při mazání databáze');
    if (currentFormId === f.id) {
      currentFormId = 1;
    }
    closeRenameFormBox();
    await loadAdminForms();
    if (getUserPermissionsFlags().accessAdmin && adminWorkspaceLoaded) {
      await loadRegistrations();
    }
    showActionToast(`Databáze „${f.title}“ byla smazána`);
  } catch (err) {
    showActionToast(err.message, 'error');
  }
}

async function selectFormFromManager(formId) {
  currentFormId = formId;
  updateAdminState({ currentFormId });
  const select = document.getElementById('adminFormSelect');
  if (select) select.value = formId;
  closeFormsManagerModal();
  const wasLoaded = adminWorkspaceLoaded;
  const opened = await openAdminWorkspace();
  if (opened && wasLoaded) {
    currentPage = 1;
    await loadRegistrations();
  }
  showActionToast('Databáze přepnuta');
}

// About dialog helpers imported from ./admin/core/index.js

// ------------------------------------------------ Registrations Grid ----
function onSearchInput() {
  clearTimeout(searchDebounce);
  searchDebounce = setTimeout(() => {
    currentPage = 1;
    loadRegistrations();
  }, 250);
}

function clearSearch() {
  const sInput = document.getElementById('searchInput');
  if (sInput) sInput.value = '';
  currentPage = 1;
  loadRegistrations();
  showActionToast('Hledání vymazáno');
}

async function loadRegistrations(isManualRefresh = false) {
  const statusEl = document.getElementById('adminStatusText');
  const tableContainer = document.getElementById('tableContainer');

  if (isManualRefresh) {
    if (statusEl) statusEl.textContent = '⏳ Obnovuji data z databáze a synchronizuji...';
  } else {
    if (statusEl) statusEl.textContent = 'Načítám registrace...';
  }

  const qInput = document.getElementById('searchInput');
  const q = qInput ? qInput.value.trim() : '';
  const colsParam = selectedColumns.join(',');
  const formParam = currentFormId ? `&formId=${currentFormId}` : '';
  const filtersParam = encodeURIComponent(JSON.stringify(getActiveFiltersPayload()));
  const syncParam = isManualRefresh ? '&sync=1' : '';

  const url = `/api/admin/registrations?page=${currentPage}&pageSize=${currentPageSize}&sort=${currentSort}&dir=${currentDir}&q=${encodeURIComponent(q)}&columns=${encodeURIComponent(colsParam)}&filters=${filtersParam}${formParam}${syncParam}`;

  try {
    const res = await apiFetch(url);
    if (!res.ok) {
      let errMsg = `Server vrátil chybu (${res.status})`;
      try {
        const errBody = await res.json();
        if (errBody?.error) errMsg = errBody.error;
      } catch {}
      throw new Error(errMsg);
    }
    const data = await res.json();

    currentRegistrations = data.rows || [];
    lastTotalMatchedRows = data.total || 0;
    currentPage = data.page;
    totalPages = data.pages;

    // Aktualizace počtů pro poštovní modul
    const filteredWithEmailCount = (currentRegistrations || []).filter((r) => r.email && r.email.trim()).length;
    const targetFilteredEl = document.getElementById('emailTargetFilteredCount');
    if (targetFilteredEl) targetFilteredEl.textContent = filteredWithEmailCount;
    const targetAllEl = document.getElementById('emailTargetAllCount');
    if (targetAllEl) targetAllEl.textContent = data.grandTotal || data.total || 0;

    updateAdminState({
      currentRegistrations,
      lastTotalMatchedRows,
      grandTotalRows: data.grandTotal || data.total || 0,
      currentFormId,
      columnFilters: getActiveFiltersPayload(),
      selectedRegistrationIds
    });
    updateLiveMailRecipientTargets();

    lastRenderedCols = data.columns || [];
    syncTableSwitchesUI();
    renderTableHeaders(data.columns);
    renderTableRows(data.rows, data.columns);
    renderActiveColumnFiltersBar();
    updateVisibleColBadge();

    const infoEl = document.getElementById('tableInfoText');
    if (infoEl) {
      infoEl.textContent = `Zobrazeno ${data.rows.length} z celkem ${data.total} nalezených registrací (celkem v databázi: ${data.grandTotal})`;
    }
    const pageNumEl = document.getElementById('pageNumberText');
    if (pageNumEl) pageNumEl.textContent = `${data.page} / ${data.pages}`;

    const prevBtn = document.getElementById('prevPageBtn');
    if (prevBtn) prevBtn.disabled = data.page <= 1;

    const nextBtn = document.getElementById('nextPageBtn');
    if (nextBtn) nextBtn.disabled = data.page >= data.pages;

    const timeStr = new Date().toLocaleTimeString('cs-CZ');
    if (isManualRefresh) {
      if (statusEl) statusEl.textContent = `✔ Data byla úspěšně obnovena z databáze (${data.rows.length} zobrazeno, celkem ${data.grandTotal}) v ${timeStr}.`;
      if (tableContainer) {
        tableContainer.classList.add('flash-refresh');
        setTimeout(() => tableContainer.classList.remove('flash-refresh'), 900);
      }
      showActionToast('Data aktualizována');
    } else {
      if (statusEl) statusEl.textContent = `Připraven. Zobrazeno ${data.rows.length} řádků v ${timeStr}.`;
    }
  } catch (err) {
    if (statusEl) statusEl.textContent = 'Chyba načítání: ' + err.message;
  }
}

function getNotesAnchorCol(cols) {
  if (!Array.isArray(cols) || !cols.length) return null;
  if (cols.includes('last_name')) return 'last_name';
  if (cols.includes('first_name')) return 'first_name';
  return cols[0];
}

function showRegistrationHoverTooltip(event, recordId, kind) {
  const rec = (currentRegistrations || []).find((r) => Number(r.id) === Number(recordId));
  if (!rec) return;
  const canEdit = Boolean(currentUser?.permissions?.canEdit || currentUser?.permissions?.superadmin);
  const html = kind === 'email'
    ? buildEmailHoverTooltipHtml(rec)
    : kind === 'live-mail'
      ? buildLiveMailHoverTooltipHtml(rec)
      : buildNoteHoverTooltipHtml(rec.internal_note ?? '', canEdit);
  showWinHoverTooltip(html, event);
}

function moveRegistrationHoverTooltip(event) {
  moveWinHoverTooltip(event);
}

function renderTableHeaders(cols) {
  const thead = document.getElementById('tableHead');
  if (!thead) return;
  const colsToShow = [{ key: 'id', label: 'ID' }, ...cols.map((k) => allMetaColumns.find((c) => c.key === k) || { key: k, label: k })];
  const canEdit = !!currentUser?.permissions?.canEdit || !!currentUser?.permissions?.superadmin;
  const canDelete = !!currentUser?.permissions?.canDelete || !!currentUser?.permissions?.superadmin;
  const canSeeEmail = Boolean(currentUser?.permissions?.canEmail || currentUser?.permissions?.superadmin);
  const canSeeLiveMail = Boolean(currentUser?.permissions?.canLiveMail || currentUser?.permissions?.superadmin);
  const showActionsCol = canEdit || canDelete;
  const showNotesCol = Boolean(tableSwitches.showNotes);
  const showEmailCol = Boolean(tableSwitches.showEmails) && canSeeEmail;
  const showLiveMailCol = Boolean(tableSwitches.showLiveMail) && canSeeLiveMail;
  const anchorCol = getNotesAnchorCol(cols);

  const headerCells = colsToShow.map((c) => {
    const baseTh = `
      <th data-sort-key="${c.key}" onclick="changeSort('${c.key}')">
        ${escapeHtml(c.label)} ${currentSort === c.key ? (currentDir === 'asc' ? '▲' : '▼') : ''}
      </th>
    `;
    if (anchorCol && c.key === anchorCol) {
      const notesTh = showNotesCol
        ? `<th style="min-width: 150px;">💬 Poznámka</th>`
        : '';
      const emailTh = showEmailCol
        ? `<th style="width: 78px; text-align: center;">✉️ Pošta</th>`
        : '';
      const liveMailTh = showLiveMailCol
        ? `<th style="width: 78px; text-align: center;">📡 Live</th>`
        : '';
      return `${baseTh}${notesTh}${emailTh}${liveMailTh}`;
    }
    return baseTh;
  }).join('');

  const trailingNotesTh = showNotesCol && !anchorCol
    ? `<th style="min-width: 150px;">💬 Poznámka</th>`
    : '';
  const trailingEmailTh = showEmailCol && !anchorCol
    ? `<th style="width: 78px; text-align: center;">✉️ Pošta</th>`
    : '';
  const trailingLiveMailTh = showLiveMailCol && !anchorCol
    ? `<th style="width: 78px; text-align: center;">📡 Live</th>`
    : '';

  thead.innerHTML = `
    <tr>
      <th class="row-select-cell" style="width: 28px; text-align: center; padding: 2px;">
        <input type="checkbox" id="selectAllRowsCheckbox" onchange="toggleSelectAllVisibleRows(this.checked)">
      </th>
      ${headerCells}
      ${trailingNotesTh}
      ${trailingEmailTh}
      ${trailingLiveMailTh}
      ${showActionsCol ? `<th style="width: 140px; text-align: center;">Akce</th>` : ''}
    </tr>
  `;
}

function renderTableRows(rows, cols) {
  const tbody = document.getElementById('tableBody');
  if (!tbody) return;
  const canEdit = !!currentUser?.permissions?.canEdit || !!currentUser?.permissions?.superadmin;
  const canDelete = !!currentUser?.permissions?.canDelete || !!currentUser?.permissions?.superadmin;
  const canSeeEmail = Boolean(currentUser?.permissions?.canEmail || currentUser?.permissions?.superadmin);
  const canSeeLiveMail = Boolean(currentUser?.permissions?.canLiveMail || currentUser?.permissions?.superadmin);
  const showActionsCol = canEdit || canDelete;
  const showNotesCol = Boolean(tableSwitches.showNotes);
  const showEmailCol = Boolean(tableSwitches.showEmails) && canSeeEmail;
  const showLiveMailCol = Boolean(tableSwitches.showLiveMail) && canSeeLiveMail;
  const showPayColors = Boolean(tableSwitches.paymentColors) && availableColumns.includes('payment_status');
  const anchorCol = getNotesAnchorCol(cols);

  const displayRows = onlySelectedFilterActive
    ? (rows || []).filter((r) => selectedRegistrationIds.has(r.id))
    : (rows || []);

  if (!displayRows.length) {
    const emptyMsg = onlySelectedFilterActive
      ? '🔍 Žádní ručně vybraní účastníci k zobrazení.'
      : '🔍 Žádné registrace neodpovídají zadanému filtru.';
    const extraCols = (showActionsCol ? 3 : 2) + (showNotesCol ? 1 : 0) + (showEmailCol ? 1 : 0) + (showLiveMailCol ? 1 : 0);
    tbody.innerHTML = `<tr><td colspan="${cols.length + extraCols}" style="text-align: center; padding: 24px; color: #666; font-size: 13px;">${emptyMsg}</td></tr>`;
    updateManualSelectionUI();
    return;
  }

  tbody.innerHTML = displayRows.map((r, idx) => {
    const isChecked = selectedRegistrationIds.has(r.id);
    const noteText = String(r.internal_note ?? '').trim();
    const rowClasses = [];
    if (isChecked) rowClasses.push('row-selected');
    if (showPayColors && r.payment_color) {
      rowClasses.push(`row-pay-${r.payment_color}`);
    }

    const renderNoteCell = () => {
      const noteDisplay = noteText
        ? escapeHtml(noteText)
        : (canEdit ? '<span class="note-col-empty">+ Přidat poznámku…</span>' : '<span class="note-col-empty">—</span>');
      return `
        <td class="note-col-cell"
            data-note-cell="1"
            data-win-tooltip="note"
            onmouseenter="showRegistrationHoverTooltip(event, ${r.id}, 'note')"
            onmousemove="moveRegistrationHoverTooltip(event)"
            onmouseleave="hideWinHoverTooltip()"
            onclick="event.stopPropagation(); hideWinHoverTooltip(); openInternalNoteModal(${r.id})">
          ${noteDisplay}
        </td>
      `;
    };

    const renderEmailCell = () => {
      const count = Number(r.email_count || 0);
      return `
        <td class="email-col-cell" data-email-cell="1" onclick="event.stopPropagation()">
          <button type="button"
                  class="email-count-badge ${count > 0 ? 'has-emails' : ''}"
                  data-win-tooltip="email"
                  onmouseenter="showRegistrationHoverTooltip(event, ${r.id}, 'email')"
                  onmousemove="moveRegistrationHoverTooltip(event)"
                  onmouseleave="hideWinHoverTooltip()"
                  onclick="hideWinHoverTooltip(); openRecordEditModal(${r.id}, 'modal-sec-notes-mail')">
            ✉️ ${count}
          </button>
        </td>
      `;
    };

    const renderLiveMailCell = () => {
      const count = Number(r.live_mail_count || 0);
      return `
        <td class="email-col-cell" data-live-mail-cell="1" onclick="event.stopPropagation()">
          <button type="button"
                  class="live-mail-count-badge ${count > 0 ? 'has-live-mail' : ''}"
                  data-win-tooltip="live-mail"
                  onmouseenter="showRegistrationHoverTooltip(event, ${r.id}, 'live-mail')"
                  onmousemove="moveRegistrationHoverTooltip(event)"
                  onmouseleave="hideWinHoverTooltip()"
                  onclick="hideWinHoverTooltip(); openRecordEditModal(${r.id}, 'modal-sec-notes-mail')">
            📡 ${count}
          </button>
        </td>
      `;
    };

    const dataCells = cols.map((key) => {
      const meta = allMetaColumns.find((c) => c.key === key);
      const isReadonly = meta?.readonly;
      const isEditable = canEdit && !isReadonly;
      const val = r[key] ?? '';
      let inlineNoteBadge = '';
      if (!showNotesCol && anchorCol && key === anchorCol) {
        if (noteText) {
          inlineNoteBadge = `<button type="button" class="note-inline-btn" data-win-tooltip="note" onmouseenter="showRegistrationHoverTooltip(event, ${r.id}, 'note')" onmousemove="moveRegistrationHoverTooltip(event)" onmouseleave="hideWinHoverTooltip()" onclick="event.stopPropagation(); hideWinHoverTooltip(); openInternalNoteModal(${r.id})">💬</button>`;
        } else if (canEdit) {
          inlineNoteBadge = `<button type="button" class="note-add-btn" data-win-tooltip="note" onmouseenter="showRegistrationHoverTooltip(event, ${r.id}, 'note')" onmousemove="moveRegistrationHoverTooltip(event)" onmouseleave="hideWinHoverTooltip()" onclick="event.stopPropagation(); hideWinHoverTooltip(); openInternalNoteModal(${r.id})">+💬</button>`;
        }
      }
      const cellHtml = `
        <td class="${isEditable ? 'cell-editable' : ''}"
            data-field="${key}"
            data-raw-val="${escapeHtml(String(val))}">
          ${formatCellValue(key, val)}${inlineNoteBadge}
        </td>
      `;
      if (anchorCol && key === anchorCol) {
        return `${cellHtml}${showNotesCol ? renderNoteCell() : ''}${showEmailCol ? renderEmailCell() : ''}${showLiveMailCol ? renderLiveMailCell() : ''}`;
      }
      return cellHtml;
    }).join('');

    const trailingNoteCell = showNotesCol && !anchorCol ? renderNoteCell() : '';
    const trailingEmailCell = showEmailCol && !anchorCol ? renderEmailCell() : '';
    const trailingLiveMailCell = showLiveMailCol && !anchorCol ? renderLiveMailCell() : '';

    return `
      <tr id="row-${r.id}" data-id="${r.id}" class="${rowClasses.join(' ')}">
        <td class="row-select-cell" style="text-align: center; width: 28px; padding: 2px;" onclick="event.stopPropagation()">
          <input type="checkbox" class="row-select-checkbox" data-id="${r.id}" data-index="${idx}" ${isChecked ? 'checked' : ''} onchange="toggleRowSelection(${r.id}, this.checked, event)">
        </td>
        <td style="font-weight: bold; background: #f4f4f4; text-align: center;">${r.seq_id || r.id}</td>
        ${dataCells}
        ${trailingNoteCell}
        ${trailingEmailCell}
        ${trailingLiveMailCell}
        ${showActionsCol ? `
          <td style="text-align: center; white-space: nowrap;">
            ${canEdit ? `
              <button class="win-btn" style="padding: 1px 6px; font-size: 11px;" data-action="edit-record" data-id="${r.id}" title="Otevřít celou registraci ve formuláři a upravit">
                📝 Upravit
              </button>
            ` : ''}
            ${canDelete ? `
              <button class="win-btn" style="padding: 1px 5px; font-size: 11px; margin-left: 2px;" data-action="delete-record" data-id="${r.id}" title="Smazat registraci (lze kdykoliv vrátit v Audit logu)">
                ❌
              </button>
            ` : ''}
          </td>
        ` : ''}
      </tr>
    `;
  }).join('');

  updateManualSelectionUI();
}

function toggleRowSelection(id, isChecked, event) {
  const row = document.getElementById(`row-${id}`);

  // Shift-click pro výběr rozsahu
  if (event && event.shiftKey && lastCheckedIndex !== null) {
    const checkboxes = Array.from(document.querySelectorAll('.row-select-checkbox'));
    const currentIndex = checkboxes.findIndex((cb) => Number(cb.dataset.id) === Number(id));
    if (currentIndex !== -1) {
      const start = Math.min(lastCheckedIndex, currentIndex);
      const end = Math.max(lastCheckedIndex, currentIndex);
      for (let i = start; i <= end; i++) {
        const targetCb = checkboxes[i];
        const targetId = Number(targetCb.dataset.id);
        if (isChecked) {
          selectedRegistrationIds.add(targetId);
          targetCb.checked = true;
          document.getElementById(`row-${targetId}`)?.classList.add('row-selected');
        } else {
          selectedRegistrationIds.delete(targetId);
          targetCb.checked = false;
          document.getElementById(`row-${targetId}`)?.classList.remove('row-selected');
        }
      }
      updateManualSelectionUI();
      return;
    }
  }

  const checkboxes = Array.from(document.querySelectorAll('.row-select-checkbox'));
  const foundIdx = checkboxes.findIndex((cb) => Number(cb.dataset.id) === Number(id));
  if (foundIdx !== -1) lastCheckedIndex = foundIdx;

  if (isChecked) {
    selectedRegistrationIds.add(Number(id));
    row?.classList.add('row-selected');
  } else {
    selectedRegistrationIds.delete(Number(id));
    row?.classList.remove('row-selected');
  }

  updateManualSelectionUI();
}

function toggleSelectAllVisibleRows(isChecked) {
  const checkboxes = document.querySelectorAll('.row-select-checkbox');
  checkboxes.forEach((cb) => {
    const id = Number(cb.dataset.id);
    cb.checked = isChecked;
    const row = document.getElementById(`row-${id}`);
    if (isChecked) {
      selectedRegistrationIds.add(id);
      row?.classList.add('row-selected');
    } else {
      selectedRegistrationIds.delete(id);
      row?.classList.remove('row-selected');
    }
  });

  updateManualSelectionUI();
}

function clearManualSelection() {
  selectedRegistrationIds.clear();
  onlySelectedFilterActive = false;
  const toggleBtn = document.getElementById('btnToggleOnlySelected');
  if (toggleBtn) {
    toggleBtn.textContent = '👁️ Zobrazit jen vybrané';
    toggleBtn.classList.remove('btn-default');
  }
  document.querySelectorAll('.row-select-checkbox').forEach((cb) => (cb.checked = false));
  document.querySelectorAll('.win-table tbody tr.row-selected').forEach((tr) => tr.classList.remove('row-selected'));
  const selectAll = document.getElementById('selectAllRowsCheckbox');
  if (selectAll) {
    selectAll.checked = false;
    selectAll.indeterminate = false;
  }
  updateManualSelectionUI();
  if (currentRegistrations && currentRegistrations.length) {
    renderTableRows(currentRegistrations, selectedColumns);
  }
  showActionToast('Výběr řádků byl zrušen');
}

function toggleOnlySelectedFilter() {
  if (!onlySelectedFilterActive && selectedRegistrationIds.size === 0) {
    showActionToast('Nejprve zaškrtněte alespoň jednoho účastníka', 'error');
    return;
  }

  onlySelectedFilterActive = !onlySelectedFilterActive;
  const toggleBtn = document.getElementById('btnToggleOnlySelected');
  if (toggleBtn) {
    if (onlySelectedFilterActive) {
      toggleBtn.textContent = '👁️ Zobrazit všechny';
      toggleBtn.classList.add('btn-default');
    } else {
      toggleBtn.textContent = '👁️ Zobrazit jen vybrané';
      toggleBtn.classList.remove('btn-default');
    }
  }

  renderTableRows(currentRegistrations, selectedColumns);
}

function updateManualSelectionUI() {
  const count = selectedRegistrationIds.size;
  const countEl = document.getElementById('manualSelectedCount');
  if (countEl) countEl.textContent = count;

  document.querySelectorAll('.manualSelectedCountText').forEach((el) => {
    el.textContent = count;
  });

  const bar = document.getElementById('manualSelectionBar');
  if (bar) {
    bar.style.display = count > 0 ? 'flex' : 'none';
  }

  // Modulární oprávnění pro zobrazení akčních tlačítek nad vybranými účastníky
  const perms = currentUser?.permissions || {};
  const isSuper = !!perms.superadmin;
  const canDelete = isSuper || !!perms.canDelete;
  const canExport = isSuper || !!perms.canExport;
  const canEmail = isSuper || !!perms.canEmail;
  const canLiveMail = isSuper || !!perms.canLiveMail;

  const btnDelete = document.getElementById('btnDeleteSelected');
  if (btnDelete) btnDelete.style.display = canDelete ? 'inline-block' : 'none';

  const btnCsv = document.getElementById('btnExportSelectedCsv');
  if (btnCsv) btnCsv.style.display = canExport ? 'inline-block' : 'none';

  const btnXlsx = document.getElementById('btnExportSelectedXlsx');
  if (btnXlsx) btnXlsx.style.display = canExport ? 'inline-block' : 'none';

  const btnMail = document.getElementById('btnMailSelected');
  if (btnMail) btnMail.style.display = canEmail ? 'inline-block' : 'none';

  const btnLiveMail = document.getElementById('btnLiveMailSelected');
  if (btnLiveMail) btnLiveMail.style.display = canLiveMail ? 'inline-block' : 'none';

  // Update target radio count in Pošta & Pošta Live
  const emailSelectedCountEl = document.getElementById('emailTargetSelectedCount');
  if (emailSelectedCountEl) {
    emailSelectedCountEl.textContent = count;
  }
  updateAdminState({ selectedRegistrationIds });
  updateLiveMailRecipientTargets();

  // Update selectAll checkbox state
  const visibleCheckboxes = Array.from(document.querySelectorAll('.row-select-checkbox'));
  const selectAll = document.getElementById('selectAllRowsCheckbox');
  if (selectAll && visibleCheckboxes.length > 0) {
    const checkedVisible = visibleCheckboxes.filter((cb) => cb.checked).length;
    if (checkedVisible === 0) {
      selectAll.checked = false;
      selectAll.indeterminate = false;
    } else if (checkedVisible === visibleCheckboxes.length) {
      selectAll.checked = true;
      selectAll.indeterminate = false;
    } else {
      selectAll.checked = false;
      selectAll.indeterminate = true;
    }
  }
}

function openMailForSelected() {
  const canEmail = !!currentUser?.permissions?.superadmin || !!currentUser?.permissions?.canEmail;
  if (!canEmail) {
    showActionToast('Nemáte oprávnění k odesílání pošty', 'error');
    return;
  }

  if (selectedRegistrationIds.size === 0) {
    showActionToast('Nejprve vyberte alespoň jednoho účastníka', 'error');
    return;
  }

  switchToTab('email');
  const radio = document.getElementById('emailTargetModeSelected');
  if (radio) {
    radio.checked = true;
    updateEmailRecipientTargets();
  }
  renderEmailPreview();
  showActionToast(`Pošta nastavena pro ${selectedRegistrationIds.size} ručně vybraných účastníků`);
}

function exportSelectedData(format) {
  const canExport = !!currentUser?.permissions?.superadmin || !!currentUser?.permissions?.canExport;
  if (!canExport) {
    showActionToast('Nemáte oprávnění k exportu dat', 'error');
    return;
  }

  if (selectedRegistrationIds.size === 0) {
    showActionToast('Nejprve vyberte alespoň jednoho účastníka', 'error');
    return;
  }

  const ids = Array.from(selectedRegistrationIds).join(',');
  const cols = selectedColumns.join(',');
  const url = `/api/admin/export?format=${format}&ids=${encodeURIComponent(ids)}&columns=${encodeURIComponent(cols)}&sort=${currentSort}&dir=${currentDir}`;

  showActionToast(`Exportuji ${selectedRegistrationIds.size} vybraných do ${format.toUpperCase()}...`);
  const a = document.createElement('a');
  a.href = url;
  a.download = `registrace_vyber_${new Date().toISOString().slice(0, 10)}.${format}`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

async function deleteSelectedRegistrations() {
  const canDelete = !!currentUser?.permissions?.superadmin || !!currentUser?.permissions?.canDelete;
  if (!canDelete) {
    showActionToast('Nemáte oprávnění k mazání registrací', 'error');
    return;
  }

  if (selectedRegistrationIds.size === 0) {
    showActionToast('Nejprve vyberte účastníky ke smazání', 'error');
    return;
  }

  const count = selectedRegistrationIds.size;
  const ids = Array.from(selectedRegistrationIds);

  try {
    const res = await apiFetch('/api/admin/registrations/batch-delete', {
      method: 'POST',
      body: JSON.stringify({ ids })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Chyba při mazání registrací');

    clearManualSelection();
    await loadRegistrations(true);
    showActionToast(`Smazáno ${data.count || count} účastníků (lze vrátit v Audit logu)`);
  } catch (err) {
    showActionToast('Chyba mazání: ' + err.message, 'error');
  }
}

function formatCellValue(key, val) {
  if (val === null || val === undefined || val === '') return '<span style="color:#aaa;">—</span>';
  if (val === 'Ano') return '<span class="badge-tag badge-green">Ano</span>';
  if (val === 'Ne') return '<span class="badge-tag badge-red">Ne</span>';
  return escapeHtml(String(val));
}

function changeSort(colKey) {
  if (currentSort === colKey) {
    currentDir = currentDir === 'asc' ? 'desc' : 'asc';
  } else {
    currentSort = colKey;
    currentDir = 'asc';
  }
  loadRegistrations();
}

function changePageSize(size) {
  currentPageSize = size === 'all' ? 'all' : (Number(size) || 50);
  currentPage = 1;
  loadRegistrations();
}

function prevPage() {
  if (currentPage > 1) {
    currentPage--;
    loadRegistrations();
  }
}

function nextPage() {
  if (currentPage < totalPages) {
    currentPage++;
    loadRegistrations();
  }
}

// ------------------------------------------------ Fast Cell Edit Mode ----
function toggleFastEditMode() {
  if (!currentUser?.permissions?.canEdit && !currentUser?.permissions?.superadmin) {
    showActionToast('Nemáte oprávnění k úpravě buněk', 'error');
    return;
  }
  fastCellEditActive = !fastCellEditActive;
  const btn = document.getElementById('toggleFastEditBtn');
  const btnText = document.getElementById('fastEditStatusText');
  const tableContainer = document.getElementById('tableContainer');

  if (btnText) btnText.textContent = fastCellEditActive ? 'ZAP' : 'VYP';

  if (btn) {
    if (fastCellEditActive) {
      btn.classList.add('btn-fast-edit-active');
    } else {
      btn.classList.remove('btn-fast-edit-active');
    }
  }

  if (tableContainer) {
    const stEl = document.getElementById('adminStatusText');
    if (fastCellEditActive) {
      tableContainer.classList.add('edit-mode-active');
      if (stEl) stEl.textContent = '✏️ Režim rychlých úprav buněk je AKTIVNÍ. Kliknutím na libovolnou buňku ji můžete okamžitě upravit.';
    } else {
      tableContainer.classList.remove('edit-mode-active');
      if (stEl) stEl.textContent = 'Režim rychlých úprav vypnut.';
    }
  }

  showActionToast(fastCellEditActive ? 'Rychlé úpravy: ZAP' : 'Rychlé úpravy: VYP');

  // Update tooltips on existing cells
  document.querySelectorAll('#dataTable td.cell-editable').forEach((td) => {
    td.title = fastCellEditActive ? 'Kliknutím upravíte buňku' : '';
  });
}

// Inline Cell Editor
function startInlineEdit(id, field, tdElement) {
  // Strictly require Fast Edit Mode to be ON and user to have edit permission
  if (!fastCellEditActive) return;
  if (!currentUser?.permissions?.canEdit && !currentUser?.permissions?.superadmin) return;
  if (!tdElement || tdElement.querySelector('input') || tdElement.querySelector('select')) return;

  const rec = currentRegistrations.find((r) => r.id === id);
  const currentVal = rec ? (rec[field] ?? '') : (tdElement.dataset.rawVal || tdElement.textContent.trim());

  const meta = allMetaColumns.find((c) => c.key === field);

  // If boolean field, provide quick select or toggle
  let input;
  if (meta && meta.type === 'bool') {
    input = document.createElement('select');
    input.className = 'win-select inline-edit-input';
    input.innerHTML = `
      <option value="Ano" ${currentVal === 'Ano' ? 'selected' : ''}>Ano</option>
      <option value="Ne" ${currentVal === 'Ne' ? 'selected' : ''}>Ne</option>
    `;
  } else if (meta && meta.options && meta.options.length) {
    input = document.createElement('select');
    input.className = 'win-select inline-edit-input';
    input.innerHTML = meta.options.map((opt) => `
      <option value="${escapeHtml(opt)}" ${currentVal === opt ? 'selected' : ''}>${escapeHtml(opt)}</option>
    `).join('');
  } else {
    input = document.createElement('input');
    input.type = meta?.type === 'date' ? 'date' : 'text';
    input.className = 'inline-edit-input';
    input.value = currentVal;
  }

  let saved = false;
  const save = async () => {
    if (saved) return;
    saved = true;
    const newVal = input.value.trim();
    if (newVal === currentVal) {
      tdElement.innerHTML = formatCellValue(field, currentVal);
      tdElement.dataset.rawVal = currentVal;
      return;
    }
    try {
      const res = await apiFetch(`/api/admin/registrations/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ field, value: newVal }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Chyba ukládání');
      if (rec) rec[field] = data.value;
      tdElement.innerHTML = formatCellValue(field, data.value);
      tdElement.dataset.rawVal = data.value;
      const stEl = document.getElementById('adminStatusText');
      if (stEl) stEl.textContent = `💾 Uloženo ID #${id}: ${field} = „${data.value}“ (odesláno do Google Sheets)`;
      showActionToast(`Buňka uložena: ${data.value}`);
    } catch (err) {
      showActionToast('Chyba při ukládání: ' + err.message, 'error');
      tdElement.innerHTML = formatCellValue(field, currentVal);
      tdElement.dataset.rawVal = currentVal;
    }
  };

  input.addEventListener('blur', save);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      input.blur();
    }
    if (e.key === 'Escape') {
      saved = true;
      tdElement.innerHTML = formatCellValue(field, currentVal);
      tdElement.dataset.rawVal = currentVal;
    }
  });

  tdElement.innerHTML = '';
  tdElement.appendChild(input);
  input.focus();
  if (input.select) input.select();
}

async function deleteRow(id) {
  const rec = currentRegistrations.find((r) => r.id === id);
  const displayId = rec?.seq_id || id;
  try {
    const res = await apiFetch(`/api/admin/registrations/${id}`, { method: 'DELETE' });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Chyba při mazání');
    }
    const stEl = document.getElementById('adminStatusText');
    if (stEl) stEl.textContent = `Registrace #${displayId} byla smazána. Smazání lze kdykoliv vrátit v záložce Audit log.`;
    showActionToast(`Registrace #${displayId} smazána (lze vrátit v Audit logu)`);
    await loadAdminForms();
    await loadRegistrations();
  } catch (err) {
    showActionToast('Chyba při mazání: ' + err.message, 'error');
  }
}

// ------------------------------------------------ Column Selector & Content Filters Modal ----
function isFilterKeyPermitted(key) {
  if (key === '_payment_color') return availableColumns.includes('payment_status');
  if (key === '_email_history') return Boolean(currentUser?.permissions?.canEmail || currentUser?.permissions?.superadmin);
  if (key === '_live_mail_history') return Boolean(currentUser?.permissions?.canLiveMail || currentUser?.permissions?.superadmin);
  return availableColumns.includes(key);
}

function normalizeFiltersState(rawFilters) {
  return normalizeClientFiltersState(rawFilters, isFilterKeyPermitted);
}

function getActiveFiltersPayload(filtersSource = columnFilters) {
  return buildActiveFiltersPayload(filtersSource, isFilterKeyPermitted);
}

function formatEmailTargetLabel(val) {
  const opt = (columnDistinctValues._email_history || []).find((o) => o.value === val);
  if (opt?.label) return opt.label;
  if (val === '__any__') return 'Jakýkoliv e-mail';
  if (val.startsWith('tpl:')) return val.slice(4);
  if (val.startsWith('subj:')) return val.slice(5);
  return val;
}

function formatLiveMailTargetLabel(val) {
  const opt = (columnDistinctValues._live_mail_history || []).find((o) => o.value === val);
  if (opt?.label) return opt.label;
  if (val === '__any__') return 'Jakákoliv Live zpráva';
  if (val.startsWith('tpl:')) return val.slice(4);
  if (val.startsWith('subj:')) return val.slice(5);
  return val;
}

function getColFilterSummary(key, filtersSource = columnFilters) {
  const f = filtersSource?.[key];
  if (!f) return '';
  const colMeta = allMetaColumns.find((c) => c.key === key) || null;
  const filterMeta = columnFilterMeta[key] || null;
  return formatClientFilterSummary(key, f, {
    colMeta,
    filterMeta,
    paymentColorLabels: PAYMENT_COLOR_LABEL_MAP,
    formatEmailTargetLabel,
    formatLiveMailTargetLabel,
  });
}

function renderActiveColumnFiltersBar() {
  const bar = document.getElementById('activeColumnFiltersBar');
  if (!bar) return;
  const active = getActiveFiltersPayload(columnFilters);
  const keys = Object.keys(active);
  if (!keys.length) {
    bar.style.display = 'none';
    bar.innerHTML = '';
    return;
  }

  bar.style.display = 'flex';
  bar.innerHTML = `
    <span style="font-weight: bold; color: #000080;">🔍 Aktivní filtry sloupců:</span>
    ${keys.map((key) => {
      const isSpecialVirtual = key === '_payment_color' || key === '_email_history' || key === '_live_mail_history';
      const meta = key === '_payment_color'
        ? { key, label: '🎨 Platby' }
        : key === '_email_history'
          ? { key, label: '✉️ Pošta' }
          : key === '_live_mail_history'
            ? { key, label: '📡 Pošta Live' }
            : (allMetaColumns.find((c) => c.key === key) || { key, label: key });
      const sum = getColFilterSummary(key, active);
      const isHiddenCol = !isSpecialVirtual && !selectedColumns.includes(key);
      return `
        <span style="display: inline-flex; align-items: center; gap: 4px; background: #fff; border: 1px solid #000080; padding: 1px 6px;">
          <b>${escapeHtml(meta.label)}${isHiddenCol ? ' <span style="color:#666;font-weight:normal;">(skrytý)</span>' : ''}:</b>
          <span>${escapeHtml(sum)}</span>
          <button type="button" class="win-btn" style="padding: 0 4px; font-size: 10px; line-height: 1.2;" onclick="removeSingleColumnFilter('${key}')" title="Zrušit filtr tohoto sloupce">×</button>
        </span>
      `;
    }).join('')}
    <button type="button" class="win-btn" style="padding: 1px 6px; font-size: 10px; margin-left: auto;" onclick="clearAllColumnFilters()">🧹 Zrušit všechny filtry</button>
  `;
}

function removeSingleColumnFilter(key) {
  delete columnFilters[key];
  currentPage = 1;
  updateVisibleColBadge();
  renderActiveColumnFiltersBar();
  loadRegistrations();
  showActionToast('Filtr sloupce odebrán');
}

function clearAllColumnFilters() {
  columnFilters = {};
  currentPage = 1;
  updateVisibleColBadge();
  renderActiveColumnFiltersBar();
  loadRegistrations();
  showActionToast('Všechny filtry sloupců vymazány');
}

async function openColumnSelectorModal() {
  draftSelectedColumns = [...selectedColumns];
  draftColumnFilters = JSON.parse(JSON.stringify(getActiveFiltersPayload(columnFilters)));
  expandedFilterColKey = null;

  document.getElementById('colModalBackdrop').style.display = 'flex';
  renderColumnSelectorChecklist();

  try {
    const formParam = currentFormId ? `?formId=${currentFormId}` : '';
    const res = await apiFetch(`/api/admin/column-values${formParam}`);
    if (res.ok) {
      columnDistinctValues = await res.json();
      columnFilterMeta = columnDistinctValues._meta || {};
      renderColumnSelectorChecklist();
    }
  } catch (err) {
    console.warn('Could not load column distinct values:', err);
  }
}

function closeColumnSelectorModal() {
  document.getElementById('colModalBackdrop').style.display = 'none';
}

function renderColumnSelectorChecklist() {
  const checklist = document.getElementById('colChecklistModal');
  if (!checklist) return;

  let paymentColorSectionHtml = '';
  if (availableColumns.includes('payment_status')) {
    const colorCounts = Object.fromEntries(
      (columnDistinctValues._payment_color || []).map((item) => [item.value, item.count])
    );
    const curPayFilter = draftColumnFilters._payment_color || { values: [], text: '' };
    const selectedColors = new Set(curPayFilter.values || []);
    const hasPayFilter = selectedColors.size > 0;
    paymentColorSectionHtml = `
      <div id="colFilterPaymentColorSection" style="border: 1px solid ${hasPayFilter ? '#000080' : '#b5a040'}; background: ${hasPayFilter ? '#f0f6ff' : '#fffbe6'}; padding: 6px 8px; margin-bottom: 4px;">
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 5px;">
          <span style="font-size: 11px; font-weight: bold; color: #000080;">🎨 Platby</span>
          ${hasPayFilter ? `
            <button type="button" class="win-btn" style="padding: 1px 6px; font-size: 10px; color: #a00;" onclick="clearDraftColFilter('_payment_color')" title="Zrušit filtr barev plateb">× Zrušit</button>
          ` : ''}
        </div>
        <div style="display: flex; flex-wrap: wrap; gap: 8px;">
          ${PAYMENT_COLOR_OPTIONS.map((opt) => {
            const isChecked = selectedColors.has(opt.value) ? 'checked' : '';
            const count = colorCounts[opt.value] ?? 0;
            return `
              <label class="win-checkbox-label" style="font-size: 11px; cursor: pointer;">
                <input type="checkbox" class="win-checkbox" data-payment-color-filter="${opt.value}" ${isChecked} onchange="onToggleDraftColValue('_payment_color', '${opt.value}', this.checked)">
                <span>${escapeHtml(opt.label)} <span style="color:#666; font-size:10px;">(${count})</span></span>
              </label>
            `;
          }).join('')}
        </div>
      </div>
    `;
  }

  let emailHistorySectionHtml = '';
  const canSeeEmailFilter = Boolean(currentUser?.permissions?.canEmail || currentUser?.permissions?.superadmin);
  if (canSeeEmailFilter) {
    const emailOpts = Array.isArray(columnDistinctValues._email_history) ? columnDistinctValues._email_history : [];
    const curEmailFilter = draftColumnFilters._email_history || { values: [], text: '', mode: 'not_sent' };
    const selectedTargets = new Set(curEmailFilter.values || []);
    const modeVal = curEmailFilter.mode === 'sent' ? 'sent' : 'not_sent';
    const hasEmailFilter = selectedTargets.size > 0;
    emailHistorySectionHtml = `
      <div id="colFilterEmailHistorySection" style="border: 1px solid ${hasEmailFilter ? '#000080' : '#8098b8'}; background: ${hasEmailFilter ? '#f0f6ff' : '#f4f8ff'}; padding: 6px 8px; margin-bottom: 4px;">
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 5px; flex-wrap: wrap;">
          <span style="font-size: 11px; font-weight: bold; color: #000080;">✉️ Pošta</span>
          <div style="display: flex; align-items: center; gap: 4px;">
            <select id="emailHistoryFilterModeSelect" class="win-select" style="font-size: 11px; padding: 1px 4px;" onchange="onEmailHistoryFilterModeChange(this.value)">
              <option value="not_sent" ${modeVal === 'not_sent' ? 'selected' : ''}>🚫 Ještě nedostali</option>
              <option value="sent" ${modeVal === 'sent' ? 'selected' : ''}>✅ Už dostali</option>
            </select>
            ${hasEmailFilter ? `
              <button type="button" class="win-btn" style="padding: 1px 6px; font-size: 10px; color: #a00;" onclick="clearDraftColFilter('_email_history')" title="Zrušit filtr historie pošty">× Zrušit</button>
            ` : ''}
          </div>
        </div>
        <div style="display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 4px;">
          ${emailOpts.map((opt) => {
            const isChecked = selectedTargets.has(opt.value) ? 'checked' : '';
            return `
              <label class="win-checkbox-label win-checkbox-label--truncate" style="font-size: 11px; cursor: pointer;" title="${escapeHtml(opt.label)} (${opt.count})">
                <input type="checkbox" class="win-checkbox" data-email-history-filter="${escapeHtml(opt.value)}" ${isChecked} onchange="onToggleDraftColValue('_email_history', this.dataset.emailHistoryFilter, this.checked)">
                <span class="win-checkbox-text">${escapeHtml(opt.label)}</span>
                <span class="win-checkbox-count">(${opt.count})</span>
              </label>
            `;
          }).join('')}
        </div>
      </div>
    `;
  }

  let liveMailHistorySectionHtml = '';
  const canSeeLiveMailFilter = Boolean(currentUser?.permissions?.canLiveMail || currentUser?.permissions?.superadmin);
  if (canSeeLiveMailFilter) {
    const liveOpts = Array.isArray(columnDistinctValues._live_mail_history) ? columnDistinctValues._live_mail_history : [];
    const curLiveFilter = draftColumnFilters._live_mail_history || { values: [], text: '', mode: 'not_sent' };
    const selectedLiveTargets = new Set(curLiveFilter.values || []);
    const liveModeVal = curLiveFilter.mode === 'sent' ? 'sent' : 'not_sent';
    const hasLiveFilter = selectedLiveTargets.size > 0;
    liveMailHistorySectionHtml = `
      <div id="colFilterLiveMailHistorySection" style="border: 1px solid ${hasLiveFilter ? '#006080' : '#7aa5b8'}; background: ${hasLiveFilter ? '#eef9fc' : '#f3fbfd'}; padding: 6px 8px; margin-bottom: 4px;">
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 5px; flex-wrap: wrap;">
          <span style="font-size: 11px; font-weight: bold; color: #005070;">📡 Pošta Live</span>
          <div style="display: flex; align-items: center; gap: 4px;">
            <select id="liveMailHistoryFilterModeSelect" class="win-select" style="font-size: 11px; padding: 1px 4px;" onchange="onLiveMailHistoryFilterModeChange(this.value)">
              <option value="not_sent" ${liveModeVal === 'not_sent' ? 'selected' : ''}>🚫 Ještě nedostali</option>
              <option value="sent" ${liveModeVal === 'sent' ? 'selected' : ''}>✅ Už dostali</option>
            </select>
            ${hasLiveFilter ? `
              <button type="button" class="win-btn" style="padding: 1px 6px; font-size: 10px; color: #a00;" onclick="clearDraftColFilter('_live_mail_history')" title="Zrušit filtr historie Pošty Live">× Zrušit</button>
            ` : ''}
          </div>
        </div>
        <div style="display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 4px;">
          ${liveOpts.map((opt) => {
            const isChecked = selectedLiveTargets.has(opt.value) ? 'checked' : '';
            return `
              <label class="win-checkbox-label win-checkbox-label--truncate" style="font-size: 11px; cursor: pointer;" title="${escapeHtml(opt.label)} (${opt.count})">
                <input type="checkbox" class="win-checkbox" data-live-mail-history-filter="${escapeHtml(opt.value)}" ${isChecked} onchange="onToggleDraftColValue('_live_mail_history', this.dataset.liveMailHistoryFilter, this.checked)">
                <span class="win-checkbox-text">${escapeHtml(opt.label)}</span>
                <span class="win-checkbox-count">(${opt.count})</span>
              </label>
            `;
          }).join('')}
        </div>
      </div>
    `;
  }

  checklist.innerHTML = paymentColorSectionHtml + emailHistorySectionHtml + liveMailHistorySectionHtml + availableColumns.map((key) => {
    const meta = allMetaColumns.find((c) => c.key === key) || { key, label: key };
    const checked = draftSelectedColumns.includes(key) ? 'checked' : '';
    const summary = getColFilterSummary(key, draftColumnFilters);
    const hasFilter = !!summary;
    const isExpanded = expandedFilterColKey === key;

    const distinctList = columnDistinctValues[key] || [];
    const filterMeta = columnFilterMeta[key] || null;
    const curFilter = draftColumnFilters[key] || { values: [], text: '' };

    return `
      <div data-col-filter-row="${escapeHtml(key)}" style="border: 1px solid ${hasFilter ? '#000080' : '#dcdcdc'}; background: ${hasFilter ? '#f0f6ff' : '#fff'}; padding: 4px 6px;">
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px;">
          <label class="win-checkbox-label" style="font-size: 11px; flex: 1; font-weight: ${checked ? 'bold' : 'normal'};">
            <input type="checkbox" class="win-checkbox col-check-item" value="${key}" ${checked} onchange="onToggleDraftColVisible('${key}', this.checked)">
            <span>${escapeHtml(meta.label)} ${meta.sensitive ? '<span style="color:#b56500;" title="Citlivý údaj">⚠</span>' : ''}</span>
          </label>
          <div style="display: flex; align-items: center; gap: 3px;">
            <button type="button" id="colFilterBtn_${escapeHtml(key)}" class="win-btn" style="padding: 1px 6px; font-size: 10px; ${hasFilter ? 'background: #dce8ff; font-weight: bold; color: #000080;' : ''}" onclick="toggleExpandColFilter('${key}')">
              🔍 ${hasFilter ? `Filtr: ${escapeHtml(summary)}` : 'Filtr'} ${isExpanded ? '▲' : '▼'}
            </button>
            ${hasFilter ? `
              <button type="button" class="win-btn" style="padding: 1px 5px; font-size: 10px; color: #a00;" onclick="clearDraftColFilter('${key}')" title="Vymazat filtr">×</button>
            ` : ''}
          </div>
        </div>

        ${isExpanded ? renderExpandedColumnFilterPanel({ key, colMeta: meta, filterMeta, distinctList, curFilter }) : ''}
      </div>
    `;
  }).join('');

  hydrateExpandedRangeSliders(checklist, {
    draftColumnFilters,
    columnFilterMeta,
    onRangeChange: onDraftRangeChange,
  });

  updateColModalSummaryText();
}

function updateColModalSummaryText() {
  const el = document.getElementById('colModalSummaryText');
  if (!el) return;
  const activeCount = Object.keys(getActiveFiltersPayload(draftColumnFilters)).length;
  el.innerHTML = `Sloupce: <b>${draftSelectedColumns.length}</b> | Filtry: <b>${activeCount}</b>`;
}

function onToggleDraftColVisible(key, isChecked) {
  if (isChecked) {
    if (!draftSelectedColumns.includes(key)) {
      // Preserve column order from availableColumns
      draftSelectedColumns = availableColumns.filter((k) => k === key || draftSelectedColumns.includes(k));
    }
  } else {
    draftSelectedColumns = draftSelectedColumns.filter((k) => k !== key);
  }
  updateColModalSummaryText();
}

function toggleExpandColFilter(key) {
  expandedFilterColKey = expandedFilterColKey === key ? null : key;
  renderColumnSelectorChecklist();
}

function onEmailHistoryFilterModeChange(mode) {
  if (!draftColumnFilters._email_history) {
    draftColumnFilters._email_history = { values: [], text: '', mode: 'not_sent' };
  }
  draftColumnFilters._email_history.mode = mode === 'sent' ? 'sent' : 'not_sent';
  renderColumnSelectorChecklist();
}

function onLiveMailHistoryFilterModeChange(mode) {
  if (!draftColumnFilters._live_mail_history) {
    draftColumnFilters._live_mail_history = { values: [], text: '', mode: 'not_sent' };
  }
  draftColumnFilters._live_mail_history.mode = mode === 'sent' ? 'sent' : 'not_sent';
  renderColumnSelectorChecklist();
}

function onToggleDraftColValue(key, val, isChecked) {
  if (!draftColumnFilters[key]) {
    draftColumnFilters[key] = { values: [], text: '' };
  }
  const set = new Set(draftColumnFilters[key].values || []);
  if (isChecked) set.add(val);
  else set.delete(val);
  draftColumnFilters[key].values = Array.from(set);
  renderColumnSelectorChecklist();
}

function onToggleDraftChipValue(key, val) {
  if (!draftColumnFilters[key]) {
    draftColumnFilters[key] = { values: [], text: '' };
  }
  const set = new Set(draftColumnFilters[key].values || []);
  if (set.has(val)) set.delete(val);
  else set.add(val);
  draftColumnFilters[key].values = Array.from(set);
  renderColumnSelectorChecklist();
}

function onDraftColTextModeChange(key, mode) {
  if (!draftColumnFilters[key]) {
    draftColumnFilters[key] = { values: [], text: '', mode: 'contains' };
  }
  draftColumnFilters[key].mode = mode;
  if (mode === 'empty' || mode === 'not_empty') {
    draftColumnFilters[key].text = '';
  }
  renderColumnSelectorChecklist();
}

function onToggleDraftColEmpty(key, isChecked) {
  if (!draftColumnFilters[key]) {
    draftColumnFilters[key] = { values: [], text: '' };
  }
  draftColumnFilters[key].includeEmpty = Boolean(isChecked);
  renderColumnSelectorChecklist();
}

function onToggleDraftRangeMode(key, rangeMode) {
  const curMode = draftColumnFilters[key]?.rangeMode === 'age' ? 'age' : 'date';
  const nextMode = rangeMode === 'age' ? 'age' : 'date';
  if (curMode === nextMode) return;
  draftColumnFilters[key] = {
    ...(draftColumnFilters[key] || {}),
    rangeMode: nextMode,
    ranges: [],
  };
  renderColumnSelectorChecklist();
}

function onDraftRangeChange(key, patch) {
  if (!draftColumnFilters[key]) {
    draftColumnFilters[key] = {};
  }
  draftColumnFilters[key].ranges = Array.isArray(patch?.ranges) ? patch.ranges : [];
  draftColumnFilters[key].includeEmpty = Boolean(patch?.includeEmpty);

  const summary = getColFilterSummary(key, draftColumnFilters);
  const hasFilter = !!summary;
  const rowEl = document.querySelector(`[data-col-filter-row="${key}"]`);
  const btnEl = document.getElementById(`colFilterBtn_${key}`);
  const isExpanded = expandedFilterColKey === key;
  if (rowEl) {
    rowEl.style.borderColor = hasFilter ? '#000080' : '#dcdcdc';
    rowEl.style.background = hasFilter ? '#f0f6ff' : '#fff';
  }
  if (btnEl) {
    btnEl.textContent = `🔍 ${hasFilter ? `Filtr: ${summary}` : 'Filtr'} ${isExpanded ? '▲' : '▼'}`;
    btnEl.style.background = hasFilter ? '#dce8ff' : '';
    btnEl.style.fontWeight = hasFilter ? 'bold' : '';
    btnEl.style.color = hasFilter ? '#000080' : '';
  }
  updateColModalSummaryText();
}

function onDraftColTextChange(key, textVal) {
  if (!draftColumnFilters[key]) {
    draftColumnFilters[key] = { values: [], text: '' };
  }
  const meta = allMetaColumns.find((c) => c.key === key) || null;
  const filterMeta = columnFilterMeta[key] || null;
  const kind = getClientFilterKind(key, meta, filterMeta);

  if (kind === 'categorical') {
    draftColumnFilters[key].searchBox = textVal;
    const distinctList = columnDistinctValues[key] || [];
    const selectedSet = new Set(draftColumnFilters[key].values || []);
    const emptyCount = Number(filterMeta?.emptyCount) || 0;
    const needle = textVal.toLowerCase().trim();
    const filteredDistinct = needle
      ? distinctList.filter((item) => item.value.toLowerCase().includes(needle))
      : distinctList;

    const listEl = document.getElementById(`colValuesList_${key}`);
    if (listEl) {
      const safeKey = escapeHtml(key);
      const emptyHtml = emptyCount > 0 ? `
        <label class="win-checkbox-label" style="font-size: 11px;">
          <input type="checkbox" class="win-checkbox" ${draftColumnFilters[key].includeEmpty ? 'checked' : ''} onchange="onToggleDraftColEmpty('${safeKey}', this.checked)">
          <span>(Prázdné) <span style="color:#666; font-size:10px;">(${emptyCount})</span></span>
        </label>
      ` : '';
      listEl.innerHTML = emptyHtml + filteredDistinct.map((item) => {
        const isValChecked = selectedSet.has(item.value) ? 'checked' : '';
        return `
          <label class="win-checkbox-label win-checkbox-label--truncate" style="font-size: 11px;" title="${escapeHtml(item.value)} (${item.count}×)">
            <input type="checkbox" class="win-checkbox" ${isValChecked} data-filter-col="${safeKey}" data-filter-val="${escapeHtml(item.value)}" onchange="onToggleDraftColValue(this.dataset.filterCol, this.dataset.filterVal, this.checked)">
            <span class="win-checkbox-text">${escapeHtml(item.value)}</span>
            <span class="win-checkbox-count">(${item.count})</span>
          </label>
        `;
      }).join('');
    }
  } else {
    draftColumnFilters[key].text = textVal;
    const summary = getColFilterSummary(key, draftColumnFilters);
    const hasFilter = !!summary;
    const rowEl = document.querySelector(`[data-col-filter-row="${key}"]`);
    const btnEl = document.getElementById(`colFilterBtn_${key}`);
    if (rowEl) {
      rowEl.style.borderColor = hasFilter ? '#000080' : '#dcdcdc';
      rowEl.style.background = hasFilter ? '#f0f6ff' : '#fff';
    }
    if (btnEl) {
      btnEl.textContent = `🔍 ${hasFilter ? `Filtr: ${summary}` : 'Filtr'} ${expandedFilterColKey === key ? '▲' : '▼'}`;
      btnEl.style.background = hasFilter ? '#dce8ff' : '';
      btnEl.style.fontWeight = hasFilter ? 'bold' : '';
      btnEl.style.color = hasFilter ? '#000080' : '';
    }
  }
  updateColModalSummaryText();
}

function selectAllDraftColValues(key) {
  const distinctList = columnDistinctValues[key] || [];
  if (!draftColumnFilters[key]) {
    draftColumnFilters[key] = { values: [], text: '' };
  }
  draftColumnFilters[key].values = distinctList.map((x) => x.value);
  draftColumnFilters[key].text = '';
  draftColumnFilters[key].searchBox = '';
  renderColumnSelectorChecklist();
}

function clearDraftColFilter(key) {
  delete draftColumnFilters[key];
  renderColumnSelectorChecklist();
}

function clearAllDraftColumnFilters() {
  draftColumnFilters = {};
  renderColumnSelectorChecklist();
  showActionToast('Filtry obsahu vymazány');
}

function setColPreset(preset) {
  if (preset === 'all') {
    draftSelectedColumns = [...availableColumns];
  } else if (preset === 'none') {
    draftSelectedColumns = [];
  } else if (preset === 'contacts') {
    const contactsSet = new Set(['first_name', 'last_name', 'email', 'phone', 'city']);
    draftSelectedColumns = availableColumns.filter((k) => contactsSet.has(k));
  } else if (preset === 'logistics') {
    const logSet = new Set(['first_name', 'last_name', 'ticket_type', 'tshirt_size', 'diet', 'allergies', 'accommodation', 'transport']);
    draftSelectedColumns = availableColumns.filter((k) => logSet.has(k));
  }
  renderColumnSelectorChecklist();
  showActionToast('Předvolba sloupců nastavena');
}

function applyColumnSelection() {
  if (!draftSelectedColumns.length) {
    showActionToast('Vyberte alespoň jeden sloupec k zobrazení', 'error');
    return;
  }
  selectedColumns = [...draftSelectedColumns];
  columnFilters = getActiveFiltersPayload(draftColumnFilters);
  currentPage = 1;
  updateVisibleColBadge();
  renderActiveColumnFiltersBar();
  closeColumnSelectorModal();
  loadRegistrations();
  showActionToast('Sloupce a filtry použity');
}

function updateVisibleColBadge() {
  const el = document.getElementById('visibleColCount');
  if (el) el.textContent = selectedColumns.length;

  const filterBadge = document.getElementById('activeFiltersBadge');
  if (filterBadge) {
    const activeCount = Object.keys(getActiveFiltersPayload(columnFilters)).length;
    if (activeCount > 0) {
      filterBadge.style.display = 'inline';
      filterBadge.textContent = ` • 🔍 ${activeCount}`;
    } else {
      filterBadge.style.display = 'none';
      filterBadge.textContent = '';
    }
  }
}

// ------------------------------------------------ Column Presets & Quick Views ----
function applyColumnPreset(presetKey, showToast = true) {
  let cols;
  if (presetKey === 'all' || !COLUMN_PRESETS[presetKey]) {
    cols = [...availableColumns];
  } else {
    // Only include columns permitted for current user
    cols = COLUMN_PRESETS[presetKey].filter((c) => availableColumns.includes(c));
  }

  if (!cols.length) {
    if (showToast) showActionToast('Nemáte oprávnění k žádnému sloupci z této předvolby', 'error');
    return;
  }

  selectedColumns = [...cols];
  draftSelectedColumns = [...cols];

  // Update button visual state
  const presetBtnIds = {
    general: 'presetBtnGeneral',
    catering: 'presetBtnCatering',
    accommodation: 'presetBtnAccommodation',
    workshops: 'presetBtnWorkshops',
    finance: 'presetBtnFinance',
    all: 'presetBtnAll',
  };

  Object.entries(presetBtnIds).forEach(([key, btnId]) => {
    const btn = document.getElementById(btnId);
    if (btn) {
      if (key === presetKey) {
        btn.classList.add('active-preset');
      } else {
        btn.classList.remove('active-preset');
      }
    }
  });

  currentPage = 1;
  updateVisibleColBadge();
  renderActiveColumnFiltersBar();
  renderTableHeaders(selectedColumns);
  loadRegistrations();

  if (showToast) {
    const presetLabels = {
      general: '🌟 Všeobecné',
      catering: '🍽️ Strava & Kuchyně',
      accommodation: '🛏️ Ubytování',
      workshops: '📚 Workshopy',
      finance: '💰 Finance & Slevy',
      all: '🔍 Všechny sloupce',
    };
    showActionToast(`Pohled: ${presetLabels[presetKey] || presetKey}`);
  }
}

function openInternalNoteModal(recordId) {
  hideWinHoverTooltip();
  return openRecordEditModal(recordId, 'modal-sec-notes-mail', { focusNote: true });
}

// ------------------------------------------------ Saved Views Modal ----
async function loadSavedViews() {
  try {
    const res = await apiFetch('/api/admin/views');
    savedViews = await res.json();
    const sel = document.getElementById('savedViewsSelect');
    if (!sel) return;
    sel.innerHTML = '<option value="">Výchozí pohled</option>' +
      savedViews.map((v) => `<option value="${v.id}" ${v.id === currentViewId ? 'selected' : ''}>${escapeHtml(v.name)}</option>`).join('');
  } catch (err) {
    console.error('loadSavedViews error:', err);
  }
}

function onSelectView(viewId) {
  currentViewId = viewId ? Number(viewId) : null;
  const delBtn = document.getElementById('delViewBtn');
  if (delBtn) delBtn.style.display = currentViewId ? 'inline-block' : 'none';

  if (!currentViewId) {
    selectedColumns = [...availableColumns];
    columnFilters = {};
    currentSort = 'id';
    currentDir = 'asc';
    currentPage = 1;
    const sInput = document.getElementById('searchInput');
    if (sInput) sInput.value = '';
    updateVisibleColBadge();
    renderActiveColumnFiltersBar();
    loadRegistrations();
    showActionToast('Výchozí pohled');
    return;
  }

  const v = savedViews.find((x) => x.id === currentViewId);
  if (v && v.config) {
    if (v.config.columns && Array.isArray(v.config.columns) && v.config.columns.length) {
      selectedColumns = v.config.columns.filter((k) => availableColumns.includes(k));
    } else {
      selectedColumns = [...availableColumns];
    }
    columnFilters = normalizeFiltersState(v.config.filters || {});
    if (v.config.sortBy) {
      currentSort = v.config.sortBy;
      currentDir = v.config.sortDir || 'asc';
    } else {
      currentSort = 'id';
      currentDir = 'asc';
    }
    const sInput = document.getElementById('searchInput');
    if (sInput) sInput.value = v.config.q !== undefined ? v.config.q : '';

    currentPage = 1;
    updateVisibleColBadge();
    renderActiveColumnFiltersBar();
    loadRegistrations();
    showActionToast(`Pohled: ${v.name}`);
  }
}

function openSaveViewModal() {
  const vInput = document.getElementById('newViewNameInput');
  const currentView = savedViews.find((x) => x.id === currentViewId);
  if (vInput) vInput.value = currentView ? currentView.name : '';

  const summaryBox = document.getElementById('saveViewSummaryBox');
  if (summaryBox) {
    const colNames = selectedColumns.map((k) => {
      const m = allMetaColumns.find((c) => c.key === k);
      return m ? m.label : k;
    });
    const activeFilters = getActiveFiltersPayload(columnFilters);
    const filterKeys = Object.keys(activeFilters);
    const filterDesc = filterKeys.length
      ? filterKeys.map((k) => {
          const m = allMetaColumns.find((c) => c.key === k);
          return `${escapeHtml(m ? m.label : k)}: <b>${escapeHtml(getColFilterSummary(k, activeFilters))}</b>`;
        }).join(', ')
      : '<i>žádné (všechny záznamy)</i>';

    summaryBox.innerHTML = `
      <div><b>Sloupce (${selectedColumns.length}):</b> ${escapeHtml(colNames.slice(0, 6).join(', '))}${colNames.length > 6 ? ` (+${colNames.length - 6} dalších)` : ''}</div>
      <div style="margin-top: 3px;"><b>Filtry obsahu:</b> ${filterDesc}</div>
    `;
  }

  document.getElementById('saveViewModalBackdrop').style.display = 'flex';
  if (vInput) {
    vInput.focus();
    vInput.select();
  }
}

function closeSaveViewModal() {
  document.getElementById('saveViewModalBackdrop').style.display = 'none';
}

async function confirmSaveView() {
  const nameInput = document.getElementById('newViewNameInput');
  const name = nameInput ? nameInput.value.trim() : '';
  if (!name) {
    showActionToast('Zadejte název pohledu', 'error');
    return;
  }
  const sInput = document.getElementById('searchInput');
  const cfg = {
    formId: currentFormId || 1,
    columns: [...selectedColumns],
    filters: getActiveFiltersPayload(columnFilters),
    sortBy: currentSort || 'id',
    sortDir: currentDir || 'asc',
    q: sInput ? sInput.value.trim() : '',
  };

  try {
    const res = await apiFetch('/api/admin/views', {
      method: 'POST',
      body: JSON.stringify({ name, config: cfg }),
    });
    if (!res.ok) throw new Error('Chyba při ukládání');
    closeSaveViewModal();
    await loadSavedViews();

    const saved = savedViews.find((x) => x.name === name);
    if (saved) {
      currentViewId = saved.id;
      const sel = document.getElementById('savedViewsSelect');
      if (sel) sel.value = saved.id;
      const delBtn = document.getElementById('delViewBtn');
      if (delBtn) delBtn.style.display = 'inline-block';
    }
    showActionToast(`Pohled „${name}“ byl uložen`);
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  }
}

async function deleteCurrentView() {
  if (!currentViewId) return;
  if (!confirm('Opravdu chcete smazat tento uložený pohled?')) return;
  try {
    await apiFetch(`/api/admin/views/${currentViewId}`, { method: 'DELETE' });
    currentViewId = null;
    await loadSavedViews();
    onSelectView('');
    showActionToast('Pohled byl smazán');
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  }
}

// ------------------------------------------------ Data Export (CSV, XLSX, Google Sheets) ----
function toggleExportMenu(event) {
  if (event) event.stopPropagation();
  const menu = document.getElementById('exportDropdownMenu');
  const btn = document.getElementById('exportMenuBtn');
  if (!menu || !btn) return;
  const isOpen = menu.style.display === 'flex';
  menu.style.display = isOpen ? 'none' : 'flex';
  btn.setAttribute('aria-expanded', isOpen ? 'false' : 'true');
}

function closeExportMenu() {
  const menu = document.getElementById('exportDropdownMenu');
  const btn = document.getElementById('exportMenuBtn');
  if (menu) menu.style.display = 'none';
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

function exportData(format) {
  const sInput = document.getElementById('searchInput');
  const q = sInput ? sInput.value.trim() : '';
  const cols = selectedColumns.join(',');
  const filtersParam = encodeURIComponent(JSON.stringify(getActiveFiltersPayload(columnFilters)));
  const formParam = currentFormId ? `&formId=${currentFormId}` : '';
  const url = `/api/admin/export?format=${format}&q=${encodeURIComponent(q)}&columns=${encodeURIComponent(cols)}&filters=${filtersParam}&sort=${currentSort}&dir=${currentDir}${formParam}`;

  showActionToast(`Exportuji ${format.toUpperCase()}...`);
  const a = document.createElement('a');
  a.href = url;
  a.download = `registrace_${new Date().toISOString().slice(0, 10)}.${format}`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

async function openExportSheetsModal() {
  const modal = document.getElementById('exportSheetsModalBackdrop');
  const resBox = document.getElementById('exportSheetsResultBox');
  if (resBox) {
    resBox.style.display = 'none';
    resBox.innerHTML = '';
  }

  const summaryBox = document.getElementById('exportSheetsSummaryBox');
  const curForm = getCurrentAdminFormObj();
  const currentView = savedViews.find((x) => x.id === currentViewId);
  const activeFilters = getActiveFiltersPayload(columnFilters);
  const filterKeys = Object.keys(activeFilters);

  const filterDesc = filterKeys.length
    ? filterKeys.map((k) => {
        const m = allMetaColumns.find((c) => c.key === k);
        return `${escapeHtml(m ? m.label : k)}: <b>${escapeHtml(getColFilterSummary(k, activeFilters))}</b>`;
      }).join(', ')
    : '<i>žádné (všechny záznamy)</i>';

  if (summaryBox) {
    summaryBox.innerHTML = `
      <div>📁 <b>Databáze:</b> ${escapeHtml(curForm?.title || 'Hlavní registrace')}</div>
      <div>📑 <b>Pohled:</b> ${escapeHtml(currentView ? currentView.name : 'Aktuální vlastní pohled')}</div>
      <div>👁️ <b>Sloupců k exportu:</b> ${selectedColumns.length} (+ sloupec ID)</div>
      <div>🔍 <b>Filtry obsahu:</b> ${filterDesc}</div>
      <div>📊 <b>Počet vyfiltrovaných účastníků:</b> <b>${lastTotalMatchedRows}</b></div>
    `;
  }

  const tabInput = document.getElementById('exportSheetTabInput');
  if (tabInput) {
    if (currentView && currentView.name) {
      tabInput.value = currentView.name;
    } else if (filterKeys.length === 1) {
      const k = filterKeys[0];
      const m = allMetaColumns.find((c) => c.key === k);
      tabInput.value = `${m ? m.label : k} - ${getColFilterSummary(k, activeFilters)}`.slice(0, 50);
    } else if (!tabInput.value) {
      tabInput.value = 'Export pohledu';
    }
  }

  if (modal) modal.style.display = 'flex';

  try {
    if (!exportSheetsDefaults) {
      const res = await apiFetch('/api/admin/export/sheets-info');
      if (res.ok) exportSheetsDefaults = await res.json();
    }
    if (exportSheetsDefaults) {
      const urlInput = document.getElementById('exportSheetUrlInput');
      if (urlInput && !urlInput.value) {
        urlInput.value = exportSheetsDefaults.defaultSheetUrl || '';
      }
      const saCode = document.getElementById('exportServiceAccountCode');
      if (saCode) {
        saCode.textContent = exportSheetsDefaults.serviceAccountEmail || 'nenastaveno';
      }
    }
  } catch (e) {
    console.warn('Could not fetch sheets export defaults:', e);
  }

  document.getElementById('exportSheetTabInput')?.focus();
}

function closeExportSheetsModal() {
  const modal = document.getElementById('exportSheetsModalBackdrop');
  if (modal) modal.style.display = 'none';
}

async function submitExportSheets(e) {
  e.preventDefault();
  const sheetUrl = document.getElementById('exportSheetUrlInput')?.value.trim() || '';
  const tabName = document.getElementById('exportSheetTabInput')?.value.trim() || '';
  if (!sheetUrl || !tabName) {
    showActionToast('Zadejte adresu Google Sheetu i název listu', 'error');
    return;
  }

  const btn = document.getElementById('submitExportSheetsBtn');
  const resBox = document.getElementById('exportSheetsResultBox');
  if (btn) {
    btn.disabled = true;
    btn.textContent = '⏳ Exportuji do Google Sheets...';
  }
  if (resBox) {
    resBox.style.display = 'none';
  }

  const sInput = document.getElementById('searchInput');
  const q = sInput ? sInput.value.trim() : '';

  try {
    const res = await apiFetch('/api/admin/export/sheets', {
      method: 'POST',
      body: JSON.stringify({
        sheetUrl,
        tabName,
        viewId: currentViewId,
        formId: currentFormId || 1,
        columns: selectedColumns.join(','),
        filters: getActiveFiltersPayload(columnFilters),
        q,
        sort: currentSort,
        dir: currentDir,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Export do Google Sheets selhal');

    showActionToast(`Vyexportováno a propojeno: „${data.tabName}“!`);
    if (resBox) {
      resBox.style.display = 'block';
      resBox.innerHTML = `
        ✔ <b>Hotovo!</b> Pohled (${data.rowsCount} řádků, ${data.colsCount} sloupců) byl zapsán do listu
        <b>„${escapeHtml(data.tabName)}“</b> (${data.existed ? 'existující list aktualizován' : 'vytvořen nový list'}) a je <b>jednosměrně synchronizován (MCAdmin → Sheets)</b>.
        <div style="margin-top: 6px;">
          <a href="${escapeHtml(data.sheetUrl)}" target="_blank" rel="noopener" class="win-btn" style="text-decoration: none; display: inline-block; font-weight: bold;">
            🌐 Otevřít tento list v Google Sheets ↗
          </a>
        </div>
      `;
    }
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = '📗 Vyexportovat do Sheets';
    }
  }
}

// ================================================= FORM MODAL (EDIT & NEW) ====
function initModalFormTabs() {
  document.querySelectorAll('#modalFormTabs .win-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('#modalFormTabs .win-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      const target = tab.dataset.modaltab;
      document.querySelectorAll('.modal-form-tab-panel').forEach((p) => (p.style.display = 'none'));
      const panel = document.getElementById(target);
      if (panel) panel.style.display = 'block';
    });
  });
}

function openNewRegistrationModal() {
  const form = document.getElementById('recordEditForm');
  if (form) form.reset();

  const curForm = getCurrentAdminFormObj();
  document.getElementById('editRecordId').value = '';
  document.getElementById('formModalTitle').textContent = `Formulář – Nová registrace účastníka [${curForm?.title || 'Hlavní registrace'}]`;
  document.getElementById('saveRecordBtn').innerHTML = '<span>➕ Vytvořit registraci</span>';

  // Show all permitted fields
  document.querySelectorAll('#recordEditForm .form-group').forEach((fg) => {
    const col = fg.dataset.col;
    if (col && !availableColumns.includes(col)) {
      fg.style.display = 'none';
    } else {
      fg.style.display = 'flex';
      const input = fg.querySelector('input, select, textarea');
      if (input) input.disabled = false;
    }
  });

  // Switch to first tab in modal
  renderParticipantEmailHistory([], false);
  renderParticipantLiveMailHistory([], false);
  const firstTab = document.querySelector('#modalFormTabs .win-tab');
  if (firstTab) firstTab.click();

  document.getElementById('formModalBackdrop').style.display = 'flex';

  const firstInput = document.getElementById('m_first_name');
  if (firstInput) setTimeout(() => firstInput.focus(), 50);
}

async function openRecordEditModal(recordId, initialTabId = null, options = {}) {
  hideWinHoverTooltip();
  try {
    const res = await apiFetch(`/api/admin/registrations/${recordId}`);
    if (!res.ok) throw new Error('Nelze načíst záznam');
    const rec = await res.json();
    const displayId = rec.seq_id || recordId;

    document.getElementById('editRecordId').value = recordId;
    document.getElementById('formModalTitle').textContent = `Formulář – Úprava registrace #${displayId} [${rec.first_name || ''} ${rec.last_name || ''}]`;
    document.getElementById('saveRecordBtn').innerHTML = '<span>💾 Uložit změny do DB a Sheets</span>';

    // Populate fields
    for (const [key, val] of Object.entries(rec)) {
      const input = document.getElementById(`m_${key}`);
      if (input) {
        if (input.type === 'checkbox') input.checked = val === 'Ano' || val === true;
        else input.value = val ?? '';
      }
    }

    // Permissions: hide or disable fields not allowed for this admin
    const canEdit = Boolean(currentUser?.permissions?.canEdit || currentUser?.permissions?.superadmin);
    document.querySelectorAll('#recordEditForm .form-group').forEach((fg) => {
      const col = fg.dataset.col;
      const allowed = !col || availableColumns.includes(col);
      if (!allowed) {
        fg.style.display = 'none';
      } else {
        fg.style.display = 'flex';
        const input = fg.querySelector('input, select, textarea');
        if (input) input.disabled = !canEdit;
      }
    });

    const saveBtn = document.getElementById('saveRecordBtn');
    if (saveBtn) saveBtn.disabled = !canEdit;

    const canSeeEmailHistory = Boolean(currentUser?.permissions?.canEmail || currentUser?.permissions?.superadmin);
    renderParticipantEmailHistory(rec.email_history || [], canSeeEmailHistory);
    const canSeeLiveMailHistory = Boolean(currentUser?.permissions?.canLiveMail || currentUser?.permissions?.superadmin);
    renderParticipantLiveMailHistory(rec.live_mail_history || [], canSeeLiveMailHistory);

    const targetTab = initialTabId
      ? document.querySelector(`#modalFormTabs [data-modaltab="${initialTabId}"]`)
      : document.querySelector('#modalFormTabs .win-tab');
    if (targetTab) targetTab.click();

    document.getElementById('formModalBackdrop').style.display = 'flex';
    if (options?.focusNote && canEdit) {
      setTimeout(() => document.getElementById('m_internal_note')?.focus(), 40);
    }
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  }
}

function closeFormModal() {
  document.getElementById('formModalBackdrop').style.display = 'none';
}

async function saveRecordForm(e) {
  if (e) e.preventDefault();
  const recordId = document.getElementById('editRecordId').value;
  const isNew = !recordId;

  const data = {};
  for (const c of allMetaColumns) {
    if (!availableColumns.includes(c.key)) continue;
    const input = document.getElementById(`m_${c.key}`);
    if (input) {
      if (input.type === 'checkbox') data[c.key] = input.checked ? 'Ano' : 'Ne';
      else data[c.key] = input.value.trim();
    }
  }
  const noteInput = document.getElementById('m_internal_note');
  if (noteInput && !noteInput.disabled) {
    data.internal_note = noteInput.value.trim();
  }

  const saveBtn = document.getElementById('saveRecordBtn');
  if (saveBtn) saveBtn.disabled = true;

  try {
    if (isNew) {
      const res = await apiFetch('/api/admin/registrations', {
        method: 'POST',
        body: JSON.stringify({ data, formId: currentFormId || 1 }),
      });
      const result = await res.json();
      if (!res.ok) {
        if (result.errors) throw new Error(Object.values(result.errors).join('\n'));
        throw new Error(result.error || 'Chyba při vytváření');
      }
      showActionToast(`Registrace #${result.seq_id || result.id} vytvořena`);
    } else {
      const res = await apiFetch(`/api/admin/registrations/${recordId}`, {
        method: 'PATCH',
        body: JSON.stringify({ data }),
      });
      const result = await res.json();
      if (!res.ok) {
        if (result.errors) throw new Error(Object.values(result.errors).join('\n'));
        throw new Error(result.error || 'Chyba při ukládání');
      }
      showActionToast(`Registrace #${result.registration?.seq_id || recordId} uložena`);
    }

    closeFormModal();
    await loadAdminForms();
    await loadRegistrations();
  } catch (err) {
    showActionToast('Chyba při ukládání: ' + err.message, 'error');
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
}

// ================================================= SERVICE: USERS ====
async function loadUsers(isManual = false) {
  try {
    const res = await apiFetch('/api/admin/users');
    const users = await res.json();
    const tbody = document.getElementById('usersTableBody');
    if (!tbody) return;
    if (!res.ok) {
      showActionToast(users?.error || 'Nepodařilo se načíst uživatele.', 'error');
      return;
    }
    if (isManual) showActionToast('Seznam uživatelů obnoven');

    const actorIsRootOwner = isRootOwnerUser(currentUser);

    tbody.innerHTML = users.map((u) => {
      const isPending = u.status === 'pending';
      const targetIsRootOwner = isRootOwnerUser(u);
      const isTargetSuper = u.role === 'superadmin' || targetIsRootOwner;
      const isLockedForActor = targetIsRootOwner || (isTargetSuper && !actorIsRootOwner);
      const p = u.permissions || {};
      const hasAdminMod = isTargetSuper || (u.accessAdmin !== undefined ? !!u.accessAdmin : (p.accessAdmin !== undefined ? !!p.accessAdmin : true));
      const hasServiceMod = isTargetSuper || !!u.canService || !!p.canService;
      const hasKioskMod = isTargetSuper || (u.accessKiosk !== undefined ? !!u.accessKiosk : (p.accessKiosk !== undefined ? !!p.accessKiosk : true));
      const hasDbMod = isTargetSuper || (u.accessDatabases !== undefined ? !!u.accessDatabases : (p.accessDatabases !== undefined ? !!p.accessDatabases : true));
      const hasStudioMod = isTargetSuper || (u.accessStudio !== undefined ? !!u.accessStudio : (p.accessStudio !== undefined ? !!p.accessStudio : true));

      const canEditKiosk = isTargetSuper || (u.canEditKiosk !== undefined ? !!u.canEditKiosk : !!p.canEditKiosk);
      const canManageDb = isTargetSuper || (u.canManageDatabases !== undefined ? !!u.canManageDatabases : !!p.canManageDatabases);
      const canManageStudio = isTargetSuper || (u.canManageStudio !== undefined ? !!u.canManageStudio : !!p.canManageStudio);

      return `
        <tr style="${isPending ? 'background: #fff8e0;' : ''}">
          <td style="font-weight: bold; text-align: center;">${u.id}</td>
          <td>${targetIsRootOwner ? `<span class="root-owner-frame">👑 ${escapeHtml(u.name || u.email)}</span>` : `<b>${escapeHtml(u.name || '—')}</b>`}</td>
          <td>${escapeHtml(u.email)}</td>
          <td><span class="badge-tag ${isTargetSuper ? 'badge-blue' : ''}">${escapeHtml(isTargetSuper ? 'superadmin' : u.role)}</span></td>
          <td>
            <span class="badge-tag ${u.status === 'active' ? 'badge-green' : isPending ? 'badge-yellow' : 'badge-red'}">
              ${isPending ? '⏳ Čeká na schválení' : escapeHtml(u.status)}
            </span>
          </td>
          <td style="font-size: 10px;">
            ${isTargetSuper ? '<i>Všechny (Superadmin)</i>' : hasAdminMod ? `<b>${u.rawColumns?.length || 0}</b> sloupců` : '<span style="color:#888;">—</span>'}
          </td>
          <td style="font-size: 11px;">
            ${isTargetSuper ? '<span class="badge-tag badge-blue">Plný přístup</span>' : `
              ${hasAdminMod && u.canCreate ? '<span class="badge-tag badge-blue" title="Může vytvářet nové registrace">➕ Nová</span> ' : ''}
              ${hasAdminMod && u.canEdit ? '<span class="badge-tag badge-green" title="Může upravovat data">✏️ Edit</span> ' : ''}
              ${hasAdminMod && u.canDelete ? '<span class="badge-tag badge-red" title="Může mazat záznamy">❌ Smazat</span> ' : ''}
              ${hasAdminMod && u.canExport ? '<span class="badge-tag" title="Může exportovat">📄 Export</span> ' : ''}
              ${hasAdminMod && u.canStats ? '<span class="badge-tag" title="Statistika">📈 Stat</span> ' : ''}
              ${hasAdminMod && u.canEmail ? '<span class="badge-tag" title="Pošta">✉️ Pošta</span> ' : ''}
              ${hasAdminMod && u.canLiveMail ? '<span class="badge-tag" title="Pošta Live">📡 Live</span> ' : ''}
              ${hasKioskMod && canEditKiosk ? '<span class="badge-tag" title="Párování NFC a Check-in">🪪 Edit Kiosek</span> ' : ''}
              ${hasDbMod && canManageDb ? '<span class="badge-tag" title="Zakládání a mazání databází">📁 Správa DB</span> ' : ''}
              ${hasStudioMod && canManageStudio ? '<span class="badge-tag" title="Úprava otázek ve studiu">📝 Edit Studio</span>' : ''}
              ${(!hasAdminMod || (!u.canCreate && !u.canEdit && !u.canDelete && !u.canExport && !u.canStats && !u.canEmail && !u.canLiveMail)) && !(hasKioskMod && canEditKiosk) && !(hasDbMod && canManageDb) && !(hasStudioMod && canManageStudio) ? '<span style="color:#888;">Pouze čtení</span>' : ''}
            `}
          </td>
          <td style="font-size: 11px;">
            ${isTargetSuper ? '<span class="badge-tag badge-blue">Všechny moduly</span>' : `
              ${hasAdminMod ? '<span class="badge-tag badge-blue">🔐 Admin</span> ' : ''}
              ${hasServiceMod ? '<span class="badge-tag badge-green">🛠️ Servis</span> ' : ''}
              ${hasKioskMod ? '<span class="badge-tag">🪪 Kiosek</span> ' : ''}
              ${hasDbMod ? '<span class="badge-tag">📁 Databáze</span> ' : ''}
              ${hasStudioMod ? '<span class="badge-tag">📝 Studio</span>' : ''}
              ${!hasAdminMod && !hasServiceMod && !hasKioskMod && !hasDbMod && !hasStudioMod ? '<span style="color:#888;">Žádný modul</span>' : ''}
            `}
          </td>
          <td style="white-space: nowrap;">
            ${isLockedForActor ? `
              <span class="badge-tag" style="background:#eee;color:#555;border:1px solid #999;">🔒</span>
            ` : isPending ? `
              <button class="win-btn btn-default" style="padding: 1px 6px; font-weight: bold; background: #c6efce;" data-action="approve-user" data-user-id="${u.id}" onclick="openUserPermModal(${u.id}, true)">
                ✔ Schválit přístup
              </button>
              <button class="win-btn" style="padding: 1px 5px; margin-left: 2px;" data-action="delete-user" data-user-id="${u.id}" onclick="deleteUser(${u.id})" title="Zamítnout a smazat žádost">
                ❌ Zamítnout
              </button>
            ` : `
              <button class="win-btn" style="padding: 1px 6px;" data-action="edit-perm" data-user-id="${u.id}" onclick="openUserPermModal(${u.id}, false)">
                ⚙️ Nastavit práva
              </button>
              ${u.id !== currentUser.id ? `
                <button class="win-btn" style="padding: 1px 5px; margin-left: 2px;" data-action="delete-user" data-user-id="${u.id}" onclick="deleteUser(${u.id})" title="Smazat uživatele">
                  🗑️
                </button>
              ` : ''}
            `}
          </td>
        </tr>
      `;
    }).join('');
  } catch (err) {
    console.error('loadUsers error:', err);
  }
}

let cachedUserForPerm = null;
function setDetailContainerDisabled(boxId, disabled) {
  const box = document.getElementById(boxId);
  if (!box) return;
  box.style.opacity = disabled ? '0.45' : '1';
  box.querySelectorAll('input, button, select').forEach((el) => {
    el.disabled = Boolean(disabled);
  });
}

function onModulePermToggle() {
  const roleVal = document.getElementById('permUserRole')?.value;
  const isSuperRole = roleVal === 'superadmin';
  const adminOn = isSuperRole || Boolean(document.getElementById('permAccessAdmin')?.checked);
  const kioskOn = isSuperRole || Boolean(document.getElementById('permAccessKiosk')?.checked);
  const dbOn = isSuperRole || Boolean(document.getElementById('permAccessDatabases')?.checked);
  const studioOn = isSuperRole || Boolean(document.getElementById('permAccessStudio')?.checked);

  if (isSuperRole) {
    for (const id of ['permAccessAdmin', 'permUserCanService', 'permAccessKiosk', 'permAccessDatabases', 'permAccessStudio']) {
      const el = document.getElementById(id);
      if (el) el.checked = true;
    }
  }

  setDetailContainerDisabled('permAdminDetailsBox', !adminOn || isSuperRole);
  setDetailContainerDisabled('permKioskDetailsBox', !kioskOn || isSuperRole);
  setDetailContainerDisabled('permDatabasesDetailsBox', !dbOn || isSuperRole);
  setDetailContainerDisabled('permStudioDetailsBox', !studioOn || isSuperRole);
}

async function openUserPermModal(userId, isApproving = false) {
  try {
    const res = await apiFetch('/api/admin/users');
    const users = await res.json();
    const u = users.find((x) => x.id === userId);
    if (!u) {
      showActionToast('Uživatel s ID ' + userId + ' nebyl nalezen.', 'error');
      return;
    }

    const actorIsRootOwner = isRootOwnerUser(currentUser);
    if (isRootOwnerUser(u)) {
      showActionToast('Tento účet je chráněný a nelze jej upravovat.', 'error');
      return;
    }
    if (u.role === 'superadmin' && !actorIsRootOwner) {
      showActionToast('Pouze hlavní vlastník smí upravovat účty superadminů.', 'error');
      return;
    }

    cachedUserForPerm = u;
    const p = u.permissions || {};
    document.getElementById('permUserId').value = userId;
    document.getElementById('userPermModalTitle').textContent = isApproving
      ? `✔ Schválení administrátora: ${u.name || u.email}`
      : `⚙️ Oprávnění uživatele: ${u.name || u.email}`;

    const roleSel = document.getElementById('permUserRole');
    if (roleSel) {
      roleSel.value = u.role;
      const superOpt = roleSel.querySelector('option[value="superadmin"]');
      if (superOpt) superOpt.disabled = !actorIsRootOwner;
    }
    document.getElementById('permUserStatus').value = isApproving ? 'active' : u.status;

    const setChk = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.checked = Boolean(val);
    };

    const accessAdmin = isApproving ? true : (u.accessAdmin !== undefined ? !!u.accessAdmin : (p.accessAdmin !== undefined ? !!p.accessAdmin : true));
    const accessKiosk = isApproving ? true : (u.accessKiosk !== undefined ? !!u.accessKiosk : (p.accessKiosk !== undefined ? !!p.accessKiosk : true));
    const accessDatabases = isApproving ? true : (u.accessDatabases !== undefined ? !!u.accessDatabases : (p.accessDatabases !== undefined ? !!p.accessDatabases : true));
    const accessStudio = isApproving ? true : (u.accessStudio !== undefined ? !!u.accessStudio : (p.accessStudio !== undefined ? !!p.accessStudio : true));

    setChk('permAccessAdmin', accessAdmin);
    setChk('permUserCanCreate', isApproving ? true : !!u.canCreate);
    setChk('permUserCanEdit', isApproving ? true : !!u.canEdit);
    setChk('permUserCanDelete', !!u.canDelete);
    setChk('permUserCanExport', isApproving ? true : !!u.canExport);
    setChk('permUserCanStats', isApproving ? true : !!u.canStats);
    setChk('permUserCanEmail', isApproving ? true : !!u.canEmail);
    setChk('permUserCanLiveMail', isApproving ? true : !!u.canLiveMail);
    setChk('permUserCanService', !!u.canService);

    setChk('permAccessKiosk', accessKiosk);
    setChk('permCanEditKiosk', isApproving ? true : (u.canEditKiosk !== undefined ? !!u.canEditKiosk : (p.canEditKiosk !== undefined ? !!p.canEditKiosk : !!u.canEdit)));
    setChk('permAccessDatabases', accessDatabases);
    setChk('permCanManageDatabases', isApproving ? false : (u.canManageDatabases !== undefined ? !!u.canManageDatabases : !!p.canManageDatabases));
    setChk('permAccessStudio', accessStudio);
    setChk('permCanManageStudio', isApproving ? false : (u.canManageStudio !== undefined ? !!u.canManageStudio : !!p.canManageStudio));

    const rawCols = new Set(u.rawColumns || []);
    const grid = document.getElementById('permUserColsGrid');
    grid.innerHTML = allMetaColumns.map((c) => `
      <label class="win-checkbox-label" style="font-size: 11px;">
        <input type="checkbox" class="win-checkbox user-perm-col-check" value="${c.key}" ${rawCols.has(c.key) ? 'checked' : ''}>
        <span>${escapeHtml(c.label)} ${c.sensitive ? '<span style="color:#b56500;">⚠</span>' : ''}</span>
      </label>
    `).join('');

    if (isApproving && !rawCols.size) {
      setUserColsPreset('all', true);
    }

    onModulePermToggle();
    document.getElementById('userPermModalBackdrop').style.display = 'flex';
  } catch (err) {
    showActionToast('Chyba při otevírání oprávnění: ' + err.message, 'error');
  }
}

function closeUserPermModal() {
  document.getElementById('userPermModalBackdrop').style.display = 'none';
  cachedUserForPerm = null;
}

function setUserColsPreset(preset, silent = false) {
  const checks = document.querySelectorAll('.user-perm-col-check');
  if (preset === 'all') {
    checks.forEach((cb) => (cb.checked = true));
  } else if (preset === 'none') {
    checks.forEach((cb) => (cb.checked = false));
  } else if (preset === 'contacts') {
    const contactsSet = new Set(['first_name', 'last_name', 'email', 'phone', 'city']);
    checks.forEach((cb) => (cb.checked = contactsSet.has(cb.value)));
  } else if (preset === 'logistics') {
    const logSet = new Set(['first_name', 'last_name', 'ticket_type', 'tshirt_size', 'diet', 'allergies', 'accommodation', 'transport']);
    checks.forEach((cb) => (cb.checked = logSet.has(cb.value)));
  }
  if (!silent) showActionToast('Předvolba sloupců nastavena');
}

async function saveUserPermChanges() {
  const userId = document.getElementById('permUserId').value;
  if (!userId) return;

  const cols = [];
  document.querySelectorAll('.user-perm-col-check:checked').forEach((cb) => cols.push(cb.value));

  const accessAdmin = !!document.getElementById('permAccessAdmin')?.checked;
  const canService = !!document.getElementById('permUserCanService')?.checked;
  const accessKiosk = !!document.getElementById('permAccessKiosk')?.checked;
  const accessDatabases = !!document.getElementById('permAccessDatabases')?.checked;
  const accessStudio = !!document.getElementById('permAccessStudio')?.checked;

  const body = {
    role: document.getElementById('permUserRole').value,
    status: document.getElementById('permUserStatus').value,
    accessAdmin,
    canCreate: accessAdmin && !!document.getElementById('permUserCanCreate')?.checked,
    canEdit: accessAdmin && !!document.getElementById('permUserCanEdit')?.checked,
    canDelete: accessAdmin && !!document.getElementById('permUserCanDelete')?.checked,
    canExport: accessAdmin && !!document.getElementById('permUserCanExport')?.checked,
    canStats: accessAdmin && !!document.getElementById('permUserCanStats')?.checked,
    canEmail: accessAdmin && !!document.getElementById('permUserCanEmail')?.checked,
    canLiveMail: accessAdmin && !!document.getElementById('permUserCanLiveMail')?.checked,
    canService,
    canSync: canService,
    canBackups: canService,
    canAudit: canService,
    accessKiosk,
    canEditKiosk: accessKiosk && !!document.getElementById('permCanEditKiosk')?.checked,
    accessDatabases,
    canManageDatabases: accessDatabases && !!document.getElementById('permCanManageDatabases')?.checked,
    accessStudio,
    canManageStudio: accessStudio && !!document.getElementById('permCanManageStudio')?.checked,
    columns: cols,
  };

  try {
    const res = await apiFetch(`/api/admin/users/${userId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Chyba při ukládání');
    }
    showActionToast('Oprávnění uživatele uložena');
    closeUserPermModal();
    loadUsers();
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  }
}

async function deleteUser(userId) {
  if (!confirm('Opravdu si přejete smazat tohoto uživatele ze systému?')) return;
  try {
    const res = await apiFetch(`/api/admin/users/${userId}`, { method: 'DELETE' });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Chyba při mazání');
    }
    showActionToast('Uživatel byl smazán');
    loadUsers();
  } catch (err) {
    showActionToast('Chyba při mazání: ' + err.message, 'error');
  }
}

// ================================================= SUPERADMIN: SYNC ====
async function loadSyncStatus() {
  try {
    const res = await apiFetch('/api/admin/sync/status');
    const s = await res.json();

    const titleEl = document.getElementById('syncStateTitle');
    const detailsEl = document.getElementById('syncDetails');

    syncIntervalSec = s.intervalSeconds || 60;

    // Reset countdown timer
    if (s.lastSyncTs) {
      const elapsed = Math.floor((Date.now() - s.lastSyncTs) / 1000);
      syncCountdownRemaining = Math.max(0, syncIntervalSec - (elapsed % syncIntervalSec));
    } else {
      syncCountdownRemaining = syncIntervalSec;
    }
    startCountdownTimer();

    if (!s.configured) {
      titleEl.innerHTML = '🔴 Google Sheets synchronizace: <span style="color:#b00; font-weight:bold;">NENASTAVENO</span>';
      detailsEl.innerHTML = `
        <div style="color: #666; margin-bottom: 4px;">Důvod: <b>${escapeHtml(s.reason || 'Neznámý')}</b></div>
        <div>Pro aktivaci doplňte klíče do <code>.env</code> dle návodu v <code>docs/NAVOD-GOOGLE.md</code>.</div>
      `;
      document.getElementById('syncNowBtn').disabled = true;
      document.getElementById('forcePushBtn').disabled = true;
    } else {
      titleEl.innerHTML = `🟢 Jednosměrná synchronizace (MCAdmin → Google Sheets): <span style="color:#007500; font-weight:bold;">AKTIVNÍ</span>`;
      detailsEl.innerHTML = `
        <div style="margin-bottom: 2px;">• <b>Robotický účet (Service Account):</b> <code>${escapeHtml(s.serviceAccountEmail || '')}</code></div>
        <div style="margin-bottom: 2px;">• <b>Cílová tabulka:</b> <a href="${s.sheetUrl}" target="_blank" style="color:var(--w98-navy); font-weight:bold;">Otevřít tabulku v Google Sheets ↗</a> (List: <b>${escapeHtml(s.tab)}</b>)</div>
        <div style="margin-bottom: 2px;">• <b>Poslední proběhlá synchronizace:</b> <b>${s.lastSyncAt || 'Zatím neproběhla'}</b> (Stav: <span style="color:${s.lastResult === 'ok' ? '#007500' : '#b00'}; font-weight:bold;">${s.lastResult === 'ok' ? 'V pořádku ✔' : s.lastError}</span>)</div>
        <div>• <b>Statistika posledního běhu:</b> Zapsáno do Sheets: <b>${s.lastStats?.appended || 0}</b> nových, <b>${s.lastStats?.toSheets || 0}</b> úprav, <b>${s.lastStats?.deletedRows || 0}</b> smazaných řádků</div>
      `;
      document.getElementById('syncNowBtn').disabled = false;
      document.getElementById('forcePushBtn').disabled = false;
    }

    loadSyncIssues();
  } catch (err) {
    console.error('loadSyncStatus error:', err);
  }
}

function startCountdownTimer() {
  clearInterval(syncTimerHandle);
  updateCountdownDisplay();
  syncTimerHandle = setInterval(() => {
    syncCountdownRemaining--;
    if (syncCountdownRemaining <= 0) {
      syncCountdownRemaining = syncIntervalSec;
      loadSyncStatus();
    }
    updateCountdownDisplay();
  }, 1000);
}

function updateCountdownDisplay() {
  const textEl = document.getElementById('syncCountdownText');
  const barEl = document.getElementById('syncProgressFill');
  if (textEl) textEl.textContent = `za ${syncCountdownRemaining} sekund`;
  if (barEl) {
    const pct = Math.max(0, Math.min(100, (syncCountdownRemaining / syncIntervalSec) * 100));
    barEl.style.width = `${pct}%`;
  }
}

async function triggerSyncNow() {
  const btn = document.getElementById('syncNowBtn');
  btn.disabled = true;
  btn.textContent = 'Synchronizuji...';
  try {
    const res = await apiFetch('/api/admin/sync/run', { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    showActionToast('Synchronizace dokončena');
    await loadSyncStatus();
    await reloadAdminDataIfLoaded();
  } catch (err) {
    showActionToast('Chyba synchronizace: ' + err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = '⚡ Synchronizovat teď';
  }
}

async function triggerForcePush() {
  if (!confirm('VAROVÁNÍ: Tato akce kompletně přepíše obsah listu v Google Sheets podle aktuální databáze!\n\nPřejete si pokračovat?')) return;
  const btn = document.getElementById('forcePushBtn');
  btn.disabled = true;
  btn.textContent = 'Přepisuji Sheets...';
  try {
    const res = await apiFetch('/api/admin/sync/force-push', { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    showActionToast('Sheets přepsány podle DB');
    loadSyncStatus();
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = '⚠️ Přepsat Sheets podle DB';
  }
}

async function loadSyncIssues() {
  try {
    const res = await apiFetch('/api/admin/sync/issues');
    const issues = await res.json();
    const tbody = document.getElementById('issuesTableBody');
    if (!tbody) return;

    if (!issues.length) {
      tbody.innerHTML = '<tr><td colspan="8" style="text-align: center; color: #666; padding: 12px;">Žádné chyby synchronizace.</td></tr>';
      return;
    }

    tbody.innerHTML = issues.map((iss) => `
      <tr>
        <td>${iss.ts}</td>
        <td><span class="badge-tag badge-yellow">${escapeHtml(iss.kind)}</span></td>
        <td>${iss.sheet_row ?? '—'}</td>
        <td>${iss.registration_id ?? '—'}</td>
        <td><b>${escapeHtml(iss.field ?? '—')}</b></td>
        <td style="font-family:monospace; max-width: 140px;">${escapeHtml(iss.value ?? '')}</td>
        <td style="color:#a00;">${escapeHtml(iss.reason)}</td>
        <td>
          <button class="win-btn" onclick="resolveIssue(${iss.id})">✔ Vyřešeno</button>
        </td>
      </tr>
    `).join('');
  } catch (err) {
    console.error('loadSyncIssues error:', err);
  }
}

async function resolveIssue(id) {
  await apiFetch(`/api/admin/sync/issues/${id}/resolve`, { method: 'POST' });
  showActionToast('Konflikt vyřešen');
  loadSyncIssues();
}

async function resolveAllIssues() {
  await apiFetch('/api/admin/sync/issues/resolve-all', { method: 'POST' });
  showActionToast('Konflikty vyřešeny');
  loadSyncIssues();
}

// ================================================= SERVICE: BACKUPS ====
function renderBackupsTable(backups = lastLoadedBackups) {
  const tbody = document.getElementById('backupsTableBody');
  if (!tbody) return;
  const rows = Array.isArray(backups) ? backups : [];
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align: center; color: #666; padding: 12px;">Zatím nebyly vytvořeny žádné zálohy.</td></tr>';
    return;
  }

  const driveConnected = Boolean(window?.MCAdminCore?.adminState?.driveBackup?.connected);

  tbody.innerHTML = rows.map((b) => `
    <tr>
      <td><b>${escapeHtml(b.name)}</b></td>
      <td>${(b.size / 1024).toFixed(1)} KB</td>
      <td><a href="/api/admin/backups/${encodeURIComponent(b.name)}/database.sqlite" class="win-btn" style="text-decoration:none;" onclick="showActionToast('Stahování SQLite...')">💾 Stáhnout SQLite</a></td>
      <td><a href="/api/admin/backups/${encodeURIComponent(b.name)}/registrace.csv" class="win-btn" style="text-decoration:none;" onclick="showActionToast('Stahování CSV...')">📄 Stáhnout CSV</a></td>
      <td><a href="/api/admin/backups/${encodeURIComponent(b.name)}/registrace.json" class="win-btn" style="text-decoration:none;" onclick="showActionToast('Stahování JSON...')">📋 Stáhnout JSON</a></td>
      <td>
        <button type="button" class="win-btn" style="padding: 1px 8px; font-size: 11px;" onclick="uploadBackupToDriveNow('${escapeHtml(b.name)}')" ${driveConnected ? '' : 'disabled title="Nejprve připojte Google Disk níže"'}>
          ☁️ Nahrát na Disk
        </button>
      </td>
    </tr>
  `).join('');
}

async function loadBackups() {
  try {
    const res = await apiFetch('/api/admin/backups');
    const backups = await res.json();
    lastLoadedBackups = Array.isArray(backups) ? backups : [];
    renderBackupsTable(lastLoadedBackups);
  } catch (err) {
    console.error('loadBackups error:', err);
  }
}

async function createBackupNow() {
  try {
    const res = await apiFetch('/api/admin/backups', { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    if (data.drive?.ok) {
      showActionToast(`Záloha ${data.name} vytvořena a nahrána na Google Disk`);
    } else {
      showActionToast(`Záloha ${data.name} vytvořena`);
    }
    await loadBackups();
    if (typeof loadDriveBackupStatus === 'function') {
      await loadDriveBackupStatus();
    }
  } catch (err) {
    showActionToast('Chyba při vytváření zálohy: ' + err.message, 'error');
  }
}

// ================================================= AUDIT & NÁVRAT V ČASE ====
async function loadAuditLog(isManual = false) {
  try {
    const res = await apiFetch('/api/admin/audit');
    const data = await res.json();
    const tbody = document.getElementById('auditTableBody');
    if (!tbody) return;
    if (isManual) showActionToast('Audit log obnoven');

    const canAudit = !!currentUser?.permissions?.canAudit || !!currentUser?.permissions?.superadmin;
    const isSuper = !!currentUser?.permissions?.superadmin;
    const actionTh = document.getElementById('auditActionTh');
    if (actionTh) {
      actionTh.style.display = canAudit ? 'table-cell' : 'none';
      actionTh.style.width = '200px';
      actionTh.textContent = 'Akce & Návrat v čase';
    }

    const clearBtn = document.getElementById('clearAuditLogBtn');
    if (clearBtn) clearBtn.style.display = isSuper ? 'inline-block' : 'none';

    const colSpan = canAudit ? 9 : 8;

    if (!data.rows || !data.rows.length) {
      tbody.innerHTML = `<tr><td colspan="${colSpan}" style="text-align: center; color: #666; padding: 12px;">Audit log je prázdný.</td></tr>`;
      return;
    }

    tbody.innerHTML = data.rows.map((a) => {
      const isReversible = ['delete', 'update', 'conflict', 'create'].includes(a.action);
      const isReverted = !!a.reverted_at;

      return `
        <tr style="${isReverted ? 'opacity: 0.65; background: #f9f9f9;' : ''}">
          <td style="white-space: nowrap;">${a.ts}</td>
          <td><b>${escapeHtml(a.actor)}</b></td>
          <td>
            <span class="badge-tag ${a.action === 'delete' ? 'badge-red' : a.action === 'create' ? 'badge-green' : a.action === 'revert' || a.action === 'rollback_point' ? 'badge-purple' : 'badge-blue'}">${a.action}</span>
            ${isReverted ? `<span class="badge-tag badge-green" style="font-size: 9px; margin-left: 2px;" title="Tato akce již byla vrácena ${a.reverted_at} (${escapeHtml(a.reverted_by || '')})">✔ Vráceno</span>` : ''}
          </td>
          <td style="text-align: center; font-weight: bold;">${a.registration_id ?? '—'}</td>
          <td><code>${escapeHtml(a.field ?? '—')}</code></td>
          <td style="color:#777; max-width: 140px; word-break: break-all;">${escapeHtml(a.old_value ?? '—')}</td>
          <td style="font-weight: bold; max-width: 140px; word-break: break-all;">${escapeHtml(a.new_value ?? '—')}</td>
          <td style="font-size: 11px;">${escapeHtml(a.note ?? '')}</td>
          ${canAudit ? `
            <td style="text-align: center; white-space: nowrap;">
              ${isReversible && !isReverted ? `
                <button class="win-btn" style="padding: 1px 5px; font-size: 10px;" onclick="revertAuditEntry(${a.id})" title="Vrátit POUZE tuto konkrétní akci #${a.id} (obnoví smazaného účastníka nebo vrátí změnu pole)">
                  ↩ Vrátit
                </button>
                <button class="win-btn" style="padding: 1px 5px; font-size: 10px; margin-left: 2px; color: #004488;" onclick="rollbackToAuditEntry(${a.id}, '${escapeHtml(a.ts)}')" title="Vrátit stav zpět k tomuto bodu (vrátí tuto akci i všechny pozdější úpravy)">
                  ⏪ Návrat sem
                </button>
              ` : ''}
              ${isSuper ? `
                <button class="win-btn" style="padding: 1px 4px; font-size: 10px; color: #a00; margin-left: 2px;" onclick="deleteAuditEntry(${a.id})" title="Smazat tento záznam audit logu">
                  🗑
                </button>
              ` : ''}
            </td>
          ` : ''}
        </tr>
      `;
    }).join('');
  } catch (err) {
    console.error('loadAuditLog error:', err);
  }
}

async function revertAuditEntry(id) {
  try {
    const res = await apiFetch(`/api/admin/audit/${id}/revert`, { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Chyba při vracení akce');

    showActionToast('Změna byla úspěšně vrácena');
    await loadAuditLog();
    await reloadAdminDataIfLoaded();
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  }
}

async function rollbackToAuditEntry(targetId, ts) {
  if (!confirm(`Opravdu si přejete provést hromadný návrat v čase k bodu #${targetId} (${ts})?\n\nVšechny úpravy, nově přidaní účastníci i smazání, které se staly od tohoto okamžiku po současnost, budou vráceny zpět.`)) {
    return;
  }
  try {
    const res = await apiFetch(`/api/admin/audit/${targetId}/rollback-to`, { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Chyba při hromadném návratu v čase');

    const count = data.result?.count ?? 0;
    showActionToast(`Návrat v čase dokončen (vráceno ${count} akcí)`);
    await loadAuditLog();
    await reloadAdminDataIfLoaded();
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  }
}

async function deleteAuditEntry(id) {
  if (!confirm(`Opravdu si přejete smazat auditní záznam #${id}?`)) return;
  try {
    const res = await apiFetch(`/api/admin/audit/${id}`, { method: 'DELETE' });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Chyba při mazání záznamu');
    }
    showActionToast('Záznam byl smazán');
    loadAuditLog();
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  }
}

async function clearAllAuditLog() {
  if (!confirm('Opravdu si přejete smazat CELÝ audit log? Tato akce je nevratná.')) return;
  try {
    const res = await apiFetch('/api/admin/audit', { method: 'DELETE' });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Chyba při mazání audit logu');
    }
    showActionToast('Audit log byl promazán');
    loadAuditLog();
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  }
}

// ========================================================= STATISTIKY ====
let statsFormId = 'all';
let customStatsDebounceTimer = null;

async function loadStats(isManual = false) {
  try {
    const groupBy = document.getElementById('customStatsGroupBy')?.value || '';
    const ageMin = document.getElementById('customStatsAgeMin')?.value || '';
    const ageMax = document.getElementById('customStatsAgeMax')?.value || '';
    const gender = document.getElementById('customStatsGender')?.value || '';
    const search = document.getElementById('customStatsSearch')?.value || '';

    const params = new URLSearchParams();
    if (statsFormId && statsFormId !== 'all') params.set('formId', statsFormId);
    if (groupBy) params.set('groupBy', groupBy);
    if (ageMin) params.set('ageMin', ageMin);
    if (ageMax) params.set('ageMax', ageMax);
    if (gender) params.set('gender', gender);
    if (search) params.set('q', search);

    const res = await apiFetch(`/api/admin/stats?${params.toString()}`);
    if (!res.ok) {
      if (res.status === 403) throw new Error('Nemáte oprávnění k prohlížení statistik.');
      const err = await res.json();
      throw new Error(err.error || 'Chyba při načítání statistik.');
    }

    const data = await res.json();
    if (isManual) showActionToast('Statistiky aktualizovány');

    renderStatsUI(data);
  } catch (err) {
    console.error('loadStats error:', err);
    showActionToast('Chyba statistik: ' + err.message, 'error');
  }
}

function renderBarListHtml(items, emptyMsg = 'Žádná data k zobrazení', teal = false) {
  if (!items || !items.length) {
    return `<div style="color: #666; font-size: 11px; padding: 6px; text-align: center;">${emptyMsg}</div>`;
  }
  return items.map((it) => `
    <div class="stats-bar-row">
      <div class="stats-bar-label" title="${escapeHtml(it.label)}">${escapeHtml(it.label)}</div>
      <div class="stats-bar-track">
        <div class="stats-bar-fill ${teal ? 'teal' : ''}" style="width: ${Math.min(100, Math.max(0, it.pct))}%;"></div>
      </div>
      <div class="stats-bar-val">${it.count} (${it.pct} %)</div>
    </div>
  `).join('');
}

function setChartContent(id, items, emptyMsg = 'Žádná data pro zobrazení', teal = false, maxItems = 0) {
  const el = document.getElementById(id);
  if (!el) return;
  if (!items) {
    el.innerHTML = `<div style="color: #666; font-size: 11px; padding: 6px; text-align: center;">Sloupec nepovolen nebo žádná data</div>`;
    return;
  }
  const slice = maxItems ? items.slice(0, maxItems) : items;
  el.innerHTML = renderBarListHtml(slice, emptyMsg, teal);
}

function initStatsSubTabs() {
  document.querySelectorAll('#statsSubTabs .win-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('#statsSubTabs .win-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      const targetId = tab.dataset.statstab;
      document.querySelectorAll('.stats-subtab-panel').forEach((p) => (p.style.display = 'none'));
      const targetPanel = document.getElementById(targetId);
      if (targetPanel) targetPanel.style.display = 'block';
    });
  });
}

function renderStatsUI(data) {
  const { formId, forms, stats } = data;

  // 1. Aktualizace selectu formulářů
  const formSel = document.getElementById('statsFormSelect');
  if (formSel && forms && forms.length) {
    const curVal = String(formId || 'all');
    formSel.innerHTML = `
      <option value="all" ${curVal === 'all' ? 'selected' : ''}>📁 Všechny databáze dohromady</option>
      ${forms.map((f) => `<option value="${f.id}" ${curVal === String(f.id) ? 'selected' : ''}>${f.is_active ? '🟢' : '⚪'} #${f.id}: ${escapeHtml(f.title)}</option>`).join('')}
    `;
  }

  // 2. PODZÁLOŽKA 1: PŘEHLED & FINANCE
  const totalEl = document.getElementById('kpiTotalCount');
  if (totalEl) totalEl.textContent = Number(stats.totalCount || 0).toLocaleString('cs-CZ');

  const expEl = document.getElementById('kpiExpectedFinance');
  if (expEl) expEl.textContent = stats.mc_finance ? `${Number(stats.mc_finance.totalExpected || 0).toLocaleString('cs-CZ')} Kč` : '—';

  const paidEl = document.getElementById('kpiPaidFinance');
  const paidSubEl = document.getElementById('kpiPaidSub');
  if (paidEl) paidEl.textContent = stats.mc_finance ? `${Number(stats.mc_finance.totalPaid || 0).toLocaleString('cs-CZ')} Kč` : '—';
  if (paidSubEl && stats.mc_finance && stats.mc_finance.totalExpected > 0) {
    paidSubEl.textContent = `${Math.round((stats.mc_finance.totalPaid / stats.mc_finance.totalExpected) * 100)} % uhrazeno`;
  }

  const pendEl = document.getElementById('kpiPendingFinance');
  if (pendEl) pendEl.textContent = stats.mc_finance ? `${Number(stats.mc_finance.totalPending || 0).toLocaleString('cs-CZ')} Kč` : '—';

  const hallEl = document.getElementById('kpiHallDonations');
  const hallSubEl = document.getElementById('kpiHallDonationsSub');
  if (hallEl) hallEl.textContent = stats.mc_finance ? `${Number(stats.mc_finance.hallDonationsTotal || 0).toLocaleString('cs-CZ')} Kč` : '—';
  if (hallSubEl && stats.mc_finance) hallSubEl.textContent = `${stats.mc_finance.hallDonorsCount} štědrých dárců`;

  // Fallbacky pro staré KPI elementy
  const avgAgeEl = document.getElementById('kpiAvgAge');
  if (avgAgeEl && stats.ageStats?.avg !== null) avgAgeEl.textContent = `${stats.ageStats.avg} let`;
  const topCityEl = document.getElementById('kpiTopCity');
  if (topCityEl && stats.cities?.length) topCityEl.textContent = stats.cities[0].label;

  // Grafy Přehled & Finance
  setChartContent('chartStatsPaymentStatus', stats.mc_finance?.paymentStatuses, 'Žádná data plateb', true);
  setChartContent('chartStatsGroups', stats.mc_overview?.groups, 'Žádná data skupin');
  setChartContent('chartStatsAssociations', stats.mc_overview?.associations, 'Žádná data sdružení CASD', true);
  setChartContent('chartStatsAge', stats.ageStats?.brackets, 'Žádná data o věku');
  setChartContent('chartStatsTeamDiscounts', stats.mc_finance?.teamDiscounts, 'Žádné týmové slevy', true);
  setChartContent('chartStatsCongregations', stats.mc_overview?.congregations, 'Žádné sbory CASD');

  // 3. PODZÁLOŽKA 2: KUCHYNĚ & STRAVA
  setChartContent('chartStatsLunchFri', stats.mc_catering?.lunchFriday, 'Žádná volba pátečního oběda', true);
  setChartContent('chartStatsLunchSun', stats.mc_catering?.lunchSunday, 'Žádná volba nedělního oběda');
  setChartContent('chartStatsDiet', stats.mc_catering?.diet || stats.diet, 'Žádné diety', true);
  setChartContent('chartStatsSobotarMeals', stats.mc_catering?.sobotarMeals, 'Žádní sobotáři se stravou');
  setChartContent('chartStatsAllergies', stats.mc_catering?.allergies, 'Žádné nahlášené alergie ani dietní omezení', true);

  // 4. PODZÁLOŽKA 3: UBYTOVÁNÍ & POKOJE
  setChartContent('chartStatsHouses', stats.mc_accommodation?.houses, 'Žádná data ubytování', true);
  setChartContent('chartStatsBeds', stats.mc_accommodation?.bedCounts, 'Žádné vybrané pokoje/postele');

  // 5. PODZÁLOŽKA 4: WORKSHOPY (BLOKY 1–9)
  setChartContent('chartStatsWsGroups', stats.mc_workshops?.group, 'Žádná data ke skupinám workshopů', true);
  setChartContent('chartStatsStaySat', stats.mc_workshops?.staySaturdayAfternoon, 'Žádná data k pobytu v sobotu odpoledne');
  for (let b = 1; b <= 9; b++) {
    const items = stats.mc_workshops?.blocks?.[`blok${b}`];
    setChartContent(`chartStatsBlok${b}`, items, `Žádná data pro Blok ${b}`, b % 2 === 1);
  }

  // 6. PODZÁLOŽKA 5: TRIČKA & MERCH
  setChartContent('chartStatsTshirtWanted', stats.mc_merch?.wanted, 'Žádná data');
  setChartContent('chartStatsTshirtColors', stats.mc_merch?.colors, 'Žádná data', true);
  setChartContent('chartStatsTshirtSizes', stats.mc_merch?.sizes, 'Žádná data');

  // Matice triček pro dodavatele (Velikost × Barva)
  const tbodyMatrix = document.getElementById('tbodyMerchMatrix');
  if (tbodyMatrix) {
    if (!stats.mc_merch || !stats.mc_merch.matrix || !stats.mc_merch.matrix.length) {
      tbodyMatrix.innerHTML = '<tr><td colspan="4" style="padding: 10px; color: #666; text-align: center;">Žádná data o objednaných tričkách nebo sloupec nepovolen.</td></tr>';
    } else {
      let totGreen = 0;
      let totWhite = 0;
      let totAll = 0;
      const rowsHtml = stats.mc_merch.matrix.map((r) => {
        totGreen += r.green;
        totWhite += r.white;
        totAll += r.total;
        return `
          <tr>
            <td style="text-align: left; font-weight: bold; padding: 4px 8px;">${escapeHtml(r.size)}</td>
            <td style="background: #f0fff0; color: #006000; font-weight: bold;">${r.green} ks</td>
            <td style="background: #fafafa; color: #333; font-weight: bold;">${r.white} ks</td>
            <td style="background: #ffffd0; font-weight: bold; color: #000080;">${r.total} ks</td>
          </tr>
        `;
      }).join('');

      tbodyMatrix.innerHTML = `
        ${rowsHtml}
        <tr style="border-top: 2px solid #808080;">
          <td style="text-align: left; font-weight: bold; background: #e0e0e0; padding: 5px 8px;">CELKEM</td>
          <td style="background: #d4ebd4; font-weight: bold; color: #006000;">${totGreen} ks</td>
          <td style="background: #e8e8e8; font-weight: bold; color: #333;">${totWhite} ks</td>
          <td style="background: #ffffb0; font-weight: bold; font-size: 13px; color: #000080;">${totAll} ks</td>
        </tr>
      `;
    }
  }

  // 7. PODZÁLOŽKA 6: DOBROVOLNÍCI & POMOC
  setChartContent('chartStatsVolunteerAreas', stats.mc_volunteers?.areas, 'Žádné vybrané oblasti pomoci', true);
  setChartContent('chartStatsSmallGroups', stats.mc_volunteers?.smallGroupPref, 'Žádná data ke skupinkám');
  setChartContent('chartStatsSponsors', stats.mc_volunteers?.sponsorSupport, 'Žádní sponzoři', true);
  setChartContent('chartStatsTranslation', stats.mc_volunteers?.translation, 'Žádné požadavky na překlad');

  // 8. PODZÁLOŽKA 7: VLASTNÍ ANALÝZA & GRAF
  const customGroupSelect = document.getElementById('customStatsGroupBy');
  if (customGroupSelect && stats.availableColumns) {
    const currentSel = customGroupSelect.value || stats.custom?.groupBy;
    customGroupSelect.innerHTML = stats.availableColumns.map((col) => `
      <option value="${col.key}" ${col.key === currentSel ? 'selected' : ''}>${escapeHtml(col.label)}</option>
    `).join('');
  }

  const customResultArea = document.getElementById('customStatsResultArea');
  if (customResultArea) {
    if (!stats.custom) {
      customResultArea.innerHTML = `<div style="color: #666; font-size: 11px; padding: 10px; text-align: center;">Vyberte sloupec pro zobrazení vlastní analýzy.</div>`;
    } else {
      const c = stats.custom;
      customResultArea.innerHTML = `
        <div style="font-size: 11px; margin-bottom: 8px; color: #333; display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid #808080; padding-bottom: 4px;">
          <span>Výsledky pro: <b>${escapeHtml(c.groupByLabel)}</b> | Vyhovuje filtru: <b>${c.totalFiltered}</b> účastníků (z celkem ${stats.totalCount})</span>
        </div>
        ${renderBarListHtml(c.items, 'Žádný účastník nevyhovuje zadaným filtračním podmínkám.', true)}
      `;
    }
  }
}

function onStatsFormChange() {
  const sel = document.getElementById('statsFormSelect');
  if (sel) statsFormId = sel.value;
  loadStats();
}

function onCustomStatsFilterChange() {
  clearTimeout(customStatsDebounceTimer);
  customStatsDebounceTimer = setTimeout(() => {
    loadStats();
  }, 250);
}

function resetCustomStatsFilters() {
  const ageMin = document.getElementById('customStatsAgeMin');
  const ageMax = document.getElementById('customStatsAgeMax');
  const gender = document.getElementById('customStatsGender');
  const search = document.getElementById('customStatsSearch');
  if (ageMin) ageMin.value = '';
  if (ageMax) ageMax.value = '';
  if (gender) gender.value = '';
  if (search) search.value = '';
  loadStats();
}

// ========================================================= POŠTA A E-MAILY ====
let emailConfig = null;
let emailTemplates = [];
let emailPreviewDebounce = null;
let currentEditingTemplate = null;

function initEmailSubTabs() {
  document.querySelectorAll('#emailSubTabs .win-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('#emailSubTabs .win-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      const target = tab.dataset.emailtab;
      document.querySelectorAll('.email-subtab-panel').forEach((p) => (p.style.display = 'none'));
      const p = document.getElementById(`email-subtab-${target}`);
      if (p) p.style.display = 'flex';

      if (target === 'compose') {
        renderEmailPreview();
        updateEmailRecipientTargets();
      } else if (target === 'templates') {
        renderEmailTemplatesList();
      } else if (target === 'history') {
        loadEmailHistoryCampaigns();
      } else if (target === 'settings') {
        loadEmailSettingsForm();
      }
    });
  });
}

async function loadEmailModule() {
  try {
    populateTableVariableSelects();
    initVariableFieldFocusTracking();
    const cfgRes = await apiFetch('/api/admin/email/config');
    if (cfgRes.ok) {
      const cfgData = await cfgRes.json();
      emailConfig = cfgData.config || {};
      updateEmailSimulationBadge();
      loadEmailSettingsForm();
    }

    await Promise.all([loadEmailTemplates(), loadEmailHistoryCampaigns()]);
    updateEmailRecipientTargets();

    const testInput = document.getElementById('emailTestTargetInput');
    if (testInput && !testInput.value && currentUser?.email) {
      testInput.value = currentUser.email;
    }

    await renderEmailPreview();
  } catch (err) {
    console.error('loadEmailModule error:', err);
    showActionToast('Chyba načítání pošty: ' + err.message, 'error');
  }
}

function updateEmailSimulationBadge() {
  const badge = document.getElementById('emailSimulationBadge');
  if (!badge) return;
  const isSim = !!emailConfig?.simulationMode;
  badge.style.display = isSim ? 'inline-block' : 'none';
  badge.textContent = '🧪 SIMULACE AKTIVNÍ (E-maily se fyzicky neodesílají)';
}

async function loadEmailTemplates() {
  try {
    const res = await apiFetch('/api/admin/email/templates');
    if (!res.ok) throw new Error('Nelze načíst šablony');
    const data = await res.json();
    emailTemplates = data.templates || [];

    const select = document.getElementById('emailTemplateSelect');
    if (select) {
      select.innerHTML = emailTemplates.map((t) => `
        <option value="${t.id}">${escapeHtml(t.name)} ${t.is_system ? '🔒' : ''}</option>
      `).join('');

      if (emailTemplates.length) {
        onEmailTemplateSelect(emailTemplates[0].id);
      }
    }

    renderEmailTemplatesList();
  } catch (err) {
    console.error('loadEmailTemplates error:', err);
  }
}

function onEmailTemplateSelect(id) {
  const tpl = emailTemplates.find((t) => String(t.id) === String(id));
  if (!tpl) return;
  const subjInput = document.getElementById('emailSubjectInput');
  const bodyInput = document.getElementById('emailBodyInput');
  if (subjInput) subjInput.value = tpl.subject || '';
  if (bodyInput) bodyInput.value = tpl.body || '';
  renderEmailPreview();
  updateEmailRecipientTargets();
}

function insertEmailVariable(varName) {
  insertEmailVariableSmart(varName);
}

function onEmailContentChanged() {
  updateEmailRecipientTargets();
  clearTimeout(emailPreviewDebounce);
  emailPreviewDebounce = setTimeout(() => {
    renderEmailPreview();
  }, 300);
}

function extractEmailBodyForPreview(html) {
  if (!html) return '';
  const bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  return bodyMatch ? bodyMatch[1].trim() : html;
}

async function renderEmailPreview() {
  const previewBox = document.getElementById('emailLivePreview');
  if (!previewBox) return;

  const subject = document.getElementById('emailSubjectInput')?.value || '';
  const body = document.getElementById('emailBodyInput')?.value || '';
  const select = document.getElementById('emailTemplateSelect');
  const tplId = select ? select.value : null;

  const mode = document.querySelector('input[name="emailTargetMode"]:checked')?.value || (selectedRegistrationIds.size > 0 ? 'selected' : 'filtered');
  let sampleReg = null;
  if (mode === 'selected' && selectedRegistrationIds.size > 0) {
    const firstSelectedId = selectedRegistrationIds.values().next().value;
    sampleReg = (currentRegistrations || []).find((r) => Number(r.id) === Number(firstSelectedId)) || { id: firstSelectedId };
  } else {
    sampleReg = (currentRegistrations || []).find((r) => r.email && r.email.trim());
  }

  try {
    const res = await apiFetch('/api/admin/email/preview', {
      method: 'POST',
      body: JSON.stringify({
        templateId: tplId,
        customSubject: subject,
        customBody: body,
        registrationId: sampleReg ? sampleReg.id : null
      })
    });
    if (!res.ok) throw new Error('Chyba kompilace náhledu');
    const data = await res.json();
    if (data.ok && data.preview) {
      const sanitized = extractEmailBodyForPreview(data.preview.html);
      previewBox.innerHTML = `
        <div style="border-bottom: 1px solid #ccc; padding-bottom: 6px; margin-bottom: 8px; flex-shrink: 0;">
          <div><b>Předmět:</b> ${escapeHtml(data.preview.subject)}</div>
          <div style="font-size: 11px; color: #666; margin-top: 3px;">
            <b>Pro:</b> ${escapeHtml(data.preview.to || 'jan.novak@example.cz')} &nbsp;|&nbsp;
            <b>Variabilní symbol:</b> <span style="color:#000080; font-weight:bold;">${escapeHtml(data.preview.vs || '—')}</span> &nbsp;|&nbsp;
            <b>Částka:</b> <span style="color:#008000; font-weight:bold;">${escapeHtml(String(data.preview.amount || '—'))} Kč</span>
          </div>
        </div>
        <div class="email-preview-rendered-body" style="background: #fdfdfd;">${sanitized}</div>
      `;
    }
  } catch (err) {
    previewBox.innerHTML = `<span style="color:#b00;">Chyba náhledu: ${escapeHtml(err.message)}</span>`;
  }
}

function updateEmailRecipientTargets() {
  const mode = document.querySelector('input[name="emailTargetMode"]:checked')?.value || (selectedRegistrationIds.size > 0 ? 'selected' : 'filtered');
  const filteredWithEmail = (currentRegistrations || []).filter((r) => r.email && r.email.trim());
  const btnCountBadge = document.getElementById('emailSendCountBadge');
  const bulkBtn = document.getElementById('emailSendBulkBtn');

  const filteredEl = document.getElementById('emailTargetFilteredCount');
  if (filteredEl) filteredEl.textContent = filteredWithEmail.length;

  const selectedCountEl = document.getElementById('emailTargetSelectedCount');
  if (selectedCountEl) selectedCountEl.textContent = selectedRegistrationIds.size;

  let count = 0;
  let candidateIds = [];
  if (mode === 'selected') {
    candidateIds = Array.from(selectedRegistrationIds);
    count = candidateIds.length;
    if (bulkBtn) bulkBtn.textContent = `🚀 Odeslat zprávu ručně vybraným (${count})`;
  } else if (mode === 'filtered') {
    candidateIds = filteredWithEmail.map((r) => r.id);
    count = candidateIds.length;
    if (bulkBtn) bulkBtn.textContent = `🚀 Odeslat zprávu vyfiltrovaným (${count})`;
  } else if (mode === 'all') {
    candidateIds = filteredWithEmail.map((r) => r.id);
    count = lastTotalMatchedRows || currentRegistrations.length;
    if (bulkBtn) bulkBtn.textContent = `🚀 Odeslat zprávu všem v databázi (${count})`;
  } else {
    count = 1;
    if (bulkBtn) bulkBtn.textContent = `✉️ Odeslat zkušební test (1)`;
  }

  const tplId = document.getElementById('emailTemplateSelect')?.value;
  const activeTpl = emailTemplates.find((t) => String(t.id) === String(tplId));
  const subj = document.getElementById('emailSubjectInput')?.value || activeTpl?.subject || '';
  const alreadySentCount = mode === 'single'
    ? 0
    : countAlreadySentForCompose({ templateKey: activeTpl?.key || '', subject: subj, candidateIds });
  const hintEl = document.getElementById('emailSkippedCountHint');
  if (hintEl) {
    hintEl.textContent = alreadySentCount > 0 ? ` (${alreadySentCount} již dostalo)` : '';
  }

  if (btnCountBadge) btnCountBadge.textContent = count;
}

async function sendTestEmailDirect() {
  const mode = document.querySelector('input[name="emailTargetMode"]:checked')?.value || 'filtered';
  const filteredWithEmail = (currentRegistrations || []).filter((r) => r.email && r.email.trim());
  let activeReg = null;

  if (mode === 'selected' && selectedRegistrationIds.size > 0) {
    const firstSelectedId = selectedRegistrationIds.values().next().value;
    activeReg = (currentRegistrations || []).find((r) => Number(r.id) === Number(firstSelectedId)) || { id: firstSelectedId };
  } else {
    activeReg = filteredWithEmail.length > 0 ? filteredWithEmail[0] : null;
  }

  const targetInput = document.getElementById('emailTestTargetInput');
  let targetEmail = targetInput?.value.trim();

  // Pokud je pole prázdné, zkusíme použít e-mail vybraného/vyfiltrovaného účastníka
  if (!targetEmail && activeReg?.email) {
    targetEmail = activeReg.email.trim();
    if (targetInput) targetInput.value = targetEmail;
  }

  if (!targetEmail || !targetEmail.includes('@')) {
    showActionToast('Zadejte platný testovací e-mail', 'error');
    targetInput?.focus();
    return;
  }

  const subject = document.getElementById('emailSubjectInput')?.value || '';
  const body = document.getElementById('emailBodyInput')?.value || '';
  const tplId = document.getElementById('emailTemplateSelect')?.value;

  showActionToast('Odesílám testovací e-mail...');

  try {
    const res = await apiFetch('/api/admin/email/test', {
      method: 'POST',
      body: JSON.stringify({
        targetEmail,
        templateId: tplId,
        customSubject: subject,
        customBody: body,
        registrationId: activeReg ? activeReg.id : null
      })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Chyba při odesílání testu');

    showActionToast(data.simulated
      ? `Zkušební e-mail simulován pro ${targetEmail}`
      : `Zkušební e-mail úspěšně odeslán na ${targetEmail}!`
    );
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  }
}

async function triggerBulkSend() {
  const mode = document.querySelector('input[name="emailTargetMode"]:checked')?.value || 'filtered';
  if (mode === 'single') {
    return sendTestEmailDirect();
  }

  let recipientIds = [];
  if (mode === 'selected') {
    recipientIds = Array.from(selectedRegistrationIds);
  } else if (mode === 'filtered') {
    recipientIds = (currentRegistrations || [])
      .filter((r) => r.email && r.email.trim())
      .map((r) => r.id);
  } else {
    try {
      const formParam = currentFormId ? `&formId=${currentFormId}` : '';
      const res = await apiFetch(`/api/admin/registrations?pageSize=10000&columns=id,email${formParam}`);
      if (res.ok) {
        const d = await res.json();
        recipientIds = (d.rows || []).filter((r) => r.email && r.email.trim()).map((r) => r.id);
      }
    } catch {
      recipientIds = (currentRegistrations || []).filter((r) => r.email).map((r) => r.id);
    }
  }

  if (!recipientIds.length) {
    showActionToast('Žádní účastníci k odeslání e-mailu', 'error');
    return;
  }

  const subject = document.getElementById('emailSubjectInput')?.value || '';
  const body = document.getElementById('emailBodyInput')?.value || '';
  const tplId = document.getElementById('emailTemplateSelect')?.value;
  const skipAlreadySent = Boolean(document.getElementById('emailSkipAlreadySent')?.checked);

  const btn = document.getElementById('emailSendBulkBtn');
  const progBox = document.getElementById('emailSendingProgressBar');
  const progText = document.getElementById('emailProgressText');
  const progPct = document.getElementById('emailProgressPercent');
  const progInner = document.getElementById('emailProgressInner');

  if (btn) btn.disabled = true;
  if (progBox) progBox.style.display = 'block';
  if (progText) progText.textContent = `Odesílám e-maily příjemcům (${recipientIds.length})...`;
  if (progInner) progInner.style.width = '30%';
  if (progPct) progPct.textContent = '30 %';

  try {
    const res = await apiFetch('/api/admin/email/send-bulk', {
      method: 'POST',
      body: JSON.stringify({
        recipientIds,
        templateId: tplId,
        customSubject: subject,
        customBody: body,
        skipAlreadySent
      })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Chyba při hromadném odesílání');

    if (progInner) progInner.style.width = '100%';
    if (progPct) progPct.textContent = '100 %';

    const simNote = data.simulated ? ' [Simulace]' : '';
    const skippedNote = data.skipped ? ` (vynecháno ${data.skipped} duplicit)` : '';
    showActionToast(`Hromadná pošta: Odesláno ${data.sent} z ${data.total} příjemců${skippedNote}${simNote}`);
    if (progText) progText.textContent = `Dokončeno: Odesláno ${data.sent} z ${data.total} zpráv${skippedNote}${simNote}.`;

    await loadEmailHistoryCampaigns();
    loadRegistrations(false);

    setTimeout(() => {
      if (progBox) progBox.style.display = 'none';
    }, 4000);
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
    if (progText) progText.textContent = 'Chyba: ' + err.message;
  } finally {
    if (btn) btn.disabled = false;
  }
}

function renderEmailTemplatesList() {
  const container = document.getElementById('emailTemplatesList');
  if (!container) return;

  if (!emailTemplates.length) {
    container.innerHTML = '<div style="padding: 10px; color: #666; font-size: 11px;">Žádné šablony.</div>';
    return;
  }

  container.innerHTML = emailTemplates.map((t) => `
    <div class="template-item-row ${currentEditingTemplate?.id === t.id ? 'active' : ''}"
         style="padding: 5px 8px; cursor: pointer; border-bottom: 1px solid #ddd; font-size: 11px; display: flex; justify-content: space-between; align-items: center;"
         onclick="selectTemplateForEdit(${t.id})">
      <div>
        <b>${escapeHtml(t.name)}</b>
        <div style="font-size: 10px; color: #666;">${escapeHtml(t.subject)}</div>
      </div>
      <div>${t.is_system ? '<span title="Systémová šablona" style="font-size: 10px;">🔒</span>' : ''}</div>
    </div>
  `).join('');

  if (!currentEditingTemplate && emailTemplates.length) {
    selectTemplateForEdit(emailTemplates[0].id);
  }
}

function selectTemplateForEdit(id) {
  const tpl = emailTemplates.find((t) => Number(t.id) === Number(id));
  if (!tpl) return;
  currentEditingTemplate = tpl;

  const idEl = document.getElementById('editTplId');
  const nameEl = document.getElementById('editTplName');
  const keyEl = document.getElementById('editTplKey');
  const subjEl = document.getElementById('editTplSubject');
  const bodyEl = document.getElementById('editTplBody');

  if (idEl) idEl.value = tpl.id;
  if (nameEl) nameEl.value = tpl.name || '';
  if (keyEl) keyEl.value = tpl.key || '';
  if (subjEl) subjEl.value = tpl.subject || '';
  if (bodyEl) bodyEl.value = tpl.body || '';

  const delBtn = document.getElementById('btnDeleteTpl');
  if (delBtn) {
    delBtn.style.display = tpl.is_system ? 'none' : 'inline-block';
  }

  document.querySelectorAll('#emailTemplatesList .template-item-row').forEach((r) => r.classList.remove('active'));
}

function newEmailTemplate() {
  currentEditingTemplate = { id: '', key: '', name: 'Nová šablona', subject: '', body: '', is_system: 0 };
  const idEl = document.getElementById('editTplId');
  const nameEl = document.getElementById('editTplName');
  const keyEl = document.getElementById('editTplKey');
  const subjEl = document.getElementById('editTplSubject');
  const bodyEl = document.getElementById('editTplBody');

  if (idEl) idEl.value = '';
  if (nameEl) nameEl.value = 'Nová šablona';
  if (keyEl) keyEl.value = 'tpl_' + Date.now().toString(36);
  if (subjEl) subjEl.value = 'Předmět zprávy';
  if (bodyEl) bodyEl.value = 'Dobrý den {{first_name}},\n\n...';

  const delBtn = document.getElementById('btnDeleteTpl');
  if (delBtn) delBtn.style.display = 'none';
  document.getElementById('editTplName')?.focus();
}

async function saveCurrentTpl() {
  const id = document.getElementById('editTplId')?.value || null;
  const name = document.getElementById('editTplName')?.value.trim();
  const key = document.getElementById('editTplKey')?.value.trim();
  const subject = document.getElementById('editTplSubject')?.value.trim();
  const body = document.getElementById('editTplBody')?.value || '';

  if (!name || !subject) {
    showActionToast('Vyplňte název i předmět šablony', 'error');
    return;
  }

  try {
    const res = await apiFetch('/api/admin/email/templates', {
      method: 'POST',
      body: JSON.stringify({ id: id ? Number(id) : undefined, key, name, subject, body })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Chyba při ukládání šablony');

    showActionToast('Šablona uložena');
    await loadEmailTemplates();
    if (data.template) selectTemplateForEdit(data.template.id);
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  }
}

async function deleteCurrentTpl() {
  const id = document.getElementById('editTplId')?.value;
  if (!id) return;
  try {
    const res = await apiFetch(`/api/admin/email/templates/${id}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Nelze smazat šablonu');

    showActionToast('Šablona smazána');
    currentEditingTemplate = null;
    await loadEmailTemplates();
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  }
}

let smtpPasswordRevealed = false;
let realSmtpPassword = '';

function loadEmailSettingsForm() {
  if (!emailConfig) return;
  const f = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.value = val ?? '';
  };
  f('cfgSmtpHost', emailConfig.smtpHost);
  f('cfgSmtpPort', emailConfig.smtpPort);
  f('cfgSmtpUser', emailConfig.smtpUser);

  // Bezpečné zobrazení: pokud je heslo uloženo, zobrazíme zástupný znak
  const hasPass = Boolean(emailConfig.smtpPass || emailConfig.hasSmtpPass);
  if (hasPass) {
    f('cfgSmtpPass', '••••••••••••••••');
  } else {
    f('cfgSmtpPass', '');
  }

  // Reset stavu zobrazení hesla
  smtpPasswordRevealed = false;
  realSmtpPassword = '';
  const btn = document.getElementById('btnToggleSmtpPass');
  if (btn) btn.textContent = '👁️ Zobrazit';
  const passInput = document.getElementById('cfgSmtpPass');
  if (passInput) passInput.type = 'password';

  f('cfgSenderName', emailConfig.senderName);
  f('cfgSenderEmail', emailConfig.senderEmail);
  f('cfgBankAccount', emailConfig.bankAccount);
  f('cfgDefaultAmount', emailConfig.defaultAmount);
  f('cfgCurrency', emailConfig.bankCurrency || 'CZK');

  const prices = emailConfig.ticketPricing || {};
  f('cfgPriceStandard', prices.Standard ?? 800);
  f('cfgPriceStudent', prices.Student ?? 500);
  f('cfgPriceVip', prices.VIP ?? 1500);

  const autoConf = document.getElementById('cfgAutoConfirm');
  if (autoConf) autoConf.checked = emailConfig.autoConfirmEnabled !== false;

  const simMode = document.getElementById('cfgSimulationMode');
  if (simMode) simMode.checked = !!emailConfig.simulationMode;
}

async function toggleSmtpPasswordVisibility() {
  const passInput = document.getElementById('cfgSmtpPass');
  const btn = document.getElementById('btnToggleSmtpPass');
  if (!passInput) return;

  if (smtpPasswordRevealed) {
    passInput.type = 'password';
    if (!realSmtpPassword) {
      passInput.value = '••••••••••••••••';
    }
    if (btn) btn.textContent = '👁️ Zobrazit';
    smtpPasswordRevealed = false;
  } else {
    // Načteme skutečné heslo ze serveru, pokud ho ještě nemáme
    if (!realSmtpPassword) {
      try {
        const res = await apiFetch('/api/admin/email/reveal-pass');
        if (res.ok) {
          const data = await res.json();
          realSmtpPassword = data.smtpPass || '';
        }
      } catch (err) {
        console.warn('Nepodařilo se načíst heslo ze serveru:', err);
      }
    }

    if (realSmtpPassword) {
      passInput.value = realSmtpPassword;
    }
    passInput.type = 'text';
    if (btn) btn.textContent = '🙈 Skrýt';
    smtpPasswordRevealed = true;
  }
}

async function copySmtpPassword() {
  let passToCopy = '';
  if (realSmtpPassword) {
    passToCopy = realSmtpPassword;
  } else {
    try {
      const res = await apiFetch('/api/admin/email/reveal-pass');
      if (res.ok) {
        const data = await res.json();
        realSmtpPassword = data.smtpPass || '';
        passToCopy = realSmtpPassword;
      }
    } catch (err) {
      console.warn('Chyba při načítání hesla k uložení:', err);
    }
  }

  if (!passToCopy) {
    const val = document.getElementById('cfgSmtpPass')?.value;
    if (val && !val.includes('•') && !val.includes('*')) {
      passToCopy = val;
    }
  }

  if (passToCopy) {
    try {
      await navigator.clipboard.writeText(passToCopy);
      showActionToast('📋 Heslo aplikace zkopírováno do schránky');
    } catch {
      showActionToast('Heslo: ' + passToCopy);
    }
  } else {
    showActionToast('Žádné heslo není v paměti uloženo', 'warning');
  }
}

async function saveEmailSettingsForm(e) {
  if (e) e.preventDefault();
  const passVal = document.getElementById('cfgSmtpPass')?.value;
  const body = {
    smtpHost: document.getElementById('cfgSmtpHost')?.value.trim(),
    smtpPort: Number(document.getElementById('cfgSmtpPort')?.value) || 465,
    smtpUser: document.getElementById('cfgSmtpUser')?.value.trim(),
    smtpPass: passVal,
    senderName: document.getElementById('cfgSenderName')?.value.trim(),
    senderEmail: document.getElementById('cfgSenderEmail')?.value.trim(),
    bankAccount: document.getElementById('cfgBankAccount')?.value.trim(),
    defaultAmount: Number(document.getElementById('cfgDefaultAmount')?.value) || 800,
    ticketPricing: {
      Standard: Number(document.getElementById('cfgPriceStandard')?.value) || 800,
      Student: Number(document.getElementById('cfgPriceStudent')?.value) || 500,
      VIP: Number(document.getElementById('cfgPriceVip')?.value) || 1500
    },
    autoConfirmEnabled: document.getElementById('cfgAutoConfirm')?.checked ?? true,
    simulationMode: document.getElementById('cfgSimulationMode')?.checked ?? true
  };

  try {
    const res = await apiFetch('/api/admin/email/config', {
      method: 'POST',
      body: JSON.stringify(body)
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Chyba při ukládání nastavení pošty');

    emailConfig = data.config || {};
    realSmtpPassword = ''; // reset vyrovnávací paměti
    updateEmailSimulationBadge();
    showActionToast('Nastavení pošty bylo trvale uloženo (.env i databáze)');
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  }
}

function setSmtpPreset(provider) {
  const hostEl = document.getElementById('cfgSmtpHost');
  const portEl = document.getElementById('cfgSmtpPort');
  const userEl = document.getElementById('cfgSmtpUser');

  if (provider === 'seznam') {
    if (hostEl) hostEl.value = 'smtp.seznam.cz';
    if (portEl) portEl.value = 465;
    if (userEl && !userEl.value) userEl.placeholder = 'vas-ucet@seznam.cz';
    showActionToast('Předvolba Seznam.cz nastavena (smtp.seznam.cz:465)');
  } else if (provider === 'gmail') {
    if (hostEl) hostEl.value = 'smtp.gmail.com';
    if (portEl) portEl.value = 465;
    if (userEl && !userEl.value) userEl.placeholder = 'vas-ucet@gmail.com';
    showActionToast('Předvolba Gmail nastavena (smtp.gmail.com:465)');
  } else {
    if (hostEl) hostEl.value = '';
    if (portEl) portEl.value = 465;
  }
}

async function testSmtpConnection() {
  const statusEl = document.getElementById('smtpTestStatus');
  if (statusEl) {
    statusEl.innerHTML = '<span style="color:#666;">⏳ Testuji spojení se serverem...</span>';
  }

  const host = document.getElementById('cfgSmtpHost')?.value.trim();
  const port = document.getElementById('cfgSmtpPort')?.value.trim();
  const user = document.getElementById('cfgSmtpUser')?.value.trim();
  const pass = document.getElementById('cfgSmtpPass')?.value;
  const simulationMode = document.getElementById('cfgSimulationMode')?.checked;

  try {
    const res = await apiFetch('/api/admin/email/verify-smtp', {
      method: 'POST',
      body: JSON.stringify({
        smtpHost: host,
        smtpPort: port,
        smtpUser: user,
        smtpPass: pass,
        simulationMode
      })
    });
    const data = await res.json();
    if (res.ok && data.ok) {
      if (statusEl) {
        statusEl.innerHTML = data.simulated
          ? '<span style="color:#b56500;">⚠️ Režim simulace (připraven pro bezpečný vývoj)</span>'
          : `<span style="color:#007500;">✔ Spojení se SMTP (${escapeHtml(data.host)}) je funkční!</span>`;
      }
      showActionToast('Test SMTP proběhl v pořádku');
    } else {
      throw new Error(data.error || 'Chyba ověření SMTP');
    }
  } catch (err) {
    if (statusEl) {
      statusEl.innerHTML = `<span style="color:#b00;">❌ Chyba: ${escapeHtml(err.message)}</span>`;
    }
    showActionToast('Chyba spojení SMTP: ' + err.message, 'error');
  }
}

// escapeHtml helper imported from ./admin/core/index.js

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
      if (e.key === 'Enter') {
        clearTimeout(searchDebounce);
        currentPage = 1;
        loadRegistrations();
      }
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
      if (!fastCellEditActive || (!currentUser?.permissions?.canEdit && !currentUser?.permissions?.superadmin)) return;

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
      if (fastCellEditActive && (currentUser?.permissions?.canEdit || currentUser?.permissions?.superadmin)) {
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

  // Close start menu & export dropdown when clicking elsewhere
  document.addEventListener('click', (e) => {
    const menu = document.getElementById('startMenu');
    const startB = document.getElementById('startBtn');
    if (menu && menu.style.display === 'flex') {
      if (!e.target.closest('#startMenu') && !e.target.closest('#startBtn')) {
        menu.style.display = 'none';
        if (startB) startB.classList.remove('active');
      }
    }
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
window.loadUsers = loadUsers;
window.openUserPermModal = openUserPermModal;
window.closeUserPermModal = closeUserPermModal;
window.onModulePermToggle = onModulePermToggle;
window.setUserColsPreset = setUserColsPreset;
window.saveUserPermChanges = saveUserPermChanges;
window.deleteUser = deleteUser;
window.loadSyncStatus = loadSyncStatus;
window.triggerSyncNow = triggerSyncNow;
window.triggerForcePush = triggerForcePush;
window.loadSyncIssues = loadSyncIssues;
window.resolveIssue = resolveIssue;
window.resolveAllIssues = resolveAllIssues;
window.loadBackups = loadBackups;
window.renderBackupsTable = renderBackupsTable;
window.createBackupNow = createBackupNow;
window.loadAuditLog = loadAuditLog;
window.minimizeAdminWindow = minimizeAdminWindow;
window.restoreAdminWindow = restoreAdminWindow;
window.toggleAdminMinimize = toggleAdminMinimize;
window.toggleMaximizeAdminWindow = toggleMaximizeAdminWindow;
window.closeAdminWindow = closeAdminWindow;
window.openAdminWindow = openAdminWorkspace;
window.showDesktop = showDesktop;
window.reloadAdminDataIfLoaded = reloadAdminDataIfLoaded;
window.dismissClosedDialog = dismissClosedDialog;
window.toggleStartMenu = toggleStartMenu;
window.switchToTab = switchToTab;
window.showAboutDialog = showAboutDialog;
window.closeAboutDialog = closeAboutDialog;
window.deleteAuditEntry = deleteAuditEntry;
window.clearAllAuditLog = clearAllAuditLog;
window.revertAuditEntry = revertAuditEntry;
window.rollbackToAuditEntry = rollbackToAuditEntry;
window.showActionToast = showActionToast;
window.openAdminFormStudio = openAdminFormStudio;
window.copyAdminParticipantLink = copyAdminParticipantLink;
window.openAdminParticipantPreview = openAdminParticipantPreview;
window.openRenameFormBox = openRenameFormBox;
window.closeRenameFormBox = closeRenameFormBox;
window.submitRenameForm = submitRenameForm;
window.deleteAdminForm = deleteAdminForm;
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
window.loadStats = loadStats;
window.onStatsFormChange = onStatsFormChange;
window.onCustomStatsFilterChange = onCustomStatsFilterChange;
window.resetCustomStatsFilters = resetCustomStatsFilters;
window.initEmailSubTabs = initEmailSubTabs;
window.loadEmailModule = loadEmailModule;
window.updateEmailRecipientTargets = updateEmailRecipientTargets;
window.onEmailTemplateSelect = onEmailTemplateSelect;
window.insertEmailVariable = insertEmailVariable;
window.onEmailContentChanged = onEmailContentChanged;
window.renderEmailPreview = renderEmailPreview;
window.sendTestEmailDirect = sendTestEmailDirect;
window.triggerBulkSend = triggerBulkSend;
window.renderEmailTemplatesList = renderEmailTemplatesList;
window.selectTemplateForEdit = selectTemplateForEdit;
window.newEmailTemplate = newEmailTemplate;
window.saveCurrentTpl = saveCurrentTpl;
window.deleteCurrentTpl = deleteCurrentTpl;
window.loadEmailSettingsForm = loadEmailSettingsForm;
window.saveEmailSettingsForm = saveEmailSettingsForm;
window.testSmtpConnection = testSmtpConnection;
window.toggleSmtpPasswordVisibility = toggleSmtpPasswordVisibility;
window.copySmtpPassword = copySmtpPassword;
window.setSmtpPreset = setSmtpPreset;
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
window.initStatsSubTabs = initStatsSubTabs;

// Automatické tiché obnovování tabulky na pozadí (každých 15 s), aby změny z Google Sheets byly hned vidět
setInterval(() => {
  if (!currentUser || currentUser.status !== 'active') return;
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
    initEventListeners();
    checkAuth();
  });
} else {
  initEventListeners();
  checkAuth();
}
