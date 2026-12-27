import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { adminState } from '../public/js/admin/core/index.js';
import {
  selectCatalog, selectCatalogRow, editSelectedCatalogRow, onCatalogSearchInput, onCatalogArchivedToggle
} from '../public/js/admin/windows/catalogs.js';
import { pickerInputHtml } from '../public/js/admin/windows/catalog-pickers.js';

// #416: na dotyku nejde dvojklik, editor vybraného řádku otevře tlačítko „✏️ Upravit“ v liště.
const column = { key: 'name', label: 'Název', type: 'text', required: true };
const DIETS = { id: 901, slug: 'diets', name: 'Strava', isSystem: true, columns: [column], rows: [
  { id: 1, data: { name: 'Vegan' } }, { id: 2, data: { name: 'Bez lepku' } }, { id: 3, data: { name: 'Stará' }, archived: true }
] };
const EMPTY = { id: 902, slug: 'custom', name: 'Vlastní', columns: [column], rows: [] };

/** Minimal DOM whose grid parses the rendered rows, and a fetch answering catalog details. */
function setup(t, permissions) {
  const realFetch = globalThis.fetch;
  const elements = new Map();
  const make = () => ({
    value: '', textContent: '', innerHTML: '', disabled: false, dataset: {}, style: {},
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    setAttribute() {}, appendChild() {}, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], focus() {}, remove() {}
  });
  const el = (id) => {
    if (!elements.has(id)) elements.set(id, make());
    return elements.get(id);
  };
  const grid = make();
  let rows = [];
  Object.defineProperty(grid, 'innerHTML', { set(html) {
    rows = [...html.matchAll(/<tr data-row-id="([^"]+)"[^>]*class="([^"]*)"/g)].map(([, rowId, cls]) => {
      const row = { dataset: { rowId }, selected: cls.split(' ').includes('selected') };
      row.classList = { toggle: (_name, on) => { row.selected = on; } };
      return row;
    });
  } });
  grid.querySelectorAll = () => rows;
  elements.set('catalogsGrid', grid);
  globalThis.document = {
    body: make(), createElement: make, getElementById: el, querySelectorAll: () => [],
    querySelector: (sel) => (sel === '#catalogsGrid tr.selected' ? rows.find((r) => r.selected) || null : null)
  };
  globalThis.window = {};
  globalThis.fetch = async (url) => {
    const detail = [DIETS, EMPTY].find((d) => String(url).includes(`/catalogs/${d.id}?`));
    return { ok: true, status: 200, json: async () => detail || [] };
  };
  Object.assign(adminState, { currentUser: { status: 'active', permissions }, currentFormId: 1, currentEditionFormId: 1, adminForms: [{ id: 1, title: 'A' }] });
  t.after(() => {
    globalThis.fetch = realFetch;
    delete globalThis.document;
    delete globalThis.window;
  });
  return { button: el('catalogEditRowBtn'), title: el('catalogDialogTitle') };
}

const nextTick = () => new Promise((resolve) => setTimeout(resolve, 10));

test('#416: Upravit je aktivní jen s vybraným viditelným řádkem a otevře jeho editor', async (t) => {
  const { button, title } = setup(t, { canCatalogs: true });
  await selectCatalog(DIETS.id);
  assert.equal(button.style.display, '');
  assert.equal(button.disabled, true, 'bez výběru');
  editSelectedCatalogRow();
  await nextTick();
  assert.equal(title.textContent, '', 'bez výběru se neotevře ani prázdný nový záznam');

  selectCatalogRow(2);
  assert.equal(button.disabled, false);
  onCatalogSearchInput('vegan');
  assert.equal(button.disabled, true, 'vybraný řádek schovalo hledání');
  onCatalogSearchInput('');
  assert.equal(button.disabled, false);
  editSelectedCatalogRow();
  await nextTick();
  assert.equal(title.textContent, 'Upravit záznam – Strava');

  onCatalogArchivedToggle(true);
  selectCatalogRow(3);
  assert.equal(button.disabled, false, 'archivovaný řádek jde otevřít stejně jako dvojklikem');
  onCatalogArchivedToggle(false);
  assert.equal(button.disabled, true);

  await selectCatalog(EMPTY.id);
  assert.equal(button.disabled, true, 'jiná tabulka výběr zruší');
});

test('#416: bez práva zápisu do číselníků je Upravit skryté, neaktivní a nic neotevře', async (t) => {
  const { button, title } = setup(t, { accessAdmin: true });
  await selectCatalog(DIETS.id);
  selectCatalogRow(1);
  assert.equal(button.style.display, 'none');
  assert.equal(button.disabled, true);
  editSelectedCatalogRow();
  await nextTick();
  assert.equal(title.textContent, '');
});

test('#416: tlačítko je v liště za Novým záznamem a mřížka jídel má posuvný obal', () => {
  const html = fs.readFileSync('public/admin.html', 'utf8');
  assert.match(html, /id="catalogNewRowBtn"[^\n]*\n\s*<button type="button" class="win-btn" id="catalogEditRowBtn" onclick="editSelectedCatalogRow\(\)" disabled>/);
  const meals = pickerInputHtml({ key: 'meals', type: 'text', locked: true }, '', 'm', 'data-k="meals"');
  assert.match(meals, /^<div class="catalog-meal-scroll"><table class="catalog-meal-grid/);
});
