// =============================================================================
//  Win98 Admin Window: Servisní režim (logy, uživatelé, sync, zálohy & Disk, audit)
// =============================================================================

import {
  apiFetch,
  escapeHtml,
  showActionToast,
  applyRootOwnerBadge,
  adminState,
  updateAdminState,
  openServiceWindowDom,
  minimizeServiceWindowDom,
  closeServiceWindowDom
} from '../core/index.js';
import { loadServiceLogs } from './service-logs.js';
import { loadServiceFeedbackTickets } from './feedback-tickets.js';
import { stopSyncTimer } from './sync.js';

const VALID_SERVICE_TABS = new Set(['logs', 'tickets', 'users', 'sync', 'backups', 'audit']);
let activeServiceTab = 'logs';

/**
 * Updates the #serviceWindow title and desktop user badge from current user state.
 */
function syncServiceWindowHeader() {
  if (typeof document === 'undefined') return;
  const user = adminState.currentUser;
  const titleEl = document.getElementById('serviceWindowTitle');
  if (titleEl) titleEl.textContent = 'Servis';

  const badgeEl = document.getElementById('desktopUserBadge');
  applyRootOwnerBadge(badgeEl, user);
}

/**
 * Opens or focuses the standalone Win98 Service window (#serviceWindow).
 * @param {string} [initialTab='logs']
 * @returns {boolean}
 */
export function openServiceWindow(initialTab = 'logs') {
  const perms = adminState.currentUser?.permissions || {};
  if (!perms.canService && !perms.superadmin) {
    showActionToast('Přístup do okna Servis vyžaduje servisní oprávnění.', 'error');
    return false;
  }
  syncServiceWindowHeader();
  openServiceWindowDom();
  const targetTab = VALID_SERVICE_TABS.has(initialTab) ? initialTab : (activeServiceTab || 'logs');
  switchServiceTab(targetTab);
  return true;
}

/**
 * Closes the standalone Service window and hides its taskbar button.
 */
export function closeServiceWindow() {
  stopSyncTimer();
  closeServiceWindowDom();
}

/**
 * Minimizes the standalone Service window into the taskbar.
 */
export function minimizeServiceWindow() {
  minimizeServiceWindowDom();
}

/**
 * Toggles the standalone Service window between minimized and restored state.
 */
export function toggleServiceMinimize() {
  if (typeof document === 'undefined') return;
  const win = document.getElementById('serviceWindow');
  if (!win || win.style.display === 'none') {
    openServiceWindow(activeServiceTab || 'logs');
  } else {
    minimizeServiceWindowDom();
  }
}

/**
 * Switches the active tab inside #serviceWindow and loads that tab's data.
 * @param {string} [tabName='logs']
 */
export function switchServiceTab(tabName = 'logs') {
  const resolved = VALID_SERVICE_TABS.has(tabName) ? tabName : 'logs';
  if (resolved !== 'sync') stopSyncTimer();
  activeServiceTab = resolved;

  if (typeof document !== 'undefined') {
    document.querySelectorAll('#serviceTabs .win-tab').forEach((btn) => {
      if (btn.dataset?.srvview === resolved) btn.classList.add('active');
      else btn.classList.remove('active');
    });

    document.querySelectorAll('#serviceWindow .view-panel').forEach((panel) => {
      panel.style.display = 'none';
    });

    const panelId = resolved === 'logs' ? 'view-service' : `view-${resolved}`;
    const targetPanel = document.getElementById(panelId);
    if (targetPanel) targetPanel.style.display = 'flex';
  }

  if (resolved === 'logs') {
    loadServiceLogs();
  } else if (resolved === 'tickets') {
    loadServiceFeedbackTickets();
  } else if (resolved === 'users') {
    window?.loadUsers?.();
  } else if (resolved === 'sync') {
    window?.loadSyncStatus?.();
  } else if (resolved === 'backups') {
    const backupsTask = typeof window?.loadBackups === 'function' ? window.loadBackups() : Promise.resolve();
    Promise.all([loadDriveBackupStatus(), backupsTask]).then(() => {
      if (typeof window?.renderBackupsTable === 'function') window.renderBackupsTable();
    });
  } else if (resolved === 'audit') {
    window?.loadAuditLog?.();
  }
}

/**
 * Renders the Google Drive Backup fieldset inside #view-backups.
 * @param {object} [drive={}]
 */
function renderDriveBackupPanel(drive = {}) {
  if (typeof document === 'undefined') return;
  const statusEl = document.getElementById('driveStatusText');
  const connectBtn = document.getElementById('driveConnectBtn');
  const disconnectBtn = document.getElementById('driveDisconnectBtn');
  const folderInput = document.getElementById('driveFolderInput');
  const autoCheck = document.getElementById('driveAutoUploadCheck');
  const lastStatusEl = document.getElementById('driveLastStatusText');

  const configured = Boolean(drive.configured);
  const connected = Boolean(drive.connected);

  if (statusEl) {
    if (!configured) {
      statusEl.innerHTML = '<span style="color:#8a5000; font-weight:bold;">⚠️ Google OAuth není na tomto serveru nakonfigurováno (chybí GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET).</span>';
    } else if (connected) {
      const connTime = drive.connectedAt ? ` <span style="color:#555;">(připojeno: ${escapeHtml(drive.connectedAt)})</span>` : '';
      statusEl.innerHTML = `<span style="color:#006400; font-weight:bold;">🟢 Připojeno k Google Disku:</span> <code>${escapeHtml(drive.email || 'Google účet')}</code>${connTime}`;
    } else {
      statusEl.innerHTML = '<span style="color:#555; font-weight:bold;">⚪ Google Disk zatím není připojen.</span> Připojte účet Google pro automatické zálohování.';
    }
  }

  if (connectBtn) {
    connectBtn.textContent = connected ? '🔄 Přepojit účet Google Disk' : '🔗 Připojit Google Disk';
    if (!configured) {
      connectBtn.setAttribute('aria-disabled', 'true');
      connectBtn.style.opacity = '0.55';
      connectBtn.style.pointerEvents = 'none';
    } else {
      connectBtn.removeAttribute('aria-disabled');
      connectBtn.style.opacity = '';
      connectBtn.style.pointerEvents = '';
    }
  }

  if (disconnectBtn) {
    disconnectBtn.style.display = connected ? 'inline-flex' : 'none';
  }

  if (folderInput && document.activeElement !== folderInput) {
    folderInput.value = drive.folderUrl || drive.folderId || '';
  }

  if (autoCheck) {
    autoCheck.checked = drive.autoUpload !== false;
  }

  if (lastStatusEl) {
    const parts = [];
    if (drive.folderUrl) {
      parts.push(
        `📂 <b>Cílová složka:</b> <a href="${escapeHtml(drive.folderUrl)}" target="_blank" rel="noopener" style="color: var(--w98-navy); font-weight: bold;">${escapeHtml(drive.folderName || 'MCAdmin Zálohy')} ↗</a>`
      );
    } else {
      parts.push(`📂 <b>Cílová složka:</b> <i>${escapeHtml(drive.folderName || 'MCAdmin Zálohy')} (vytvoří se automaticky při prvním uploadu)</i>`);
    }

    if (drive.lastUploadOk === true) {
      const linkHtml = drive.lastSubfolderUrl
        ? ` — <a href="${escapeHtml(drive.lastSubfolderUrl)}" target="_blank" rel="noopener" style="color: var(--w98-navy); font-weight: bold;">Otevřít zálohu na Disku ↗</a>`
        : '';
      parts.push(
        `<span style="color:#006400;">✅ <b>Poslední upload:</b> ${escapeHtml(drive.lastBackupName || '')} (${escapeHtml(drive.lastUploadAt || '')})</span>${linkHtml}`
      );
    } else if (drive.lastUploadOk === false) {
      parts.push(
        `<span style="color:#900000;">❌ <b>Chyba posledního uploadu (${escapeHtml(drive.lastBackupName || '')}):</b> ${escapeHtml(drive.lastUploadError || 'Neznámá chyba')}</span>`
      );
    } else {
      parts.push('<span style="color:#666;">ℹ️ Zatím neproběhl žádný upload zálohy na Google Disk.</span>');
    }
    lastStatusEl.innerHTML = parts.join('<br>');
  }
}

/**
 * Loads Google Drive backup status from GET /api/admin/backups/drive-status.
 * @returns {Promise<object|null>}
 */
export async function loadDriveBackupStatus() {
  try {
    const res = await apiFetch('/api/admin/backups/drive-status');
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showActionToast(data?.error || 'Nepodařilo se načíst stav Google Disku.', 'error');
      return null;
    }
    const drive = data.drive || {};
    updateAdminState({ driveBackup: drive });
    renderDriveBackupPanel(drive);
    return drive;
  } catch (err) {
    showActionToast(`Chyba načtení Google Disku: ${err.message}`, 'error');
    return null;
  }
}

/**
 * Saves Google Drive folder URL/ID and auto-upload setting via POST /api/admin/backups/drive-config.
 * @returns {Promise<object|null>}
 */
export async function saveDriveBackupConfig() {
  const button = document.querySelector('[onclick="saveDriveBackupConfig()"]');
  if (button?.disabled) return null;
  if (button) button.disabled = true;
  const folderInput = document.getElementById('driveFolderInput')?.value?.trim() ?? '';
  const autoUpload = Boolean(document.getElementById('driveAutoUploadCheck')?.checked);

  try {
    const res = await apiFetch('/api/admin/backups/drive-config', {
      method: 'POST',
      body: JSON.stringify({ folderInput, autoUpload })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error || 'Uložení nastavení Google Disku selhalo.');
    const drive = data.drive || {};
    updateAdminState({ driveBackup: drive });
    renderDriveBackupPanel(drive);
    showActionToast('Nastavení záloh na Google Disk uloženo!', 'success');
    return drive;
  } catch (err) {
    showActionToast(err.message, 'error');
    return null;
  } finally {
    if (button) button.disabled = false;
  }
}

/**
 * Disconnects Google Drive backup credentials via POST /api/admin/backups/drive-disconnect.
 * @returns {Promise<object|null>}
 */
export async function disconnectDriveBackup() {
  const button = document.getElementById('driveDisconnectBtn');
  if (button?.disabled) return null;
  if (button) button.disabled = true;
  try {
    const res = await apiFetch('/api/admin/backups/drive-disconnect', { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error || 'Odpojení Google Disku selhalo.');
    const drive = data.drive || {};
    updateAdminState({ driveBackup: drive });
    renderDriveBackupPanel(drive);
    if (typeof window?.renderBackupsTable === 'function') window.renderBackupsTable();
    showActionToast('Google Disk byl odpojen.', 'info');
    return drive;
  } catch (err) {
    showActionToast(err.message, 'error');
    return null;
  } finally {
    if (button) button.disabled = false;
  }
}

/**
 * Uploads a specific local backup folder to Google Drive immediately.
 * @param {string} backupName
 * @returns {Promise<object|null>}
 */
export async function uploadBackupToDriveNow(backupName) {
  if (!backupName) return null;
  const button = document.querySelector(`[data-backup-upload="${CSS.escape(backupName)}"]`);
  if (button?.disabled) return null;
  if (button) button.disabled = true;
  showActionToast(`Nahrávám zálohu ${backupName} na Google Disk...`, 'loading');
  try {
    const res = await apiFetch(`/api/admin/backups/${encodeURIComponent(backupName)}/upload-drive`, {
      method: 'POST'
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error || 'Nahrání zálohy na Google Disk selhalo.');
    if (data.drive) {
      updateAdminState({ driveBackup: data.drive });
      renderDriveBackupPanel(data.drive);
    }
    showActionToast(`Záloha ${backupName} nahrána na Google Disk!`, 'success');
    return data;
  } catch (err) {
    showActionToast(`Chyba nahrání na Disk: ${err.message}`, 'error');
    await loadDriveBackupStatus();
    return null;
  } finally {
    if (button) button.disabled = false;
  }
}

/**
 * Seeds 500 realistic demo participants (retaining MC-A1B2C3D4 & MC-DEMO2026) via POST /api/admin/service/seed.
 * @returns {Promise<object|null>}
 */
export async function triggerServiceSeed500() {
  const btn = document.getElementById('srvSeed500Btn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = '⏳ Generuji 500 účastníků...';
  }
  showActionToast('Generuji 500 testovacích účastníků...', 'loading');
  try {
    const res = await apiFetch('/api/admin/service/seed', {
      method: 'POST',
      body: JSON.stringify({ count: 500 })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error || 'Generování testovacích dat selhalo.');
    showActionToast(`Vygenerováno ${data.count ?? 500} testovacích účastníků!`, 'success');
    if (typeof window?.reloadAdminDataIfLoaded === 'function') {
      await window.reloadAdminDataIfLoaded();
    }
    return data;
  } catch (err) {
    showActionToast(`Chyba generování dat: ${err.message}`, 'error');
    return null;
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = '🎲 Naplnit 500 testovacích účastníků';
    }
  }
}

if (typeof window !== 'undefined') {
  window.openServiceWindow = openServiceWindow;
  window.closeServiceWindow = closeServiceWindow;
  window.minimizeServiceWindow = minimizeServiceWindow;
  window.toggleServiceMinimize = toggleServiceMinimize;
  window.switchServiceTab = switchServiceTab;
  window.loadDriveBackupStatus = loadDriveBackupStatus;
  window.saveDriveBackupConfig = saveDriveBackupConfig;
  window.disconnectDriveBackup = disconnectDriveBackup;
  window.uploadBackupToDriveNow = uploadBackupToDriveNow;
  window.triggerServiceSeed500 = triggerServiceSeed500;
}
