// ==========================================================================
//  Form Studio: „Zdroj možností“ pole napojeného na číselník (epic #102, PR3).
//  Systémová pole s catalogSource i vlastní select pole mohou brát možnosti
//  z číselníku, nebo z ručního seznamu.
// ==========================================================================

import { catalogOptionText } from '../participant/catalog-options.js';
import { studio } from './studio-state.js';

const CATALOG_NAMES = { workshop_terms: 'Termíny workshopů', diets: 'Strava', tshirts: 'Trička', houses: 'Ubytovací objekty' };
const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const parseList = (raw) => (String(raw).includes('\n') ? String(raw).split('\n') : String(raw).split(',')).map((x) => x.trim()).filter(Boolean);

/** Pole právě otevřené v editoru a jeho ruční seznam (pro přepnutí zpět). */
const sourceState = { field: null, override: null, manualList: [], formId: null, formSlug: '', lastSource: null };
const usableCatalogsCache = new Map();
const usableCatalogsPromises = new Map();
const catalogDetailsCache = new Map();
let catalogPreviewSeq = 0; let customPreviewSeq = 0;
const posInt = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);
const resolveFormId = (id = sourceState.formId) => posInt(id) ?? posInt(sourceState.formId) ?? posInt(studio.currentForm?.id) ?? posInt(studio.availableForms?.find((f) => f.is_current_edition)?.id);
const cacheScope = (fid) => fid ?? 'current';
const formIdQs = (fid) => (fid != null ? `formId=${fid}&` : '');
export const setCatalogSourceFormId = (formId) => { sourceState.formId = posInt(formId); };

export function clearCatalogSourceCache(formId = null) {
  if (formId == null) { usableCatalogsCache.clear(); catalogDetailsCache.clear(); return; }
  const scope = cacheScope(resolveFormId(formId));
  usableCatalogsCache.delete(scope);
  for (const k of [...catalogDetailsCache.keys()]) if (k.startsWith(`${scope}:`)) catalogDetailsCache.delete(k);
}

const usableColumns = (detail) => (detail?.columns || []).filter((c) => c.type === 'text' || c.type === 'select');

export async function fetchCatalogDetail(idOrSlug, formId = sourceState.formId) {
  const key = String(idOrSlug || '');
  if (!key) return null;
  const fid = resolveFormId(formId);
  const scope = cacheScope(fid);
  const cacheKey = `${scope}:${key}`;
  if (catalogDetailsCache.has(cacheKey)) return catalogDetailsCache.get(cacheKey);
  const res = await fetch(`/api/admin/catalogs/${encodeURIComponent(key)}?${formIdQs(fid)}_t=${Date.now()}`, { headers: { 'X-Requested-With': 'fetch' } });
  if (!res.ok) throw new Error('Číselník se nepodařilo načíst.');
  const detail = await res.json();
  if (detail?.slug) catalogDetailsCache.set(`${scope}:${detail.slug}`, detail);
  if (detail?.id != null) catalogDetailsCache.set(`${scope}:${detail.id}`, detail);
  return detail;
}

export async function loadUsableCatalogs(formId = sourceState.formId) {
  const fid = resolveFormId(formId);
  const scope = cacheScope(fid);
  if (usableCatalogsCache.has(scope)) return usableCatalogsCache.get(scope);
  if (usableCatalogsPromises.has(scope)) return usableCatalogsPromises.get(scope);
  const p = (async () => {
    const res = await fetch(`/api/admin/catalogs?${formIdQs(fid)}_t=${Date.now()}`, { headers: { 'X-Requested-With': 'fetch' } });
    if (!res.ok) throw new Error('Seznam číselníků se nepodařilo načíst.');
    const list = await res.json();
    const details = await Promise.all((Array.isArray(list) ? list : []).map((c) => fetchCatalogDetail(c.slug || c.id, fid).catch(() => null)));
    const usable = details.filter((d) => d && usableColumns(d).length > 0);
    usableCatalogsCache.set(scope, usable);
    return usable;
  })();
  usableCatalogsPromises.set(scope, p);
  try { return await p; } finally { usableCatalogsPromises.delete(scope); }
}

function fillColumnSelect(colEl, detail, preferredCol) {
  if (!colEl) return '';
  const cols = usableColumns(detail);
  if (!cols.length) { colEl.innerHTML = '<option value="">Žádný vhodný sloupec</option>'; return ''; }
  colEl.innerHTML = cols.map((c) => `<option value="${esc(c.key)}">${esc(c.label || c.key)}</option>`).join('');
  const target = cols.find((c) => c.key === preferredCol)?.key || cols.find((c) => c.key === 'name')?.key || cols[0].key;
  colEl.value = target;
  return target;
}

async function populateCatalogSelectPair(catEl, colEl, preferredCatalog, preferredColumn) {
  if (!catEl || !colEl) return null;
  catEl.innerHTML = '<option value="">Načítám číselníky…</option>';
  colEl.innerHTML = '<option value="">—</option>';
  const catalogs = await loadUsableCatalogs();
  if (!catalogs.length) { catEl.innerHTML = '<option value="">Žádná vhodná tabulka</option>'; colEl.innerHTML = '<option value="">—</option>'; return null; }
  catEl.innerHTML = catalogs.map((c) => `<option value="${esc(c.slug)}">${esc(c.name)}</option>`).join('');
  const chosen = catalogs.find((c) => c.slug === preferredCatalog) || catalogs[0];
  catEl.value = chosen.slug;
  fillColumnSelect(colEl, chosen, preferredColumn);
  return chosen;
}

function readSelectPair(catId, colId) {
  const catalog = $(catId)?.value || '';
  return catalog ? { catalog, column: $(colId)?.value || 'name' } : null;
}

function uniqueActiveColumnValues(detail, colKey) {
  const seen = new Map();
  for (const r of detail?.rows || []) {
    if (r.archived) continue;
    const val = String(r.data?.[colKey] ?? '').trim();
    if (!val) continue;
    const norm = val.toLowerCase();
    if (!seen.has(norm)) seen.set(norm, val);
  }
  return [...seen.values()];
}

function updateCustomCatalogHeader(detail, colKey) {
  const nameEl = $('editFieldSourceCatalogName');
  const noteEl = $('editFieldSourceNote');
  if (nameEl) {
    const colLabel = detail ? (usableColumns(detail).find((c) => c.key === colKey)?.label || colKey) : '';
    nameEl.textContent = detail ? (colLabel ? `„${detail.name}“ (${colLabel})` : `„${detail.name}“`) : '';
  }
  if (noteEl) {
    const fromCatalog = getSelectedOptionsSource() === 'catalog';
    noteEl.textContent = !fromCatalog
      ? 'Pole používá ruční seznam možností.'
      : (sourceState.field?.catalogSource && sourceState.field.optionsFromCatalog
        ? 'Číselníky ve formuláři jsou zapnuté.'
        : 'Možnosti výběru se automaticky načtou ze zvoleného sloupce číselníku.');
  }
}

async function renderCustomCatalogPreview() {
  const box = $('editFieldCatalogPreview');
  const field = sourceState.field;
  if (!box || !field?.isCustom) return;
  const seq = ++customPreviewSeq;
  const slug = $('editFieldCatalogSelect')?.value || '';
  const colKey = $('editFieldCatalogColumn')?.value || '';
  if (!slug || !colKey) { updateCustomCatalogHeader(null, ''); box.innerHTML = '<div style="color:#555;">Vyberte tabulku a sloupec číselníku.</div>'; return; }
  box.textContent = 'Načítám náhled…';
  try {
    const detail = await fetchCatalogDetail(slug);
    if (seq !== customPreviewSeq || sourceState.field?.key !== field.key) return;
    if ($('editFieldCatalogSelect')?.value !== slug || $('editFieldCatalogColumn')?.value !== colKey) return;
    updateCustomCatalogHeader(detail, colKey);
    const values = uniqueActiveColumnValues(detail, colKey);
    box.innerHTML = values.length ? values.map((v) => `<div>${esc(v)}</div>`).join('') : '<div>Číselník zatím nemá žádné aktivní položky v tomto sloupci.</div>';
  } catch { if (seq === customPreviewSeq && sourceState.field?.key === field.key) box.textContent = 'Náhled se nepodařilo načíst.'; }
}

async function initEditCustomCatalog(field, override = null) {
  const catEl = $('editFieldCatalogSelect');
  const colEl = $('editFieldCatalogColumn');
  if (!catEl || !colEl) return;
  try {
    const src = override?.catalogSource !== undefined ? override.catalogSource : field.catalogSource;
    const chosen = await populateCatalogSelectPair(catEl, colEl, src?.catalog || '', src?.column || 'name');
    if (sourceState.field?.key !== field.key) return;
    if (!chosen) {
      updateCustomCatalogHeader(null, '');
      if ($('editFieldCatalogPreview')) $('editFieldCatalogPreview').innerHTML = '<div style="color:#555;">Žádný číselník nemá vhodný textový nebo výběrový sloupec.</div>';
      return;
    }
    if (getSelectedOptionsSource() === 'catalog') await renderCustomCatalogPreview();
    else updateCustomCatalogHeader(null, '');
  } catch { if (sourceState.field?.key === field.key && $('editFieldCatalogPreview')) $('editFieldCatalogPreview').textContent = 'Seznam číselníků se nepodařilo načíst.'; }
}

/** Možnosti pole pro formulář – stejné pravidlo jako resolveFieldOptions() na serveru. @param {object} field @param {object} override @param {Record<string, string[]>} [staticOptions] @returns {string[]} */
export function resolveStudioFieldOptions(field, override, staticOptions = {}) {
  const manual = override?.optionsSource === 'manual';
  if (field.optionsFromCatalog && !manual) return field.options || [];
  if (Array.isArray(override?.options)) return override.options;
  return field.optionsFromCatalog ? [...(staticOptions[field.key] || field.manualOptions || [])] : (field.options || []);
}

/** Vybraný zdroj možností v editoru pole, nebo null. @returns {'catalog'|'manual'|null} */
export function getSelectedOptionsSource() {
  if (!sourceState.field?.catalogSource && !sourceState.field?.isCustom) return null;
  return document.querySelector('input[name="editFieldSource"]:checked')?.value === 'manual' ? 'manual' : 'catalog';
}

/** Ruční seznam uložený i při zdroji „číselník“ pro případné přepnutí zpět. @returns {string[]} */
export function getManualOptionsList() {
  const optsEl = $('editFieldOptions');
  const readFromInput = sourceState.field?.isCustom ? getSelectedOptionsSource() === 'manual' : !sourceState.field?.optionsFromCatalog;
  return (readFromInput && optsEl) ? parseList(optsEl.value) : sourceState.manualList;
}

/** Vybraný režim plných termínů workshopů. @returns {'hide'|'disable'} */
export function getSelectedFullMode() {
  return $('editFieldFullMode')?.value === 'hide' ? 'hide' : 'disable';
}

/** Vybraný číselník a sloupec pro vlastní pole v modálu úpravy. @returns {{ catalog: string, column: string } | null} */
export function getSelectedCustomCatalogSource() {
  return readSelectPair('editFieldCatalogSelect', 'editFieldCatalogColumn');
}

/** Připraví sekci „Zdroj možností“ v editoru pole. @param {object} field @param {object} override @param {{ formId?: number|null, formSlug?: string, staticOptions?: Record<string, string[]> }} [ctx] */
export function setupCatalogSource(field, override, { formId = null, formSlug = '', staticOptions = {} } = {}) {
  catalogPreviewSeq++;
  customPreviewSeq++;
  const group = $('editFieldSourceGroup');
  const customRow = $('editFieldCustomCatalogRow');
  sourceState.field = field || null;
  sourceState.override = override || null;
  if (formId != null) setCatalogSourceFormId(formId);
  sourceState.formSlug = formSlug;
  sourceState.lastSource = null;
  sourceState.manualList = Array.isArray(override?.options) ? override.options
    : (field?.optionsFromCatalog ? [...(staticOptions[field.key] || field.manualOptions || [])] : (field?.manualOptions || field?.options || []));
  if (!group) return;
  if (customRow) customRow.style.display = 'none';

  if (field?.isCustom) {
    const activeSrc = override?.catalogSource !== undefined ? override.catalogSource : field.catalogSource;
    const useCatalog = activeSrc ? override?.optionsSource !== 'manual' : override?.optionsSource === 'catalog';
    document.querySelectorAll('input[name="editFieldSource"]').forEach((r) => { r.checked = r.value === (useCatalog ? 'catalog' : 'manual'); });
    if ($('editFieldFullModeRow')) $('editFieldFullModeRow').style.display = 'none';
    if ($('editFieldSourceCatalogName')) $('editFieldSourceCatalogName').textContent = '';
    onEditFieldSourceChange();
    initEditCustomCatalog(field, override);
    return;
  }

  if (!field?.catalogSource) { group.style.display = 'none'; return; }
  const slug = field.catalogSource.catalog;
  $('editFieldSourceCatalogName').textContent = `„${CATALOG_NAMES[slug] || slug}“`;
  const manual = override?.optionsSource === 'manual';
  document.querySelectorAll('input[name="editFieldSource"]').forEach((r) => { r.checked = r.value === (manual ? 'manual' : 'catalog'); });
  $('editFieldFullModeRow').style.display = slug === 'workshop_terms' ? 'flex' : 'none';
  $('editFieldFullMode').value = override?.fullMode === 'hide' ? 'hide' : 'disable';
  $('editFieldSourceNote').textContent = field.optionsFromCatalog
    ? 'Číselníky ve formuláři jsou zapnuté.' : 'Číselníky ve formuláři zatím nejsou zapnuté (catalogs_live), do té doby platí ruční seznam.';
  onEditFieldSourceChange();
  loadCatalogPreview();
}

/** Zobrazí sekci zdroje možností pro výběrová pole s číselníkem nebo vlastní select pole. */
export function onEditFieldSourceChange() {
  const group = $('editFieldSourceGroup');
  const optionsGroup = $('editFieldOptionsGroup');
  const customRow = $('editFieldCustomCatalogRow');
  const isSelect = $('editFieldType')?.value === 'select';
  const isCustom = !!sourceState.field?.isCustom;
  const hasCatalog = !!sourceState.field?.catalogSource;

  if (group) group.style.display = (isCustom || hasCatalog) && isSelect ? 'block' : 'none';
  if (customRow && !isCustom) customRow.style.display = 'none';
  if ((!isCustom && !hasCatalog) || !isSelect) return;

  const source = getSelectedOptionsSource();
  const fromCatalog = source === 'catalog';
  const optsEl = $('editFieldOptions');
  if (fromCatalog && sourceState.lastSource === 'manual' && optsEl) sourceState.manualList = parseList(optsEl.value);
  if (!fromCatalog && sourceState.lastSource !== 'manual' && optsEl) {
    optsEl.value = sourceState.manualList.join('\n');
    window.updateOptionsCounter?.(optsEl.value);
  }
  sourceState.lastSource = source;

  if (isCustom) {
    if (customRow) customRow.style.display = fromCatalog ? 'flex' : 'none';
    if (optionsGroup) optionsGroup.style.display = fromCatalog ? 'none' : 'block';
    $('editFieldCatalogPreviewWrap').style.display = fromCatalog ? 'block' : 'none';
    if (fromCatalog) renderCustomCatalogPreview();
    else updateCustomCatalogHeader(null, '');
    return;
  }

  const live = !!sourceState.field.optionsFromCatalog;
  if (optionsGroup) optionsGroup.style.display = fromCatalog && live ? 'none' : 'block';
  $('editFieldCatalogPreviewWrap').style.display = fromCatalog && live ? 'block' : 'none';
}

/** Reaguje na změnu tabulky číselníku u vlastního pole: doplní sloupce a obnoví živý náhled. */
export async function onEditFieldCatalogChange() {
  const catEl = $('editFieldCatalogSelect');
  const colEl = $('editFieldCatalogColumn');
  if (!catEl?.value || !colEl) return;
  try {
    fillColumnSelect(colEl, await fetchCatalogDetail(catEl.value), 'name');
    if (getSelectedOptionsSource() === 'catalog') await renderCustomCatalogPreview();
    else updateCustomCatalogHeader(null, '');
  } catch {
    if ($('editFieldCatalogPreview')) $('editFieldCatalogPreview').textContent = 'Náhled se nepodařilo načíst.';
  }
}

/** Reaguje na změnu sloupce číselníku u vlastního pole a obnoví živý náhled. */
export function onEditFieldCatalogColumnChange() { renderCustomCatalogPreview(); }

/** Inicializuje UI pro volbu číselníku v modálu „Nová otázka“. */
export function setupNewCustomFieldCatalogUI({ formId = null } = {}) {
  if (formId != null) setCatalogSourceFormId(formId);
  if ($('cfCatalogSelect')) $('cfCatalogSelect').innerHTML = '';
  if ($('cfCatalogColumn')) $('cfCatalogColumn').innerHTML = '';
  onCustomFieldSourceChange();
}

/** Přepne v modálu „Nová otázka“ mezi ručním seznamem a výběrem z číselníku. */
export async function onCustomFieldSourceChange() {
  const fromCatalog = document.querySelector('input[name="cfOptionsSource"]:checked')?.value === 'catalog';
  if ($('cfManualOptionsRow')) $('cfManualOptionsRow').style.display = fromCatalog ? 'none' : 'flex';
  if ($('cfCatalogSourceRow')) $('cfCatalogSourceRow').style.display = fromCatalog ? 'flex' : 'none';
  if (!fromCatalog) return;
  const catEl = $('cfCatalogSelect');
  const colEl = $('cfCatalogColumn');
  if (catEl && colEl && !catEl.value) {
    try { await populateCatalogSelectPair(catEl, colEl, '', 'name'); }
    catch { catEl.innerHTML = '<option value="">Chyba načtení číselníků</option>'; }
  }
}

/** Po změně tabulky v modálu „Nová otázka“ načte použitelné sloupce vybraného číselníku. */
export async function onCustomFieldCatalogChange() {
  const catEl = $('cfCatalogSelect');
  const colEl = $('cfCatalogColumn');
  if (!catEl?.value || !colEl) return;
  try { fillColumnSelect(colEl, await fetchCatalogDetail(catEl.value), 'name'); }
  catch { colEl.innerHTML = '<option value="">Chyba načtení</option>'; }
}

/** Vrátí vybraný zdroj číselníku z modálu „Nová otázka“, nebo null. @returns {{ catalog: string, column: string } | null} */
export function getNewCustomFieldCatalogSource() {
  return readSelectPair('cfCatalogSelect', 'cfCatalogColumn');
}

/** Náhled možností z číselníku tak, jak je uvidí účastník (PLNO, zbývající místa). */
async function loadCatalogPreview() {
  const box = $('editFieldCatalogPreview');
  const field = sourceState.field;
  const slug = sourceState.formSlug;
  if (!box || !field) return;
  const seq = ++catalogPreviewSeq;
  if (!field.optionsFromCatalog) { box.innerHTML = '<div style="color:#555;">Náhled bude k dispozici po zapnutí číselníků.</div>'; return; }
  box.textContent = 'Načítám náhled…';
  try {
    const res = await fetch(`/api/forms/${encodeURIComponent(slug)}?_t=${Date.now()}`);
    if (seq !== catalogPreviewSeq || sourceState.field?.key !== field.key || sourceState.formSlug !== slug) return;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const form = await res.json();
    if (seq !== catalogPreviewSeq || sourceState.field?.key !== field.key || sourceState.formSlug !== slug) return;
    const meta = (form.allFields || form.fields || []).find((f) => f.key === field.key)?.optionsMeta;
    const items = Array.isArray(meta) ? meta : (field.options || []).map((value) => ({ value, label: value }));
    box.innerHTML = items.length ? items.map((m) => `<div${m.full ? ' style="color:#808080;"' : ''}>${esc(catalogOptionText(m))}</div>`).join('') : '<div>Číselník zatím nemá žádné aktivní položky.</div>';
    if (!Array.isArray(meta)) box.insertAdjacentHTML('afterbegin', '<div style="color:#555;">Formulář má uložený ruční seznam; po uložení se zobrazí popisky z číselníku.</div>');
  } catch {
    if (seq === catalogPreviewSeq && sourceState.field?.key === field.key) box.textContent = 'Náhled se nepodařilo načíst.';
  }
}
