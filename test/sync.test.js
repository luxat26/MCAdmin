import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesViewFilters } from '../src/sheets.js';

test('Synchronizace pohledů: matchesViewFilters()', async (t) => {
  const row1 = {
    id: 10,
    seq_id: 10,
    first_name: 'Simona',
    last_name: 'Konečná',
    gender: 'Žena',
    city: 'Brno',
    allergies: 'Celiakie, pyl',
    tshirt_size: 'M'
  };

  const row2 = {
    id: 11,
    seq_id: 11,
    first_name: 'Petr',
    last_name: 'Novák',
    gender: 'Muž',
    city: 'Praha',
    allergies: '',
    tshirt_size: 'XL'
  };

  await t.test('Filtruje podle jedné hodnoty sloupce', () => {
    assert.equal(matchesViewFilters(row1, { gender: { values: ['Žena'] } }), true);
    assert.equal(matchesViewFilters(row2, { gender: { values: ['Žena'] } }), false);
  });

  await t.test('Filtruje podle pole více povolených hodnot', () => {
    const filter = { city: { values: ['Brno', 'Ostrava'] } };
    assert.equal(matchesViewFilters(row1, filter), true);
    assert.equal(matchesViewFilters(row2, filter), false);
  });

  await t.test('Filtruje textovým vyhledáváním v konkrétním sloupci', () => {
    const filter = { allergies: { text: 'celiakie' } };
    assert.equal(matchesViewFilters(row1, filter), true);
    assert.equal(matchesViewFilters(row2, filter), false);
  });

  await t.test('Filtruje globálním hledáním q přes všechny sloupce', () => {
    assert.equal(matchesViewFilters(row1, {}, 'konecna'), true);
    assert.equal(matchesViewFilters(row2, {}, 'konecna'), false);
    assert.equal(matchesViewFilters(row2, {}, '11'), true);
  });

  await t.test('Kombinace více filtrů (AND logika)', () => {
    const combined = {
      gender: { values: ['Žena'] },
      city: { values: ['Brno'] },
    };
    assert.equal(matchesViewFilters(row1, combined), true);

    const nonMatching = {
      gender: { values: ['Žena'] },
      city: { values: ['Praha'] },
    };
    assert.equal(matchesViewFilters(row1, nonMatching), false);
  });
});
