// =============================================================================
//  Win98 Admin Module: Okno Číselníky (epic #102, PR2)
//  Seznam tabulek vlevo, záznamy vpravo, dialogy pro záznamy, sloupce a tabulky.
//  Data bere z /api/admin/catalogs (PR1). Zápisy smí jen právo canCatalogs.
// =============================================================================

import {
  apiFetch,
  escapeHtml,
  showActionToast,
  adminState,
  openModal,
  closeModal
} from '../core/index.js';

export const CATALOG_TYPE_LABELS = { text: 'Text', number: 'Číslo', bool: 'Ano/Ne', select: 'Výběr', link: 'Odkaz na tabulku' };

export const catalogsState = {
  list: [],
  details: new Map(),
  currentId: null,
  selectedRowId: null,
  search: '',
  showArchived: false
};

const API = '/api/admin/catalogs';
const lookupDetail = (id) => catalogsState.details.get(Number(id)) || null;
const isEmpty = (v) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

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
  const anyText = cols.find((c) => (c.type === 'text' || c.type === 'select') && !isEmpty(data[c.key]));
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
export function formatCatalogCell(column, value, lookup = () => null) {
  switch (column.type) {
    case 'bool':
      return value ? '✔' : '<span class="catalog-muted">–</span>';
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
export function catalogRowSearchText(detail, row, lookup = () => null) {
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

/** Načte detail tabulky a (do hloubky 2) i tabulky, na které odkazuje. */
async function ensureDetail(id, depth = 2) {
  let detail = lookupDetail(id);
  if (!detail) {
    detail = await requestJson(`${API}/${id}`);
    catalogsState.details.set(detail.id, detail);
  }
  if (depth > 0) {
    const targets = [...new Set(detail.columns.filter((c) => c.type === 'link' && c.linkCatalogId).map((c) => c.linkCatalogId))];
    await Promise.all(targets.map((t) => ensureDetail(t, depth - 1)));
  }
  return detail;
}

/** Znovu načte přehled i aktuální tabulku (po každém zápisu). */
async function refreshCatalogs() {
  catalogsState.details.clear();
  catalogsState.list = await requestJson(API);
  if (!catalogsState.list.some((c) => c.id === catalogsState.currentId)) {
    catalogsState.currentId = catalogsState.list[0]?.id ?? null;
    catalogsState.selectedRowId = null;
  }
  if (catalogsState.currentId) await ensureDetail(catalogsState.currentId);
  renderCatalogsWindow();
}

// ------------------------------------------------ Window ----

export async function openCatalogsWindow() {
  openModal('catalogsModalBackdrop');
  try {
    await refreshCatalogs();
  } catch (err) {
    showActionToast('Číselníky se nepodařilo načíst: ' + err.message, 'error');
  }
}

export function closeCatalogsWindow() {
  closeCatalogDialog();
  closeModal('catalogsModalBackdrop');
}

export async function selectCatalog(id) {
  catalogsState.currentId = Number(id);
  catalogsState.selectedRowId = null;
  catalogsState.search = '';
  const search = document.getElementById('catalogSearchInput');
  if (search) search.value = '';
  try {
    await ensureDetail(catalogsState.currentId);
  } catch (err) {
    showActionToast(err.message, 'error');
  }
  renderCatalogsWindow();
}

export function selectCatalogRow(rowId) {
  catalogsState.selectedRowId = Number(rowId);
  renderCatalogsWindow();
}

export function onCatalogSearchInput(value) {
  catalogsState.search = String(value ?? '');
  renderCatalogGrid();
}

export function onCatalogArchivedToggle(checked) {
  catalogsState.showArchived = !!checked;
  renderCatalogGrid();
}

function renderCatalogList() {
  const nav = document.getElementById('catalogsList');
  if (!nav) return;
  const html = groupCatalogs(catalogsState.list).map((g) => `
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

function renderCatalogGrid() {
  const table = document.getElementById('catalogsGrid');
  const detail = lookupDetail(catalogsState.currentId);
  if (!table) return;
  if (!detail) {
    table.innerHTML = '<tbody><tr><td class="catalog-empty">Vyberte tabulku vlevo.</td></tr></tbody>';
    return;
  }
  const rows = filterCatalogRows(detail, catalogsState, lookupDetail);
  const head = detail.columns.map((c) => `<th>${escapeHtml(c.label)}${c.locked ? '<span class="catalog-lock" title="Systémový sloupec">🔒</span>' : ''}</th>`).join('');
  const body = rows.map((r) => `
    <tr data-row-id="${r.id}" tabindex="0" class="${r.id === catalogsState.selectedRowId ? 'selected' : ''}${r.archived ? ' catalog-row-archived' : ''}">
      ${detail.columns.map((c) => `<td class="${c.type === 'number' ? 'catalog-num' : ''}">${formatCatalogCell(c, r.data?.[c.key], lookupDetail)}</td>`).join('')}
    </tr>`).join('');
  const emptyText = detail.rows.length ? 'Nic neodpovídá hledání.' : 'Žádné záznamy. Přidejte první přes „Nový záznam“.';
  table.innerHTML = `<thead><tr>${head}</tr></thead><tbody>${body || `<tr><td colspan="${detail.columns.length}" class="catalog-empty">${emptyText}</td></tr>`}</tbody>`;

  const archived = detail.rows.filter((r) => r.archived).length;
  const status = document.getElementById('catalogsStatus');
  if (status) {
    const pane = (text) => `<span class="win-status-pane">${escapeHtml(text)}</span>`;
    status.innerHTML = pane(`${rows.length} záznamů`) + pane(`${detail.columns.length} sloupců`)
      + (archived ? pane(`${archived} archivovaných`) : '') + pane(canWriteCatalogs() ? 'Dvojklik = upravit' : 'Jen pro čtení');
  }
}

function renderCatalogsWindow() {
  renderCatalogList();
  const detail = lookupDetail(catalogsState.currentId);
  const canWrite = canWriteCatalogs();
  const selected = detail?.rows.find((r) => r.id === catalogsState.selectedRowId) || null;
  const setText = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
  setText('catalogTitle', detail?.name || 'Číselníky');
  setText('catalogDesc', detail ? `${detail.group || 'Ostatní'} · ${detail.isSystem ? 'systémová tabulka' : 'vlastní tabulka'}` : '');
  const btn = (id, show, disabled = false) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.style.display = show ? '' : 'none';
    el.disabled = disabled;
  };
  btn('catalogNewRowBtn', canWrite, !detail);
  btn('catalogEditRowBtn', canWrite, !selected);
  btn('catalogDeleteRowBtn', canWrite, !selected);
  btn('catalogColumnsBtn', canWrite, !detail);
  btn('catalogDeleteTableBtn', canWrite && detail && !detail.isSystem);
  const del = document.getElementById('catalogDeleteRowBtn');
  if (del) del.textContent = selected?.archived ? '↩️ Obnovit' : '🗑️ Smazat';
  renderCatalogGrid();
}

function initCatalogGridEvents() {
  const table = document.getElementById('catalogsGrid');
  if (!table || table.dataset.wired) return;
  table.dataset.wired = '1';
  const rowIdOf = (e) => e.target.closest('tr[data-row-id]')?.dataset.rowId;
  table.addEventListener('click', (e) => { const id = rowIdOf(e); if (id) selectCatalogRow(id); });
  table.addEventListener('dblclick', (e) => {
    const id = rowIdOf(e);
    if (id && canWriteCatalogs()) { catalogsState.selectedRowId = Number(id); openCatalogRowEditor(Number(id)); }
  });
  table.addEventListener('keydown', (e) => {
    const id = rowIdOf(e);
    if (id && e.key === 'Enter' && canWriteCatalogs()) { catalogsState.selectedRowId = Number(id); openCatalogRowEditor(Number(id)); }
  });
}

// ------------------------------------------------ Generic dialog ----

/**
 * Otevře sdílený dialog. Tlačítko s onClick vracejícím false nechá dialog otevřený.
 * @param {string} title
 * @param {string} bodyHtml
 * @param {Array<{ label: string, primary?: boolean, onClick?: () => unknown }>} buttons
 */
function openCatalogDialog(title, bodyHtml, buttons) {
  document.getElementById('catalogDialogTitle').textContent = title;
  document.getElementById('catalogDialogBody').innerHTML = bodyHtml + '<div id="catalogDialogWarn"></div>';
  const foot = document.getElementById('catalogDialogFoot');
  foot.innerHTML = '';
  for (const b of buttons) {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'win-btn' + (b.primary ? ' btn-default' : '');
    el.textContent = b.label;
    el.addEventListener('click', async () => {
      el.disabled = true;
      try {
        if (b.onClick && (await b.onClick()) === false) return;
        closeCatalogDialog();
      } catch (err) {
        showCatalogDialogWarn(err.message);
      } finally {
        el.disabled = false;
      }
    });
    foot.appendChild(el);
  }
  openModal('catalogDialogBackdrop');
  const first = document.querySelector('#catalogDialogBody input:not([type=checkbox]), #catalogDialogBody select');
  if (first) first.focus();
}

export function closeCatalogDialog() {
  closeModal('catalogDialogBackdrop');
}

function showCatalogDialogWarn(message) {
  const box = document.getElementById('catalogDialogWarn');
  if (box) box.innerHTML = message ? `<div class="catalog-warn">${escapeHtml(message)}</div>` : '';
}

// ------------------------------------------------ Row editor ----

function catalogInputHtml(column, value) {
  const id = `catalogField_${escapeHtml(column.key)}`;
  const k = `data-k="${escapeHtml(column.key)}"`;
  switch (column.type) {
    case 'bool':
      return `<input type="checkbox" class="win-checkbox" id="${id}" ${k} ${value ? 'checked' : ''}>`;
    case 'number':
      return `<input type="number" step="any" class="win-input" id="${id}" ${k} value="${escapeHtml(value ?? '')}">`;
    case 'select':
      return `<select class="win-select" id="${id}" ${k}><option value="">— nevybráno —</option>${(column.options || []).map((o) => `<option ${o === value ? 'selected' : ''}>${escapeHtml(o)}</option>`).join('')}</select>`;
    case 'link': {
      const target = lookupDetail(column.linkCatalogId);
      const chosen = new Set(column.multi ? (value || []) : (isEmpty(value) ? [] : [value]));
      const options = (target?.rows || []).filter((r) => !r.archived || chosen.has(r.id));
      const labelOf = (r) => escapeHtml(catalogRowLabel(target, r, lookupDetail));
      if (column.multi) {
        return `<div class="catalog-multi border-sunken" id="${id}" ${k} data-multi="1">${options.map((r) => `
          <label class="win-checkbox-label"><input type="checkbox" class="win-checkbox" value="${r.id}" ${chosen.has(r.id) ? 'checked' : ''}><span>${labelOf(r)}</span></label>`).join('') || '<span class="catalog-muted">Cílová tabulka je prázdná.</span>'}</div>`;
      }
      return `<select class="win-select" id="${id}" ${k}><option value="">— vyber —</option>${options.map((r) => `<option value="${r.id}" ${chosen.has(r.id) ? 'selected' : ''}>${labelOf(r)}</option>`).join('')}</select>`;
    }
    default:
      return `<input type="text" class="win-input" id="${id}" ${k} value="${escapeHtml(value ?? '')}" maxlength="500">`;
  }
}

function readCatalogInputs(detail) {
  const data = {};
  for (const c of detail.columns) {
    const el = document.querySelector(`#catalogDialogBody [data-k="${CSS.escape(c.key)}"]`);
    if (!el) continue;
    if (c.type === 'bool') data[c.key] = el.checked;
    else if (c.type === 'link' && c.multi) data[c.key] = [...el.querySelectorAll('input:checked')].map((i) => Number(i.value));
    else if (c.type === 'link') data[c.key] = el.value ? Number(el.value) : null;
    else data[c.key] = el.value;
  }
  return data;
}

export async function openCatalogRowEditor(rowId = null) {
  const detail = lookupDetail(catalogsState.currentId);
  if (!detail || !canWriteCatalogs()) return;
  const row = rowId ? detail.rows.find((r) => r.id === Number(rowId)) : null;
  let body = detail.columns.map((c) => `
    <div class="catalog-form-row">
      <label for="catalogField_${escapeHtml(c.key)}">${escapeHtml(c.label)}${c.required ? ' *' : ''}${c.locked ? ' 🔒' : ''}</label>
      ${catalogInputHtml(c, row ? row.data?.[c.key] : null)}
    </div>`).join('');
  if (row) {
    try {
      const usage = await requestJson(`${API}/${detail.id}/rows/${row.id}/usage`);
      if (usage.length) body += `<div class="catalog-info">Záznam se používá: ${escapeHtml(usage.map((u) => `${u.count}× v tabulce „${u.catalogName}“`).join(', '))}.</div>`;
    } catch { /* přehled použití je jen informativní */ }
  }
  openCatalogDialog(row ? `Upravit záznam – ${detail.name}` : `Nový záznam – ${detail.name}`, body, [
    { label: 'OK', primary: true, onClick: () => saveCatalogRow(detail, row) },
    { label: 'Storno' }
  ]);
}

export function editSelectedCatalogRow() {
  if (catalogsState.selectedRowId) openCatalogRowEditor(catalogsState.selectedRowId);
}

async function saveCatalogRow(detail, row) {
  const data = readCatalogInputs(detail);
  const saved = await requestJson(row ? `${API}/${detail.id}/rows/${row.id}` : `${API}/${detail.id}/rows`, {
    method: row ? 'PATCH' : 'POST',
    body: JSON.stringify({ data })
  });
  catalogsState.selectedRowId = saved.id;
  showActionToast(row ? 'Záznam uložen' : 'Záznam přidán');
  await refreshCatalogs();
}

// ------------------------------------------------ Delete / archive ----

export async function deleteOrArchiveCatalogRow() {
  const detail = lookupDetail(catalogsState.currentId);
  const row = detail?.rows.find((r) => r.id === catalogsState.selectedRowId);
  if (!row || !canWriteCatalogs()) return;
  const name = catalogRowLabel(detail, row, lookupDetail);
  const archive = async (archived) => {
    await requestJson(`${API}/${detail.id}/rows/${row.id}/archive`, { method: 'POST', body: JSON.stringify({ archived }) });
    if (archived && !catalogsState.showArchived) catalogsState.selectedRowId = null;
    showActionToast(archived ? `„${name}“ archivováno` : `„${name}“ je znovu aktivní`);
    await refreshCatalogs();
  };
  try {
    if (row.archived) return await archive(false);
    const usage = await requestJson(`${API}/${detail.id}/rows/${row.id}/usage`);
    if (usage.length) {
      const where = usage.map((u) => `${u.count}× v tabulce „${u.catalogName}“`).join(', ');
      openCatalogDialog('Záznam nelze smazat', `<div class="catalog-warn"><b>„${escapeHtml(name)}“</b> se používá: ${escapeHtml(where)}.<br><br>Smazáním by se rozbily vazby. Můžete ho <b>archivovat</b>: zmizí z nabídek, ale data zůstanou.</div>`, [
        { label: 'Archivovat', primary: true, onClick: () => archive(true) },
        { label: 'Storno' }
      ]);
      return;
    }
    openCatalogDialog('Smazat záznam', `<p class="catalog-dialog-text">Opravdu smazat <b>„${escapeHtml(name)}“</b> z tabulky „${escapeHtml(detail.name)}“? Nikde se nepoužívá a jeho kopie zůstane v audit logu.</p>`, [
      { label: 'Smazat', primary: true, onClick: async () => {
        await requestJson(`${API}/${detail.id}/rows/${row.id}`, { method: 'DELETE' });
        catalogsState.selectedRowId = null;
        showActionToast(`„${name}“ smazáno`);
        await refreshCatalogs();
      } },
      { label: 'Storno' }
    ]);
  } catch (err) {
    showActionToast(err.message, 'error');
  }
}

// ------------------------------------------------ Columns ----

function columnsDialogBody(detail) {
  const rows = detail.columns.map((c) => `
    <tr>
      <td>${c.locked ? `🔒 ${escapeHtml(c.label)}` : `<input type="text" class="win-input" data-col-label="${c.id}" value="${escapeHtml(c.label)}" aria-label="Název sloupce" maxlength="80">`}</td>
      <td>${escapeHtml(describeCatalogColumn(c, lookupDetail))}</td>
      <td class="catalog-col-actions">${c.locked ? '<span class="catalog-muted">systémový</span>' : `
        <button type="button" class="win-btn" data-col-rename="${c.id}">Přejmenovat</button>
        <button type="button" class="win-btn" data-col-delete="${c.id}">Odebrat</button>`}</td>
    </tr>`).join('');
  const targets = catalogsState.list.filter((x) => x.id !== detail.id).map((x) => `<option value="${x.id}">${escapeHtml(x.name)}</option>`).join('');
  return `
    <div class="win-table-container catalog-col-table"><table class="win-table" data-no-sort><thead><tr><th>Sloupec</th><th>Typ</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
    <fieldset class="win-fieldset"><legend class="win-legend">Přidat sloupec</legend>
      <div class="catalog-col-add">
        <input type="text" class="win-input" id="catalogNewColLabel" placeholder="Např. Potřebuje plátno" aria-label="Název nového sloupce" maxlength="80">
        <select class="win-select" id="catalogNewColType" aria-label="Typ sloupce">
          ${Object.entries(CATALOG_TYPE_LABELS).map(([v, l]) => `<option value="${v}">${escapeHtml(l)}</option>`).join('')}
        </select>
        <input type="text" class="win-input" id="catalogNewColOptions" placeholder="Možnosti oddělené čárkou" aria-label="Možnosti výběru" style="display:none">
        <select class="win-select" id="catalogNewColTarget" aria-label="Cílová tabulka" style="display:none">${targets}</select>
        <label class="win-checkbox-label" id="catalogNewColMultiWrap" style="display:none"><input type="checkbox" class="win-checkbox" id="catalogNewColMulti"><span>více hodnot</span></label>
        <button type="button" class="win-btn" id="catalogNewColAdd">➕ Přidat</button>
      </div>
    </fieldset>`;
}

function wireColumnsDialog(detail) {
  const body = document.getElementById('catalogDialogBody');
  const typeSel = document.getElementById('catalogNewColType');
  const syncType = () => {
    const t = typeSel.value;
    document.getElementById('catalogNewColOptions').style.display = t === 'select' ? '' : 'none';
    document.getElementById('catalogNewColTarget').style.display = t === 'link' ? '' : 'none';
    document.getElementById('catalogNewColMultiWrap').style.display = t === 'link' ? '' : 'none';
  };
  typeSel.addEventListener('change', syncType);
  syncType();

  const run = async (action, okMessage) => {
    showCatalogDialogWarn('');
    try {
      await action();
      showActionToast(okMessage);
      await refreshCatalogs();
      openCatalogColumnsDialog();
    } catch (err) {
      showCatalogDialogWarn(err.message);
    }
  };
  document.getElementById('catalogNewColAdd').addEventListener('click', () => run(() => requestJson(`${API}/${detail.id}/columns`, {
    method: 'POST',
    body: JSON.stringify({
      label: document.getElementById('catalogNewColLabel').value,
      type: typeSel.value,
      options: document.getElementById('catalogNewColOptions').value,
      linkCatalogId: Number(document.getElementById('catalogNewColTarget').value) || null,
      multi: document.getElementById('catalogNewColMulti').checked
    })
  }), 'Sloupec přidán'));
  body.querySelectorAll('[data-col-rename]').forEach((b) => b.addEventListener('click', () => {
    const id = b.dataset.colRename;
    const label = body.querySelector(`[data-col-label="${id}"]`).value;
    run(() => requestJson(`${API}/${detail.id}/columns/${id}`, { method: 'PATCH', body: JSON.stringify({ label }) }), 'Sloupec přejmenován');
  }));
  body.querySelectorAll('[data-col-delete]').forEach((b) => b.addEventListener('click', () => {
    if (!b.dataset.armed) {
      b.dataset.armed = '1';
      b.textContent = 'Opravdu odebrat?';
      showCatalogDialogWarn('Odebráním sloupce zmizí jeho hodnoty ze všech záznamů (kopie zůstane v audit logu). Pro potvrzení klikněte znovu.');
      return;
    }
    run(() => requestJson(`${API}/${detail.id}/columns/${b.dataset.colDelete}`, { method: 'DELETE' }), 'Sloupec odebrán');
  }));
}

export async function openCatalogColumnsDialog() {
  const detail = lookupDetail(catalogsState.currentId);
  if (!detail || !canWriteCatalogs()) return;
  await Promise.all(catalogsState.list.map((c) => ensureDetail(c.id, 0))).catch(() => {});
  openCatalogDialog(`Sloupce – ${detail.name}`, columnsDialogBody(detail), [{ label: 'Zavřít', primary: true }]);
  wireColumnsDialog(detail);
}

// ------------------------------------------------ Tables ----

export function openNewCatalogDialog() {
  if (!canWriteCatalogs()) return;
  const groups = [...new Set(catalogsState.list.map((c) => c.group).filter(Boolean))];
  openCatalogDialog('Nová tabulka', `
    <div class="catalog-form-row"><label for="catalogNewName">Název *</label><input type="text" class="win-input" id="catalogNewName" maxlength="80" placeholder="Např. Dobrovolníci"></div>
    <div class="catalog-form-row"><label for="catalogNewGroup">Skupina</label><input type="text" class="win-input" id="catalogNewGroup" maxlength="40" list="catalogGroupOptions" placeholder="Vlastní">
      <datalist id="catalogGroupOptions">${groups.map((g) => `<option value="${escapeHtml(g)}">`).join('')}</datalist></div>
    <p class="catalog-dialog-text">Tabulka dostane sloupec „Název“. Další sloupce přidáte přes „Sloupce…“.</p>`, [
    { label: 'Vytvořit', primary: true, onClick: async () => {
      const created = await requestJson(API, {
        method: 'POST',
        body: JSON.stringify({ name: document.getElementById('catalogNewName').value, group: document.getElementById('catalogNewGroup').value })
      });
      catalogsState.currentId = created.id;
      catalogsState.selectedRowId = null;
      showActionToast(`Tabulka „${created.name}“ vytvořena`);
      await refreshCatalogs();
    } },
    { label: 'Storno' }
  ]);
}

export function deleteCurrentCatalog() {
  const detail = lookupDetail(catalogsState.currentId);
  if (!detail || detail.isSystem || !canWriteCatalogs()) return;
  openCatalogDialog('Smazat tabulku', `<p class="catalog-dialog-text">Opravdu smazat tabulku <b>„${escapeHtml(detail.name)}“</b> včetně ${detail.rows.length} záznamů? Kopie zůstane v audit logu.</p>`, [
    { label: 'Smazat', primary: true, onClick: async () => {
      await requestJson(`${API}/${detail.id}`, { method: 'DELETE' });
      catalogsState.currentId = null;
      showActionToast(`Tabulka „${detail.name}“ smazána`);
      await refreshCatalogs();
    } },
    { label: 'Storno' }
  ]);
}

export function initCatalogsWindow() {
  initCatalogGridEvents();
}

if (typeof window !== 'undefined') {
  window.openCatalogsWindow = openCatalogsWindow;
  window.closeCatalogsWindow = closeCatalogsWindow;
  window.selectCatalog = selectCatalog;
  window.onCatalogSearchInput = onCatalogSearchInput;
  window.onCatalogArchivedToggle = onCatalogArchivedToggle;
  window.openCatalogRowEditor = openCatalogRowEditor;
  window.editSelectedCatalogRow = editSelectedCatalogRow;
  window.deleteOrArchiveCatalogRow = deleteOrArchiveCatalogRow;
  window.openCatalogColumnsDialog = openCatalogColumnsDialog;
  window.openNewCatalogDialog = openNewCatalogDialog;
  window.deleteCurrentCatalog = deleteCurrentCatalog;
  window.closeCatalogDialog = closeCatalogDialog;
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initCatalogsWindow);
    else initCatalogsWindow();
  }
}
