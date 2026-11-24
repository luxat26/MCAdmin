// =============================================================================
//  Layer 1 Data Repository: obsazenost položek číselníků v registracích (epic #102).
//  Vrací jen počty za formulář, žádná jména účastníků (ADR-003).
// =============================================================================

import { db } from '../../db.js';
import { COLUMN_KEYS } from '../../fields.js';
import { shirtKey } from '../../domain/catalog-options.js';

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
