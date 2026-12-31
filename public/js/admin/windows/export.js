// =============================================================================
//  Win98 Admin Module: Export dat (CSV, XLSX, Google Sheets)
// =============================================================================

import { apiFetch, escapeHtml, showActionToast, openModal, closeModal, adminState } from '../core/index.js';

/**
 * Stav tabulky (sloupce, filtry, řazení, pohled) se čte z `adminState`. Pomocné funkce,
 * které žijí v `forms-manager.js` a `column-filters-modal.js`, sem `admin.js` zaregistruje přes getter.
 * @type {() => object}
 */
let getExportContext = () => ({});

/** Cache výchozích hodnot exportu do Google Sheets (`/api/admin/export/sheets-info`). */
let exportSheetsDefaults = null;

/** @param {() => object} fn Vrací { getCurrentAdminFormObj, getActiveFiltersPayload, getColFilterSummary } */
export function setExportContext(fn) {
  getExportContext = fn;
}

export function toggleExportMenu(event) {
  if (event) event.stopPropagation();
  const menu = document.getElementById('exportDropdownMenu');
  const btn = document.getElementById('exportMenuBtn');
  if (!menu || !btn) return;
  const isOpen = menu.style.display === 'flex';
  menu.style.display = isOpen ? 'none' : 'flex';
  btn.setAttribute('aria-expanded', isOpen ? 'false' : 'true');
}

export function closeExportMenu() {
  const menu = document.getElementById('exportDropdownMenu');
  const btn = document.getElementById('exportMenuBtn');
  if (menu) menu.style.display = 'none';
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

export function exportData(format) {
  const { selectedColumns, columnFilters, currentFormId, currentSort, currentDir } = adminState;
  const { getActiveFiltersPayload } = getExportContext();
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

export async function openExportSheetsModal() {
  const { savedViews, currentViewId, columnFilters, allMetaColumns, selectedColumns, lastTotalMatchedRows } = adminState;
  const { getCurrentAdminFormObj, getActiveFiltersPayload, getColFilterSummary } = getExportContext();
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

  openModal('exportSheetsModalBackdrop');
  tabInput?.focus(); // before the request: a late answer must not move the cursor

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

}

export function closeExportSheetsModal() {
  closeModal('exportSheetsModalBackdrop');
}

export async function submitExportSheets(e) {
  const { currentViewId, currentFormId, selectedColumns, columnFilters, currentSort, currentDir } = adminState;
  const { getActiveFiltersPayload } = getExportContext();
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
        formId: currentFormId || adminState.currentEditionFormId || 1,
        columns: selectedColumns.join(','),
        filters: getActiveFiltersPayload(columnFilters),
        q,
        sort: currentSort,
        dir: currentDir,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Export do Google Sheets selhal');
    const linkHtml = /^https:\/\//i.test(data.sheetUrl || '') ? `
        <div style="margin-top: 6px;">
          <a href="${escapeHtml(data.sheetUrl)}" target="_blank" rel="noopener" class="win-btn" style="text-decoration: none; display: inline-block; font-weight: bold;">
            🌐 Otevřít tento list v Google Sheets ↗
          </a>
        </div>` : '';

    showActionToast(`Vyexportováno a propojeno: „${data.tabName}“!`);
    if (resBox) {
      resBox.style.display = 'block';
      resBox.innerHTML = `
        ✔ <b>Hotovo!</b> Pohled (${data.rowsCount} řádků, ${data.colsCount} sloupců) byl zapsán do listu
        <b>„${escapeHtml(data.tabName)}“</b> (${data.existed ? 'existující list aktualizován' : 'vytvořen nový list'}) a je <b>jednosměrně synchronizován (MCAdmin → Sheets)</b>.
        ${linkHtml}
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
