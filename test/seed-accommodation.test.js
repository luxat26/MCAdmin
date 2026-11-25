import test from 'node:test';
import assert from 'node:assert/strict';
import { generateSeedPeople } from '../src/services/seed.service.js';
import { ACCOMMODATION_CONFIG } from '../src/fields.js';
import { checkAccommodationBedChoice } from '../src/domain/catalog-options.js';

test('Seed: každé lůžko existuje v ACCOMMODATION_CONFIG a omezená lůžka se neopakují', () => {
  const people = generateSeedPeople(500);
  assert.equal(people.length, 500);

  const orphans = [];
  const taken = new Set();
  for (const p of people) {
    assert.ok(p.accommodation_house, 'Každý účastník má ubytovací objekt');
    const check = checkAccommodationBedChoice(ACCOMMODATION_CONFIG, p.accommodation_house, p.accommodation_bed);
    if (!check.ok) orphans.push(`${p.accommodation_house} / ${p.accommodation_bed}`);
    if (check.ok && !check.unlimited) {
      const key = `${p.accommodation_house}|${p.accommodation_bed}`.toLowerCase();
      assert.ok(!taken.has(key), `Lůžko ${key} je obsazeno dvakrát`);
      taken.add(key);
    }
  }
  assert.deepEqual(orphans, [], 'Seed nesmí generovat lůžka mimo konfiguraci ubytování');
});

test('Seed: ženy nespí v pokojích „POUZE MUŽI“ a muži v „Sbory - ženy“', () => {
  for (const p of generateSeedPeople(500)) {
    if (p.gender === 'Žena') assert.ok(!p.accommodation_bed.startsWith('Ostrava-Svinov'), p.accommodation_bed);
    if (p.gender === 'Muž') assert.notEqual(p.accommodation_house, 'Sbory - ženy');
  }
});
