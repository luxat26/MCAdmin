// =============================================================================
//  Layer 1 Data Repository: obsazenost položek číselníků v registracích (epic #102).
//  Vrací jen počty za formulář, žádná jména účastníků (ADR-003). Výjimka:
//  listParticipantNamesByFieldValue pro jmenný rozpis – volající hlídá práva ke sloupcům.
// =============================================================================

import { db, kvGet } from '../../db.js';
import { COLUMN_KEYS } from '../../fields.js';
import { shirtKey, buildCatalogAccommodationConfig } from '../../domain/catalog-options.js';
import { publicBedLabel } from '../../domain/room-beds.js';
import { findCatalog, listRows } from './catalogs.repo.js';
import { findFormById } from './forms.repo.js';

function addCount(map, key, n) {
  map.set(key, (map.get(key) || 0) + Number(n || 0));
}

/**
 * Počty registrací formuláře podle hodnoty pole.
 * @param {number} formId
 * @param {string} fieldKey
 * @returns {Map<string, number>} klíč = hodnota malými písmeny
 */
export function countFieldValues(formId, fieldKey) {
  if (!COLUMN_KEYS.includes(fieldKey) || !/^[a-z_][a-z0-9_]*$/.test(fieldKey)) throw new Error(`Neznámé pole: ${fieldKey}`);
  const rows = db.prepare(`
    SELECT "${fieldKey}" AS v, COUNT(*) AS n FROM registrations
    WHERE form_id = ? AND "${fieldKey}" != '' GROUP BY "${fieldKey}"
  `).all(Number(formId));
  const counts = new Map();
  for (const r of rows) addCount(counts, String(r.v).trim().toLowerCase(), r.n);
  return counts;
}

/**
 * ID registrací formuláře podle přesné uložené hodnoty pole (obsazenost termínů, filtr v Poště).
 * @param {number} formId
 * @param {string} fieldKey
 * @returns {Array<{ value: string, ids: number[] }>}
 */
export function listFieldValueRegistrations(formId, fieldKey) {
  if (!COLUMN_KEYS.includes(fieldKey) || !/^[a-z_][a-z0-9_]*$/.test(fieldKey)) throw new Error(`Neznámé pole: ${fieldKey}`);
  return db.prepare(`
    SELECT "${fieldKey}" AS value, json_group_array(id) AS ids FROM registrations
    WHERE form_id = ? AND TRIM("${fieldKey}") != '' GROUP BY "${fieldKey}"
  `).all(Number(formId)).map((r) => ({ value: String(r.value), ids: JSON.parse(r.ids) }));
}

/**
 * Objednaná trička formuláře podle varianty (velikost + barva).
 * @param {number} formId
 * @returns {Map<string, number>} klíč = shirtKey(size, color)
 */
export function countShirtOrders(formId) {
  const rows = db.prepare(`
    SELECT tshirt_size AS s, tshirt_color AS c, COUNT(*) AS n FROM registrations
    WHERE form_id = ? AND tshirt_wanted = 'Ano' AND tshirt_size != '' AND tshirt_color != ''
    GROUP BY tshirt_size, tshirt_color
  `).all(Number(formId));
  const counts = new Map();
  for (const r of rows) addCount(counts, shirtKey(r.s, r.c), r.n);
  return counts;
}

/**
 * Jména účastníků formuláře s neprázdnou hodnotou pole (jmenný rozpis workshopů).
 * Jen ID, jméno a příjmení; oprávnění ke sloupcům kontroluje router (ADR-003).
 * @param {number} formId
 * @param {string} fieldKey
 * @returns {Array<{ id: number, value: string, firstName: string, lastName: string }>}
 */
export function listParticipantNamesByFieldValue(formId, fieldKey) {
  if (!COLUMN_KEYS.includes(fieldKey) || !/^[a-z_][a-z0-9_]*$/.test(fieldKey)) throw new Error(`Neznámé pole: ${fieldKey}`);
  return db.prepare(`
    SELECT id, "${fieldKey}" AS value, first_name, last_name FROM registrations
    WHERE form_id = ? AND TRIM("${fieldKey}") != ''
  `).all(Number(formId)).map((r) => ({ id: r.id, value: String(r.value), firstName: String(r.first_name ?? ''), lastName: String(r.last_name ?? '') }));
}

/**
 * Obsazená lůžka formuláře (jen jméno + iniciála příjmení pro veřejné `/rooms`, bez PII navíc).
 * @param {number} formId
 */
export function listOccupiedBeds(formId) {
  return db.prepare(`
    SELECT id, first_name, last_name, gender, accommodation_house, accommodation_bed
    FROM registrations
    WHERE form_id = ?
      AND accommodation_house IS NOT NULL AND accommodation_house != ''
      AND accommodation_bed IS NOT NULL AND accommodation_bed != ''
  `).all(Number(formId));
}

/**
 * Načte programové číselníky daného ročníku pro rozbalení workshopů na veřejné kartě účastníka.
 * @param {number} formId
 * @returns {Record<string, { rows: Array<object> }>}
 */
export function loadProgramCatalogs(formId) {
  const numFormId = Number(formId);
  if (!Number.isInteger(numFormId) || numFormId <= 0) {
    throw new Error('loadProgramCatalogs vyžaduje platné formId.');
  }
  const catalogs = {};
  for (const slug of ['blocks', 'workshops', 'lecturers', 'rooms', 'workshop_terms']) {
    const cat = findCatalog(slug, { formId: numFormId });
    if (cat) catalogs[slug] = { ...cat, rows: listRows(cat.id) };
  }
  return catalogs;
}

/** Objekty a pokoje ročníku včetně archivovaných pro výklad uložených hodnot; bez číselníku prázdné. */
function loadStoredHouses(formId) {
  if (kvGet('catalogs_live', false) !== true) return [];
  if (findFormById(formId)?.fieldsConfig?.accommodation_house?.optionsSource === 'manual') return [];
  const [houses, rooms] = ['houses', 'rooms_accommodation'].map((slug) => findCatalog(slug, { formId }));
  if (!houses || !rooms) return [];
  return buildCatalogAccommodationConfig({ rows: listRows(houses.id) }, { rows: listRows(rooms.id) }, [], { withArchived: true });
}

/**
 * Kopie registrací s popiskem lůžka, jaký smí vidět účastník a tisk: u společné místnosti bez čísla místa (#477).
 * @template {Record<string, unknown>} T
 * @param {T[]} registrations
 * @returns {T[]}
 */
export function withPublicBedLabels(registrations) {
  const housesByForm = new Map();
  return registrations.map((reg) => {
    if (!reg?.accommodation_house || !reg.accommodation_bed) return reg;
    const formId = Number(reg.form_id) || 1;
    if (!housesByForm.has(formId)) housesByForm.set(formId, loadStoredHouses(formId));
    const name = String(reg.accommodation_house).trim().toLowerCase();
    const house = housesByForm.get(formId).find((h) => h.name.toLowerCase() === name);
    return { ...reg, accommodation_bed: publicBedLabel(house, reg.accommodation_bed) };
  });
}
