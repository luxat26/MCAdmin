// =============================================================================
//  Layer 0 Domain: kam se ročník syncuje v Google Sheets (issue #230).
//  Každý ročník má vlastní tabulku s listy „Účastníci“ a „Workshopy“.
//  Ročník bez tabulky se nesyncuje; jen ročník #1 smí použít GOOGLE_SHEET_ID.
//  List Workshopy: řádek = nearchivovaný workshop, sloupce = sloupce číselníku
//  Workshopy (nový sloupec se propíše sám) + odvozené Termíny a E-maily lektorů.
// =============================================================================

import { dayRank } from './edition-days.js';

export const PARTICIPANTS_TAB = 'Účastníci';
export const WORKSHOPS_TAB = 'Workshopy';

/** Výchozí šířka nového listu v Google Sheets (A–Z). */
export const DEFAULT_GRID_COLUMNS = 26;
/** Výchozí počet řádků nového listu v Google Sheets. */
export const DEFAULT_GRID_ROWS = 1000;

/**
 * Z odkazu na Google tabulku (nebo holého ID) vrátí ID tabulky; prázdný vstup = ''.
 * @param {unknown} input
 * @returns {string}
 */
export function parseSpreadsheetId(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return '';
  const fromUrl = raw.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  const id = fromUrl ? fromUrl[1] : raw;
  if (!/^[a-zA-Z0-9-_]{20,}$/.test(id)) {
    throw new Error('Neplatný odkaz na Google tabulku (čekám https://docs.google.com/spreadsheets/d/…).');
  }
  return id;
}

/**
 * Cílová tabulka a listy ročníku, nebo null (ročník se nesyncuje).
 * @param {{ id: number, sheet_tab?: string, sheet_spreadsheet_id?: string }} form
 * @param {string} defaultSheetId GOOGLE_SHEET_ID (fallback jen pro ročník #1)
 * @returns {{ spreadsheetId: string, participantsTab: string, workshopsTab: string } | null}
 */
export function resolveFormSheetTarget(form, defaultSheetId = '') {
  const own = String(form?.sheet_spreadsheet_id || '').trim();
  if (own) return { spreadsheetId: own, participantsTab: PARTICIPANTS_TAB, workshopsTab: WORKSHOPS_TAB };
  if (Number(form?.id) === 1 && defaultSheetId) {
    return { spreadsheetId: defaultSheetId, participantsTab: form.sheet_tab || 'Registrace', workshopsTab: WORKSHOPS_TAB };
  }
  return null;
}

/** Google nerozlišuje velikost písmen; mezery a Unicode tvar sjednotíme, ať nevznikne ani list k nerozeznání. */
const normalizeTabName = (name) => String(name ?? '').normalize('NFKC').trim().toLowerCase();

/**
 * Patří list ročníku (#369)? Platí jen v tabulkách, do kterých se ročníky syncují; jinde je název volný.
 * @param {{ spreadsheetId: string, tabName: string, forms?: Array<Record<string, any>>, defaultSheetId?: string, defaultTab?: string }} options
 * @returns {boolean}
 */
export function isReservedSheetTab({ spreadsheetId, tabName, forms = [], defaultSheetId = '', defaultTab = '' }) {
  const targets = forms.map((f) => resolveFormSheetTarget(f, defaultSheetId)).filter(Boolean);
  if (spreadsheetId !== defaultSheetId && !targets.some((t) => t.spreadsheetId === spreadsheetId)) return false;
  const name = normalizeTabName(tabName);
  return name !== '' && [
    PARTICIPANTS_TAB, WORKSHOPS_TAB, defaultTab,
    ...forms.map((f) => f.sheet_tab), ...targets.map((t) => t.participantsTab),
  ].some((tab) => normalizeTabName(tab) === name);
}

/**
 * Požadavek `appendDimension`, když list nemá dost sloupců pro zápis; jinak null.
 * Google zápis za okraj mřížky odmítne („exceeds grid limits“).
 * @param {{ sheetId: number, columnCount?: number }} grid
 * @param {number} neededColumns
 * @returns {{ appendDimension: { sheetId: number, dimension: 'COLUMNS', length: number } } | null}
 */
export function gridColumnExpansion(grid, neededColumns) {
  const current = Number(grid?.columnCount) || DEFAULT_GRID_COLUMNS;
  const missing = Number(neededColumns) - current;
  if (!(missing > 0)) return null;
  return { appendDimension: { sheetId: grid.sheetId, dimension: 'COLUMNS', length: missing } };
}

/**
 * Totéž pro řádky (velký ročník má víc než výchozích 1000 řádků).
 * @param {{ sheetId: number, rowCount?: number }} grid
 * @param {number} neededRows
 * @returns {{ appendDimension: { sheetId: number, dimension: 'ROWS', length: number } } | null}
 */
export function gridRowExpansion(grid, neededRows) {
  const missing = Number(neededRows) - (Number(grid?.rowCount) || DEFAULT_GRID_ROWS);
  if (!(missing > 0)) return null;
  return { appendDimension: { sheetId: grid.sheetId, dimension: 'ROWS', length: missing } };
}

const text = (v) => String(v ?? '').trim();

/** Hodnota buňky jen pro porovnání DB × Sheets: okraje a druh konce řádku nejsou změna (#370). */
export const normalizeCell = (v) => text(v).replace(/\r\n?/g, '\n');

/**
 * Jedinečné popisky sloupců hlavního listu, protože list se páruje podle hlavičky (#370). Název si nechá systémový
 * sloupec a pak první vlastní otázka; další shodný dostane „(2)“. „ID“ patří klíči řádku.
 * @template {{ label: string, isCustom?: boolean }} T
 * @param {T[]} columns
 * @returns {T[]}
 */
export function withUniqueLabels(columns) {
  const original = new Set(columns.map((c) => text(c.label)));
  const used = new Set(['ID']);
  const labels = new Map();
  for (const c of [...columns.filter((x) => !x.isCustom), ...columns.filter((x) => x.isCustom)]) {
    const label = text(c.label);
    let unique = label;
    for (let i = 2; used.has(unique) || (unique !== label && original.has(unique)); i++) unique = `${label} (${i})`;
    used.add(unique);
    labels.set(c, unique);
  }
  return columns.map((c) => ({ ...c, label: labels.get(c) }));
}

// ---------------------------------------------------------- list Workshopy ----

/** Čitelný popisek řádku číselníku (lektor, místnost, blok…). */
function rowLabel(row) {
  const d = row?.data || {};
  return text(d.name) || text(d.code) || [d.day, d.part, d.time].map(text).filter(Boolean).join(' ') || `#${row?.id ?? ''}`;
}

function rowsById(catalog) {
  return new Map((catalog?.rows || []).map((r) => [r.id, r]));
}

function cellValue(column, value, catalogs) {
  if (column.type === 'bool') return value === true || value === 1 || value === '1' ? 'Ano' : (value === undefined || value === null || value === '' ? '' : 'Ne');
  if (column.type === 'link') {
    const linked = rowsById(catalogs?.[column.linkSlug]);
    const ids = Array.isArray(value) ? value : (value === null || value === undefined || value === '' ? [] : [value]);
    return ids.map((id) => (linked.has(id) ? rowLabel(linked.get(id)) : `#${id}`)).join(', ');
  }
  if (Array.isArray(value)) return value.map(text).join(', ');
  return value === null || value === undefined ? '' : String(value);
}

function uniqueLabel(label, used) {
  let next = text(label) || 'Sloupec';
  if (next === 'ID') next = 'ID (číselník)';
  let candidate = next;
  for (let i = 2; used.has(candidate); i++) candidate = `${next} (${i})`;
  used.add(candidate);
  return candidate;
}

/**
 * Sloupce a záznamy listu Workshopy ve tvaru, který bere planOneWayTabSync().
 * @param {Record<string, { columns?: Array<{ key: string, label: string, type: string, multi?: boolean, linkSlug?: string }>, rows?: Array<{ id: number, data: object, archived?: boolean }> }>} catalogs
 *   `workshops`, `lecturers`, `blocks`, `rooms`, `workshop_terms`
 * @param {{ lecturerEmails?: Map<number, string>, eventStart?: string }} [options]
 * @returns {{ columns: Array<{ key: string, label: string }>, records: Array<Record<string, string|number>> }}
 */
export function buildWorkshopSheet(catalogs, { lecturerEmails = new Map(), eventStart = '' } = {}) {
  const used = new Set(['ID']);
  const wsColumns = (catalogs?.workshops?.columns || []).map((c, i) => ({ ...c, sheetKey: `c${i}_${c.key}`, sheetLabel: uniqueLabel(c.label, used) }));
  const termsKey = '__terms';
  const emailsKey = '__lecturer_emails';
  const columns = [
    ...wsColumns.map((c) => ({ key: c.sheetKey, label: c.sheetLabel })),
    { key: termsKey, label: uniqueLabel('Termíny', used) },
    { key: emailsKey, label: uniqueLabel('E-maily lektorů', used) },
  ];

  const blocks = rowsById(catalogs?.blocks);
  const blockOrder = new Map((catalogs?.blocks?.rows || []).map((r, i) => [r.id, i]));
  const rooms = rowsById(catalogs?.rooms);
  const termsByWorkshop = new Map();
  for (const term of catalogs?.workshop_terms?.rows || []) {
    const block = !term.archived && blocks.get(term.data?.block);
    if (!block || block.archived) continue;
    const room = rooms.get(term.data?.room);
    const label = rowLabel(block) + (room ? ` (${text(room.data?.name) || text(room.data?.code)})` : '');
    const list = termsByWorkshop.get(term.data?.workshop) || [];
    list.push({ label, rank: [dayRank(block.data?.day, eventStart), blockOrder.get(block.id) ?? 0] });
    termsByWorkshop.set(term.data?.workshop, list);
  }

  const records = [];
  for (const ws of catalogs?.workshops?.rows || []) {
    if (ws.archived) continue;
    const rec = { seq_id: ws.id };
    for (const c of wsColumns) rec[c.sheetKey] = cellValue(c, ws.data?.[c.key], catalogs);
    rec[termsKey] = (termsByWorkshop.get(ws.id) || [])
      .sort((a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1])
      .map((t) => t.label)
      .join('; ');
    const lecturerIds = Array.isArray(ws.data?.lecturers) ? ws.data.lecturers : [];
    rec[emailsKey] = lecturerIds.map((id) => lecturerEmails.get(id)).filter(Boolean).join(', ');
    records.push(rec);
  }
  return { columns, records };
}
