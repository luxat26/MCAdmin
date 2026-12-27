// =============================================================================
//  Win98 Admin Module: sestavy Kuchyně a Trička pro Tiskárnu (#335)
//  Čisté výpočty a renderery nad řádky z GET /api/admin/registrations (jen povolené
//  sloupce, ADR-003). Nárok na jídla čte stejný parser jako kiosk (`meals`, `sobotar_meals`).
// =============================================================================

import { escapeHtml } from '../core/index.js';
import { MEAL_TYPES, MEAL_DISH_FIELDS, parseMealEntitlements } from '../../shared/kiosk-meals.js';
import { printLayout } from './print-layout.js';
import { renderPeopleTable } from './print-people.js';

export const KITCHEN_COLUMNS = ['first_name', 'last_name', 'diet', 'allergies', 'meals', 'sobotar_meals', 'lunch_friday', 'lunch_sunday'];
export const TSHIRT_COLUMNS = ['tshirt_wanted', 'tshirt_size', 'tshirt_color'];
export const NO_DIET = 'Neuvedeno';
const NO_VALUE = 'Neuvedeno';
const SIZE_ORDER = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL', '3XL', '4XL'];
const PLAIN_DIETS = new Set(['', 'bez omezeni', 'bez omezení', 'normalni', 'normální']);

const text = (v) => String(v ?? '').trim();
const collator = new Intl.Collator('cs', { numeric: true, sensitivity: 'base' });
const countSort = (map) => [...map].sort((a, b) => b[1] - a[1] || collator.compare(a[0], b[0]));
/** Nejmenší šířka sloupce s počtem (`.print-num`). */
const COUNT_WIDTH = 48;
const cell = (v) => `<td class="print-num">${v || ''}</td>`;

/**
 * Počty jídel po dnech (v pořadí, jak jdou v textu přihlášek) a typech, rozpad podle diety
 * a výběr konkrétního jídla (oběd pátek/neděle).
 * @param {Array<Record<string, string>>} rows
 */
export function countMeals(rows) {
  const days = new Map();
  const dietTotals = new Map();
  for (const r of rows || []) {
    const { byDay } = parseMealEntitlements(r);
    const dayNames = Object.keys(byDay);
    if (!dayNames.length) continue;
    const diet = text(r.diet) || NO_DIET;
    dietTotals.set(diet, (dietTotals.get(diet) || 0) + 1);
    for (const day of dayNames) {
      if (!days.has(day)) days.set(day, new Map());
      for (const type of byDay[day]) {
        const meals = days.get(day);
        if (!meals.has(type)) meals.set(type, { total: 0, byDiet: new Map(), dishes: new Map() });
        const m = meals.get(type);
        m.total++;
        m.byDiet.set(diet, (m.byDiet.get(diet) || 0) + 1);
        const dish = text(r[MEAL_DISH_FIELDS[`${day}:${type}`]]);
        if (dish) m.dishes.set(dish, (m.dishes.get(dish) || 0) + 1);
      }
    }
  }
  const diets = countSort(dietTotals).map(([label, count]) => ({ label, count }));
  return {
    diets,
    days: [...days].map(([day, meals]) => ({
      day,
      meals: MEAL_TYPES.filter((t) => meals.has(t.key)).map((t) => {
        const m = meals.get(t.key);
        return { type: t.key, label: t.label, total: m.total, byDiet: Object.fromEntries(m.byDiet), dishes: countSort(m.dishes).map(([label, count]) => ({ label, count })) };
      }),
    })),
  };
}

/**
 * Kuchyně – počty: tabulka den × jídlo s rozpadem podle diety, výběry obědů a součty podle diety.
 * @param {Array<Record<string, string>>} rows
 * @param {string[]} visibleColumns
 * @param {{ orientation?: 'portrait'|'landscape' }} [options]
 */
export function renderKitchenCountsHtml(rows, visibleColumns, { orientation } = {}) {
  const { days, diets } = countMeals(rows);
  if (!days.length) return '<p class="ws-log-empty">Nikdo nemá objednané jídlo.</p>';
  const showDiets = (visibleColumns || []).includes('diet');
  const dishText = (x) => `${x.label}: ${x.count}`;
  const layout = printLayout([
    { label: 'Den', values: days.map((d) => d.day) },
    { label: 'Jídlo', values: days.flatMap((d) => d.meals.flatMap((m) => [m.label, ...m.dishes.map(dishText)])) },
    { label: 'Celkem', min: COUNT_WIDTH },
    ...(showDiets ? diets.map((d) => ({ label: d.label, min: COUNT_WIDTH })) : []),
  ], orientation);
  const dietHead = showDiets ? diets.map((d, i) => `<th${layout.th(d.label, i + 3)}>${escapeHtml(d.label)}</th>`).join('') : '';
  const body = days.map((d) => d.meals.map((m, i) => `<tr>${i === 0 ? `<th rowspan="${d.meals.length}">${escapeHtml(d.day)}</th>` : ''}`
    + `<td${m.dishes.map((x) => layout.td(dishText(x))).find(Boolean) || ''}>${escapeHtml(m.label)}${m.dishes.length ? `<div class="print-dishes">${m.dishes.map((x) => `${escapeHtml(x.label)}: <b>${x.count}</b>`).join('<br>')}</div>` : ''}</td>`
    + `<td class="print-num"><b>${m.total}</b></td>${showDiets ? diets.map((x) => cell(m.byDiet[x.label])).join('') : ''}</tr>`).join('')).join('');
  const meals = `<section class="ws-log-group"><h3 class="ws-log-group-title">Počty jídel po dnech</h3>`
    + `<table class="win-table print-matrix${layout.classes}"${layout.style} data-no-sort><thead><tr><th>Den</th><th>Jídlo</th><th>Celkem</th>${dietHead}</tr></thead><tbody>${body}</tbody></table></section>`;
  if (!showDiets) return meals;
  const total = diets.reduce((n, d) => n + d.count, 0);
  return `${meals}<section class="ws-log-group"><h3 class="ws-log-group-title">Počty podle diety <span class="ws-log-group-sub">(lidé s objednaným jídlem)</span></h3>`
    + `<table class="win-table print-matrix" data-no-sort><thead><tr><th>Strava</th><th>Počet</th></tr></thead><tbody>`
    + diets.map((d) => `<tr><td>${escapeHtml(d.label)}</td>${cell(d.count)}</tr>`).join('')
    + `<tr class="print-total"><td>Celkem</td>${cell(total)}</tr></tbody></table></section>`;
}

/**
 * Lidé se speciální stravou nebo alergií, seskupení podle diety (abecedně podle příjmení).
 * @param {Array<Record<string, string>>} rows
 * @returns {Array<{ diet: string, rows: Array<Record<string, string>> }>}
 */
export function groupSpecialDiets(rows) {
  const groups = new Map();
  for (const r of rows || []) {
    const diet = text(r.diet);
    if (PLAIN_DIETS.has(diet.toLowerCase()) && !text(r.allergies)) continue;
    const key = diet || NO_DIET;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  const byName = (a, b) => collator.compare(text(a.last_name), text(b.last_name)) || collator.compare(text(a.first_name), text(b.first_name));
  return [...groups].map(([diet, list]) => ({ diet, rows: list.sort(byName) })).sort((a, b) => collator.compare(a.diet, b.diet));
}

/**
 * Kuchyně – diety a alergie: sekce (stránka) na dietu.
 * @param {Array<Record<string, string>>} rows
 * @param {string[]} visibleColumns
 * @param {{ signature?: boolean }} [options]
 */
export function renderDietListHtml(rows, visibleColumns, options = {}) {
  const groups = groupSpecialDiets(rows);
  if (!groups.length) return '<p class="ws-log-empty">Nikdo nemá speciální stravu ani alergii.</p>';
  const visible = new Set(visibleColumns || []);
  const columns = [{ key: 'last_name', label: 'Příjmení' }, { key: 'first_name', label: 'Jméno' }, { key: 'allergies', label: 'Alergie a omezení' }]
    .filter((c) => visible.has(c.key));
  return groups.map((g) => `
    <section class="ws-log-group ws-roster-card">
      <h3 class="ws-log-group-title">${escapeHtml(g.diet)} <span class="ws-log-group-sub">(${g.rows.length})</span></h3>
      ${renderPeopleTable(g.rows, columns, options)}
    </section>`).join('');
}

/**
 * Matice triček velikost × barva. Bez viditelného `tshirt_wanted` se počítá každý s velikostí nebo barvou.
 * @param {Array<Record<string, string>>} rows
 * @param {string[]} visibleColumns
 */
export function tshirtMatrix(rows, visibleColumns) {
  const checkWanted = (visibleColumns || []).includes('tshirt_wanted');
  const counts = new Map();
  const colors = new Set();
  for (const r of rows || []) {
    const size = text(r.tshirt_size);
    const color = text(r.tshirt_color);
    if (checkWanted ? text(r.tshirt_wanted) !== 'Ano' : !size && !color) continue;
    const s = size || NO_VALUE;
    const c = color || NO_VALUE;
    colors.add(c);
    if (!counts.has(s)) counts.set(s, new Map());
    counts.get(s).set(c, (counts.get(s).get(c) || 0) + 1);
  }
  const rank = (s) => (s === NO_VALUE ? 999 : (SIZE_ORDER.indexOf(s.toUpperCase()) + 1 || 500));
  const sizes = [...counts.keys()].sort((a, b) => rank(a) - rank(b) || collator.compare(a, b));
  const colorList = [...colors].sort((a, b) => (a === NO_VALUE) - (b === NO_VALUE) || collator.compare(a, b));
  return {
    colors: colorList,
    rows: sizes.map((size) => ({ size, byColor: Object.fromEntries(counts.get(size)), total: [...counts.get(size).values()].reduce((n, v) => n + v, 0) })),
  };
}

/** Trička: matice velikost × barva se součty řádků i sloupců. */
export function renderTshirtMatrixHtml(rows, visibleColumns, { orientation } = {}) {
  const m = tshirtMatrix(rows, visibleColumns);
  if (!m.rows.length) return '<p class="ws-log-empty">Nikdo si neobjednal tričko.</p>';
  const colTotal = (c) => m.rows.reduce((n, r) => n + (r.byColor[c] || 0), 0);
  const total = m.rows.reduce((n, r) => n + r.total, 0);
  const layout = printLayout([{ label: 'Velikost', values: m.rows.map((r) => r.size) },
    ...[...m.colors, 'Celkem'].map((label) => ({ label, min: COUNT_WIDTH }))], orientation);
  return `<table class="win-table print-matrix${layout.classes}"${layout.style} data-no-sort><thead><tr><th>Velikost</th>${m.colors.map((c, i) => `<th${layout.th(c, i + 1)}>${escapeHtml(c)}</th>`).join('')}<th>Celkem</th></tr></thead><tbody>`
    + m.rows.map((r) => `<tr><th>${escapeHtml(r.size)}</th>${m.colors.map((c) => cell(r.byColor[c])).join('')}<td class="print-num"><b>${r.total}</b></td></tr>`).join('')
    + `<tr class="print-total"><th>Celkem</th>${m.colors.map((c) => cell(colTotal(c))).join('')}<td class="print-num"><b>${total}</b></td></tr></tbody></table>`;
}
