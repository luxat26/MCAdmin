// =============================================================================
//  Win98 Admin Module: Modal Sloupce a filtry + lišta aktivních filtrů sloupců
// =============================================================================

import { escapeHtml, apiFetch, showActionToast, openModal, closeModal, adminState, getColumnsForForm, getHiddenColumnKeysForForm, getVisibleAvailableColumns } from '../core/index.js';
import {
  getClientFilterKind,
  normalizeClientFiltersState,
  formatClientFilterSummary,
  renderExpandedColumnFilterPanel,
  hydrateExpandedRangeSliders
} from '../core/filter-controls.js?v=37';
import { getActiveFiltersPayload } from './registrations-query.js';
import { loadRegistrations } from './registrations-grid.js';

export { getActiveFiltersPayload };

const PAYMENT_COLOR_OPTIONS = [
  { value: 'green', label: '🟢 Zaplaceno' },
  { value: 'orange', label: '🟠 Nezaplaceno (do splatnosti)' },
  { value: 'red', label: '🔴 Nezaplaceno (po splatnosti)' },
];
/** Without the registration date the server cannot tell admins who is past due (ADR-003). */
const paymentColorOptions = () => (adminState.availableColumns.includes('created_at')
  ? PAYMENT_COLOR_OPTIONS
  : [PAYMENT_COLOR_OPTIONS[0], { value: 'orange', label: '🟠 Nezaplaceno' }]);

// ------------------------------------------------ Column Selector & Content Filters Modal ----
export function normalizeFiltersState(rawFilters) {
  return normalizeClientFiltersState(rawFilters);
}

function formatEmailTargetLabel(val) {
  const opt = (adminState.columnDistinctValues._email_history || []).find((o) => o.value === val);
  if (opt?.label) return opt.label;
  if (val === '__any__') return 'Jakýkoliv e-mail';
  if (val.startsWith('tpl:')) return val.slice(4);
  if (val.startsWith('subj:')) return val.slice(5);
  return val;
}

function formatLiveMailTargetLabel(val) {
  const opt = (adminState.columnDistinctValues._live_mail_history || []).find((o) => o.value === val);
  if (opt?.label) return opt.label;
  if (val === '__any__') return 'Jakákoliv Live zpráva';
  if (val.startsWith('tpl:')) return val.slice(4);
  if (val.startsWith('subj:')) return val.slice(5);
  return val;
}

export function getColFilterSummary(key, filtersSource = adminState.columnFilters) {
  const f = filtersSource?.[key];
  if (!f) return '';
  const colMeta = getColumnsForForm(adminState.currentFormId).find((c) => c.key === key) || null;
  const filterMeta = adminState.columnFilterMeta[key] || null;
  return formatClientFilterSummary(key, f, {
    colMeta,
    filterMeta,
    paymentColorLabels: Object.fromEntries(paymentColorOptions().map((o) => [o.value, o.label])),
    formatEmailTargetLabel,
    formatLiveMailTargetLabel,
  });
}

export function renderActiveColumnFiltersBar() {
  const bar = document.getElementById('activeColumnFiltersBar');
  if (!bar) return;
  const active = getActiveFiltersPayload(adminState.columnFilters);
  const keys = Object.keys(active);
  if (!keys.length) {
    bar.style.display = 'none';
    bar.innerHTML = '';
    return;
  }

  const colsForForm = getColumnsForForm(adminState.currentFormId);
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
            : (colsForForm.find((c) => c.key === key) || { key, label: key });
      const sum = getColFilterSummary(key, active);
      const isHiddenCol = !isSpecialVirtual && !adminState.selectedColumns.includes(key);
      const isForbidden = !isSpecialVirtual && !adminState.availableColumns.includes(key); // the server then finds nobody (#404)
      return `
        <span style="display: inline-flex; align-items: center; gap: 4px; background: #fff; border: 1px solid #000080; padding: 1px 6px;">
          <b>${escapeHtml(meta.label)}${isForbidden ? ' <span class="badge-tag badge-red">bez oprávnění</span>' : isHiddenCol ? ' <span style="color:#666;font-weight:normal;">(skrytý)</span>' : ''}:</b>
          <span>${escapeHtml(sum)}</span>
          <button type="button" class="win-btn" data-col-key="${escapeHtml(key)}" style="padding: 0 4px; font-size: 10px; line-height: 1.2;" onclick="removeSingleColumnFilter(this.dataset.colKey)" title="Zrušit filtr tohoto sloupce">×</button>
        </span>
      `;
    }).join('')}
    <button type="button" class="win-btn" style="padding: 1px 6px; font-size: 10px; margin-left: auto;" onclick="clearAllColumnFilters()">🧹 Zrušit všechny filtry</button>
  `;
}

export function removeSingleColumnFilter(key) {
  delete adminState.columnFilters[key];
  adminState.currentPage = 1;
  updateVisibleColBadge();
  renderActiveColumnFiltersBar();
  loadRegistrations();
  showActionToast('Filtr sloupce odebrán');
}

export function clearAllColumnFilters() {
  adminState.columnFilters = {};
  adminState.currentPage = 1;
  updateVisibleColBadge();
  renderActiveColumnFiltersBar();
  loadRegistrations();
  showActionToast('Všechny filtry sloupců vymazány');
}

let latestValuesLoadId = 0;

export async function openColumnSelectorModal() {
  adminState.draftSelectedColumns = [...adminState.selectedColumns];
  adminState.draftColumnFilters = JSON.parse(JSON.stringify(getActiveFiltersPayload(adminState.columnFilters)));
  adminState.expandedFilterColKey = null;

  openModal('colModalBackdrop');
  renderColumnSelectorChecklist();

  try {
    const formId = adminState.currentFormId;
    const loadId = ++latestValuesLoadId;
    const res = await apiFetch(`/api/admin/column-values${formId ? `?formId=${formId}` : ''}`);
    if (res.ok) {
      const values = await res.json();
      if (loadId !== latestValuesLoadId || formId !== adminState.currentFormId) return; // an older answer must not overwrite a newer one
      adminState.columnDistinctValues = values;
      adminState.columnFilterMeta = adminState.columnDistinctValues._meta || {};
      renderColumnSelectorChecklist();
    }
  } catch (err) {
    console.warn('Could not load column distinct values:', err);
  }
}

export function closeColumnSelectorModal() {
  closeModal('colModalBackdrop');
}

function renderColumnSelectorChecklist() {
  const checklist = document.getElementById('colChecklistModal');
  if (!checklist) return;

  let paymentColorSectionHtml = '';
  if (adminState.availableColumns.includes('payment_status')) {
    const colorCounts = Object.fromEntries(
      (adminState.columnDistinctValues._payment_color || []).map((item) => [item.value, item.count])
    );
    const curPayFilter = adminState.draftColumnFilters._payment_color || { values: [], text: '' };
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
          ${paymentColorOptions().map((opt) => {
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
  const canSeeEmailFilter = Boolean(adminState.currentUser?.permissions?.canEmail || adminState.currentUser?.permissions?.superadmin);
  if (canSeeEmailFilter) {
    const emailOpts = Array.isArray(adminState.columnDistinctValues._email_history) ? adminState.columnDistinctValues._email_history : [];
    const curEmailFilter = adminState.draftColumnFilters._email_history || { values: [], text: '', mode: 'not_sent' };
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
  const canSeeLiveMailFilter = Boolean(adminState.currentUser?.permissions?.canLiveMail || adminState.currentUser?.permissions?.superadmin);
  if (canSeeLiveMailFilter) {
    const liveOpts = Array.isArray(adminState.columnDistinctValues._live_mail_history) ? adminState.columnDistinctValues._live_mail_history : [];
    const curLiveFilter = adminState.draftColumnFilters._live_mail_history || { values: [], text: '', mode: 'not_sent' };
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

  const colsForForm = getColumnsForForm(adminState.currentFormId);
  const hiddenKeys = getHiddenColumnKeysForForm(adminState.currentFormId);
  const expandedList = () => document.getElementById(`colValuesList_${adminState.expandedFilterColKey}`);
  const scroll = [checklist.scrollTop, expandedList()?.scrollTop]; // a click on a value must not jump to the top
  checklist.innerHTML = paymentColorSectionHtml + emailHistorySectionHtml + liveMailHistorySectionHtml + adminState.availableColumns.filter((key) => !hiddenKeys.has(key)).map((key) => {
    const meta = colsForForm.find((c) => c.key === key) || { key, label: key };
    const checked = adminState.draftSelectedColumns.includes(key) ? 'checked' : '';
    const summary = getColFilterSummary(key, adminState.draftColumnFilters);
    const hasFilter = !!summary;
    const isExpanded = adminState.expandedFilterColKey === key;

    const distinctList = adminState.columnDistinctValues[key] || [];
    const filterMeta = adminState.columnFilterMeta[key] || null;
    const curFilter = adminState.draftColumnFilters[key] || { values: [], text: '' };

    return `
      <div data-col-filter-row="${escapeHtml(key)}" style="border: 1px solid ${hasFilter ? '#000080' : '#dcdcdc'}; background: ${hasFilter ? '#f0f6ff' : '#fff'}; padding: 4px 6px;">
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px;">
          <label class="win-checkbox-label" style="font-size: 11px; flex: 1; font-weight: ${checked ? 'bold' : 'normal'};">
            <input type="checkbox" class="win-checkbox col-check-item" value="${escapeHtml(key)}" data-col-key="${escapeHtml(key)}" ${checked} onchange="onToggleDraftColVisible(this.dataset.colKey, this.checked)">
            <span>${escapeHtml(meta.label)} ${meta.sensitive ? '<span style="color:#b56500;" title="Citlivý údaj">⚠</span>' : ''}</span>
          </label>
          <div style="display: flex; align-items: center; gap: 3px;">
            <button type="button" id="colFilterBtn_${escapeHtml(key)}" class="win-btn" data-col-key="${escapeHtml(key)}" style="padding: 1px 6px; font-size: 10px; ${hasFilter ? 'background: #dce8ff; font-weight: bold; color: #000080;' : ''}" onclick="toggleExpandColFilter(this.dataset.colKey)">
              🔍 ${hasFilter ? `Filtr: ${escapeHtml(summary)}` : 'Filtr'} ${isExpanded ? '▲' : '▼'}
            </button>
            ${hasFilter ? `
              <button type="button" class="win-btn" data-col-key="${escapeHtml(key)}" style="padding: 1px 5px; font-size: 10px; color: #a00;" onclick="clearDraftColFilter(this.dataset.colKey)" title="Vymazat filtr">×</button>
            ` : ''}
          </div>
        </div>

        ${isExpanded ? renderExpandedColumnFilterPanel({ key, colMeta: meta, filterMeta, distinctList, curFilter }) : ''}
      </div>
    `;
  }).join('');

  hydrateExpandedRangeSliders(checklist, {
    draftColumnFilters: adminState.draftColumnFilters,
    columnFilterMeta: adminState.columnFilterMeta,
    onRangeChange: onDraftRangeChange,
  });
  if (scroll[1] && expandedList()) expandedList().scrollTop = scroll[1];
  checklist.scrollTop = scroll[0];

  updateColModalSummaryText();
}

function updateColModalSummaryText() {
  const el = document.getElementById('colModalSummaryText');
  if (!el) return;
  const activeCount = Object.keys(getActiveFiltersPayload(adminState.draftColumnFilters)).length;
  el.innerHTML = `Sloupce: <b>${adminState.draftSelectedColumns.length}</b> | Filtry: <b>${activeCount}</b>`;
}

export function onToggleDraftColVisible(key, isChecked) {
  if (isChecked) {
    if (!adminState.draftSelectedColumns.includes(key)) {
      // Preserve column order from adminState.availableColumns
      adminState.draftSelectedColumns = adminState.availableColumns.filter((k) => k === key || adminState.draftSelectedColumns.includes(k));
    }
  } else {
    adminState.draftSelectedColumns = adminState.draftSelectedColumns.filter((k) => k !== key);
  }
  updateColModalSummaryText();
}

export function toggleExpandColFilter(key) {
  adminState.expandedFilterColKey = adminState.expandedFilterColKey === key ? null : key;
  renderColumnSelectorChecklist();
}

export function onEmailHistoryFilterModeChange(mode) {
  if (!adminState.draftColumnFilters._email_history) {
    adminState.draftColumnFilters._email_history = { values: [], text: '', mode: 'not_sent' };
  }
  adminState.draftColumnFilters._email_history.mode = mode === 'sent' ? 'sent' : 'not_sent';
  renderColumnSelectorChecklist();
}

export function onLiveMailHistoryFilterModeChange(mode) {
  if (!adminState.draftColumnFilters._live_mail_history) {
    adminState.draftColumnFilters._live_mail_history = { values: [], text: '', mode: 'not_sent' };
  }
  adminState.draftColumnFilters._live_mail_history.mode = mode === 'sent' ? 'sent' : 'not_sent';
  renderColumnSelectorChecklist();
}

export function onToggleDraftColValue(key, val, isChecked) {
  if (!adminState.draftColumnFilters[key]) {
    adminState.draftColumnFilters[key] = { values: [], text: '' };
  }
  const set = new Set(adminState.draftColumnFilters[key].values || []);
  if (isChecked) set.add(val);
  else set.delete(val);
  adminState.draftColumnFilters[key].values = Array.from(set);
  renderColumnSelectorChecklist();
}

export function onToggleDraftChipValue(key, val) {
  if (!adminState.draftColumnFilters[key]) {
    adminState.draftColumnFilters[key] = { values: [], text: '' };
  }
  const set = new Set(adminState.draftColumnFilters[key].values || []);
  if (set.has(val)) set.delete(val);
  else set.add(val);
  adminState.draftColumnFilters[key].values = Array.from(set);
  renderColumnSelectorChecklist();
}

export function onDraftColTextModeChange(key, mode) {
  if (!adminState.draftColumnFilters[key]) {
    adminState.draftColumnFilters[key] = { values: [], text: '', mode: 'contains' };
  }
  adminState.draftColumnFilters[key].mode = mode;
  if (mode === 'empty' || mode === 'not_empty') {
    adminState.draftColumnFilters[key].text = '';
  }
  renderColumnSelectorChecklist();
}

export function onToggleDraftColEmpty(key, isChecked) {
  if (!adminState.draftColumnFilters[key]) {
    adminState.draftColumnFilters[key] = { values: [], text: '' };
  }
  adminState.draftColumnFilters[key].includeEmpty = Boolean(isChecked);
  renderColumnSelectorChecklist();
}

export function onToggleDraftRangeMode(key, rangeMode) {
  const curMode = adminState.draftColumnFilters[key]?.rangeMode === 'age' ? 'age' : 'date';
  const nextMode = rangeMode === 'age' ? 'age' : 'date';
  if (curMode === nextMode) return;
  adminState.draftColumnFilters[key] = {
    ...(adminState.draftColumnFilters[key] || {}),
    rangeMode: nextMode,
    ranges: [],
  };
  renderColumnSelectorChecklist();
}

export function onDraftRangeChange(key, patch) {
  if (!adminState.draftColumnFilters[key]) {
    adminState.draftColumnFilters[key] = {};
  }
  adminState.draftColumnFilters[key].ranges = Array.isArray(patch?.ranges) ? patch.ranges : [];
  adminState.draftColumnFilters[key].includeEmpty = Boolean(patch?.includeEmpty);

  const summary = getColFilterSummary(key, adminState.draftColumnFilters);
  const hasFilter = !!summary;
  const rowEl = document.querySelector(`[data-col-filter-row="${CSS.escape(key)}"]`);
  const btnEl = document.getElementById(`colFilterBtn_${key}`);
  const isExpanded = adminState.expandedFilterColKey === key;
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

export function onDraftColTextChange(key, textVal) {
  if (!adminState.draftColumnFilters[key]) {
    adminState.draftColumnFilters[key] = { values: [], text: '' };
  }
  const meta = getColumnsForForm(adminState.currentFormId).find((c) => c.key === key) || null;
  const filterMeta = adminState.columnFilterMeta[key] || null;
  const kind = getClientFilterKind(key, meta, filterMeta);

  if (kind === 'categorical') {
    adminState.draftColumnFilters[key].searchBox = textVal;
    const distinctList = adminState.columnDistinctValues[key] || [];
    const selectedSet = new Set(adminState.draftColumnFilters[key].values || []);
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
          <input type="checkbox" class="win-checkbox" data-col-key="${safeKey}" ${adminState.draftColumnFilters[key].includeEmpty ? 'checked' : ''} onchange="onToggleDraftColEmpty(this.dataset.colKey, this.checked)">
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
    adminState.draftColumnFilters[key].text = textVal;
    const summary = getColFilterSummary(key, adminState.draftColumnFilters);
    const hasFilter = !!summary;
    const rowEl = document.querySelector(`[data-col-filter-row="${CSS.escape(key)}"]`);
    const btnEl = document.getElementById(`colFilterBtn_${key}`);
    if (rowEl) {
      rowEl.style.borderColor = hasFilter ? '#000080' : '#dcdcdc';
      rowEl.style.background = hasFilter ? '#f0f6ff' : '#fff';
    }
    if (btnEl) {
      btnEl.textContent = `🔍 ${hasFilter ? `Filtr: ${summary}` : 'Filtr'} ${adminState.expandedFilterColKey === key ? '▲' : '▼'}`;
      btnEl.style.background = hasFilter ? '#dce8ff' : '';
      btnEl.style.fontWeight = hasFilter ? 'bold' : '';
      btnEl.style.color = hasFilter ? '#000080' : '';
    }
  }
  updateColModalSummaryText();
}

export function selectAllDraftColValues(key) {
  const distinctList = adminState.columnDistinctValues[key] || [];
  if (!adminState.draftColumnFilters[key]) {
    adminState.draftColumnFilters[key] = { values: [], text: '' };
  }
  adminState.draftColumnFilters[key].values = distinctList.map((x) => x.value);
  adminState.draftColumnFilters[key].text = '';
  adminState.draftColumnFilters[key].searchBox = '';
  renderColumnSelectorChecklist();
}

export function clearDraftColFilter(key) {
  delete adminState.draftColumnFilters[key];
  renderColumnSelectorChecklist();
}

export function clearAllDraftColumnFilters() {
  adminState.draftColumnFilters = {};
  renderColumnSelectorChecklist();
  showActionToast('Filtry obsahu vymazány');
}

export function setColPreset(preset) {
  if (preset === 'all') {
    adminState.draftSelectedColumns = getVisibleAvailableColumns();
  } else if (preset === 'none') {
    adminState.draftSelectedColumns = [];
  } else if (preset === 'contacts') {
    const contactsSet = new Set(['first_name', 'last_name', 'email', 'phone', 'city']);
    adminState.draftSelectedColumns = adminState.availableColumns.filter((k) => contactsSet.has(k));
  } else if (preset === 'logistics') {
    const logSet = new Set(['first_name', 'last_name', 'ticket_type', 'tshirt_size', 'diet', 'allergies', 'accommodation', 'transport']);
    adminState.draftSelectedColumns = adminState.availableColumns.filter((k) => logSet.has(k));
  }
  renderColumnSelectorChecklist();
  showActionToast('Předvolba sloupců nastavena');
}

export function applyColumnSelection() {
  if (!adminState.draftSelectedColumns.length) {
    showActionToast('Vyberte alespoň jeden sloupec k zobrazení', 'error');
    return;
  }
  adminState.selectedColumns = [...adminState.draftSelectedColumns];
  adminState.columnFilters = getActiveFiltersPayload(adminState.draftColumnFilters);
  adminState.currentPage = 1;
  updateVisibleColBadge();
  renderActiveColumnFiltersBar();
  closeColumnSelectorModal();
  loadRegistrations();
  showActionToast('Sloupce a filtry použity');
}

export function updateVisibleColBadge() {
  const el = document.getElementById('visibleColCount');
  if (el) el.textContent = adminState.selectedColumns.length;

  const filterBadge = document.getElementById('activeFiltersBadge');
  if (filterBadge) {
    const activeCount = Object.keys(getActiveFiltersPayload(adminState.columnFilters)).length;
    if (activeCount > 0) {
      filterBadge.style.display = 'inline';
      filterBadge.textContent = ` • 🔍 ${activeCount}`;
    } else {
      filterBadge.style.display = 'none';
      filterBadge.textContent = '';
    }
  }
}
