import test from 'node:test';
import assert from 'node:assert/strict';
import { WORKSHOPS } from '../src/fields.js';
import {
  buildSystemCatalogSeed, splitWorkshopLabel, parseBlockLabel,
} from '../src/domain/catalog-seed.js';
import {
  normalizeCatalogValue, buildRowData, findUniqueViolation, makeColumnKey,
} from '../src/domain/catalog-values.js';

const bySlug = (slug) => buildSystemCatalogSeed().find((c) => c.slug === slug);

test('catalog-seed: rozdělení „Název - Lektor“ podle posledního „ - “', () => {
  assert.deepEqual(splitWorkshopLabel('Kniha - Proč je čtení důležité? - Sebastian Naumann'), {
    title: 'Kniha - Proč je čtení důležité?', lecturers: ['Sebastian Naumann'],
  });
  assert.deepEqual(splitWorkshopLabel('Bez lektora'), { title: 'Bez lektora', lecturers: [] });
});

test('catalog-seed: tři páry překlepů se sloučí do jednoho workshopu', () => {
  assert.equal(splitWorkshopLabel('Láska je více než jen pocit - A+T Malafovi').title, 'Láska je víc než jen pocit');
  assert.equal(splitWorkshopLabel('Od úzkosti k důvěřě. Jak přestat tlačit a začít dýchat. - Peter Čík').title, 'Od úzkosti k důvěře. Jak přestat tlačit a začít dýchat.');
  assert.equal(splitWorkshopLabel('Kniha - proč je čtení důležité - Sebastian Naumann').title, 'Kniha - Proč je čtení důležité?');
  const names = bySlug('workshops').rows.map((r) => r.data.name);
  assert.equal(new Set(names).size, names.length, 'názvy workshopů jsou unikátní');
  assert.ok(!names.includes('Láska je více než jen pocit'));
});

test('catalog-seed: „A+T Malafovi“ jsou dva lektoři', () => {
  assert.deepEqual(splitWorkshopLabel('Láska je víc než jen pocit - A+T Malafovi').lecturers, ['Malafovi (A)', 'Malafovi (T)']);
  const lecturers = bySlug('lecturers').rows.map((r) => r.data.name);
  assert.ok(lecturers.includes('Malafovi (A)') && lecturers.includes('Malafovi (T)'));
  assert.ok(!lecturers.includes('A+T Malafovi'));
});

test('catalog-seed: bloky, termíny a odkazy', () => {
  assert.deepEqual(parseBlockLabel('Pátek dopoledne 1. část (BLOK1)'), { code: 'BLOK1', day: 'Pátek', part: 'dopoledne 1. část' });
  assert.deepEqual(parseBlockLabel('Sobota odpoledne (BLOK5)'), { code: 'BLOK5', day: 'Sobota', part: 'odpoledne' });
  assert.equal(bySlug('blocks').rows.length, 9);
  const total = Object.values(WORKSHOPS).reduce((s, list) => s + list.length, 0);
  const terms = bySlug('workshop_terms').rows;
  assert.equal(terms.length, total, 'každá dnešní možnost = jeden termín');
  assert.ok(terms.every((t) => t.data.room === null && t.data.capacity === null), 'místnost a kapacita zůstávají prázdné');
  const pairs = terms.map((t) => `${t.data.block}|${t.data.workshop}`);
  assert.equal(new Set(pairs).size, pairs.length, 'v bloku je každý workshop jen jednou');
});

test('catalog-seed: tabulky se odkazují jen na dřív vložené tabulky', () => {
  const seen = new Set();
  for (const cat of buildSystemCatalogSeed()) {
    for (const c of cat.columns.filter((x) => x.type === 'link')) assert.ok(seen.has(c.link), `${cat.slug}.${c.key} → ${c.link}`);
    seen.add(cat.slug);
  }
});

test('catalog-seed: pokoje mají „Pro koho“ odvozené ze štítku', () => {
  const rooms = bySlug('rooms_accommodation').rows;
  assert.equal(rooms.find((r) => r.data.name === 'Ostrava-Zábřeh').data.audience, 'Jen ženy');
  assert.equal(rooms.find((r) => r.data.name === 'Ostrava-Svinov').data.audience, 'Jen muži');
  assert.equal(rooms.find((r) => r.data.name === 'Dětmarovice').data.audience, 'Rodiny');
  assert.equal(rooms.find((r) => r.data.name === 'Pokoj 01').data.audience, 'Kdokoli');
});

test('catalog-values: typy hodnot', () => {
  assert.deepEqual(normalizeCatalogValue({ type: 'number', label: 'Kapacita' }, '25'), { ok: true, value: 25 });
  assert.deepEqual(normalizeCatalogValue({ type: 'number', label: 'Kapacita' }, ''), { ok: true, value: null });
  assert.equal(normalizeCatalogValue({ type: 'number', label: 'Kapacita' }, 'abc').ok, false);
  assert.deepEqual(normalizeCatalogValue({ type: 'bool', label: 'X' }, 'Ano'), { ok: true, value: true });
  assert.deepEqual(normalizeCatalogValue({ type: 'select', label: 'Den', options: ['Pátek'] }, 'patek'), { ok: true, value: 'Pátek' });
  assert.equal(normalizeCatalogValue({ type: 'select', label: 'Den', options: ['Pátek'] }, 'Úterý').ok, false);
  assert.deepEqual(normalizeCatalogValue({ type: 'link', label: 'L', multi: true }, ['3', 3, 4]), { ok: true, value: [3, 4] });
  assert.equal(normalizeCatalogValue({ type: 'link', label: 'L' }, 'x').ok, false);
});

test('catalog-values: povinnost, částečná úprava a unikátnost', () => {
  const columns = [
    { key: 'name', label: 'Název', type: 'text', required: true },
    { key: 'cap', label: 'Kapacita', type: 'number' },
  ];
  assert.deepEqual(buildRowData(columns, { cap: '5' }).errors, ['Vyplňte „Název“.']);
  assert.deepEqual(buildRowData(columns, { cap: 7 }, { name: 'A', cap: 5 }).data, { name: 'A', cap: 7 });
  const others = [{ id: 1, data: { name: 'Učebna' } }];
  assert.deepEqual(findUniqueViolation([['name']], { name: 'UČEBNA' }, others), ['name']);
  assert.equal(findUniqueViolation([['name']], { name: 'Sál' }, others), null);
  assert.equal(makeColumnKey('Potřebuje plátno', ['name']), 'potrebuje_platno');
  assert.equal(makeColumnKey('Název', ['name', 'nazev']), 'nazev_2');
});
