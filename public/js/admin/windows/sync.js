// =============================================================================
//  Win98 Admin Module: Superadmin: synchronizace s Google Sheets (stav, odpočet, konflikty)
// =============================================================================

import {
  apiFetch,
  api,
  escapeHtml,
  showActionToast
} from '../core/index.js';

// Google Sheets sync countdown state
let syncIntervalSec = 60;
let syncCountdownRemaining = 60;
let syncTimerHandle = null;

export async function loadSyncStatus() {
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

export async function triggerSyncNow() {
  const btn = document.getElementById('syncNowBtn');
  btn.disabled = true;
  btn.textContent = 'Synchronizuji...';
  try {
    const res = await apiFetch('/api/admin/sync/run', { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    showActionToast('Synchronizace dokončena');
    await loadSyncStatus();
    await window.reloadAdminDataIfLoaded?.();
  } catch (err) {
    showActionToast('Chyba synchronizace: ' + err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = '⚡ Synchronizovat teď';
  }
}

export async function triggerForcePush() {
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

export async function loadSyncIssues() {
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
      <tr data-reg-id="${iss.registration_id ?? ''}">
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

export async function resolveIssue(id) {
  await apiFetch(`/api/admin/sync/issues/${id}/resolve`, { method: 'POST' });
  showActionToast('Konflikt vyřešen');
  loadSyncIssues();
}

export async function resolveAllIssues() {
  await apiFetch('/api/admin/sync/issues/resolve-all', { method: 'POST' });
  showActionToast('Konflikty vyřešeny');
  loadSyncIssues();
}

if (typeof window !== 'undefined') {
  window.loadSyncStatus = loadSyncStatus;
  window.triggerSyncNow = triggerSyncNow;
  window.triggerForcePush = triggerForcePush;
  window.loadSyncIssues = loadSyncIssues;
  window.resolveIssue = resolveIssue;
  window.resolveAllIssues = resolveAllIssues;
}
