// =============================================================================
//  Layer 2 Service: resolver možností formuláře z číselníků (epic #102, PR3).
//  Možnosti z číselníků se počítají a cachují per `formId` (`stateCache`) bez
//  mutace globálního `FIELDS`. Při zapnutém `catalogs_live` poskytuje možnosti
//  pro validaci, admin i veřejný formulář (`optionsMeta`: popisek, kapacita, PLNO).
//  Při vypnutém přepínači platí ruční seznamy z `src/fields.js` (`STATIC_OPTIONS`).
// =============================================================================

import { tx, audit, kvGet, kvSet } from '../db.js';
import { FIELDS, ACCOMMODATION_CONFIG } from '../fields.js';
import { findCatalog, listColumns, listRows } from '../db/repos/catalogs.repo.js';
import { getCurrentEditionFormId, findFormById } from '../db/repos/forms.repo.js';
import {
  countFieldValues, countShirtOrders, listOccupiedBeds, listFieldValueRegistrations, loadProgramCatalogs, listParticipantNamesByFieldValue,
} from '../db/repos/catalog-usage.repo.js';
import { buildProgramSchedule } from '../domain/workshop-logistics.js';
import {
  buildFieldOptionSets, requiredCatalogSlugs, findOptionItem, findWorkshopItem, withOccupancy, findShirtVariant, shirtKey, buildAliasMap,
  buildCatalogAccommodationConfig, buildLiveAccommodationHouses, checkAccommodationBedChoice,
  resolveWorkshopBlockDetails, buildCatalogStatsMeta,
} from '../domain/catalog-options.js';
import { checkRoomAudience } from '../domain/room-audience.js';
import { buildLecturerOffer, buildPriceList } from '../domain/pricing.js';

const CATALOGS_LIVE_KEY = 'catalogs_live';

/** Lazy per-form cache stavu číselníků: Map<number, CatalogState>. */
const stateCache = new Map();

export function isCatalogsLive() {
  return kvGet(CATALOGS_LIVE_KEY, false) === true;
}

function normalizeFormId(formId) {
  const n = Number(formId);
  return Number.isInteger(n) && n > 0 ? n : getCurrentEditionFormId();
}

function loadCatalogDetail(slug, formId) {
  const catalog = findCatalog(slug, { formId });
  if (!catalog) return null;
  return { ...catalog, columns: listColumns(catalog.id), rows: listRows(catalog.id) };
}

function buildBaseCatalogState(formId) {
  const catalogs = {};
  for (const slug of requiredCatalogSlugs(FIELDS)) {
    const detail = loadCatalogDetail(slug, formId);
    if (detail) catalogs[slug] = detail;
  }
  const optionSets = buildFieldOptionSets(FIELDS, catalogs);
  const fieldOptions = {};
  for (const [key, items] of Object.entries(optionSets)) {
    fieldOptions[key] = {
      options: items.map((i) => i.value),
      aliases: buildAliasMap(items),
    };
  }
  return {
    formId,
    catalogs,
    optionSets,
    tshirts: catalogs.tshirts || null,
    houses: catalogs.houses || null,
    roomsAccommodation: catalogs.rooms_accommodation || null,
    pricing: loadCatalogDetail('pricing', formId),
    fieldOptions,
  };
}

function sameCatalogSource(a, b) {
  return JSON.stringify(a || null) === JSON.stringify(b || null);
}

/**
 * Vrátí stav číselníků pro daný formulář (`formId`). Zohlední případné per-form
 * přepisy `fieldsConfig[key].catalogSource` bez mutace sdílené cache ani `FIELDS`.
 * @param {number|string|null} formId
 * @param {Record<string, object>|null} [fieldsConfig=null]
 */
export function getCatalogState(formId, fieldsConfig = null) {
  const targetFormId = normalizeFormId(formId);
  let base = stateCache.get(targetFormId);
  if (!base) {
    base = buildBaseCatalogState(targetFormId);
    stateCache.set(targetFormId, base);
  }
  const live = isCatalogsLive();
  if (!fieldsConfig || typeof fieldsConfig !== 'object') {
    return { ...base, live };
  }

  let optionSets = null;
  let fieldOptions = null;
  let extraCatalogs = null;

  for (const f of FIELDS) {
    const ov = fieldsConfig[f.key];
    if (!ov || ov.optionsSource === 'manual' || ov.catalogSource === undefined) continue;
    if (sameCatalogSource(ov.catalogSource, f.catalogSource)) continue;

    if (!optionSets) {
      optionSets = { ...base.optionSets };
      fieldOptions = { ...base.fieldOptions };
      extraCatalogs = { ...base.catalogs };
    }

    const src = ov.catalogSource;
    if (!src || typeof src !== 'object' || !src.catalog) {
      delete optionSets[f.key];
      delete fieldOptions[f.key];
      continue;
    }

    for (const slug of requiredCatalogSlugs([{ catalogSource: src }])) {
      if (!(slug in extraCatalogs)) {
        const detail = loadCatalogDetail(slug, targetFormId);
        if (detail) extraCatalogs[slug] = detail;
      }
    }
    const overrideSets = buildFieldOptionSets([{ ...f, catalogSource: src }], extraCatalogs);
    const items = overrideSets[f.key];
    if (items) {
      optionSets[f.key] = items;
      fieldOptions[f.key] = { options: items.map((i) => i.value), aliases: buildAliasMap(items) };
    } else {
      delete optionSets[f.key];
      delete fieldOptions[f.key];
    }
  }

  if (!optionSets) return { ...base, live };
  return { ...base, live, optionSets, fieldOptions };
}

/**
 * Zneplatní cache číselníků pro konkrétní formulář, nebo pro všechny formuláře.
 * @param {number|string|null} [formId=null]
 */
export function invalidateCatalogState(formId = null) {
  const n = Number(formId);
  if (formId !== null && formId !== undefined && Number.isInteger(n) && n > 0) {
    stateCache.delete(n);
  } else {
    stateCache.clear();
  }
}

/**
 * Zpětně kompatibilní alias pro zneplatnění cache číselníků.
 * @param {number|string|null} [formId=null]
 * @returns {{ live: boolean }}
 */
export function refreshCatalogOptions(formId = null) {
  invalidateCatalogState(formId);
  return { live: isCatalogsLive() };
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
  invalidateCatalogState();
  return { live: isCatalogsLive() };
}

/**
 * OCHRANA termínů: pole, ze kterých se účastníci hlásí (nebo dřív hlásili) na termíny workshopů, s položkami termínů.
 * Vynechat vypnuté pole nebo pole přepnuté na ruční seznam by ztratilo dřívější volby účastníků
 * a obsazený termín by šel smazat. U pole přepnutého na jiný blok proto platí nové i původní napojení.
 * @param {number} formId
 * @returns {Array<{ field: object, items: Array<object>, findTerms: (value: unknown) => Array<object> }>}
 */
function listTermFields(formId) {
  const { catalogs, optionSets } = getCatalogState(formId);
  const fieldsConfig = findFormById(formId)?.fieldsConfig || {};
  const workshopNames = new Set((catalogs.workshops?.rows || []).map((r) => String(r.data?.name ?? '').trim().toLowerCase()));
  const result = [];
  for (const field of FIELDS) {
    const ownItems = field.catalogSource?.catalog === 'workshop_terms' ? optionSets[field.key] || [] : [];
    const source = fieldsConfig[field.key]?.catalogSource;
    const items = source?.catalog === 'workshop_terms' && !sameCatalogSource(source, field.catalogSource)
      ? buildFieldOptionSets([{ ...field, catalogSource: source }], catalogs)[field.key] || []
      : [];
    const known = new Set(items.map((i) => i.rowId));
    items.push(...ownItems.filter((i) => !known.has(i.rowId)));
    if (!items.length) continue;
    // Všechny termíny, na které ukazuje uložená hodnota (název, alias i starý popisek „Název - Lektor“).
    const findTerms = (value) => {
      const hit = findWorkshopItem(items, value, workshopNames);
      return hit ? items.filter((i) => i.workshopRowId === hit.workshopRowId) : [];
    };
    result.push({ field, items, findTerms });
  }
  return result;
}

/** Používá pole pro tento formulář číselník (a ne ruční seznam)? */
function usesCatalog(state, field, override = null) {
  if (!state?.live || !field) return false;
  if (override?.optionsSource === 'manual') return false;
  const activeSource = override?.catalogSource !== undefined ? override.catalogSource : field.catalogSource;
  return !!activeSource && !!state.optionSets?.[field.key];
}

function isFieldEnabled(override) {
  if (!override) return true;
  if (override.deleted) return false;
  return override.enabled !== undefined ? !!override.enabled : true;
}

/** Položka, kterou znamená hodnota vybraná ve formuláři: aktivní má přednost před archivovanou. */
function findOfferedItem(items, value) {
  return findOptionItem(items.filter((i) => !i.archived), value) || findOptionItem(items, value);
}

/**
 * KAPACITA termínů pro nabídku, kontrolu registrace i varování v adminu. Od „Obsazeno“ (`getCatalogOccupancy`)
 * se může lišit: počítá jen přesné hodnoty z polí, která ročník nabízí, takže termín nezavře stará volba.
 * Účastník se u termínu počítá jednou. Volba, která neurčuje jediný termín (otázka bez bloku), a volba
 * ve vypnutém poli se počítá jen ve svém poli. Registrace se načtou jednou, při prvním dotazu.
 * @param {number} formId
 * @param {Record<string, object>|null} fieldsConfig
 * @param {object} state stav číselníků pro `fieldsConfig`
 * @returns {(field: { key: string }, item: object, exceptId?: number|null) => number}
 */
export function createTermCounter(formId, fieldsConfig, state) {
  const cfg = fieldsConfig || {};
  const placeKey = (field, item) => {
    const sameValue = state.optionSets[field.key].filter((i) => !i.archived && i.value.toLowerCase() === item.value.toLowerCase());
    return isFieldEnabled(cfg[field.key]) && sameValue.length <= 1 ? item.rowId : `${field.key}:${item.rowId}`;
  };
  const loadPeople = () => {
    const people = new Map();
    for (const field of FIELDS) {
      if (!usesCatalog(state, field, cfg[field.key]) || !state.optionSets[field.key][0]?.workshopRowId) continue;
      for (const { value, ids } of listFieldValueRegistrations(formId, field.key)) {
        const item = findOfferedItem(state.optionSets[field.key], value);
        if (!item) continue;
        const key = placeKey(field, item);
        if (!people.has(key)) people.set(key, new Set());
        ids.forEach((id) => people.get(key).add(id));
      }
    }
    return people;
  };
  let people = null;
  return (field, item, exceptId = null) => {
    people ||= loadPeople();
    const ids = people.get(placeKey(field, item));
    return ids ? ids.size - (ids.has(exceptId) ? 1 : 0) : 0;
  };
}

/**
 * Možnosti pro veřejný formulář: jen aktivní položky s popiskem a obsazeností.
 * @param {number} formId
 * @param {object} field
 * @param {object|null} [override=null] položka fieldsConfig formuláře
 * @param {object|null} [catalogState=null]
 * @param {ReturnType<typeof createTermCounter>|null} [termCounter=null] společný pro všechna pole nabídky
 * @returns {Array<{ value: string, label: string, capacity: number|null, taken: number, left: number|null, full: boolean }> | null}
 */
export function getFieldOptionsMeta(formId, field, override = null, catalogState = null, termCounter = null) {
  const state = catalogState || getCatalogState(formId, override ? { [field.key]: override } : null);
  if (!usesCatalog(state, field, override)) return null;
  // Stejně nazvané termíny jsou ve výběru jedna volba, platí pro ně kapacita prvního jako při kontrole registrace.
  const active = state.optionSets[field.key].filter((i) => !i.archived)
    .map((item, _, items) => ({ ...item, capacity: findOptionItem(items, item.value).capacity }));
  const hasCapacity = active.some((i) => i.capacity !== null);
  const activeSource = override?.catalogSource !== undefined ? override.catalogSource : field.catalogSource;
  const isWorkshopTerms = activeSource?.catalog === 'workshop_terms';
  let counts = new Map();
  if (hasCapacity && isWorkshopTerms) {
    let countTaken = termCounter;
    if (!countTaken) {
      const cfg = { ...findFormById(formId)?.fieldsConfig, ...(override ? { [field.key]: override } : {}) };
      countTaken = createTermCounter(formId, cfg, getCatalogState(formId, cfg));
    }
    for (const i of active) if (!counts.has(i.value.toLowerCase())) counts.set(i.value.toLowerCase(), countTaken(field, i));
  } else if (hasCapacity) counts = countFieldValues(formId, field.key);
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
  const state = getCatalogState(formId, cfg);
  const countTaken = createTermCounter(formId, cfg, state);
  for (const f of FIELDS) {
    const override = cfg[f.key] || null;
    if (!data[f.key] || !isFieldEnabled(override) || !usesCatalog(state, f, override)) continue;
    const item = findOfferedItem(state.optionSets[f.key], data[f.key]);
    if (!item) continue;
    if (item.archived) {
      errors[f.key] = `Možnost „${item.label}“ už není v nabídce. Vyberte prosím jinou.`;
      continue;
    }
    if (item.capacity === null) continue;
    const taken = countTaken(f, item);
    if (taken >= item.capacity) errors[f.key] = `Termín „${item.label}“ je už plně obsazený. Vyberte si prosím jiný.`;
  }

  const sizeField = FIELDS.find((f) => f.key === 'tshirt_size');
  const colorField = FIELDS.find((f) => f.key === 'tshirt_color');
  const shirtFromCatalog = usesCatalog(state, sizeField, cfg.tshirt_size) && usesCatalog(state, colorField, cfg.tshirt_color);
  if (shirtFromCatalog && data.tshirt_wanted === 'Ano' && data.tshirt_size && data.tshirt_color && !errors.tshirt_size && !errors.tshirt_color) {
    const variant = findShirtVariant(state.tshirts, data.tshirt_size, data.tshirt_color);
    const label = `${data.tshirt_size} – ${data.tshirt_color}`;
    if (variant?.archived) {
      errors.tshirt_size = `Tričko ${label} už není v nabídce. Vyberte prosím jinou variantu.`;
    } else if (variant && variant.stock !== null) {
      const ordered = countShirtOrders(formId).get(shirtKey(data.tshirt_size, data.tshirt_color)) || 0;
      if (ordered >= variant.stock) errors.tshirt_size = `Tričko ${label} je vyprodané. Vyberte prosím jinou velikost nebo barvu.`;
    }
  }
  return errors;
}

/**
 * Kontrola výběru lůžka ve veřejné registraci: existence, obsazenost a určení pokoje (issue #121; admin smí výjimku).
 * Volat uvnitř tx() před zápisem; `bedLabel` je jednotný popisek, pod kterým se lůžko uloží.
 * Vypnuté nebo pravidlem skryté pole lůžka se nekontroluje, účastník ho nemá kde vyplnit.
 * @param {number} formId
 * @param {Record<string, string>} data validovaná data registrace
 * @param {Record<string, object>} [fieldsConfig]
 * @param {{ hiddenKeys?: Set<string>|null }} [opts]
 * @returns {{ ok: boolean, bedLabel?: string, reason?: 'missing'|'gone'|'taken'|'audience', error?: string }}
 */
export function checkAccommodationChoice(formId, data, fieldsConfig = {}, { hiddenKeys = null } = {}) {
  const { accommodation_house: houseName, accommodation_bed: bed, gender } = data;
  if (!houseName || hiddenKeys?.has('accommodation_bed') || !isFieldEnabled(fieldsConfig?.accommodation_bed)) return { ok: true, bedLabel: bed };
  const configs = getAccommodationConfigs(formId, fieldsConfig || {});
  const choice = checkAccommodationBedChoice(configs, houseName, bed);
  if (!choice.ok || choice.unlimited) return choice;

  const { houses } = buildLiveAccommodationHouses(configs, listOccupiedBeds(formId));
  const house = houses.find((h) => h.name.toLowerCase() === houseName.toLowerCase());
  if (house.rooms.some((r) => r.beds.some((b) => b.isOccupied && b.bedLabel === choice.bedLabel))) {
    return { ok: false, reason: 'taken', error: `Lůžko „${choice.bedLabel}“ v objektu „${houseName}“ již bylo obsazeno jiným účastníkem. Vyberte si prosím jiné volné lůžko.` };
  }
  const audience = checkRoomAudience(configs, houseName, choice.bedLabel, gender);
  return audience.ok ? choice : { ok: false, reason: 'audience', error: audience.error };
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
  const state = getCatalogState(formId, fieldsConfig);
  const countTaken = createTermCounter(formId, fieldsConfig, state);
  for (const [key, value] of Object.entries(changes || {})) {
    const field = FIELDS.find((f) => f.key === key);
    if (!value || !usesCatalog(state, field, fieldsConfig?.[key] || null)) continue;
    if (previous && String(previous[key] ?? '').toLowerCase() === String(value).toLowerCase()) continue;
    const item = findOfferedItem(state.optionSets[key], value);
    if (!item || item.capacity === null) continue;
    const taken = countTaken(field, item, previous?.id);
    if (taken >= item.capacity) {
      warnings.push(`Termín „${item.label}“ je plný (${taken}/${item.capacity}). Účastník byl přiřazen nad kapacitu.`);
    }
  }
  return warnings;
}

/**
 * Obsazenost řádků číselníku za formulář pro sloupec „Obsazeno“ / „Objednáno“.
 * Termíny workshopů: kdo by o termín přišel, kdyby se zrušil. Počítá lidi ze všech polí včetně skrytých
 * a vypnutých a volbu bez bloku u každého termínu workshopu; místa v nabídce počítá `createTermCounter`.
 * @param {string} slug
 * @param {number} formId
 * @returns {Record<number, number>} počty podle ID řádku (jen Termíny workshopů, Trička a Pokoje)
 */
export function getCatalogOccupancy(slug, formId) {
  const targetFormId = normalizeFormId(formId);
  const state = getCatalogState(targetFormId);
  const counts = {};
  if (slug === 'workshop_terms') {
    const people = new Map();
    for (const { field, items, findTerms } of listTermFields(targetFormId)) {
      for (const { rowId } of items) if (!people.has(rowId)) people.set(rowId, new Set());
      for (const { value, ids } of listFieldValueRegistrations(targetFormId, field.key)) {
        for (const { rowId } of findTerms(value)) ids.forEach((id) => people.get(rowId).add(id));
      }
    }
    for (const [termId, ids] of people) counts[termId] = ids.size;
  } else if (slug === 'tshirts') {
    const orders = countShirtOrders(targetFormId);
    for (const row of state.tshirts?.rows || []) counts[row.id] = orders.get(shirtKey(row.data?.size, row.data?.color)) || 0;
  } else if (slug === 'rooms_accommodation') {
    const configs = buildCatalogAccommodationConfig(state.houses, state.roomsAccommodation, ACCOMMODATION_CONFIG);
    Object.assign(counts, buildLiveAccommodationHouses(configs, listOccupiedBeds(targetFormId)).roomCounts);
  }
  return counts;
}

/**
 * Dopad zrušení workshopu / termínu: počty přihlášek po blocích ws_blockN (issue #145).
 * Vrací jen počty a uložené názvy workshopu (pro filtr v Poště), žádné osobní údaje (ADR-003).
 * `totalAffected` jsou lidé: účastník ve více blocích se počítá jednou.
 * @param {string} slug `workshops` nebo `workshop_terms` (jinak nulový dopad)
 * @param {number|string} rowId
 * @param {number} formId
 * @returns {{ formId: number, totalAffected: number, blocks: Array<{ fieldKey: string, blockCode: string, label: string, value: string, count: number, values: string[] }> }}
 */
export function getProgramRowImpact(slug, rowId, formId) {
  const targetFormId = normalizeFormId(formId);
  const id = Number(rowId);
  const blocks = [];
  const people = new Set();
  if (slug === 'workshops' || slug === 'workshop_terms') {
    for (const { field: f, items, findTerms } of listTermFields(targetFormId)) {
      const target = items.find((i) => (slug === 'workshops' ? i.workshopRowId : i.rowId) === id);
      if (!target) continue;
      const matched = listFieldValueRegistrations(targetFormId, f.key).filter((r) => findTerms(r.value).some((i) => i.rowId === target.rowId));
      const count = matched.reduce((sum, r) => sum + r.ids.length, 0);
      for (const r of matched) r.ids.forEach((regId) => people.add(regId));
      if (count) {
        blocks.push({ fieldKey: f.key, blockCode: target.blockCode, label: f.label, value: target.value, count, values: matched.map((r) => r.value) });
      }
    }
  }
  return { formId: targetFormId, totalAffected: people.size, blocks };
}

/**
 * Rozpis místností a techniky pro přípravu sálů (issue #146): termíny + obsazenost za formulář.
 * Bez kontaktů a údajů účastníků (ADR-003).
 * @param {number} formId
 */
export function getProgramSchedule(formId) {
  const targetFormId = normalizeFormId(formId);
  const eventStart = findFormById(targetFormId)?.event_start || '';
  return { formId: targetFormId, ...buildProgramSchedule(loadProgramCatalogs(targetFormId), getCatalogOccupancy('workshop_terms', targetFormId), { eventStart }) };
}

/**
 * Jmenný rozpis workshopů: účastníci po termínech (ID řádku Termínů workshopů), seřazení podle příjmení.
 * Párování hodnot je stejné jako u obsazenosti, takže počet jmen odpovídá sloupci „Přihlášeno“.
 * Bloky (`ws_blockN`), které uživatel v registracích nevidí, vynechá (ADR-003); archivované termíny také.
 * @param {number} formId
 * @param {string[]} allowedColumns
 * @returns {{ formId: number, byTermId: Record<number, Array<{ firstName: string, lastName: string }>> }}
 */
export function getProgramRoster(formId, allowedColumns = []) {
  const targetFormId = normalizeFormId(formId);
  const allowed = new Set(allowedColumns);
  const byTermId = {};
  const seen = new Set();
  for (const { field, findTerms } of listTermFields(targetFormId)) {
    if (!allowed.has(field.key)) continue;
    for (const p of listParticipantNamesByFieldValue(targetFormId, field.key)) {
      for (const { rowId, archived } of findTerms(p.value)) {
        const key = `${rowId}:${p.id}`;
        if (archived || seen.has(key)) continue;
        seen.add(key);
        (byTermId[rowId] ||= []).push({ firstName: p.firstName.trim(), lastName: p.lastName.trim() });
      }
    }
  }
  const coll = new Intl.Collator('cs', { sensitivity: 'base' });
  for (const list of Object.values(byTermId)) {
    list.sort((a, b) => coll.compare(a.lastName, b.lastName) || coll.compare(a.firstName, b.firstName));
  }
  return { formId: targetFormId, byTermId };
}

/** Konfigurace ubytování pro daný formulář (číselník při catalogs_live, jinak ruční). */
function getAccommodationConfigs(formId, fieldsConfig = {}, catalogState = null) {
  const state = catalogState || getCatalogState(formId, fieldsConfig);
  const houseField = FIELDS.find((f) => f.key === 'accommodation_house');
  return usesCatalog(state, houseField, fieldsConfig?.accommodation_house)
    ? buildCatalogAccommodationConfig(state.houses, state.roomsAccommodation, ACCOMMODATION_CONFIG)
    : ACCOMMODATION_CONFIG;
}

/** Živá obsazenost pokojů a lůžek pro veřejný formulář (`/api/forms/:slug/rooms`). */
export function getAccommodationHouses(formId, fieldsConfig = {}) {
  const targetFormId = normalizeFormId(formId);
  return buildLiveAccommodationHouses(getAccommodationConfigs(targetFormId, fieldsConfig), listOccupiedBeds(targetFormId)).houses;
}

/**
 * Konfigurace ubytovacích objektů a pokojů pro serverový výpočet ceny (čistě z paměti bez DB dotazu).
 * @param {number} formId
 * @param {Record<string, object>} [fieldsConfig={}]
 * @returns {Array<object>}
 */
export function getAccommodationPricingHouses(formId, fieldsConfig = {}) {
  return getAccommodationConfigs(normalizeFormId(formId), fieldsConfig);
}

/**
 * Ceník ročníku pro výpočet ceny (#243): `priceList` je null, dokud není vyplněná cena Standard;
 * `specialDiets` = názvy diet s příplatkem speciální stravy.
 * @param {number} formId
 * @returns {{ priceList: ReturnType<typeof buildPriceList>, specialDiets: string[] }}
 */
export function getFormPricing(formId) {
  const state = getCatalogState(normalizeFormId(formId));
  const dietRows = state.catalogs.diets?.rows || [];
  return {
    priceList: buildPriceList(state.pricing?.rows || []),
    specialDiets: dietRows
      .filter((r) => !r.archived && r.data?.surcharge === true)
      .map((r) => String(r.data?.name ?? '').trim())
      .filter(Boolean),
  };
}

/**
 * Proměnné workshopů (`ws_blockN_lektor`, `_mistnost`, `_kde`, `_cas`, `_popisek` + EN aliasy)
 * pro šablony e-mailů a Live Mailu při respektování `allowedColumns` (ADR-003).
 * @param {Record<string, unknown>} registration
 * @param {string[]|null} [allowedColumns=null]
 */
export function getWorkshopTemplateVars(registration, allowedColumns = null) {
  const formId = Number(registration?.form_id) > 0 ? Number(registration.form_id) : getCurrentEditionFormId();
  const state = getCatalogState(formId);
  return resolveWorkshopBlockDetails(registration, state.optionSets, {
    live: state.live,
    allowedColumns,
  }).templateVars;
}

/**
 * Metadata číselníků pro statistiky (null při vypnutém `catalogs_live` nebo bez `formId`).
 * @param {number|null} [formId=null]
 */
export function getCatalogStatsMeta(formId = null) {
  const numId = Number(formId);
  if (!Number.isInteger(numId) || numId <= 0 || !isCatalogsLive()) return null;
  const state = getCatalogState(numId);
  return buildCatalogStatsMeta(state.optionSets, { houses: state.houses, tshirts: state.tshirts });
}

/**
 * Nabídka jídel, ceny jídel a orientační cena noci pro lektory na otočku (#277).
 * @param {number} formId
 * @returns {ReturnType<typeof buildLecturerOffer>}
 */
export function getLecturerStayOffer(formId) {
  return buildLecturerOffer(getCatalogState(normalizeFormId(formId)).pricing?.rows || []);
}
