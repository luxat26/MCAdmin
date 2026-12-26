// =============================================================================
//  Win98 Admin Module: sestavy se seznamy lidí pro Tiskárnu (#335)
//  Čisté renderery nad GET /api/admin/registrations (server vrací jen povolené sloupce,
//  ADR-003): Ubytování (stránka na objekt, řazení podle pokoje/postele) a uložený pohled.
// =============================================================================

import { escapeHtml } from '../core/index.js';

export const UNASSIGNED_HOUSE = 'Nepřiřazení';
export const ACCOMMODATION_COLUMNS = ['first_name', 'last_name', 'accommodation', 'accommodation_house', 'accommodation_bed', 'stay_dates'];

const text = (v) => String(v ?? '').trim();
const collator = new Intl.Collator('cs', { numeric: true, sensitivity: 'base' });
const byName = (a, b) => collator.compare(text(a.last_name), text(b.last_name)) || collator.compare(text(a.first_name), text(b.first_name));

/**
 * Lidé se zájmem o ubytování seskupení podle objektu (abecedně, „Nepřiřazení“ na konci),
 * uvnitř podle pokoje/postele (přirozené řazení čísel) a jména.
 * Kdo má `accommodation = Ne`, nebo nemá zájem ani objekt, se vynechá.
 * @param {Array<Record<string, string>>} rows
 * @returns {Array<{ house: string, rows: Array<Record<string, string>> }>}
 */
export function groupAccommodation(rows) {
  const groups = new Map();
  for (const r of rows || []) {
    const wants = text(r.accommodation);
    const house = text(r.accommodation_house);
    if (wants === 'Ne' || (!wants && !house)) continue;
    const key = house || UNASSIGNED_HOUSE;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  return [...groups].map(([house, list]) => ({
    house,
    rows: list.sort((a, b) => collator.compare(text(a.accommodation_bed), text(b.accommodation_bed)) || byName(a, b)),
  })).sort((a, b) => (a.house === UNASSIGNED_HOUSE) - (b.house === UNASSIGNED_HOUSE) || collator.compare(a.house, b.house));
}

/** Slovo od této délky (e-mail, odkaz) se při tisku smí zalomit kdekoli, aby neroztáhlo sloupec. */
const LONG_WORD = 17;
/** A4 na šířku; na výšku ji prohlížeč ještě zmenší (nejvýš 1,5×), širší tabulku by ořízl. */
const PRINT_MAX_WIDTH = 1000;
/** Části textu, mezi kterými prohlížeč zalomí řádek (mezera, spojovník). */
const words = (v) => text(v).split(/\s|(?<=-)/);
/** Odhad šířky slova v em (Arial, velká písmena jsou širší). */
const wordWidth = (w) => 0.56 * w.length + 0.14 * (w.match(/\p{Lu}/gu)?.length || 0);

function cell(value) {
  return `<td${words(value).some((w) => w.length >= LONG_WORD) ? ' class="print-long"' : ''}>${escapeHtml(text(value))}</td>`;
}

/**
 * Tiskové třídy tabulky: `print-wide` = menší písmo pro mnoho sloupců, `print-tight` = celá slova
 * by se na papír nevešla ani tak, zalomit se smí kdekoli.
 * @param {string[][]} columns texty po sloupcích včetně hlavičky
 */
function printClasses(columns) {
  const wide = columns.length >= 9;
  const width = columns.reduce((sum, values) => {
    let widest = 0;
    for (const word of values.flatMap(words)) {
      widest = Math.max(widest, word.length < LONG_WORD ? wordWidth(word) * (wide ? 11 : 14) + 11 : 90);
    }
    return sum + widest;
  }, 0);
  return `${wide ? ' print-wide' : ''}${width > PRINT_MAX_WIDTH ? ' print-tight' : ''}`;
}

/**
 * Tabulka lidí: pořadové číslo, sloupce a volitelný prázdný sloupec pro podpis.
 * @param {Array<Record<string, string>>} rows
 * @param {Array<{ key: string, label: string }>} columns
 * @param {{ signature?: boolean }} [options]
 */
export function renderPeopleTable(rows, columns, { signature = false } = {}) {
  const head = `<tr><th>#</th>${columns.map((c) => `<th>${escapeHtml(c.label)}</th>`).join('')}${signature ? '<th class="print-sign-col">Podpis</th>' : ''}</tr>`;
  const body = rows.map((r, i) => `<tr><td>${i + 1}</td>${columns.map((c) => cell(r[c.key])).join('')}`
    + `${signature ? '<td class="print-sign-col"></td>' : ''}</tr>`).join('');
  const classes = printClasses([[String(rows.length)], ...columns.map((c) => [c.label, ...rows.map((r) => r[c.key])]), ...(signature ? [['Podpis']] : [])]);
  return `<table class="win-table ws-roster-table${classes}" data-no-sort><thead>${head}</thead><tbody>${body}</tbody></table>`;
}

/**
 * Ubytování: jedna sekce (při tisku stránka) na objekt.
 * @param {Array<Record<string, string>>} rows
 * @param {string[]} visibleColumns sloupce, které server vrátil
 * @param {{ signature?: boolean }} [options]
 */
export function renderAccommodationHtml(rows, visibleColumns, options = {}) {
  const groups = groupAccommodation(rows);
  if (!groups.length) return '<p class="ws-log-empty">Nikdo nemá zájem o ubytování.</p>';
  const visible = new Set(visibleColumns || []);
  const columns = [
    { key: 'last_name', label: 'Příjmení' }, { key: 'first_name', label: 'Jméno' },
    { key: 'accommodation_bed', label: 'Pokoj / postel' }, { key: 'stay_dates', label: 'Termín pobytu' },
  ].filter((c) => visible.has(c.key));
  return groups.map((g) => `
    <section class="ws-log-group ws-roster-card">
      <h3 class="ws-log-group-title">${escapeHtml(g.house)} <span class="ws-log-group-sub">(${g.rows.length})</span></h3>
      ${renderPeopleTable(g.rows, columns, options)}
    </section>`).join('');
}

/**
 * Uložený pohled: jedna tabulka se sloupci pohledu (jen ty, které server vrátil).
 * @param {Array<Record<string, string>>} rows
 * @param {string[]} visibleColumns
 * @param {Array<{ key: string, label: string }>} meta popisky sloupců
 * @param {{ signature?: boolean }} [options]
 */
export function renderViewHtml(rows, visibleColumns, meta, options = {}) {
  if (!rows?.length) return '<p class="ws-log-empty">Pohledu neodpovídá žádný záznam.</p>';
  const labels = new Map((meta || []).map((c) => [c.key, c.label]));
  const columns = (visibleColumns || []).filter((k) => !k.startsWith('_')).map((key) => ({ key, label: labels.get(key) || key }));
  return renderPeopleTable(rows, columns, options);
}
