import test from 'node:test';
import assert from 'node:assert/strict';
import { db, getForm, updateForm } from '../src/db.js';
import { WEEKDAYS, normalizeEventDates, eventDays, dayRank } from '../src/domain/edition-days.js';
import { buildProgramSchedule } from '../src/domain/workshop-logistics.js';
import { buildPublicProgram } from '../src/domain/public-program.js';
import { buildSystemCatalogSeed } from '../src/domain/catalog-seed.js';

test('#198: normalizeEventDates – prázdné, platné a chybné rozsahy', () => {
  assert.deepEqual(normalizeEventDates('', ''), { eventStart: '', eventEnd: '' });
  assert.deepEqual(normalizeEventDates(' 2027-03-25 ', '2027-03-29'), { eventStart: '2027-03-25', eventEnd: '2027-03-29' });
  assert.deepEqual(normalizeEventDates('2027-03-25', ''), { eventStart: '2027-03-25', eventEnd: '2027-03-25' });
  assert.throws(() => normalizeEventDates('', '2027-03-29'), /začátek/i);
  assert.throws(() => normalizeEventDates('2027-02-30', '2027-03-01'), /datum/i);
  assert.throws(() => normalizeEventDates('25.3.2027', '2027-03-29'), /datum/i);
  assert.throws(() => normalizeEventDates('2027-03-29', '2027-03-25'), /konec/i);
  assert.throws(() => normalizeEventDates('2027-03-01', '2027-03-08'), /7 dní/);
});

test('#198: eventDays mapuje MC2027 na Čt–Po', () => {
  assert.deepEqual(eventDays('2027-03-25', '2027-03-29'), [
    { date: '2027-03-25', day: 'Čtvrtek' },
    { date: '2027-03-26', day: 'Pátek' },
    { date: '2027-03-27', day: 'Sobota' },
    { date: '2027-03-28', day: 'Neděle' },
    { date: '2027-03-29', day: 'Pondělí' },
  ]);
  assert.deepEqual(eventDays('', ''), []);
  assert.equal(WEEKDAYS.length, 7);
});

test('#198: dayRank řadí podle začátku akce, bez dat od pondělí', () => {
  const order = (start) => ['Pondělí', 'Neděle', 'Čtvrtek', 'Sobota', 'Pátek', 'neznámý']
    .sort((a, b) => dayRank(a, start) - dayRank(b, start));
  assert.deepEqual(order('2027-03-25'), ['Čtvrtek', 'Pátek', 'Sobota', 'Neděle', 'Pondělí', 'neznámý']);
  assert.deepEqual(order(''), ['Pondělí', 'Čtvrtek', 'Pátek', 'Sobota', 'Neděle', 'neznámý']);
  assert.equal(dayRank('  pátek ', ''), dayRank('Pátek', ''), 'bez ohledu na velikost písmen a mezery');
});

test('#198: rozpis místností a /api/program řadí pondělí za neděli podle začátku akce', () => {
  const catalogs = {
    blocks: { rows: [
      { id: 1, data: { code: 'B9', day: 'Pondělí' } },
      { id: 2, data: { code: 'B1', day: 'Čtvrtek' } },
      { id: 3, data: { code: 'B5', day: 'Neděle' } },
    ] },
    workshops: { rows: [{ id: 7, data: { name: 'W' } }] },
    workshop_terms: { rows: [1, 2, 3].map((block) => ({ id: 20 + block, data: { block, workshop: 7 } })) },
  };
  const schedule = buildProgramSchedule(catalogs, {}, { eventStart: '2027-03-25' });
  assert.deepEqual(schedule.days, ['Čtvrtek', 'Neděle', 'Pondělí']);
  const [ws] = buildPublicProgram(catalogs, { eventStart: '2027-03-25' }).workshops;
  assert.deepEqual(ws.terms.map((t) => t.day), ['Čtvrtek', 'Neděle', 'Pondělí']);
});

test('#198: seed i migrace nabízí ve sloupci Den všech 7 dnů', () => {
  const blocks = buildSystemCatalogSeed().find((c) => c.slug === 'blocks');
  assert.deepEqual(blocks.columns.find((c) => c.key === 'day').options, WEEKDAYS);
  const rows = db.prepare(`
    SELECT cc.options FROM catalog_columns cc JOIN catalogs c ON c.id = cc.catalog_id
    WHERE c.slug = 'blocks' AND cc.key = 'day'
  `).all();
  assert.ok(rows.length > 0);
  for (const r of rows) {
    const options = JSON.parse(r.options);
    for (const day of WEEKDAYS) assert.ok(options.includes(day), `chybí ${day}`);
  }
});

test('#198: updateForm ukládá a validuje data akce', () => {
  const before = getForm(1);
  try {
    const saved = updateForm(1, { eventStart: '2027-03-25', eventEnd: '2027-03-29' });
    assert.equal(saved.event_start, '2027-03-25');
    assert.equal(saved.event_end, '2027-03-29');
    assert.throws(() => updateForm(1, { eventStart: '2027-03-29', eventEnd: '2027-03-25' }), /konec/i);
    assert.equal(getForm(1).event_start, '2027-03-25', 'chybný zápis nic nezmění');
    const untouched = updateForm(1, { title: before.title });
    assert.equal(untouched.event_start, '2027-03-25', 'bez dat v patchi zůstávají');
  } finally {
    updateForm(1, { eventStart: before.event_start || '', eventEnd: before.event_end || '' });
  }
});
