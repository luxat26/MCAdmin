// =============================================================================
//  Layer 0 Domain: pravidla hodnot v číselnících (typy sloupců, povinnost,
//  unikátnost, klíče sloupců). Čistá logika bez DB.
// =============================================================================

import { fold } from '../validate.js';
import { isoDate } from './pricing.js';

export const CATALOG_COLUMN_TYPES = ['text', 'textarea', 'number', 'bool', 'select', 'link'];
export const CATALOG_TYPE_LABELS = { text: 'Text', textarea: 'Dlouhý text', number: 'Číslo', bool: 'Ano/Ne', select: 'Výběr', link: 'Odkaz na tabulku' };
const MAX_CATALOG_TEXT = 500;
export const MAX_CATALOG_TEXTAREA = 4000;

/** Chyba s HTTP stavem, kterou router přeloží na odpověď `{ error }`. */
export class CatalogError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'CatalogError';
    this.status = status;
  }
}

const toId = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};

/** Existuje den v kalendáři? (`2027-02-31` ne) */
function isRealDay(iso) {
  const time = Date.parse(`${iso}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(iso);
}

/**
 * Pravidla systémových sloupců: ceny a kapacity nejsou záporné, „Platí do“ je skutečné datum (uloží se `RRRR-MM-DD`).
 * Beze změny ponechaná starší chybná hodnota projde, aby šel řádek dál upravovat.
 * @param {{ key?: string, type: string, label: string, locked?: boolean }} column
 * @param {unknown} value hodnota už převedená podle typu sloupce
 * @param {unknown} [previous] dosud uložená hodnota
 * @returns {{ ok: true, value: unknown } | { ok: false, error: string }}
 */
export function checkSystemValue(column, value, previous = null) {
  const kept = { ok: true, value };
  if (!column.locked || value === null || value === undefined || value === '') return kept;
  const unchanged = String(value) === String(previous ?? '');
  if (column.type === 'number' && Number(value) < 0 && !unchanged) return { ok: false, error: `„${column.label}“ nesmí být záporné číslo.` };
  if (column.key === 'valid_until') {
    const iso = isoDate(value);
    if (isRealDay(iso)) return { ok: true, value: iso };
    if (!unchanged) return { ok: false, error: `„${column.label}“ musí být platné datum, např. 2027-01-31 nebo 31. 1. 2027.` };
  }
  return kept;
}

/**
 * Převede vstupní hodnotu buňky na uložitelný tvar podle typu sloupce.
 * Odkazy kontroluje jen tvarově; existenci cílového řádku ověřuje repo.
 * @param {{ key?: string, type: string, label: string, locked?: boolean, options?: string[], multi?: boolean }} column
 * @param {unknown} raw
 * @param {unknown} [previous] dosud uložená hodnota
 * @returns {{ ok: true, value: unknown } | { ok: false, error: string }}
 */
export function normalizeCatalogValue(column, raw, previous = null) {
  const empty = raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '');
  switch (column.type) {
    case 'number': {
      if (empty) return { ok: true, value: null };
      const n = Number(String(raw).replace(',', '.').trim());
      return Number.isFinite(n) ? checkSystemValue(column, n, previous) : { ok: false, error: `„${column.label}“ musí být číslo.` };
    }
    case 'bool':
      return { ok: true, value: raw === true || raw === 1 || ['1', 'true', 'ano'].includes(fold(raw)) };
    case 'select': {
      if (empty) return { ok: true, value: '' };
      const hit = (column.options || []).find((o) => fold(o) === fold(raw));
      return hit !== undefined ? { ok: true, value: hit } : { ok: false, error: `„${column.label}“: povolené hodnoty jsou ${(column.options || []).join(', ')}.` };
    }
    case 'link': {
      if (column.multi) {
        const list = Array.isArray(raw) ? raw : (empty ? [] : [raw]);
        const ids = [...new Set(list.map(toId))];
        if (ids.includes(null)) return { ok: false, error: `„${column.label}“ obsahuje neplatný odkaz.` };
        return { ok: true, value: ids };
      }
      if (empty) return { ok: true, value: null };
      const id = toId(raw);
      return id ? { ok: true, value: id } : { ok: false, error: `„${column.label}“ obsahuje neplatný odkaz.` };
    }
    case 'textarea': {
      if (empty) return { ok: true, value: '' };
      const text = String(raw).replace(/\r\n/g, '\n').trim();
      if (text.length > MAX_CATALOG_TEXTAREA) return { ok: false, error: `„${column.label}“ může mít nejvýš ${MAX_CATALOG_TEXTAREA} znaků.` };
      return { ok: true, value: text };
    }
    default: {
      const text = empty ? '' : String(raw).trim();
      if (text.length > MAX_CATALOG_TEXT) return { ok: false, error: `„${column.label}“ může mít nejvýš ${MAX_CATALOG_TEXT} znaků.` };
      return checkSystemValue(column, text, previous);
    }
  }
}

/** Je hodnota buňky prázdná (pro povinné sloupce)? */
function isEmptyCatalogValue(value) {
  return value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0);
}

/**
 * Sestaví data řádku z vstupu. Při `partial` se nevyplněné sloupce převezmou z `previous`.
 * @param {object[]} columns
 * @param {Record<string, unknown>} input
 * @param {Record<string, unknown>} [previous]
 * @returns {{ data: Record<string, unknown>, errors: string[] }}
 */
export function buildRowData(columns, input, previous = null) {
  const data = {};
  const errors = [];
  for (const column of columns) {
    const has = input && Object.prototype.hasOwnProperty.call(input, column.key);
    if (!has && previous && Object.prototype.hasOwnProperty.call(previous, column.key)) {
      data[column.key] = previous[column.key];
      continue;
    }
    const r = normalizeCatalogValue(column, has ? input[column.key] : undefined, previous?.[column.key]);
    if (!r.ok) errors.push(r.error);
    else data[column.key] = r.value;
  }
  for (const column of columns) {
    if (column.required && isEmptyCatalogValue(data[column.key])) errors.push(`Vyplňte „${column.label}“.`);
  }
  return { data, errors };
}

/**
 * Klíč pro kontrolu unikátnosti (bez ohledu na velikost písmen a diakritiku).
 * Vrací null, když je některá z hodnot prázdná – prázdné hodnoty se neporovnávají.
 * @param {Record<string, unknown>} data
 * @param {string[]} keys
 */
function uniqueKeyOf(data, keys) {
  const parts = [];
  for (const k of keys) {
    const v = data?.[k];
    if (isEmptyCatalogValue(v)) return null;
    parts.push(Array.isArray(v) ? [...v].sort().join(',') : fold(v));
  }
  return parts.join('\u0001');
}

/**
 * Najde první porušení unikátnosti vůči ostatním řádkům tabulky.
 * @param {string[][]} uniqueKeys
 * @param {Record<string, unknown>} data
 * @param {Array<{ id: number, data: object }>} otherRows
 * @returns {string[] | null} Klíče porušeného pravidla, nebo null
 */
export function findUniqueViolation(uniqueKeys, data, otherRows) {
  for (const keys of uniqueKeys || []) {
    const key = uniqueKeyOf(data, keys);
    if (key === null) continue;
    if (otherRows.some((r) => uniqueKeyOf(r.data, keys) === key)) return keys;
  }
  return null;
}

/**
 * Vytvoří technický klíč sloupce z popisku (snake_case, ASCII), unikátní v tabulce.
 * @param {string} label
 * @param {Iterable<string>} existingKeys
 */
export function makeColumnKey(label, existingKeys) {
  const base = String(label ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40) || 'column';
  // id / archived / email / token jsou metadata řádku a lektorského účtu (issue #173)
  const taken = new Set([...existingKeys, 'id', 'archived', 'email', 'token']);
  let key = /^[a-z]/.test(base) ? base : `c_${base}`;
  for (let i = 2; taken.has(key); i++) key = `${base}_${i}`;
  return key;
}

/**
 * Doplní staré názvy do aliasů řádku; aktuální hodnota mezi aliasy nikdy není.
 * @param {Record<string, string[]>} aliases dosavadní aliasy řádku
 * @param {string} column klíč sloupce
 * @param {string[]} oldValues staré názvy
 * @param {string} currentValue aktuální hodnota sloupce
 * @returns {Record<string, string[]>}
 */
export function withAliases(aliases, column, oldValues, currentValue) {
  const current = String(currentValue ?? '').trim().toLowerCase();
  const merged = [];
  const seen = new Set();
  for (const v of [...(aliases?.[column] || []), ...oldValues]) {
    const text = String(v ?? '').trim();
    const key = text.toLowerCase();
    if (!text || key === current || seen.has(key)) continue;
    seen.add(key);
    merged.push(text);
  }
  return { ...(aliases || {}), [column]: merged };
}
