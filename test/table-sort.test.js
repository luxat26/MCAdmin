import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseSortableNumber, sortIndexes } from '../public/js/admin/core/table-sort.js';

const order = (values, dir) => sortIndexes(values, dir).map((i) => values[i]);

test('Řazení tabulek – ID se řadí číselně (ne textově) vzestupně i sestupně', () => {
  const ids = ['#10', '#2', '#1', '#33'];
  assert.deepEqual(order(ids, 'asc'), ['#1', '#2', '#10', '#33']);
  assert.deepEqual(order(ids, 'desc'), ['#33', '#10', '#2', '#1']);
});

test('Řazení tabulek – česká a ISO data se řadí chronologicky', () => {
  assert.ok(parseSortableNumber('2. 3. 2026 10:00') > parseSortableNumber('25. 12. 2025 23:59'));
  assert.ok(parseSortableNumber('2026-11-23 13:02:54') > parseSortableNumber('2026-11-22 20:22:35'));
});

test('Řazení tabulek – text česky, prázdné hodnoty vždy na konci', () => {
  const names = ['Čech', '', 'Adam', 'Zdeněk', 'Cyril'];
  assert.deepEqual(order(names, 'asc'), ['Adam', 'Cyril', 'Čech', 'Zdeněk', '']);
  assert.deepEqual(order(names, 'desc'), ['Zdeněk', 'Čech', 'Cyril', 'Adam', '']);
});

test('Řazení tabulek – sloupec se smíšeným obsahem se řadí jako text (stabilně)', () => {
  assert.deepEqual(order(['b', '10', 'a', '2'], 'asc'), ['2', '10', 'a', 'b']);
});

test('Řazení tabulek – napojení: Registrace (serverové řazení) a pořadí polí jsou vyloučené', () => {
  const admin = fs.readFileSync('public/admin.html', 'utf8');
  const index = fs.readFileSync('public/index.html', 'utf8');
  assert.match(admin, /id="dataTable"\s+data-no-sort/);
  assert.match(index, /id="builderFieldsTable"\s+data-no-sort/);
  assert.match(fs.readFileSync('public/js/admin/core/index.js', 'utf8'), /import '\.\/table-sort\.js'/);
  assert.match(index, /table-sort\.js/);
});

test('Řazení tabulek – zástupná pomlčka „—“ se bere jako prázdná hodnota (na konec)', () => {
  assert.deepEqual(order(['—', '#3', '#1'], 'asc'), ['#1', '#3', '—']);
  assert.deepEqual(order(['—', '#3', '#1'], 'desc'), ['#3', '#1', '—']);
});
