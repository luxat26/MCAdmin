// =============================================================================
//  Layer 1 Data Repository: variable symbol of a registration (issue #381)
// =============================================================================

import { db } from '../../db.js';

const MAIN_EDITION_SYMBOL = /^((?:19|20)\d{2})(\d{3}|[1-9]\d{3,5})$/;

const DATED = '[12][09][0-9][0-9]-*';

const yearOf = (createdAt) => /^(?:19|20)\d{2}(?=-\d{2}-\d{2})/.exec(String(createdAt || ''))?.[0];
const hasRow = (sql, ...args) => Boolean(db.prepare(`SELECT 1 FROM registrations WHERE ${sql} LIMIT 1`).get(...args));

/** Symbol from the internal id: ids never repeat, so it is unique in all editions and never changes. */
const symbolOfId = (id) => `9${String(id).padStart(9, '0')}`;

/** Registration of the main edition whose number and year of registration make the symbol. */
function isMainEditionSymbol(symbol, condition, id) {
  const parts = MAIN_EDITION_SYMBOL.exec(symbol);
  return Boolean(parts) && hasRow(
    `form_id = 1 AND seq_id = ? AND (substr(created_at, 1, 4) = ? OR created_at NOT GLOB '${DATED}') AND id ${condition} ?`,
    Number(parts[2]), parts[1], id,
  );
}

/** Main edition: year of registration + number (as always). Other editions and unusable numbers: internal id. */
function computeSymbol(registration, id) {
  const formId = Number(registration.form_id || 1);
  const seq = Number(registration.seq_id);
  if (formId === 1) {
    // Bez data registrace platí rok založení ročníku, nikdy dnešní: symbol se v čase nesmí měnit.
    const year = yearOf(registration.created_at) || yearOf(db.prepare('SELECT created_at FROM forms WHERE id = 1').get()?.created_at);
    const symbol = year && seq > 0 ? `${year}${String(seq).padStart(3, '0')}` : '';
    // Číslo přihlášky dvakrát (starší data): symbol zůstane dříve založené registraci.
    if (MAIN_EDITION_SYMBOL.test(symbol) && !isMainEditionSymbol(symbol, '<', id)) return symbol;
  }
  // Neuložená registrace id nemá.
  return id ? symbolOfId(id) : `8${String(formId).padStart(3, '0')}${String(seq || 0).padStart(6, '0')}`;
}

/** Stored symbol usable for a payment (1–10 digits, not zero) and belonging to nobody else, or ''. */
function usableStoredSymbol(registration, computed, id) {
  const stored = String(registration.variable_symbol ?? '').trim();
  if (!/^\d{1,10}$/.test(stored)) return '';
  // Banky úvodní nuly nerozlišují.
  const value = stored.replace(/^0+/, '');
  if (value === computed) return stored;
  const isTaken = !value || /^9\d{9}$/.test(value) || isMainEditionSymbol(value, '<>', id)
    || hasRow("ltrim(trim(variable_symbol), '0') = ? AND id < ?", value, id);
  return isTaken ? '' : stored;
}

/**
 * Variable symbol of a registration: at most 10 digits, different for every registration of all editions and the same
 * at any time. The stored one is used when it is valid and unique, otherwise it is computed.
 * @param {{ id?: number, form_id?: number, seq_id?: number, created_at?: string, variable_symbol?: string }} registration
 * @returns {string}
 */
export function getVariableSymbol(registration) {
  const id = Number(registration?.id) || 0;
  const computed = computeSymbol(registration || {}, id);
  return usableStoredSymbol(registration || {}, computed, id) || computed;
}
