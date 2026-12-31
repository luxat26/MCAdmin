// =============================================================================
//  Win98 Admin Module: Tabulka registrací (načítání, vykreslení, přepínače sloupců, řazení, stránkování, hledání)
// =============================================================================

import {
  escapeHtml,
  apiFetch,
  showActionToast,
  buildNoteHoverTooltipHtml,
  buildEmailHoverTooltipHtml,
  buildLiveMailHoverTooltipHtml,
  showWinHoverTooltip,
  moveWinHoverTooltip,
  updateAdminState,
  adminState,
  getColumnsForForm
} from '../core/index.js';
import { updateEmailRecipientTargets } from './email.js';
import { updateLiveMailRecipientTargets } from './live-mail.js';
import { registrationFilterQuery } from './registrations-query.js';
import { updateManualSelectionUI } from './registrations-selection.js';
import {
  renderActiveColumnFiltersBar,
  updateVisibleColBadge
} from './column-filters-modal.js';

let searchDebounce = null;
let lastRenderedCols = [];
let latestLoadId = 0;

const TABLE_SWITCHES_STORAGE_KEY = 'mc_admin_switches_v1';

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

export function syncTableSwitchesUI() {
  const showNotesEl = document.getElementById('switchShowNotes');
  if (showNotesEl) showNotesEl.checked = Boolean(tableSwitches.showNotes);

  const canSeePayment = adminState.availableColumns.includes('payment_status');
  const payWrap = document.getElementById('switchPaymentColorsWrap');
  if (payWrap) payWrap.style.display = canSeePayment ? 'inline-flex' : 'none';
  const payEl = document.getElementById('switchPaymentColors');
  if (payEl) payEl.checked = canSeePayment && Boolean(tableSwitches.paymentColors);

  const canSeeEmail = Boolean(adminState.currentUser?.permissions?.canEmail || adminState.currentUser?.permissions?.superadmin);
  const emailWrap = document.getElementById('switchEmailHistoryWrap');
  if (emailWrap) emailWrap.style.display = canSeeEmail ? 'inline-flex' : 'none';
  const emailEl = document.getElementById('switchEmailHistory');
  if (emailEl) emailEl.checked = canSeeEmail && Boolean(tableSwitches.showEmails);

  const canSeeLiveMail = Boolean(adminState.currentUser?.permissions?.canLiveMail || adminState.currentUser?.permissions?.superadmin);
  const liveWrap = document.getElementById('switchLiveMailHistoryWrap');
  if (liveWrap) liveWrap.style.display = canSeeLiveMail ? 'inline-flex' : 'none';
  const liveEl = document.getElementById('switchLiveMailHistory');
  if (liveEl) liveEl.checked = canSeeLiveMail && Boolean(tableSwitches.showLiveMail);
}

export function toggleTableSwitch(key, isChecked) {
  if (!Object.prototype.hasOwnProperty.call(tableSwitches, key)) return;
  tableSwitches[key] = Boolean(isChecked);
  saveTableSwitches();
  syncTableSwitchesUI();
  const colsToRender = lastRenderedCols.length ? lastRenderedCols : adminState.selectedColumns;
  renderTableHeaders(colsToRender);
  renderTableRows(adminState.currentRegistrations, colsToRender);
}

// ------------------------------------------------ Registrations Grid ----
export function onSearchInput() {
  clearTimeout(searchDebounce);
  searchDebounce = setTimeout(() => {
    adminState.currentPage = 1;
    loadRegistrations();
  }, 250);
}

export function runSearchNow() {
  clearTimeout(searchDebounce);
  adminState.currentPage = 1;
  loadRegistrations();
}

export function clearSearch() {
  const sInput = document.getElementById('searchInput');
  if (sInput) sInput.value = '';
  adminState.currentPage = 1;
  loadRegistrations();
  showActionToast('Hledání vymazáno');
}

export async function loadRegistrations(isManualRefresh = false) {
  const statusEl = document.getElementById('adminStatusText');
  const tableContainer = document.getElementById('tableContainer');

  if (isManualRefresh) {
    if (statusEl) statusEl.textContent = '⏳ Obnovuji data z databáze a synchronizuji...';
  } else {
    if (statusEl) statusEl.textContent = 'Načítám registrace...';
  }

  const colsParam = adminState.selectedColumns.join(',');
  const formId = adminState.currentFormId;
  // Řádky ročníku, ze kterého se mezitím odešlo, by šly zaškrtnout a hromadně smazat či oslovit.
  // Totéž pozdní odpověď na starší hledání nebo filtr: přepsala by novější řádky i příjemce.
  const loadId = ++latestLoadId;
  const isOutdated = () => loadId !== latestLoadId || formId !== adminState.currentFormId;
  const syncParam = isManualRefresh ? '&sync=1' : '';

  const url = `/api/admin/registrations?page=${adminState.currentPage}&pageSize=${adminState.currentPageSize}&sort=${adminState.currentSort}&dir=${adminState.currentDir}&columns=${encodeURIComponent(colsParam)}${registrationFilterQuery()}&mailTargets=1${syncParam}`;

  try {
    const res = await apiFetch(url);
    if (isOutdated()) return;
    if (!res.ok) {
      let errMsg = `Server vrátil chybu (${res.status})`;
      try {
        const errBody = await res.json();
        if (errBody?.error) errMsg = errBody.error;
      } catch {}
      throw new Error(errMsg);
    }
    const data = await res.json();
    if (isOutdated()) return;

    adminState.currentRegistrations = data.rows || [];
    adminState.lastTotalMatchedRows = data.total || 0;
    adminState.currentPage = data.page;
    adminState.totalPages = data.pages;

    // Aktualizace počtů pro poštovní modul
    updateAdminState({ grandTotalRows: data.grandTotal || data.total || 0, mailTargets: data.mailTargets || null });
    updateEmailRecipientTargets();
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
    if (isOutdated()) return;
    // V tabulce zůstaly řádky předchozího dotazu, počet příjemců je neznámý.
    adminState.mailTargets = null;
    updateEmailRecipientTargets();
    updateLiveMailRecipientTargets();
    if (statusEl) statusEl.textContent = 'Chyba načítání: ' + err.message;
  }
}

function getNotesAnchorCol(cols) {
  if (!Array.isArray(cols) || !cols.length) return null;
  if (cols.includes('last_name')) return 'last_name';
  if (cols.includes('first_name')) return 'first_name';
  return cols[0];
}

export function showRegistrationHoverTooltip(event, recordId, kind) {
  const rec = (adminState.currentRegistrations || []).find((r) => Number(r.id) === Number(recordId));
  if (!rec) return;
  const canEdit = Boolean(adminState.currentUser?.permissions?.canEdit || adminState.currentUser?.permissions?.superadmin);
  const html = kind === 'email'
    ? buildEmailHoverTooltipHtml(rec)
    : kind === 'live-mail'
      ? buildLiveMailHoverTooltipHtml(rec)
      : buildNoteHoverTooltipHtml(rec.internal_note ?? '', canEdit);
  showWinHoverTooltip(html, event);
}

export function moveRegistrationHoverTooltip(event) {
  moveWinHoverTooltip(event);
}

export function renderTableHeaders(cols) {
  const thead = document.getElementById('tableHead');
  if (!thead) return;
  const colsForForm = getColumnsForForm(adminState.currentFormId);
  const colsToShow = [{ key: 'id', label: 'ID' }, ...cols.map((k) => colsForForm.find((c) => c.key === k) || { key: k, label: k })];
  const canEdit = !!adminState.currentUser?.permissions?.canEdit || !!adminState.currentUser?.permissions?.superadmin;
  const canDelete = !!adminState.currentUser?.permissions?.canDelete || !!adminState.currentUser?.permissions?.superadmin;
  const canSeeEmail = Boolean(adminState.currentUser?.permissions?.canEmail || adminState.currentUser?.permissions?.superadmin);
  const canSeeLiveMail = Boolean(adminState.currentUser?.permissions?.canLiveMail || adminState.currentUser?.permissions?.superadmin);
  const showActionsCol = canEdit || canDelete;
  const showNotesCol = Boolean(tableSwitches.showNotes);
  const showEmailCol = Boolean(tableSwitches.showEmails) && canSeeEmail;
  const showLiveMailCol = Boolean(tableSwitches.showLiveMail) && canSeeLiveMail;
  const anchorCol = getNotesAnchorCol(cols);
  const sortArrow = (key) => (adminState.currentSort === key ? (adminState.currentDir === 'asc' ? ' ▲' : ' ▼') : '');
  const buildNotesTh = () => (showNotesCol
    ? `<th data-sort-key="internal_note" style="min-width: 150px;" onclick="changeSort('internal_note')">💬 Poznámka${sortArrow('internal_note')}</th>`
    : '');
  const buildEmailTh = () => (showEmailCol
    ? `<th data-sort-key="_email_history" style="width: 78px; text-align: center;" onclick="changeSort('_email_history')">✉️ Pošta${sortArrow('_email_history')}</th>`
    : '');
  const buildLiveMailTh = () => (showLiveMailCol
    ? `<th data-sort-key="_live_mail_history" style="width: 78px; text-align: center;" onclick="changeSort('_live_mail_history')">📡 Live${sortArrow('_live_mail_history')}</th>`
    : '');

  const headerCells = colsToShow.map((c) => {
    const baseTh = `
      <th data-sort-key="${escapeHtml(c.key)}" onclick="changeSort(this.dataset.sortKey)">
        ${escapeHtml(c.label)}${sortArrow(c.key)}
      </th>
    `;
    if (anchorCol && c.key === anchorCol) {
      return `${baseTh}${buildNotesTh()}${buildEmailTh()}${buildLiveMailTh()}`;
    }
    return baseTh;
  }).join('');

  const trailingNotesTh = !anchorCol ? buildNotesTh() : '';
  const trailingEmailTh = !anchorCol ? buildEmailTh() : '';
  const trailingLiveMailTh = !anchorCol ? buildLiveMailTh() : '';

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

let renderedRowIds = '';

export function renderTableRows(rows, cols) {
  const tbody = document.getElementById('tableBody');
  if (!tbody) return;
  const canEdit = !!adminState.currentUser?.permissions?.canEdit || !!adminState.currentUser?.permissions?.superadmin;
  const canDelete = !!adminState.currentUser?.permissions?.canDelete || !!adminState.currentUser?.permissions?.superadmin;
  const canSeeEmail = Boolean(adminState.currentUser?.permissions?.canEmail || adminState.currentUser?.permissions?.superadmin);
  const canSeeLiveMail = Boolean(adminState.currentUser?.permissions?.canLiveMail || adminState.currentUser?.permissions?.superadmin);
  const showActionsCol = canEdit || canDelete;
  const showNotesCol = Boolean(tableSwitches.showNotes);
  const showEmailCol = Boolean(tableSwitches.showEmails) && canSeeEmail;
  const showLiveMailCol = Boolean(tableSwitches.showLiveMail) && canSeeLiveMail;
  const showPayColors = Boolean(tableSwitches.paymentColors) && adminState.availableColumns.includes('payment_status');
  const anchorCol = getNotesAnchorCol(cols);

  const displayRows = adminState.onlySelectedFilterActive
    ? (rows || []).filter((r) => adminState.selectedRegistrationIds.has(r.id))
    : (rows || []);
  const rowIds = displayRows.map((r) => r.id).join(',');
  if (rowIds !== renderedRowIds) adminState.lastCheckedIndex = null; // Shift+click range starts at a row of the current table
  renderedRowIds = rowIds;

  if (!displayRows.length) {
    const emptyMsg = adminState.onlySelectedFilterActive
      ? '🔍 Žádní ručně vybraní účastníci k zobrazení.'
      : '🔍 Žádné registrace neodpovídají zadanému filtru.';
    const extraCols = (showActionsCol ? 3 : 2) + (showNotesCol ? 1 : 0) + (showEmailCol ? 1 : 0) + (showLiveMailCol ? 1 : 0);
    tbody.innerHTML = `<tr><td colspan="${cols.length + extraCols}" style="text-align: center; padding: 24px; color: #666; font-size: 13px;">${emptyMsg}</td></tr>`;
    updateManualSelectionUI();
    return;
  }

  const colsForForm = getColumnsForForm(adminState.currentFormId);
  tbody.innerHTML = displayRows.map((r, idx) => {
    const isChecked = adminState.selectedRegistrationIds.has(r.id);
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
      const meta = colsForForm.find((c) => c.key === key);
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
      const siblingWarnBadge = key === 'sibling_discount' && r.sibling_warning
        ? ` <span class="sibling-warn-badge" title="${escapeHtml(r.sibling_warning)}">⚠️</span>`
        : '';
      const cellHtml = `
        <td class="${isEditable ? 'cell-editable' : ''}"
            data-field="${escapeHtml(key)}"
            data-raw-val="${escapeHtml(String(val))}">
          ${formatCellValue(key, val)}${siblingWarnBadge}${inlineNoteBadge}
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

export function formatCellValue(key, val) {
  if (val === null || val === undefined || val === '') return '<span style="color:#aaa;">—</span>';
  if (val === 'Ano') return '<span class="badge-tag badge-green">Ano</span>';
  if (val === 'Ne') return '<span class="badge-tag badge-red">Ne</span>';
  return escapeHtml(String(val));
}

const DESC_FIRST_SORT_KEYS = new Set(['_email_history', '_live_mail_history']);

export function changeSort(colKey) {
  if (adminState.currentSort === colKey) {
    adminState.currentDir = adminState.currentDir === 'asc' ? 'desc' : 'asc';
  } else {
    adminState.currentSort = colKey;
    adminState.currentDir = DESC_FIRST_SORT_KEYS.has(colKey) ? 'desc' : 'asc';
  }
  loadRegistrations();
}

export function changePageSize(size) {
  adminState.currentPageSize = size === 'all' ? 'all' : (Number(size) || 50);
  adminState.currentPage = 1;
  loadRegistrations();
}

export function prevPage() {
  if (adminState.currentPage > 1) {
    adminState.currentPage--;
    loadRegistrations();
  }
}

export function nextPage() {
  if (adminState.currentPage < adminState.totalPages) {
    adminState.currentPage++;
    loadRegistrations();
  }
}
