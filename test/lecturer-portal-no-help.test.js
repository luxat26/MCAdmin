import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { buildDefaultLecturerPortalSchema } from '../src/domain/lecturer-portal-schema.js';
import { stripLecturerPortalHelp } from '../src/db/migrations-lecturer.js';

test('Výchozí schéma portálu nemá vysvětlující nápovědy (ticket #26)', () => {
  for (const field of buildDefaultLecturerPortalSchema().fields) {
    assert.deepEqual(field.help, { cs: '', en: '' }, `${field.entity}.${field.key} má nápovědu`);
  }
});

test('Migrace 023 smaže nápovědy v uložených schématech, zbytek nechá (ticket #26)', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT)');
  const field = (key, help) => ({ entity: 'workshop', key, label: { cs: key, en: key }, help, placeholder: { cs: 'např.', en: 'e.g.' } });
  const schema = { isOpen: false, fields: [field('name', { cs: 'Nápověda', en: 'Hint' }), field('note', { cs: '', en: '' })] };
  const insert = db.prepare('INSERT INTO kv (key, value) VALUES (?, ?)');
  insert.run('lecturer_portal_schema', JSON.stringify(schema));
  insert.run('lecturer_portal_schema:2', JSON.stringify(schema));
  insert.run('lecturer_portal_schema:3', 'not json');
  insert.run('payment_settings', JSON.stringify({ help: 'keep' }));

  stripLecturerPortalHelp(db);

  const read = (key) => db.prepare('SELECT value FROM kv WHERE key = ?').get(key).value;
  for (const key of ['lecturer_portal_schema', 'lecturer_portal_schema:2']) {
    const saved = JSON.parse(read(key));
    assert.equal(saved.isOpen, false);
    assert.deepEqual(saved.fields.map((f) => f.help), [{ cs: '', en: '' }, { cs: '', en: '' }]);
    assert.deepEqual(saved.fields[0].placeholder, { cs: 'např.', en: 'e.g.' });
    assert.deepEqual(saved.fields[0].label, { cs: 'name', en: 'name' });
  }
  assert.equal(read('lecturer_portal_schema:3'), 'not json');
  assert.equal(read('payment_settings'), JSON.stringify({ help: 'keep' }));
});

test('Přepínač jazyka na /lektori ukazuje jen CZ a ENG (ticket #26)', () => {
  const html = readFileSync(new URL('../public/lecturer.html', import.meta.url), 'utf8');
  assert.match(html, /id="lecLangCsBtn" data-lang="cs">CZ</);
  assert.match(html, /id="lecLangEnBtn" data-lang="en">ENG</);
});
