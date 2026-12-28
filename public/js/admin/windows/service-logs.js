// =============================================================================
//  Win98 Admin Module: Interní servisní chybový log (pouze pro canService / superadmin)
// =============================================================================

import {
  apiFetch,
  escapeHtml,
  showActionToast,
  adminState,
  updateAdminState
} from '../core/index.js';

const SOURCE_LABELS = {
  server: '🖥️ Server',
  auth: '🔐 OAuth / Auth',
  sheets: '📗 Sheets Sync',
  email: '✉️ E-mail',
  client: '🌐 Prohlížeč',
  db: '🗄️ Databáze',
  system: '⚙️ Systém'
};
let serviceLogsLoadSeq = 0;
let serviceLogsDebounce;

/**
 * Copies text to the system clipboard with a Win98-compatible textarea fallback.
 * @param {string} text
 * @returns {Promise<boolean>}
 */
async function copyTextToClipboard(text) {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  if (typeof document !== 'undefined') {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    try {
      ta.select?.();
      return Boolean(document.execCommand?.('copy'));
    } finally {
      try { document.body.removeChild(ta); } catch {}
    }
  }
  return false;
}

/**
 * Returns the currently selected service log entry, or null.
 * @returns {object|null}
 */
function getSelectedServiceLog() {
  const list = Array.isArray(adminState.serviceLogs) ? adminState.serviceLogs : [];
  if (!list.length) return null;
  if (adminState.serviceLogsSelectedId !== null && adminState.serviceLogsSelectedId !== undefined) {
    return list.find((r) => Number(r.id) === Number(adminState.serviceLogsSelectedId)) || null;
  }
  return list[0] || null;
}

/**
 * Renders KPI counters for the service logs tab.
 */
function renderServiceLogsSummary() {
  if (typeof document === 'undefined') return;
  const s = adminState.serviceLogsSummary || { totalAll: 0, errors: 0, warnings: 0, bySource: {} };
  const setTxt = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = String(val ?? 0);
  };
  setTxt('srvKpiTotal', s.totalAll || 0);
  setTxt('srvKpiErrors', s.errors || 0);
  setTxt('srvKpiWarnings', s.warnings || 0);
  setTxt('srvKpiAuth', s.bySource?.auth || 0);
  setTxt('srvKpiClient', s.bySource?.client || 0);
}

/**
 * Renders the detail box for the currently selected service log row.
 */
function renderServiceLogDetail() {
  if (typeof document === 'undefined') return;
  const metaEl = document.getElementById('srvDetailMeta');
  const preEl = document.getElementById('srvDetailPre');
  const copyBtn = document.getElementById('srvCopySingleBtn');
  const row = getSelectedServiceLog();

  if (!row) {
    if (metaEl) metaEl.innerHTML = '<span style="color: #666;">Vyberte záznam v tabulce pro zobrazení technických detailů a stack trace.</span>';
    if (preEl) preEl.textContent = 'Žádný záznam není vybrán.';
    if (copyBtn) copyBtn.disabled = true;
    return;
  }

  if (copyBtn) copyBtn.disabled = false;
  const sourceLabel = SOURCE_LABELS[row.source] || row.source || 'server';
  const reqPart = [row.method, row.path].filter(Boolean).join(' ');
  const statusPart = row.status_code ? ` • HTTP ${row.status_code}` : '';
  const actorPart = row.actor ? ` • 👤 ${escapeHtml(row.actor)}` : '';

  if (metaEl) {
    metaEl.innerHTML = `
      <b>#${escapeHtml(row.id)}</b> • ${escapeHtml(row.ts)} •
      <span style="color: ${row.level === 'error' ? '#a00000' : '#8a5000'}; font-weight: bold;">${escapeHtml(String(row.level || 'error').toUpperCase())}</span> •
      <span>${escapeHtml(sourceLabel)}</span>
      ${reqPart ? ` • <code>${escapeHtml(reqPart)}</code>` : ''}
      ${escapeHtml(statusPart)}${actorPart}
    `;
  }

  if (preEl) {
    const parts = [`Zpráva:\n${row.message || ''}`];
    if (row.details) {
      parts.push(`\nDetaily / Stack:\n${row.details}`);
    }
    preEl.textContent = parts.join('\n');
  }
}

/**
 * Renders the table of internal service error logs.
 */
function renderServiceLogsTable() {
  if (typeof document === 'undefined') return;
  const tbody = document.getElementById('srvLogsTableBody');
  const countEl = document.getElementById('srvLogsCountText');
  const rows = Array.isArray(adminState.serviceLogs) ? adminState.serviceLogs : [];
  if (countEl) countEl.textContent = `Zobrazeno záznamů: ${rows.length}`;
  if (!tbody) return;

  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align: center; padding: 18px; color: #006400;">✅ Žádné zaznamenané chyby ani potíže pro zvolený filtr.</td></tr>';
    return;
  }

  const selected = getSelectedServiceLog();
  const selectedId = selected ? Number(selected.id) : null;

  tbody.innerHTML = rows
    .map((r) => {
      const isSelected = Number(r.id) === selectedId;
      const lvl = String(r.level || 'error').toLowerCase();
      const lvlBadge =
        lvl === 'error'
          ? '<span style="background:#ffe0e0;color:#900000;border:1px solid #c00000;padding:0 4px;font-weight:bold;">ERROR</span>'
          : '<span style="background:#fff4cc;color:#7a4b00;border:1px solid #b58900;padding:0 4px;font-weight:bold;">WARN</span>';
      const srcLabel = SOURCE_LABELS[r.source] || r.source || 'server';
      const endpoint = [r.method, r.path].filter(Boolean).join(' ') || '—';
      const statusBadge = r.status_code ? ` <span style="color:#555;">(${escapeHtml(r.status_code)})</span>` : '';

      return `<tr data-log-id="${Number(r.id)}" class="${isSelected ? 'selected' : ''}" onclick="selectServiceLog(${Number(r.id)})" style="cursor: pointer;">
        <td style="white-space: nowrap; font-family: var(--w98-font-mono); font-size: 10px;">${escapeHtml(r.ts)}</td>
        <td style="white-space: nowrap;">${lvlBadge}</td>
        <td style="white-space: nowrap;">${escapeHtml(srcLabel)}</td>
        <td style="font-family: var(--w98-font-mono); font-size: 10px; max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${escapeHtml(endpoint)}">${escapeHtml(endpoint)}${statusBadge}</td>
        <td style="max-width: 340px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${escapeHtml(r.message)}">${escapeHtml(r.message)}</td>
        <td style="font-size: 10px; color: #444; max-width: 140px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${escapeHtml(r.actor || '—')}</td>
      </tr>`;
    })
    .join('');
}

/**
 * Loads service error logs from GET /api/admin/service-logs via apiFetch().
 * @param {boolean} [showToastOnSuccess=false]
 * @returns {Promise<object|null>}
 */
export async function loadServiceLogs(showToastOnSuccess = false) {
  const levelEl = typeof document !== 'undefined' ? document.getElementById('srvFilterLevel') : null;
  const sourceEl = typeof document !== 'undefined' ? document.getElementById('srvFilterSource') : null;
  const searchEl = typeof document !== 'undefined' ? document.getElementById('srvFilterSearch') : null;

  const level = levelEl ? levelEl.value : adminState.serviceLogsLevel || 'all';
  const source = sourceEl ? sourceEl.value : adminState.serviceLogsSource || 'all';
  const search = searchEl ? searchEl.value.trim() : adminState.serviceLogsSearch || '';

  const qs = new URLSearchParams({ pageSize: '120' });
  if (level && level !== 'all') qs.set('level', level);
  if (source && source !== 'all') qs.set('source', source);
  if (search) qs.set('q', search);

  try {
    const requestSeq = ++serviceLogsLoadSeq;
    const res = await apiFetch(`/api/admin/service-logs?${qs.toString()}`);
    const data = await res.json();
    if (requestSeq !== serviceLogsLoadSeq) return null;
    if (!res.ok) {
      showActionToast(data?.error || 'Nemáte servisní oprávnění k zobrazení logů.', 'error');
      return null;
    }

    const rows = Array.isArray(data.rows) ? data.rows : [];
    let selectedId = adminState.serviceLogsSelectedId;
    if (!rows.some((r) => Number(r.id) === Number(selectedId))) {
      selectedId = rows.length ? rows[0].id : null;
    }

    updateAdminState({
      serviceLogs: rows,
      serviceLogsSummary: data.summary || { totalAll: rows.length, errors: 0, warnings: 0, bySource: {} },
      serviceLogsSelectedId: selectedId,
      serviceLogsLevel: level,
      serviceLogsSource: source,
      serviceLogsSearch: search
    });

    renderServiceLogsSummary();
    renderServiceLogsTable();
    renderServiceLogDetail();
    if (showToastOnSuccess) showActionToast('Servisní log obnoven');
    return data;
  } catch (err) {
    showActionToast(`Chyba načtení servisního logu: ${err.message}`, 'error');
    return null;
  }
}

/**
 * Selects a specific log entry and refreshes the detail inspector.
 * @param {number} id
 */
export function selectServiceLog(id) {
  const numId = Number(id);
  updateAdminState({ serviceLogsSelectedId: numId });
  const tbody = typeof document !== 'undefined' ? document.getElementById('srvLogsTableBody') : null;
  const rows = tbody?.querySelectorAll?.('tr[data-log-id]');
  if (rows?.length) {
    rows.forEach((tr) => tr.classList?.toggle?.('selected', Number(tr.dataset?.logId) === numId));
  } else {
    renderServiceLogsTable();
  }
  renderServiceLogDetail();
}

/**
 * Triggers reload when level/source/search filters change.
 */
export function onServiceLogsFilterChange() {
  clearTimeout(serviceLogsDebounce);
  serviceLogsDebounce = setTimeout(() => loadServiceLogs(false), 200);
}

/**
 * Clears the search input in the service logs tab and reloads.
 */
export function clearServiceLogsSearch() {
  if (typeof document !== 'undefined') {
    const el = document.getElementById('srvFilterSearch');
    if (el) el.value = '';
  }
  loadServiceLogs(false);
}

/**
 * Exports filtered service logs from GET /api/admin/service-logs/export and copies them
 * to clipboard so the admin can paste the full diagnostic report directly into chat.
 * @returns {Promise<string>}
 */
export async function copyServiceErrorLog() {
  const level = document.getElementById('srvFilterLevel')?.value || adminState.serviceLogsLevel || 'all';
  const source = document.getElementById('srvFilterSource')?.value || adminState.serviceLogsSource || 'all';
  const search = document.getElementById('srvFilterSearch')?.value.trim() || adminState.serviceLogsSearch || '';

  const qs = new URLSearchParams({ limit: '50' });
  if (level && level !== 'all') qs.set('level', level);
  if (source && source !== 'all') qs.set('source', source);
  if (search) qs.set('q', search);

  try {
    const res = await apiFetch(`/api/admin/service-logs/export?${qs.toString()}`);
    const data = await res.json();
    if (!res.ok) {
      showActionToast(data?.error || 'Export servisního logu selhal.', 'error');
      return '';
    }
    const text = String(data.text || '');
    const copied = await copyTextToClipboard(text);
    if (copied) {
      showActionToast(`📋 Error log zkopírován do schránky (${data.count} záznamů)!`, 'success');
    } else {
      showActionToast('Nepodařilo se automaticky zkopírovat do schránky.', 'error');
    }
    return text;
  } catch (err) {
    showActionToast(`Chyba kopírování error logu: ${err.message}`, 'error');
    return '';
  }
}

/**
 * Copies only the currently selected log entry (with full stack/details) to clipboard.
 * @returns {Promise<string>}
 */
export async function copySelectedServiceLogDetail() {
  const row = getSelectedServiceLog();
  if (!row) {
    showActionToast('Nejprve vyberte záznam v tabulce.', 'error');
    return '';
  }
  const reqPart = [row.method, row.path].filter(Boolean).join(' ');
  const text = [
    `=== MCAdmin Detail chyby #${row.id} ===`,
    `Čas: ${row.ts}`,
    `Úroveň: ${String(row.level || 'error').toUpperCase()} | Zdroj: ${row.source || 'server'}`,
    reqPart ? `Požadavek: ${reqPart}${row.status_code ? ` (HTTP ${row.status_code})` : ''}` : null,
    row.actor ? `Uživatel: ${row.actor}` : null,
    `Zpráva: ${row.message || ''}`,
    row.details ? `\nDetaily:\n${row.details}` : null
  ]
    .filter(Boolean)
    .join('\n');

  const copied = await copyTextToClipboard(text);
  if (copied) {
    showActionToast(`📋 Detail chyby #${row.id} zkopírován do schránky!`, 'success');
  }
  return text;
}

/**
 * Clears all internal service error logs (1-click without blocking confirm()).
 * @returns {Promise<boolean>}
 */
export async function clearAllServiceLogs() {
  try {
    const res = await apiFetch('/api/admin/service-logs', { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) {
      showActionToast(data?.error || 'Promazání servisního logu selhalo.', 'error');
      return false;
    }
    showActionToast(`🧹 Servisní log vymazán (${data.deletedCount ?? 0} záznamů).`, 'success');
    await loadServiceLogs(false);
    return true;
  } catch (err) {
    showActionToast(`Chyba mazání servisního logu: ${err.message}`, 'error');
    return false;
  }
}

/**
 * Switches directly to the Service Error Log tab from desktop icon or Start menu.
 */
export function openServiceLogsTab() {
  if (typeof window !== 'undefined' && typeof window.openServiceWindow === 'function') {
    window.openServiceWindow('logs');
  } else if (typeof window !== 'undefined' && typeof window.switchToTab === 'function') {
    window.switchToTab('service');
  }
}

if (typeof window !== 'undefined') {
  window.loadServiceLogs = loadServiceLogs;
  window.selectServiceLog = selectServiceLog;
  window.onServiceLogsFilterChange = onServiceLogsFilterChange;
  window.clearServiceLogsSearch = clearServiceLogsSearch;
  window.copyServiceErrorLog = copyServiceErrorLog;
  window.copySelectedServiceLogDetail = copySelectedServiceLogDetail;
  window.clearAllServiceLogs = clearAllServiceLogs;
  window.openServiceLogsTab = openServiceLogsTab;
}
