// =============================================================================
//  Win98 Admin Module: Okno Číselníky (epic #102, PR2)
//  Seznam tabulek vlevo, záznamy vpravo. Dialogy jsou v catalog-dialogs.js.
//  Data bere z /api/admin/catalogs?formId= (per ročník). Zápisy smí jen canCatalogs.
// =============================================================================

import {
  apiFetch,
  escapeHtml,
  showActionToast,
  adminState,
  openModal,
  closeModal,
  lecturerPhotoUrl
} from '../core/index.js';
import { occupancyConfig, formatOccupancyCell } from './catalog-occupancy.js';
import { sortCatalogRows, nextCatalogSort, catalogSortIndicator, noMatchText, OCCUPANCY_SORT_KEY } from './catalog-sort.js';
import { isAdminWorkspaceLoaded } from './auth-session.js';
import { setPickerOptions } from './catalog-pickers.js';
import { loadAdminForms, loadFormFieldOptions, syncFormSelectors, switchActiveForm } from './forms-manager.js';
import { loadRegistrations } from './registrations-grid.js';
import {
  setCatalogDialogsContext,
  closeCatalogDialog,
  openCatalogRowEditor,
  deleteOrArchiveCatalogRow,
  openCatalogColumnsDialog,
  openNewCatalogDialog,
  deleteCurrentCatalog
} from './catalog-dialogs.js';
import {
  WORKSHOP_BOARD_ID,
  WORKSHOP_BOARD_SLUGS,
  withWorkshopBoard,
  renderWorkshopBoardGrid,
  findWorkshopBoardRow,
  openWorkshopDetail
} from './workshop-board.js';
import { canSendLecturerReminder, openLecturerReminderDialog } from './lecturer-reminder.js';
import { openWorkshopPlanner } from './workshop-planner.js';

export const CATALOG_TYPE_LABELS = { text: 'Text', textarea: 'Dlouhý text', number: 'Číslo', bool: 'Ano/Ne', select: 'Výběr', link: 'Odkaz na tabulku' };

const catalogsState = {
  list: [],
  details: new Map(),
  currentId: null,
  selectedRowId: null,
  search: '',
  showArchived: false,
  occupancy: null,
  sorts: new Map() // catalogId -> { key, dir } (ticket #13)
};

const API = '/api/admin/catalogs';
const lookupDetail = (id) => catalogsState.details.get(Number(id)) || null;
const isEmpty = (v) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);
const getActiveCatalogFormId = () => Number(adminState.currentFormId) || Number(adminState.currentEditionFormId) || 1;
const isBoard = () => catalogsState.currentId === WORKSHOP_BOARD_ID;
const catalogBySlug = (slug) => catalogsState.list.find((c) => c.slug === slug) || null;

/** Detaily tabulek, ze kterých se skládá tabulka Workshopy (ticket #21). */
function boardDetails() {
  const get = (slug) => lookupDetail(catalogBySlug(slug)?.id) || { columns: [], rows: [] };
  return { workshops: get('workshops'), terms: get('workshop_terms'), blocks: get('blocks'), lecturers: get('lecturers'), rooms: get('rooms') };
}

// ------------------------------------------------ Pure helpers (testované) ----

/**
 * Rozdělí přehled tabulek do skupin v pořadí, v jakém přišly ze serveru.
 * @param {Array<{ group: string }>} list
 * @returns {Array<{ group: string, items: object[] }>}
 */
export function groupCatalogs(list) {
  const groups = [];
  for (const c of list || []) {
    const name = c.group || 'Ostatní';
    let g = groups.find((x) => x.group === name);
    if (!g) groups.push((g = { group: name, items: [] }));
    g.items.push(c);
  }
  return groups;
}

/**
 * Čitelný popisek řádku: povinné textové sloupce („A1 – Učebna A1“), jinak první
 * vyplněný text, jinak povinné odkazy („Workshop · BLOK1“), jinak „#id“.
 * @param {{ columns: object[] }} detail
 * @param {{ id: number, data: object }} row
 * @param {(id: number) => object|null} lookup Detail cílové tabulky podle ID
 */
export function catalogRowLabel(detail, row, lookup = () => null, depth = 0) {
  if (!detail || !row) return '—';
  const data = row.data || {};
  const cols = detail.columns || [];
  const required = cols.filter((c) => c.required && c.type === 'text' && !isEmpty(data[c.key])).map((c) => String(data[c.key]));
  if (required.length) return required.join(' – ');
  const anyText = cols.find((c) => (c.type === 'text' || c.type === 'textarea' || c.type === 'select') && !isEmpty(data[c.key]));
  if (anyText) return String(data[anyText.key]);
  if (depth < 1) {
    const links = cols.filter((c) => c.type === 'link' && c.required && !c.multi && !isEmpty(data[c.key]))
      .map((c) => linkedRowLabel(c, data[c.key], lookup, depth + 1));
    if (links.length) return links.join(' · ');
  }
  return `#${row.id}`;
}

function linkedRowLabel(column, rowId, lookup, depth) {
  const target = lookup(column.linkCatalogId);
  const row = target?.rows?.find((r) => r.id === Number(rowId));
  return row ? catalogRowLabel(target, row, lookup, depth) : `#${rowId}`;
}

/** Popisky odkazovaných řádků (vždy pole, i pro jednoduchý odkaz). */
export function catalogLinkLabels(column, value, lookup = () => null) {
  const ids = column.multi ? (Array.isArray(value) ? value : []) : (isEmpty(value) ? [] : [value]);
  return ids.map((id) => linkedRowLabel(column, id, lookup, 0));
}

/** HTML obsah buňky mřížky (vše escapované). */
export function formatCatalogCell(column, value, lookup = () => null, rowData = {}) {
  const photoSrc = column.key === 'photo_attachment_id' ? lecturerPhotoUrl(value) : '';
  if (photoSrc) {
    const name = escapeHtml(rowData?.name || 'Fotka lektora');
    return `<img class="catalog-photo-thumb" src="${photoSrc}" alt="${name}" title="Zvětšit fotku" loading="lazy" data-lightbox-src="${photoSrc}" data-lightbox-name="${name}">`;
  }
  switch (column.type) {
    case 'bool':
      return value ? '✔' : '<span class="catalog-muted">–</span>';
    case 'textarea': {
      if (isEmpty(value)) return '';
      const full = String(value);
      const compact = full.replace(/\s+/g, ' ').trim();
      const preview = compact.length > 80 ? compact.slice(0, 80) + '…' : compact;
      return (compact.length > 80 || /[\r\n]/.test(full))
        ? `<span title="${escapeHtml(full)}">${escapeHtml(preview)}</span>`
        : escapeHtml(preview);
    }
    case 'link': {
      const labels = catalogLinkLabels(column, value, lookup);
      return labels.length
        ? labels.map((l) => `<span class="catalog-chip">${escapeHtml(l)}</span>`).join('')
        : '<span class="catalog-muted">—</span>';
    }
    default:
      return isEmpty(value) ? '' : escapeHtml(String(value));
  }
}

/** Text řádku pro hledání (malá písmena, bez diakritiky, odkazy jako popisky). */
function catalogRowSearchText(detail, row, lookup = () => null) {
  return (detail.columns || []).map((c) => {
    const v = row.data?.[c.key];
    if (c.type === 'link') return catalogLinkLabels(c, v, lookup).join(' ');
    if (c.type === 'bool') return '';
    return isEmpty(v) ? '' : String(v);
  }).join(' ').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/** Řádky viditelné v mřížce podle hledání a přepínače archivovaných. */
export function filterCatalogRows(detail, { search = '', showArchived = false } = {}, lookup = () => null) {
  const q = String(search).trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  return (detail?.rows || []).filter((r) => (showArchived || !r.archived) && (!q || catalogRowSearchText(detail, r, lookup).includes(q)));
}

/** Popis typu sloupce pro dialog Sloupce. */
export function describeCatalogColumn(column, lookup = () => null) {
  let text = CATALOG_TYPE_LABELS[column.type] || column.type;
  if (column.type === 'link') text += ` → ${lookup(column.linkCatalogId)?.name || '?'}${column.multi ? ' (více)' : ''}`;
  if (column.type === 'select') text += `: ${(column.options || []).join(', ')}`;
  return text;
}

// ------------------------------------------------ Data loading ----

function canWriteCatalogs() {
  const p = adminState.currentUser?.permissions || {};
  return !!(p.superadmin || p.canCatalogs);
}

async function requestJson(url, options = {}) {
  const res = await apiFetch(url, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `Chyba serveru (${res.status}).`);
  return data;
}

/** Pořadí načítání: `refreshCatalogs()` zneplatní všechny starší odpovědi (jiný ročník, stav před zápisem). */
let dataSeq = 0;

/** Načte detail tabulky a (do hloubky 2) i tabulky, na které odkazuje. */
async function ensureDetail(id, depth = 2) {
  let detail = lookupDetail(id);
  if (!detail) {
    const seq = dataSeq;
    detail = await requestJson(`${API}/${id}?formId=${getActiveCatalogFormId()}`);
    if (seq === dataSeq) catalogsState.details.set(detail.id, detail);
  }
  if (depth > 0) {
    const targets = [...new Set(detail.columns.filter((c) => c.type === 'link' && c.linkCatalogId).map((c) => c.linkCatalogId))];
    await Promise.all(targets.map((t) => ensureDetail(t, depth - 1)));
  }
  return detail;
}

/** Znovu načte přehled i aktuální tabulku pro zvolený ročník. Vrací false, když ji mezitím předběhlo novější načtení. */
async function refreshCatalogs() {
  const seq = ++dataSeq;
  catalogsState.details.clear();
  try {
    if (!(await loadCatalogs(seq))) return false;
  } catch (err) {
    if (seq !== dataSeq) return false;
    catalogsState.list = []; // stará mřížka by zůstala pod nově zvoleným ročníkem
    renderCatalogsWindow();
    throw err;
  }
  renderCatalogsWindow();
  return true;
}

async function loadCatalogs(seq) {
  const formId = getActiveCatalogFormId();
  const list = await requestJson(`${API}?formId=${formId}`);
  if (seq !== dataSeq) return false;
  catalogsState.list = list;
  const visible = withWorkshopBoard(catalogsState.list);
  if (WORKSHOP_BOARD_SLUGS.includes(catalogsState.list.find((c) => c.id === catalogsState.currentId)?.slug)) {
    catalogsState.currentId = WORKSHOP_BOARD_ID;
  }
  if (!visible.some((c) => c.id === catalogsState.currentId)) {
    catalogsState.currentId = visible[0]?.id ?? null;
    catalogsState.selectedRowId = null;
  }
  if (isBoard()) await ensureBoardDetails();
  else if (catalogsState.currentId) await ensureDetail(catalogsState.currentId);
  if (seq !== dataSeq) return false;
  const [, options] = await Promise.all([loadOccupancy(), requestJson(`${API}/picker-options?formId=${formId}`).catch(() => null)]);
  if (seq !== dataSeq) return false;
  setPickerOptions(options); // dny akce a preferované časy v editoru lektorů a workshopů
  return true;
}

/** Po zápisu do číselníků zneplatní per-form cache voleb a znovu načte číselníky. */
async function refreshAfterCatalogWrite() {
  const formId = getActiveCatalogFormId();
  delete adminState.fieldOptionsByForm[formId];
  await Promise.all([refreshCatalogs(), loadFormFieldOptions(formId)]);
}

/** Tabulka Workshopy potřebuje workshopy, termíny, bloky, lektory i místnosti. */
async function ensureBoardDetails() {
  await Promise.all(['workshops', 'workshop_terms', 'blocks', 'lecturers', 'rooms']
    .map((slug) => catalogBySlug(slug)).filter(Boolean).map((c) => ensureDetail(c.id)));
}

/** Počty „Obsazeno“ za formulář vybraný v adminu (jen Termíny workshopů a Trička). */
async function loadOccupancy() {
  const detail = isBoard() ? lookupDetail(catalogBySlug('workshop_terms')?.id) : lookupDetail(catalogsState.currentId);
  catalogsState.occupancy = null;
  if (!occupancyConfig(detail)) return;
  const seq = dataSeq, id = catalogsState.currentId;
  const res = await requestJson(`${API}/${detail.id}/occupancy?formId=${getActiveCatalogFormId()}`).catch(() => null);
  if (seq === dataSeq && id === catalogsState.currentId) catalogsState.occupancy = res?.counts || null;
}

setCatalogDialogsContext(() => ({
  catalogsState,
  lookupDetail,
  catalogRowLabel,
  describeCatalogColumn,
  typeLabels: CATALOG_TYPE_LABELS,
  canWriteCatalogs,
  requestJson,
  ensureDetail,
  refreshAfterWrite: refreshAfterCatalogWrite,
  getActiveFormId: getActiveCatalogFormId
}));

// ------------------------------------------------ Window ----

/** Otevře okno Číselníky, zajistí seznam databází a načte číselníky aktivního ročníku. */
export async function openCatalogsWindow() {
  openModal('catalogsModalBackdrop');
  try {
    if (!adminState.adminForms?.length) {
      await loadAdminForms();
    }
    if (!adminState.currentFormId) {
      adminState.currentFormId = adminState.currentEditionFormId || adminState.adminForms[0]?.id || 1;
    }
    syncFormSelectors();
    await refreshCatalogs();
  } catch (err) {
    showActionToast('Číselníky se nepodařilo načíst: ' + err.message, 'error');
  }
}

/** Zavře okno Číselníky i případný otevřený poddialog. */
export function closeCatalogsWindow() {
  closeCatalogDialog();
  closeModal('catalogsModalBackdrop');
}

/**
 * Přepne ročník/databázi v okně Číselníky, sesynchronizuje ostatní selecty a přenačte data.
 * @param {number|string} formId
 */
export async function onCatalogsFormChange(formId) {
  const nextId = Number(formId) || adminState.currentEditionFormId || 1;
  switchActiveForm(nextId);
  adminState.currentPage = 1;
  Object.assign(catalogsState, { currentId: null, selectedRowId: null, search: '', showArchived: false });
  const search = document.getElementById('catalogSearchInput'), archived = document.querySelector('#catalogArchivedToggle input');
  if (search) search.value = '';
  if (archived) archived.checked = false;
  syncFormSelectors();
  await loadFormFieldOptions(nextId);
  if (getActiveCatalogFormId() !== nextId) return;
  try {
    if (!(await refreshCatalogs())) return;
    if (isAdminWorkspaceLoaded()) {
      await loadRegistrations(false);
    }
    const f = adminState.adminForms.find((x) => x.id === nextId);
    showActionToast(`Číselníky přepnuty na „${f?.title || '#' + nextId}“`);
  } catch (err) {
    showActionToast('Číselníky se nepodařilo načíst: ' + err.message, 'error');
  }
}

/** Vybere tabulku číselníku v levém seznamu a vykreslí její záznamy. */
export async function selectCatalog(id) {
  catalogsState.currentId = Number(id);
  catalogsState.selectedRowId = null;
  catalogsState.search = '';
  const search = document.getElementById('catalogSearchInput');
  if (search) search.value = '';
  try {
    if (isBoard()) await ensureBoardDetails();
    else await ensureDetail(catalogsState.currentId);
    await loadOccupancy();
  } catch (err) {
    showActionToast(err.message, 'error');
  }
  if (catalogsState.currentId === Number(id)) renderCatalogsWindow();
}

/** Označí řádek v mřížce číselníku. */
export function selectCatalogRow(rowId) {
  catalogsState.selectedRowId = isBoard() ? String(rowId) : Number(rowId);
  if (typeof document === 'undefined') return;
  const table = document.getElementById('catalogsGrid');
  const rows = table?.querySelectorAll?.('tbody tr[data-row-id]');
  if (rows?.length) {
    const asId = (v) => (isBoard() ? String(v) : Number(v));
    rows.forEach((tr) => tr.classList?.toggle?.('selected', asId(tr.dataset?.rowId) === catalogsState.selectedRowId));
    syncEditButton();
    return;
  }
  renderCatalogsWindow();
}

/** Filtruje řádky tabulky podle vyhledávacího pole. */
export function onCatalogSearchInput(value) {
  catalogsState.search = String(value ?? '');
  renderCatalogGrid();
}

/** Přepne zobrazování archivovaných řádků. */
export function onCatalogArchivedToggle(checked) {
  catalogsState.showArchived = !!checked;
  renderCatalogGrid();
}

function renderCatalogList() {
  const nav = document.getElementById('catalogsList');
  if (!nav) return;
  const html = groupCatalogs(withWorkshopBoard(catalogsState.list)).map((g) => `
    <div class="catalogs-group">${escapeHtml(g.group)}</div>
    ${g.items.map((c) => `
      <button type="button" class="catalogs-item${c.id === catalogsState.currentId ? ' active' : ''}" data-catalog-id="${c.id}" onclick="selectCatalog(${c.id})">
        <span>${escapeHtml(c.name)}</span><small>${Number(c.activeRows) || 0}</small>
      </button>`).join('')}
  `).join('');
  nav.innerHTML = html + (canWriteCatalogs()
    ? '<button type="button" class="win-btn catalogs-new" onclick="openNewCatalogDialog()">➕ Nová tabulka…</button>'
    : '');
}

/** Zaškrtávátko „archivované“ jen v tabulce, kde nějaký archivovaný řádek je. */
function syncArchivedToggle(archivedCount) {
  const el = document.getElementById('catalogArchivedToggle');
  if (el) el.style.display = archivedCount ? '' : 'none';
}

/** „✏️ Upravit“ jen s právem zápisu; aktivní, když je vybraný řádek v mřížce vidět. */
function syncEditButton() {
  const el = document.getElementById('catalogEditRowBtn');
  if (!el) return;
  el.style.display = canWriteCatalogs() ? '' : 'none';
  el.disabled = !canWriteCatalogs() || !document.querySelector('#catalogsGrid tr.selected');
}

function renderCatalogGrid() {
  renderCatalogGridRows();
  syncEditButton();
}

function renderCatalogGridRows() {
  const table = document.getElementById('catalogsGrid');
  const detail = lookupDetail(catalogsState.currentId);
  if (!table) return;
  if (isBoard()) return renderBoardGrid(table);
  if (!detail) {
    syncArchivedToggle(0);
    table.innerHTML = '<tbody><tr><td class="catalog-empty">Vyberte tabulku vlevo.</td></tr></tbody>';
    return;
  }
  const formId = getActiveCatalogFormId();
  const sort = catalogsState.sorts.get(detail.id) || null;
  const rows = sortCatalogRows(detail, filterCatalogRows(detail, catalogsState, lookupDetail), sort, lookupDetail, catalogsState.occupancy);
  const occ = catalogsState.occupancy ? occupancyConfig(detail) : null;
  const head = detail.columns.map((c) => `<th data-sort-key="${escapeHtml(c.key)}">${escapeHtml(c.label)}${c.locked ? '<span class="catalog-lock" title="Systémový sloupec">🔒</span>' : ''}${catalogSortIndicator(sort, c.key)}</th>`).join('')
    + (occ ? `<th data-sort-key="${OCCUPANCY_SORT_KEY}" title="Počítá se za zvolený ročník">${escapeHtml(occ.label)}${catalogSortIndicator(sort, OCCUPANCY_SORT_KEY)}</th>` : '');
  const body = rows.map((r) => `
    <tr data-row-id="${r.id}" tabindex="0" class="${r.id === catalogsState.selectedRowId ? 'selected' : ''}${r.archived ? ' catalog-row-archived' : ''}">
      ${detail.columns.map((c) => `<td class="${c.type === 'number' ? 'catalog-num' : ''}">${formatCatalogCell(c, r.data?.[c.key], lookupDetail, r.data)}</td>`).join('')}
      ${occ ? `<td>${formatOccupancyCell(catalogsState.occupancy[r.id], r.data?.[occ.limitKey], occ.fullText)}</td>` : ''}
    </tr>`).join('');
  const emptyText = detail.rows.length ? noMatchText(catalogsState) : 'Žádné záznamy. Přidejte první přes „Nový záznam“.';
  table.innerHTML = `<thead><tr>${head}</tr></thead><tbody>${body || `<tr><td colspan="${detail.columns.length + (occ ? 1 : 0)}" class="catalog-empty">${emptyText}</td></tr>`}</tbody>`;

  const archived = detail.rows.filter((r) => r.archived).length;
  syncArchivedToggle(archived);
  const status = document.getElementById('catalogsStatus');
  if (status) {
    const pane = (text) => `<span class="win-status-pane">${escapeHtml(text)}</span>`;
    const formTitle = adminState.adminForms.find((f) => f.id === formId)?.title || `#${formId}`;
    status.innerHTML = pane(`${rows.length} záznamů`) + pane(`${detail.columns.length} sloupců`)
      + (archived ? pane(`${archived} archivovaných`) : '')
      + (occ ? pane(`${occ.label} za formulář: ${formTitle}`) : '') + (canWriteCatalogs() ? '' : pane('Jen pro čtení'));
  }
}

function renderBoardGrid(table) {
  const { visible, archived } = renderWorkshopBoardGrid(table, { catalogsState, details: boardDetails() });
  syncArchivedToggle(archived);
  const status = document.getElementById('catalogsStatus');
  if (!status) return;
  const pane = (text) => `<span class="win-status-pane">${escapeHtml(text)}</span>`;
  status.innerHTML = pane(`${visible} řádků`) + (archived ? pane(`${archived} archivovaných`) : '')
    + (canWriteCatalogs() ? '' : pane('Jen pro čtení'));
}

function boardContext() {
  return {
    catalogsState,
    details: boardDetails(),
    occupancy: catalogsState.occupancy,
    getActiveFormId: getActiveCatalogFormId,
    requestJson,
    refreshAfterWrite: refreshAfterCatalogWrite,
    deleteOrRestoreRow: deleteOrRestoreBoardRow
  };
}

/** Otevře detail workshopu (tabulka Workshopy) nebo editor řádku běžné tabulky. */
function openRowEditor(rowId) {
  if (!canWriteCatalogs()) return;
  if (isBoard()) return openWorkshopDetail(rowId, boardContext());
  return openCatalogRowEditor(rowId);
}

function renderCatalogsWindow() {
  syncFormSelectors();
  renderCatalogList();
  const detail = lookupDetail(catalogsState.currentId);
  const canWrite = canWriteCatalogs();
  const formId = getActiveCatalogFormId();
  const formObj = (adminState.adminForms || []).find((f) => f.id === formId);
  const setText = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
  setText('catalogsWindowTitle', formObj ? `Číselníky – ${formObj.title}` : 'Číselníky');
  setText('catalogTitle', isBoard() ? 'Workshopy' : (detail?.name || 'Číselníky'));
  const btn = (id, show, disabled = false) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.style.display = show ? '' : 'none';
    el.disabled = disabled;
  };
  btn('catalogNewRowBtn', canWrite, !detail && !isBoard());
  btn('catalogColumnsBtn', canWrite, !detail && !isBoard());
  btn('catalogDeleteTableBtn', canWrite && detail && !detail.isSystem);
  btn('catalogLecturerReminderBtn', !isBoard() && canSendLecturerReminder(detail));
  btn('catalogPlannerBtn', isBoard());
  renderCatalogGrid();
}

/** ➕ Nový záznam: v tabulce Workshopy prázdný detail workshopu. */
export function newCatalogRow() {
  if (isBoard()) return openRowEditor(null);
  return openCatalogRowEditor();
}

/** 🗑️ Smazat / ↩️ Obnovit řádek tabulky Workshopy: termín, u workshopu bez termínu workshop. */
function deleteOrRestoreBoardRow(rowKey) {
  const row = findWorkshopBoardRow(boardDetails(), rowKey);
  if (!row) return;
  return row.termId
    ? deleteOrArchiveCatalogRow({ catalogId: catalogBySlug('workshop_terms')?.id, rowId: row.termId })
    : deleteOrArchiveCatalogRow({ catalogId: catalogBySlug('workshops')?.id, rowId: row.workshopId });
}

function findSelectedRow() {
  return isBoard()
    ? findWorkshopBoardRow(boardDetails(), catalogsState.selectedRowId)
    : lookupDetail(catalogsState.currentId)?.rows?.find((r) => r.id === catalogsState.selectedRowId);
}

/** ✏️ Upravit: otevře vybraný řádek stejně jako dvojklik nebo Enter. */
export function editSelectedCatalogRow() {
  if (findSelectedRow()) openRowEditor(catalogsState.selectedRowId);
}

/** Klávesa Delete: smaže vybraný řádek; archivovaný obnoví jen tlačítko v dialogu záznamu. */
export function deleteSelectedCatalogRow() {
  const selected = findSelectedRow();
  if (!selected || selected.archived) return;
  return isBoard() ? deleteOrRestoreBoardRow(catalogsState.selectedRowId) : deleteOrArchiveCatalogRow();
}

/** ✉️ Upomínka k registraci lektorům „Celý MC“ aktuálního ročníku okna (issue #280). */
export function openLecturerReminder() {
  return openLecturerReminderDialog(getActiveCatalogFormId());
}

/** 🗓️ Rozvrh workshopů aktuálního ročníku okna (issue #317); po uložení obnoví Číselníky. */
export function openCatalogWorkshopPlanner() {
  return openWorkshopPlanner({ formId: getActiveCatalogFormId(), onSaved: refreshAfterCatalogWrite });
}

/** 🧩 Sloupce…: v tabulce Workshopy sloupce workshopů. */
export function openCurrentCatalogColumns() {
  return openCatalogColumnsDialog(isBoard() ? catalogBySlug('workshops')?.id : null);
}

export {
  closeCatalogDialog,
  openCatalogRowEditor,
  deleteOrArchiveCatalogRow,
  openCatalogColumnsDialog,
  openNewCatalogDialog,
  deleteCurrentCatalog
};

function initCatalogGridEvents() {
  const table = document.getElementById('catalogsGrid');
  if (!table || table.dataset.wired) return;
  table.dataset.wired = '1';
  const rowIdOf = (e) => e.target.closest('tr[data-row-id]')?.dataset.rowId;
  table.addEventListener('click', (e) => { const id = rowIdOf(e); if (id) selectCatalogRow(id); });
  table.addEventListener('click', (e) => { const key = e.target.closest('th[data-sort-key]')?.dataset.sortKey; if (key) { const cur = catalogsState.currentId; catalogsState.sorts.set(cur, nextCatalogSort(catalogsState.sorts.get(cur), key)); renderCatalogGrid(); } });
  const openFromEvent = (id) => {
    if (!id || !canWriteCatalogs()) return;
    selectCatalogRow(id);
    openRowEditor(catalogsState.selectedRowId);
  };
  table.addEventListener('dblclick', (e) => openFromEvent(rowIdOf(e)));
  table.addEventListener('keydown', (e) => { if (e.key === 'Enter') openFromEvent(rowIdOf(e)); });
}

if (typeof window !== 'undefined') {
  window.openCatalogsWindow = openCatalogsWindow;
  window.closeCatalogsWindow = closeCatalogsWindow;
  window.onCatalogsFormChange = onCatalogsFormChange;
  window.selectCatalog = selectCatalog;
  window.selectCatalogRow = selectCatalogRow;
  window.onCatalogSearchInput = onCatalogSearchInput;
  window.onCatalogArchivedToggle = onCatalogArchivedToggle;
  window.openCatalogRowEditor = openCatalogRowEditor;
  window.newCatalogRow = newCatalogRow;
  window.editSelectedCatalogRow = editSelectedCatalogRow;
  window.deleteSelectedCatalogRow = deleteSelectedCatalogRow;
  window.openCurrentCatalogColumns = openCurrentCatalogColumns;
  window.openLecturerReminder = openLecturerReminder;
  window.openCatalogWorkshopPlanner = openCatalogWorkshopPlanner;
  window.deleteOrArchiveCatalogRow = deleteOrArchiveCatalogRow;
  window.openCatalogColumnsDialog = openCatalogColumnsDialog;
  window.openNewCatalogDialog = openNewCatalogDialog;
  window.deleteCurrentCatalog = deleteCurrentCatalog;
  window.closeCatalogDialog = closeCatalogDialog;
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initCatalogGridEvents);
    else initCatalogGridEvents();
  }
}
