// =============================================================================
//  Win98 Admin Module: řazení mřížky v okně Číselníky (ticket #13)
//  Okno se překresluje přes innerHTML, proto řadí data (ne DOM) a stav drží okno
//  zvlášť pro každou tabulku. Pořadí `sort_order` (formuláře) se nemění.
// =============================================================================

import { catalogLinkLabels } from './catalogs.js';

/** Klíč počítaného sloupce Obsazeno / Objednáno. */
export const OCCUPANCY_SORT_KEY = '__occupancy';

const collator = new Intl.Collator('cs', { numeric: true, sensitivity: 'base' });
const isEmpty = (v) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

/** Další stav po kliku na hlavičku: nový sloupec vzestupně, stejný sloupec přepne směr. */
export function nextCatalogSort(prev, key) {
  return { key, dir: prev?.key === key && prev.dir === 'asc' ? 'desc' : 'asc' };
}

/** Šipka ▲/▼ v hlavičce seřazeného sloupce (stejná třída jako globální řazení tabulek). */
export function catalogSortIndicator(sort, key) {
  return sort?.key === key ? `<span class="sort-ind">${sort.dir === 'asc' ? ' ▲' : ' ▼'}</span>` : '';
}

/** Hodnota pro porovnání: číslo, text, nebo null (prázdné – vždy na konci). */
function sortValue(column, row, lookup, occupancy) {
  if (!column) return Number(occupancy?.[row.id]) || 0;
  const v = row.data?.[column.key];
  if (column.type === 'bool') return v ? 0 : 1; // vzestupně: Ano před Ne
  if (column.type === 'number') return isEmpty(v) || Number.isNaN(Number(v)) ? null : Number(v);
  if (column.type === 'link') return catalogLinkLabels(column, v, lookup).join(', ') || null;
  return isEmpty(v) ? null : String(v).trim() || null;
}

/**
 * Seřadí viditelné řádky podle sloupce (česky text, čísla, ano/ne, odkazy podle jmen).
 * Prázdné hodnoty zůstávají na konci v obou směrech; shody drží původní pořadí.
 * @param {{ columns: object[] }} detail
 * @param {object[]} rows
 * @param {{ key: string, dir: 'asc'|'desc' }|null} sort
 * @param {(id: number) => object|null} lookup
 * @param {Record<number, number>|null} [occupancy]
 * @returns {object[]} nové pole
 */
export function sortCatalogRows(detail, rows, sort, lookup = () => null, occupancy = null) {
  const list = [...(rows || [])];
  if (!sort) return list;
  const column = (detail?.columns || []).find((c) => c.key === sort.key);
  if (!column && sort.key !== OCCUPANCY_SORT_KEY) return list;
  const sign = sort.dir === 'desc' ? -1 : 1;
  const values = new Map(list.map((r) => [r, sortValue(column, r, lookup, occupancy)]));
  return list.sort((a, b) => {
    const va = values.get(a);
    const vb = values.get(b);
    if (va === null || vb === null) return va === vb ? 0 : va === null ? 1 : -1;
    const cmp = typeof va === 'number' && typeof vb === 'number' ? va - vb : collator.compare(String(va), String(vb));
    return cmp * sign;
  });
}

/** Text prázdné mřížky, která řádky má: bez hledání chybí jen kvůli archivaci. @param {{ search?: string }} state */
export const noMatchText = ({ search = '' }) => (String(search).trim() ? 'Nic neodpovídá hledání.' : 'Všechny záznamy jsou archivované.');
