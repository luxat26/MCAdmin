// =============================================================================
//  Win98 Admin Module: Superadmin: synchronizace s Google Sheets (stav, odpočet, konflikty)
// =============================================================================

import {
  apiFetch,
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
        <div style="margin-bottom: 2px;">• <b>Tabulky ročníků</b> (ročník bez tabulky se nesyncuje – nastavíte ji ve Správě databází → ✏️ Upravit):</div>
        ${(s.editions || []).length ? s.editions.map((e) => `
          <div style="margin: 0 0 2px 14px;">◦ <b>${escapeHtml(e.title)}</b>: <a href="${escapeHtml(e.url)}" target="_blank" rel="noopener" style="color:var(--w98-navy); font-weight:bold;">Otevřít tabulku ↗</a> (listy: ${e.tabs.map((t) => `<b>${escapeHtml(t)}</b>`).join(', ')})</div>
        `).join('') : '<div style="margin: 0 0 2px 14px; color: #808080;">Žádný ročník nemá nastavenou tabulku.</div>'}
        ${(s.pausedViews || []).map((v) => `
          <div style="margin-bottom: 2px;">• <b>List pohledu „${escapeHtml(v.tabName)}“:</b> <span style="color:#b00; font-weight:bold;">POZASTAVENO</span>${v.reason ? ` – ${escapeHtml(v.reason)}` : ''}</div>
        `).join('')}
        <div style="margin-bottom: 2px;">• <b>Poslední proběhlá synchronizace:</b> <b>${escapeHtml(s.lastSyncAt || 'Zatím neproběhla')}</b> (Stav: <span style="color:${s.lastResult === 'ok' ? '#007500' : '#b00'}; font-weight:bold;">${s.lastResult === 'ok' ? 'V pořádku ✔' : escapeHtml(s.lastError || '')}</span>)</div>
        <div>• <b>Statistika posledního běhu:</b> Zapsáno do Sheets: <b>${Number(s.lastStats?.appended || 0)}</b> nových, <b>${Number(s.lastStats?.toSheets || 0)}</b> úprav, <b>${Number(s.lastStats?.deletedRows || 0)}</b> smazaných řádků</div>
      `;
      document.getElementById('syncNowBtn').disabled = false;
      document.getElementById('forcePushBtn').disabled = false;
    }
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

if (typeof window !== 'undefined') {
  window.loadSyncStatus = loadSyncStatus;
  window.triggerSyncNow = triggerSyncNow;
  window.triggerForcePush = triggerForcePush;
}
