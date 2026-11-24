// ==========================================================================
//  Form Studio: „Zdroj možností“ pole napojeného na číselník (epic #102, PR3).
//  Pole s catalogSource může brát možnosti z číselníku, nebo z ručního
//  seznamu. Volba se ukládá do fieldsConfig[key].optionsSource / fullMode.
// ==========================================================================

import { catalogOptionText } from '../participant/catalog-options.js';

const CATALOG_NAMES = {
  workshop_terms: 'Termíny workshopů',
  diets: 'Strava',
  tshirts: 'Trička',
  houses: 'Ubytovací objekty',
};

const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Pole právě otevřené v editoru a jeho ruční seznam (pro přepnutí zpět). */
const sourceState = { field: null, manualList: [], formSlug: '', lastSource: null };

/**
 * Možnosti pole pro formulář – stejné pravidlo jako resolveFieldOptions() na serveru.
 * @param {{ key: string, options?: string[], optionsFromCatalog?: boolean }} field
 * @param {{ options?: string[], optionsSource?: string }} override
 * @param {Record<string, string[]>} staticOptions
 */
export function resolveStudioFieldOptions(field, override, staticOptions = {}) {
  const manual = override?.optionsSource === 'manual';
  if (field.optionsFromCatalog && !manual) return field.options || [];
  if (Array.isArray(override?.options)) return override.options;
  return field.optionsFromCatalog ? [...(staticOptions[field.key] || [])] : (field.options || []);
}

/** Vybraný zdroj, nebo null, když pole na číselník napojit nejde. */
export function getSelectedOptionsSource() {
  if (!sourceState.field?.catalogSource) return null;
  return document.querySelector('input[name="editFieldSource"]:checked')?.value === 'manual' ? 'manual' : 'catalog';
}

/** Ruční seznam, který se uloží i při zdroji „číselník“ (pro pozdější přepnutí zpět). */
export function getManualOptionsList() {
  const optsEl = $('editFieldOptions');
  // Bez zapnutých číselníků je ruční seznam vidět a platí – bere se z pole.
  if (!sourceState.field?.optionsFromCatalog && optsEl) {
    const raw = optsEl.value;
    return (raw.includes('\n') ? raw.split('\n') : raw.split(',')).map((x) => x.trim()).filter(Boolean);
  }
  return sourceState.manualList;
}

export function getSelectedFullMode() {
  return $('editFieldFullMode')?.value === 'hide' ? 'hide' : 'disable';
}

/**
 * Připraví sekci „Zdroj možností“ v editoru pole.
 * @param {object} field pole z /api/config (catalogSource, optionsFromCatalog)
 * @param {object} override fieldsConfig[key] formuláře
 * @param {{ formSlug: string, staticOptions: Record<string, string[]> }} ctx
 */
export function setupCatalogSource(field, override, { formSlug = '', staticOptions = {} } = {}) {
  const group = $('editFieldSourceGroup');
  sourceState.field = field || null;
  sourceState.formSlug = formSlug;
  sourceState.lastSource = null;
  sourceState.manualList = Array.isArray(override?.options)
    ? override.options
    : (field?.optionsFromCatalog ? [...(staticOptions[field.key] || [])] : (field?.options || []));
  if (!group) return;
  if (!field?.catalogSource) {
    group.style.display = 'none';
    return;
  }
  const slug = field.catalogSource.catalog;
  $('editFieldSourceCatalogName').textContent = `„${CATALOG_NAMES[slug] || slug}“`;
  const manual = override?.optionsSource === 'manual';
  document.querySelectorAll('input[name="editFieldSource"]').forEach((r) => { r.checked = r.value === (manual ? 'manual' : 'catalog'); });
  $('editFieldFullModeRow').style.display = slug === 'workshop_terms' ? 'flex' : 'none';
  $('editFieldFullMode').value = override?.fullMode === 'hide' ? 'hide' : 'disable';
  $('editFieldSourceNote').textContent = field.optionsFromCatalog
    ? 'Číselníky ve formuláři jsou zapnuté.'
    : 'Číselníky ve formuláři zatím nejsou zapnuté (catalogs_live), do té doby platí ruční seznam.';
  onEditFieldSourceChange();
  loadCatalogPreview();
}

/** Zobrazí sekci jen u výběrového pole s číselníkem; ruční seznam schová při zdroji číselník. */
export function onEditFieldSourceChange() {
  const group = $('editFieldSourceGroup');
  const optionsGroup = $('editFieldOptionsGroup');
  const isSelect = $('editFieldType')?.value === 'select';
  const hasCatalog = !!sourceState.field?.catalogSource;
  if (group) group.style.display = hasCatalog && isSelect ? 'block' : 'none';
  if (!hasCatalog || !isSelect) return;
  const source = getSelectedOptionsSource();
  const fromCatalog = source === 'catalog';
  const optsEl = $('editFieldOptions');
  // Odchod z ručního seznamu: zapamatovat rozepsané úpravy, ať se při přepnutí zpět neztratí.
  if (fromCatalog && sourceState.lastSource === 'manual' && optsEl) {
    sourceState.manualList = optsEl.value.split('\n').map((x) => x.trim()).filter(Boolean);
  }
  if (!fromCatalog && sourceState.lastSource !== 'manual' && optsEl) {
    optsEl.value = sourceState.manualList.join('\n');
    window.updateOptionsCounter?.(optsEl.value);
  }
  sourceState.lastSource = source;
  // Dokud číselníky nejsou zapnuté, ruční seznam pořád platí, takže zůstává k úpravě.
  const live = !!sourceState.field.optionsFromCatalog;
  if (optionsGroup) optionsGroup.style.display = fromCatalog && live ? 'none' : 'block';
  $('editFieldCatalogPreviewWrap').style.display = fromCatalog && live ? 'block' : 'none';
}

/** Náhled možností z číselníku tak, jak je uvidí účastník (PLNO, zbývající místa). */
async function loadCatalogPreview() {
  const box = $('editFieldCatalogPreview');
  const field = sourceState.field;
  if (!box || !field) return;
  if (!field.optionsFromCatalog) {
    box.innerHTML = '<div style="color:#555;">Náhled bude k dispozici po zapnutí číselníků.</div>';
    return;
  }
  box.textContent = 'Načítám náhled…';
  try {
    const res = await fetch(`/api/forms/${encodeURIComponent(sourceState.formSlug)}?_t=${Date.now()}`);
    const form = await res.json();
    const meta = (form.allFields || form.fields || []).find((f) => f.key === field.key)?.optionsMeta;
    const items = Array.isArray(meta) ? meta : (field.options || []).map((value) => ({ value, label: value }));
    box.innerHTML = items.length
      ? items.map((m) => `<div${m.full ? ' style="color:#808080;"' : ''}>${esc(catalogOptionText(m))}</div>`).join('')
      : '<div>Číselník zatím nemá žádné aktivní položky.</div>';
    if (!Array.isArray(meta)) box.insertAdjacentHTML('afterbegin', '<div style="color:#555;">Formulář má uložený ruční seznam; po uložení se zobrazí popisky z číselníku.</div>');
  } catch {
    box.textContent = 'Náhled se nepodařilo načíst.';
  }
}
