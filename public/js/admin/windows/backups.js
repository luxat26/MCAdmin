// =============================================================================
//  Win98 Admin Module: Servisní okno: zálohy databáze
// =============================================================================

import {
  apiFetch,
  api,
  escapeHtml,
  showActionToast,
  adminState
} from '../core/index.js';
import { loadDriveBackupStatus, uploadBackupToDriveNow } from './service-window.js';

let lastLoadedBackups = [];

export function renderBackupsTable(backups = lastLoadedBackups) {
  const tbody = document.getElementById('backupsTableBody');
  if (!tbody) return;
  if (!tbody.dataset.backupsEventsBound) {
    tbody.dataset.backupsEventsBound = '1';
    tbody.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-backup-upload]');
      if (!btn || btn.disabled) return;
      const name = btn.dataset.backupUpload || '';
      if (!name) return;
      if (typeof window !== 'undefined' && typeof window.uploadBackupToDriveNow === 'function') {
        window.uploadBackupToDriveNow(name);
      } else {
        uploadBackupToDriveNow(name);
      }
    });
  }
  const rows = Array.isArray(backups) ? backups : [];
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align: center; color: #666; padding: 12px;">Zatím nebyly vytvořeny žádné zálohy.</td></tr>';
    return;
  }

  const driveConnected = Boolean(adminState.driveBackup?.connected);

  tbody.innerHTML = rows.map((b) => `
    <tr>
      <td><b>${escapeHtml(b.name)}</b></td>
      <td>${(Number(b.size || 0) / 1024).toFixed(1)} KB</td>
      <td><a href="/api/admin/backups/${encodeURIComponent(b.name)}/database.sqlite" class="win-btn" style="text-decoration:none;" onclick="showActionToast('Stahování SQLite...')">💾 Stáhnout SQLite</a></td>
      <td><a href="/api/admin/backups/${encodeURIComponent(b.name)}/registrace.csv" class="win-btn" style="text-decoration:none;" onclick="showActionToast('Stahování CSV...')">📄 Stáhnout CSV</a></td>
      <td><a href="/api/admin/backups/${encodeURIComponent(b.name)}/registrace.json" class="win-btn" style="text-decoration:none;" onclick="showActionToast('Stahování JSON...')">📋 Stáhnout JSON</a></td>
      <td>
        <button type="button" class="win-btn" style="padding: 1px 8px; font-size: 11px;" data-backup-upload="${escapeHtml(b.name)}" ${driveConnected ? '' : 'disabled title="Nejprve připojte Google Disk níže"'}>
          ☁️ Nahrát na Disk
        </button>
      </td>
    </tr>
  `).join('');
}

export async function loadBackups() {
  try {
    const res = await apiFetch('/api/admin/backups');
    const backups = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(backups.error || 'Nepodařilo se načíst zálohy.');
    lastLoadedBackups = Array.isArray(backups) ? backups : [];
    renderBackupsTable(lastLoadedBackups);
  } catch (err) {
    console.error('loadBackups error:', err);
    showActionToast(`Chyba načtení záloh: ${err.message}`, 'error');
  }
}

export async function createBackupNow() {
  const button = document.getElementById('createBackupBtn');
  if (button?.disabled) return;
  if (button) button.disabled = true;
  try {
    const res = await apiFetch('/api/admin/backups', { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error);
    if (data.drive?.ok) {
      showActionToast(`Záloha ${data.name} vytvořena a nahrána na Google Disk`);
    } else if (data.drive?.ok === false) {
      showActionToast(`Záloha ${data.name} vytvořena, ale nahrání na Disk selhalo.`, 'error');
    } else {
      showActionToast(`Záloha ${data.name} vytvořena`);
    }
    await loadBackups();
    if (typeof loadDriveBackupStatus === 'function') {
      await loadDriveBackupStatus();
    }
  } catch (err) {
    showActionToast('Chyba při vytváření zálohy: ' + err.message, 'error');
  } finally {
    if (button) button.disabled = false;
  }
}

if (typeof window !== 'undefined') {
  window.loadBackups = loadBackups;
  window.renderBackupsTable = renderBackupsTable;
  window.createBackupNow = createBackupNow;
}
