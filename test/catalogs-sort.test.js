import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { sortCatalogRows, nextCatalogSort, catalogSortIndicator, OCCUPANCY_SORT_KEY } from '../public/js/admin/windows/catalog-sort.js';

const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

const lecturers = {
  id: 2,
  columns: [{ key: 'name', label: 'Jméno', type: 'text', required: true }],
  rows: [
    { id: 21, data: { name: 'Žofie Nová' } },
    { id: 22, data: { name: 'Čeněk Malý' } },
    { id: 23, data: { name: 'Adam Bílý' } },
    { id: 24, data: { name: 'Cyril Hora' } },
    { id: 25, data: { name: '' } }
  ]
};
const workshops = {
  id: 3,
  columns: [
    { key: 'name', label: 'Název', type: 'text', required: true },
    { key: 'lecturers', label: 'Lektoři', type: 'link', linkCatalogId: 2, multi: true },
    { key: 'capacity', label: 'Kapacita', type: 'number' },
    { key: 'paid', label: 'Placený', type: 'bool' }
  ],
  rows: [
    { id: 31, data: { name: 'Workshop 10', lecturers: [21], capacity: 9, paid: true } },
    { id: 32, data: { name: 'Workshop 2', lecturers: [23, 21], capacity: 100, paid: false } },
    { id: 33, data: { name: 'workshop 1', lecturers: [], capacity: null, paid: true } },
    { id: 34, data: { name: 'Workshop 3', lecturers: [22], capacity: 25 } }
  ]
};
const all = new Map([lecturers, workshops].map((d) => [d.id, d]));
const lookup = (id) => all.get(Number(id)) || null;
const ids = (rows) => rows.map((r) => r.id);
const sortBy = (detail, key, dir, extra) => ids(sortCatalogRows(detail, detail.rows, { key, dir }, lookup, extra));

test('Číselníky řazení – text česky podle abecedy (Č za C), prázdné vždy na konci', () => {
  assert.deepEqual(sortBy(lecturers, 'name', 'asc'), [23, 24, 22, 21, 25]);
  assert.deepEqual(sortBy(lecturers, 'name', 'desc'), [21, 22, 24, 23, 25]);
  assert.deepEqual(sortBy(workshops, 'name', 'asc'), [33, 32, 34, 31], 'čísla v textu přirozeně, bez ohledu na velikost písmen');
});

test('Číselníky řazení – čísla numericky, prázdné na konci', () => {
  assert.deepEqual(sortBy(workshops, 'capacity', 'asc'), [31, 34, 32, 33]);
  assert.deepEqual(sortBy(workshops, 'capacity', 'desc'), [32, 34, 31, 33]);
});

test('Číselníky řazení – ano/ne: vzestupně nejdřív ano, chybějící hodnota = ne', () => {
  assert.deepEqual(sortBy(workshops, 'paid', 'asc'), [31, 33, 32, 34]);
  assert.deepEqual(sortBy(workshops, 'paid', 'desc'), [32, 34, 31, 33]);
});

test('Číselníky řazení – odkazy podle jmen odkazovaných řádků, ne podle ID', () => {
  // 32 → „Adam Bílý, Žofie Nová“, 34 → „Čeněk Malý“, 31 → „Žofie Nová“, 33 → bez lektora
  assert.deepEqual(sortBy(workshops, 'lecturers', 'asc'), [32, 34, 31, 33]);
  assert.deepEqual(sortBy(workshops, 'lecturers', 'desc'), [31, 34, 32, 33]);
});

test('Číselníky řazení – počítaný sloupec Obsazeno podle počtu', () => {
  const occupancy = { 31: 5, 32: 0, 33: 12 };
  assert.deepEqual(sortBy(workshops, OCCUPANCY_SORT_KEY, 'asc', occupancy), [32, 34, 31, 33]);
  assert.deepEqual(sortBy(workshops, OCCUPANCY_SORT_KEY, 'desc', occupancy), [33, 31, 32, 34]);
});

test('Číselníky řazení – bez řazení / neznámý sloupec zachová pořadí sort_order a nemutuje vstup', () => {
  const before = ids(workshops.rows);
  assert.deepEqual(ids(sortCatalogRows(workshops, workshops.rows, null, lookup)), before);
  assert.deepEqual(sortBy(workshops, 'missing', 'asc'), before);
  sortBy(workshops, 'name', 'desc');
  assert.deepEqual(ids(workshops.rows), before);
});

test('Číselníky řazení – klik na hlavičku: vzestupně → sestupně → vzestupně, jiný sloupec znovu vzestupně', () => {
  assert.deepEqual(nextCatalogSort(null, 'name'), { key: 'name', dir: 'asc' });
  assert.deepEqual(nextCatalogSort({ key: 'name', dir: 'asc' }, 'name'), { key: 'name', dir: 'desc' });
  assert.deepEqual(nextCatalogSort({ key: 'name', dir: 'desc' }, 'name'), { key: 'name', dir: 'asc' });
  assert.deepEqual(nextCatalogSort({ key: 'name', dir: 'desc' }, 'capacity'), { key: 'capacity', dir: 'asc' });
  assert.equal(catalogSortIndicator({ key: 'name', dir: 'asc' }, 'name'), '<span class="sort-ind"> ▲</span>');
  assert.equal(catalogSortIndicator({ key: 'name', dir: 'desc' }, 'name'), '<span class="sort-ind"> ▼</span>');
  assert.equal(catalogSortIndicator({ key: 'name', dir: 'asc' }, 'capacity'), '');
  assert.equal(catalogSortIndicator(null, 'name'), '');
});

test('Číselníky řazení – napojení: řazení per tabulka ve stavu okna, hlavičky s data-sort-key, globální řazení vypnuté', () => {
  const src = read('public/js/admin/windows/catalogs.js');
  assert.match(src, /sorts: new Map\(\)/, 'stav řazení se pamatuje zvlášť pro každou tabulku');
  assert.match(src, /sortCatalogRows\(/);
  assert.match(src, /data-sort-key=/);
  assert.ok(src.split('\n').length <= 600, 'catalogs.js musí mít max 600 řádků');
  assert.match(read('public/admin.html'), /id="catalogsGrid" data-no-sort/, 'překreslení přes innerHTML – globální DOM řazení zůstává vypnuté');
});
