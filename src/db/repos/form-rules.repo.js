// =============================================================================
//  Layer 1 Data: úložiště pravidel podmíněné logiky formuláře (forms.rules)
// =============================================================================

import { db } from '../../db.js';

/**
 * Vrátí uložená (už znormalizovaná) pravidla formuláře; poškozený JSON = žádná pravidla.
 * @param {number} formId
 * @returns {Array<object>}
 */
export function getFormRules(formId) {
  const row = db.prepare('SELECT rules FROM forms WHERE id = ?').get(Number(formId));
  try {
    const parsed = JSON.parse(row?.rules || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Uloží pravidla formuláře. Volat uvnitř tx() s výstupem normalizeRules().
 * @param {number} formId
 * @param {Array<object>} rules
 */
export function saveFormRules(formId, rules) {
  db.prepare('UPDATE forms SET rules = ? WHERE id = ?').run(JSON.stringify(rules || []), Number(formId));
}
