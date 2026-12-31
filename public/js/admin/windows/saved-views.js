// =============================================================================
//  Win98 Admin Module: Předvolby sloupců a uložené pohledy tabulky registrací
// =============================================================================

import { escapeHtml, apiFetch, showActionToast, openModal, closeModal, adminState, getVisibleAvailableColumns } from '../core/index.js';
import { loadRegistrations, renderTableHeaders } from './registrations-grid.js';
import {
  normalizeFiltersState,
  getActiveFiltersPayload,
  getColFilterSummary,
  renderActiveColumnFiltersBar,
  updateVisibleColBadge
} from './column-filters-modal.js';

// Mission Camp 2026 Column Presets for quick switching
export const COLUMN_PRESETS = {
  general: ['first_name', 'last_name', 'email', 'phone', 'participant_group', 'church_association', 'church_congregation', 'total_price', 'payment_status'],
  catering: ['first_name', 'last_name', 'diet', 'lunch_friday', 'lunch_sunday', 'meals', 'sobotar_meals', 'allergies'],
  accommodation: ['first_name', 'last_name', 'gender', 'accommodation_house', 'accommodation_bed', 'stay_dates'],
  workshops: ['first_name', 'last_name', 'workshop_group', 'stay_afternoon_saturday', 'ws_block1', 'ws_block2', 'ws_block3', 'ws_block4', 'ws_block5', 'ws_block6', 'ws_block7', 'ws_block8', 'ws_block9'],
  finance: ['first_name', 'last_name', 'team_role', 'discounts', 'tshirt_wanted', 'tshirt_size', 'tshirt_color', 'hall_donation', 'sponsor_support', 'total_price', 'payment_status', 'variable_symbol'],
  all: null,
};

// ------------------------------------------------ Column Presets & Quick Views ----
export function applyColumnPreset(presetKey, showToast = true) {
  let cols;
  if (presetKey === 'all' || !COLUMN_PRESETS[presetKey]) {
    cols = [...adminState.availableColumns];
  } else {
    // Only include columns permitted for current user
    cols = COLUMN_PRESETS[presetKey].filter((c) => adminState.availableColumns.includes(c));
  }

  if (!cols.length) {
    if (showToast) showActionToast('Nemáte oprávnění k žádnému sloupci z této předvolby', 'error');
    return;
  }

  adminState.selectedColumns = [...cols];
  adminState.draftSelectedColumns = [...cols];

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

  adminState.currentPage = 1;
  updateVisibleColBadge();
  renderActiveColumnFiltersBar();
  renderTableHeaders(adminState.selectedColumns);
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

// ------------------------------------------------ Saved Views Modal ----
export async function loadSavedViews() {
  try {
    const res = await apiFetch('/api/admin/views');
    adminState.savedViews = await res.json();
    const sel = document.getElementById('savedViewsSelect');
    if (!sel) return;
    sel.innerHTML = '<option value="">Výchozí pohled</option>' +
      adminState.savedViews.map((v) => `<option value="${v.id}" ${v.id === adminState.currentViewId ? 'selected' : ''}>${escapeHtml(v.name)}</option>`).join('');
  } catch (err) {
    console.error('loadSavedViews error:', err);
  }
}

/** Drops the active saved view: default columns, sorting and search, view picker back to the default. */
export function resetToDefaultView() {
  adminState.currentViewId = null;
  adminState.selectedColumns = [...adminState.availableColumns];
  adminState.columnFilters = {};
  adminState.currentSort = 'id';
  adminState.currentDir = 'asc';
  adminState.currentPage = 1;
  const sInput = document.getElementById('searchInput');
  if (sInput) sInput.value = '';
  const sel = document.getElementById('savedViewsSelect');
  if (sel) sel.value = '';
  const delBtn = document.getElementById('delViewBtn');
  if (delBtn) delBtn.style.display = 'none';
}

export function onSelectView(viewId) {
  adminState.currentViewId = viewId ? Number(viewId) : null;
  const delBtn = document.getElementById('delViewBtn');
  if (delBtn) delBtn.style.display = adminState.currentViewId ? 'inline-block' : 'none';

  if (!adminState.currentViewId) {
    resetToDefaultView();
    updateVisibleColBadge();
    renderActiveColumnFiltersBar();
    loadRegistrations();
    showActionToast('Výchozí pohled');
    return;
  }

  const v = adminState.savedViews.find((x) => x.id === adminState.currentViewId);
  if (v && v.config) {
    const allowed = (Array.isArray(v.config.columns) ? v.config.columns : []).filter((k) => adminState.availableColumns.includes(k));
    adminState.selectedColumns = allowed.length ? allowed : getVisibleAvailableColumns();
    adminState.columnFilters = normalizeFiltersState(v.config.filters || {});
    if (v.config.sortBy) {
      adminState.currentSort = v.config.sortBy;
      adminState.currentDir = v.config.sortDir || 'asc';
    } else {
      adminState.currentSort = 'id';
      adminState.currentDir = 'asc';
    }
    const sInput = document.getElementById('searchInput');
    if (sInput) sInput.value = v.config.q !== undefined ? v.config.q : '';

    adminState.currentPage = 1;
    updateVisibleColBadge();
    renderActiveColumnFiltersBar();
    loadRegistrations();
    showActionToast(`Pohled: ${v.name}`);
  }
}

export function openSaveViewModal() {
  const vInput = document.getElementById('newViewNameInput');
  const currentView = adminState.savedViews.find((x) => x.id === adminState.currentViewId);
  if (vInput) vInput.value = currentView ? currentView.name : '';

  const summaryBox = document.getElementById('saveViewSummaryBox');
  if (summaryBox) {
    const colNames = adminState.selectedColumns.map((k) => {
      const m = adminState.allMetaColumns.find((c) => c.key === k);
      return m ? m.label : k;
    });
    const activeFilters = getActiveFiltersPayload(adminState.columnFilters);
    const filterKeys = Object.keys(activeFilters);
    const filterDesc = filterKeys.length
      ? filterKeys.map((k) => {
          const m = adminState.allMetaColumns.find((c) => c.key === k);
          return `${escapeHtml(m ? m.label : k)}: <b>${escapeHtml(getColFilterSummary(k, activeFilters))}</b>`;
        }).join(', ')
      : '<i>žádné (všechny záznamy)</i>';

    summaryBox.innerHTML = `
      <div><b>Sloupce (${adminState.selectedColumns.length}):</b> ${escapeHtml(colNames.slice(0, 6).join(', '))}${colNames.length > 6 ? ` (+${colNames.length - 6} dalších)` : ''}</div>
      <div style="margin-top: 3px;"><b>Filtry obsahu:</b> ${filterDesc}</div>
    `;
  }

  openModal('saveViewModalBackdrop');
  if (vInput) {
    vInput.focus();
    vInput.select();
  }
}

export function closeSaveViewModal() {
  closeModal('saveViewModalBackdrop');
}

export async function confirmSaveView() {
  const nameInput = document.getElementById('newViewNameInput');
  const name = nameInput ? nameInput.value.trim() : '';
  if (!name) {
    showActionToast('Zadejte název pohledu', 'error');
    return;
  }
  const sInput = document.getElementById('searchInput');
  const cfg = {
    formId: adminState.currentFormId || adminState.currentEditionFormId || 1,
    columns: [...adminState.selectedColumns],
    filters: getActiveFiltersPayload(adminState.columnFilters),
    sortBy: adminState.currentSort || 'id',
    sortDir: adminState.currentDir || 'asc',
    q: sInput ? sInput.value.trim() : '',
  };

  try {
    const res = await apiFetch('/api/admin/views', {
      method: 'POST',
      body: JSON.stringify({ name, config: cfg }),
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Chyba při ukládání');
    const { id } = await res.json();
    closeSaveViewModal();
    await loadSavedViews();

    const saved = adminState.savedViews.find((x) => x.id === id);
    if (saved) {
      adminState.currentViewId = saved.id;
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

export async function deleteCurrentView() {
  if (!adminState.currentViewId) return;
  if (!confirm('Opravdu chcete smazat tento uložený pohled?')) return;
  try {
    const res = await apiFetch(`/api/admin/views/${adminState.currentViewId}`, { method: 'DELETE' });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Pohled se nepodařilo smazat (${res.status})`);
    adminState.currentViewId = null;
    await loadSavedViews();
    onSelectView('');
    showActionToast('Pohled byl smazán');
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  }
}
