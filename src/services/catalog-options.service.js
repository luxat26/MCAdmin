// =============================================================================
//  Layer 2 Service: resolver možností formuláře z číselníků (epic #102, PR3).
//  Při zapnutém přepínači `catalogs_live` přepíše `options` polí s catalogSource
//  v živé kolekci FIELDS (aktivní + archivované hodnoty pro validaci a admin)
//  a pro veřejný formulář počítá `optionsMeta` (popisek, kapacita, PLNO).
//  Při vypnutém přepínači platí ruční seznamy z src/fields.js (STATIC_OPTIONS).
// =============================================================================

import { tx, audit, kvGet, kvSet } from '../db.js';
import { FIELDS, STATIC_OPTIONS, ACCOMMODATION_CONFIG } from '../fields.js';
import { findCatalog, listColumns, listRows } from '../db/repos/catalogs.repo.js';
import { countFieldValues, countShirtOrders, listOccupiedBeds, listFieldValueCounts, loadProgramCatalogs } from '../db/repos/catalog-usage.repo.js';
import { buildProgramSchedule } from '../domain/workshop-logistics.js';
import {
  buildFieldOptionSets, requiredCatalogSlugs, findOptionItem, findWorkshopItem, withOccupancy, findShirtVariant, shirtKey, buildAliasMap,
  buildCatalogAccommodationConfig, buildLiveAccommodationHouses, checkAccommodationBedChoice,
  resolveWorkshopBlockDetails, buildCatalogStatsMeta,
} from '../domain/catalog-options.js';
import { checkRoomAudience } from '../domain/room-audience.js';

const CATALOGS_LIVE_KEY = 'catalogs_live';

/** Položky výběru podle klíče pole (včetně archivovaných), naposledy spočítané. */
let optionSets = {};
/** Číselník Trička pro kontrolu skladu. */
let tshirtCatalog = null;
/** Číselníky ubytování (objekty + pokoje). */
let housesCatalog = null;
let roomsCatalog = null;

export function isCatalogsLive() {
  return kvGet(CATALOGS_LIVE_KEY, false) === true;
}

function ensureOptionSetsLoaded() {
  if (Object.keys(optionSets).length === 0) {
    refreshCatalogOptions();
  }
}

/**
 * Znovu načte číselníky a propíše možnosti do FIELDS. Volat po startu
 * a po každém zápisu do číselníku nebo změně přepínače.
 */
export function refreshCatalogOptions() {
  const live = isCatalogsLive();
  const catalogs = {};
  for (const slug of requiredCatalogSlugs(FIELDS)) {
    const catalog = findCatalog(slug);
    if (catalog) catalogs[slug] = { ...catalog, columns: listColumns(catalog.id), rows: listRows(catalog.id) };
  }
  optionSets = buildFieldOptionSets(FIELDS, catalogs);
  tshirtCatalog = catalogs.tshirts || null;
  housesCatalog = catalogs.houses || null;
  roomsCatalog = catalogs.rooms_accommodation || null;
  for (const f of FIELDS) {
    if (!f.catalogSource) continue;
    const items = live ? optionSets[f.key] : null;
    f.options = items ? items.map((i) => i.value) : [...(STATIC_OPTIONS[f.key] || f.manualOptions || [])];
    f.optionsFromCatalog = !!items;
    f.optionAliases = items ? buildAliasMap(items) : null;
  }
  return { live };
}

/**
 * Zapne nebo vypne čtení formuláře z číselníků (superadmin, audit).
 * @param {boolean} enabled
 * @param {string} actor
 */
export function setCatalogsLive(enabled, actor) {
  const next = !!enabled;
  tx(() => {
    const prev = isCatalogsLive();
    kvSet(CATALOGS_LIVE_KEY, next);
    if (prev !== next) {
      audit({
        actor,
        action: 'catalog_change',
        field: CATALOGS_LIVE_KEY,
        oldValue: JSON.stringify(prev),
        newValue: JSON.stringify(next),
        note: `Číselníky ve formuláři ${next ? 'zapnuty' : 'vypnuty'} (catalogs_live).`,
      });
    }
  });
  return refreshCatalogOptions();
}

/**
 * Položky číselníku pro pole (aktivní i archivované, s aliasy), i při vypnutém přepínači.
 * @param {string} fieldKey
 * @returns {Array<{ value: string, archived: boolean, aliases: string[], aliasTargets: Array<{ rowId: number, column: string }> }> | null}
 */
export function getOptionItems(fieldKey) {
  return optionSets[fieldKey] || null;
}

/** Používá pole pro tento formulář číselník (a ne ruční seznam)? */
function usesCatalog(field, override) {
  return !!field?.optionsFromCatalog && override?.optionsSource !== 'manual' && !!optionSets[field.key];
}

/**
 * Možnosti pro veřejný formulář: jen aktivní položky s popiskem a obsazeností.
 * @param {number} formId
 * @param {object} field
 * @param {object|null} override položka fieldsConfig formuláře
 * @returns {Array<{ value: string, label: string, capacity: number|null, taken: number, left: number|null, full: boolean }> | null}
 */
export function getFieldOptionsMeta(formId, field, override = null) {
  if (!usesCatalog(field, override)) return null;
  const active = optionSets[field.key].filter((i) => !i.archived);
  const hasCapacity = active.some((i) => i.capacity !== null);
  const counts = hasCapacity ? countFieldValues(formId, field.key) : new Map();
  const isWorkshopTerms = field.catalogSource?.catalog === 'workshop_terms';
  return withOccupancy(active, counts).map((item) => {
    const base = { value: item.value, label: item.label, capacity: item.capacity, taken: item.taken, left: item.left, full: item.full };
    if (!isWorkshopTerms) return base;
    return {
      ...base,
      lecturersLabel: item.lecturersLabel || '',
      category: item.category || '',
      briefDescription: item.briefDescription || '',
      interactionRate: item.interactionRate || '',
      targetAudience: item.targetAudience || '',
      whatToBring: item.whatToBring || '',
      lecturerPhotoUrl: item.lecturerPhotoUrl || '',
    };
  });
}

function isFieldEnabled(override) {
  if (!override) return true;
  if (override.deleted) return false;
  return override.enabled !== undefined ? !!override.enabled : true;
}

/**
 * Kontrola veřejné registrace: archivovaná položka, plný termín, vyprodané tričko.
 * Volat uvnitř tx() těsně před zápisem registrace.
 * @param {number} formId
 * @param {Record<string, string>} data validovaná data registrace
 * @param {Record<string, object>} [fieldsConfig]
 * @returns {Record<string, string>} chyby podle klíče pole (prázdné = v pořádku)
 */
export function checkRegistrationLimits(formId, data, fieldsConfig = {}) {
  const errors = {};
  const cfg = fieldsConfig || {};
  for (const f of FIELDS) {
    const override = cfg[f.key] || null;
    if (!data[f.key] || !isFieldEnabled(override) || !usesCatalog(f, override)) continue;
    const item = findOptionItem(optionSets[f.key], data[f.key]);
    if (!item) continue;
    if (item.archived) {
      errors[f.key] = `Možnost „${item.label}“ už není v nabídce. Vyberte prosím jinou.`;
      continue;
    }
    if (item.capacity === null) continue;
    const taken = countFieldValues(formId, f.key).get(item.value.toLowerCase()) || 0;
    if (taken >= item.capacity) errors[f.key] = `Termín „${item.label}“ je už plně obsazený. Vyberte si prosím jiný.`;
  }

  const sizeField = FIELDS.find((f) => f.key === 'tshirt_size');
  const colorField = FIELDS.find((f) => f.key === 'tshirt_color');
  const shirtFromCatalog = usesCatalog(sizeField, cfg.tshirt_size) && usesCatalog(colorField, cfg.tshirt_color);
  if (shirtFromCatalog && data.tshirt_wanted === 'Ano' && data.tshirt_size && data.tshirt_color && !errors.tshirt_size && !errors.tshirt_color) {
    const variant = findShirtVariant(tshirtCatalog, data.tshirt_size, data.tshirt_color);
    const label = `${data.tshirt_size} – ${data.tshirt_color}`;
    if (variant?.archived) {
      errors.tshirt_size = `Tričko ${label} už není v nabídce. Vyberte prosím jinou variantu.`;
    } else if (variant && variant.stock !== null) {
      const ordered = countShirtOrders(formId).get(shirtKey(data.tshirt_size, data.tshirt_color)) || 0;
      if (ordered >= variant.stock) errors.tshirt_size = `Tričko ${label} je vyprodané. Vyberte prosím jinou velikost nebo barvu.`;
    }
  }

  const houseField = FIELDS.find((f) => f.key === 'accommodation_house');
  if (data.accommodation_house && data.accommodation_bed && !errors.accommodation_house && usesCatalog(houseField, cfg.accommodation_house)) {
    const check = checkAccommodationBedChoice(
      buildCatalogAccommodationConfig(housesCatalog, roomsCatalog, ACCOMMODATION_CONFIG),
      data.accommodation_house,
      data.accommodation_bed,
    );
    if (!check.ok) errors.accommodation_bed = check.error;
  }
  // Pokoj „Jen ženy“ / „Jen muži“ (issue #121) – jen veřejný formulář, admin smí výjimku.
  if (data.accommodation_house && data.accommodation_bed && !errors.accommodation_bed) {
    const audience = checkRoomAudience(getAccommodationConfigs(cfg), data.accommodation_house, data.accommodation_bed, data.gender);
    if (!audience.ok) errors.accommodation_bed = audience.error;
  }
  return errors;
}

/**
 * Varování pro admina: změna přiřadí účastníka na plný termín (admin smí přeplnit).
 * Volat před zápisem; `previous` je dosavadní záznam (u nové registrace null).
 * @param {number} formId
 * @param {Record<string, string>} changes normalizované nové hodnoty
 * @param {Record<string, string>|null} previous
 * @param {Record<string, object>} [fieldsConfig]
 * @returns {string[]}
 */
export function findCapacityWarnings(formId, changes, previous = null, fieldsConfig = {}) {
  const warnings = [];
  for (const [key, value] of Object.entries(changes || {})) {
    const field = FIELDS.find((f) => f.key === key);
    if (!value || !usesCatalog(field, fieldsConfig?.[key] || null)) continue;
    if (previous && String(previous[key] ?? '').toLowerCase() === String(value).toLowerCase()) continue;
    const item = findOptionItem(optionSets[key], value);
    if (!item || item.capacity === null) continue;
    const taken = countFieldValues(formId, key).get(item.value.toLowerCase()) || 0;
    if (taken >= item.capacity) {
      warnings.push(`Termín „${item.label}“ je plný (${taken}/${item.capacity}). Účastník byl přiřazen nad kapacitu.`);
    }
  }
  return warnings;
}

/**
 * Obsazenost řádků číselníku za formulář pro sloupec „Obsazeno“ / „Objednáno“.
 * @param {string} slug
 * @param {number} formId
 * @returns {Record<number, number>} počty podle ID řádku (jen Termíny workshopů a Trička)
 */
export function getCatalogOccupancy(slug, formId) {
  const counts = {};
  if (slug === 'workshop_terms') {
    for (const f of FIELDS) {
      if (f.catalogSource?.catalog !== 'workshop_terms' || !optionSets[f.key]) continue;
      const byValue = countFieldValues(formId, f.key);
      for (const item of optionSets[f.key]) counts[item.rowId] = byValue.get(item.value.toLowerCase()) || 0;
    }
  } else if (slug === 'tshirts') {
    const orders = countShirtOrders(formId);
    for (const row of tshirtCatalog?.rows || []) counts[row.id] = orders.get(shirtKey(row.data?.size, row.data?.color)) || 0;
  } else if (slug === 'rooms_accommodation') {
    const configs = buildCatalogAccommodationConfig(housesCatalog, roomsCatalog, ACCOMMODATION_CONFIG);
    Object.assign(counts, buildLiveAccommodationHouses(configs, listOccupiedBeds(formId)).roomCounts);
  }
  return counts;
}

/**
 * Dopad zrušení workshopu / termínu: počty přihlášek po blocích ws_blockN (issue #145).
 * Vrací jen počty a uložené názvy workshopu (pro filtr v Poště), žádné osobní údaje (ADR-003).
 * @param {string} slug `workshops` nebo `workshop_terms` (jinak nulový dopad)
 * @param {number|string} rowId
 * @param {number} formId
 * @returns {{ formId: number, totalAffected: number, blocks: Array<{ fieldKey: string, blockCode: string, label: string, value: string, count: number, values: string[] }> }}
 */
export function getProgramRowImpact(slug, rowId, formId) {
  ensureOptionSetsLoaded();
  const id = Number(rowId);
  const blocks = [];
  if (slug === 'workshops' || slug === 'workshop_terms') {
    for (const f of FIELDS) {
      const items = optionSets[f.key];
      if (f.catalogSource?.catalog !== 'workshop_terms' || !items) continue;
      const target = items.find((i) => (slug === 'workshops' ? i.workshopRowId : i.rowId) === id);
      if (!target) continue;
      const matched = listFieldValueCounts(formId, f.key).filter((r) => findWorkshopItem(items, r.value)?.workshopRowId === target.workshopRowId);
      const count = matched.reduce((sum, r) => sum + r.count, 0);
      if (count) {
        blocks.push({ fieldKey: f.key, blockCode: target.blockCode, label: f.label, value: target.value, count, values: matched.map((r) => r.value) });
      }
    }
  }
  return { formId, totalAffected: blocks.reduce((sum, b) => sum + b.count, 0), blocks };
}

/**
 * Rozpis místností a techniky pro přípravu sálů (issue #146): termíny + obsazenost za formulář.
 * Bez kontaktů a údajů účastníků (ADR-003).
 * @param {number} formId
 */
export function getProgramSchedule(formId) {
  ensureOptionSetsLoaded();
  return { formId, ...buildProgramSchedule(loadProgramCatalogs(), getCatalogOccupancy('workshop_terms', formId)) };
}

/** Aktivní konfigurace ubytovacích objektů a pokojů z číselníků (pro náhled migrace). */
export function getCatalogAccommodationHouses() {
  return buildCatalogAccommodationConfig(housesCatalog, roomsCatalog, ACCOMMODATION_CONFIG);
}

/** Konfigurace ubytování pro daný formulář (číselník při catalogs_live, jinak ruční). */
function getAccommodationConfigs(fieldsConfig = {}) {
  const houseField = FIELDS.find((f) => f.key === 'accommodation_house');
  return usesCatalog(houseField, fieldsConfig?.accommodation_house)
    ? buildCatalogAccommodationConfig(housesCatalog, roomsCatalog, ACCOMMODATION_CONFIG)
    : ACCOMMODATION_CONFIG;
}

/** Živá obsazenost pokojů a lůžek pro veřejný formulář (`/api/forms/:slug/rooms`). */
export function getAccommodationHouses(formId, fieldsConfig = {}) {
  return buildLiveAccommodationHouses(getAccommodationConfigs(fieldsConfig), listOccupiedBeds(formId)).houses;
}

/**
 * Konfigurace ubytovacích objektů a pokojů pro serverový výpočet ceny (čistě z paměti bez DB dotazu).
 * @param {Record<string, object>} [fieldsConfig={}]
 * @returns {Array<object>}
 */
export function getAccommodationPricingHouses(fieldsConfig = {}) {
  return getAccommodationConfigs(fieldsConfig);
}

/** Zda má ubytovací objekt neomezenou kapacitu (bez kolize lůžek). */
export function isUnlimitedAccommodationHouse(houseName, fieldsConfig = {}) {
  const name = String(houseName ?? '').trim().toLowerCase();
  if (!name) return false;
  const house = getAccommodationConfigs(fieldsConfig).find((h) => h.name.toLowerCase() === name);
  if (house) return !!house.unlimited;
  return name === 'vlastní ubytování' || name === 'nepotřebuji ubytování';
}

/**
 * Proměnné workshopů (`ws_blockN_lektor`, `_mistnost`, `_kde`, `_cas`, `_popisek` + EN aliasy)
 * pro šablony e-mailů a Live Mailu při respektování `allowedColumns` (ADR-003).
 * @param {Record<string, unknown>} registration
 * @param {string[]|null} [allowedColumns=null]
 */
export function getWorkshopTemplateVars(registration, allowedColumns = null) {
  ensureOptionSetsLoaded();
  return resolveWorkshopBlockDetails(registration, optionSets, {
    live: isCatalogsLive(),
    allowedColumns,
  }).templateVars;
}

/**
 * Strukturované detaily workshopů pro kartu účastníka na kiosku.
 * @param {Record<string, unknown>} registration
 */
function getKioskWorkshopDetails(registration) {
  ensureOptionSetsLoaded();
  return resolveWorkshopBlockDetails(registration, optionSets, {
    live: isCatalogsLive(),
    allowedColumns: null,
  }).kioskBlocks;
}

/**
 * Metadata číselníků pro statistiky (null při vypnutém `catalogs_live`).
 */
export function getCatalogStatsMeta() {
  if (!isCatalogsLive()) return null;
  ensureOptionSetsLoaded();
  return buildCatalogStatsMeta(optionSets, { houses: housesCatalog, tshirts: tshirtCatalog });
}
