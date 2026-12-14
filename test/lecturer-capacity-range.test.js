// Lektorský portál: požadovaná kapacita jako posuvník se dvěma jezdci (log. zastávky 5–500).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  CAPACITY_STOPS as SERVER_STOPS, buildDefaultLecturerPortalSchema, validateLecturerPortalAnswer, validateLecturerPortalSchema,
} from '../src/domain/lecturer-portal-schema.js';
import {
  CAPACITY_STOPS, formatCapacity, parseCapacity, readCapacityFromDom, renderCapacityControl, serializeCapacity, syncCapacityInput,
} from '../public/js/lecturer/capacity-range.js';
import { fieldValueFromCatalog, fieldValueToCatalog, renderPortalField } from '../public/js/lecturer/schema-fields.js';

const schema = buildDefaultLecturerPortalSchema();
const field = schema.fields.find((f) => f.entity === 'workshop' && f.key === 'desired_capacity');

test('zastávky posuvníku jsou stejné na klientu i serveru', () => {
  assert.deepEqual(CAPACITY_STOPS, [5, 10, 15, 20, 30, 50, 100, 200, 500]);
  assert.deepEqual(SERVER_STOPS, CAPACITY_STOPS);
});

test('schéma: kapacita je typ capacity, i ve schématu uloženém dřív jako text', () => {
  assert.equal(field.type, 'capacity');
  const legacy = structuredClone(schema);
  Object.assign(legacy.fields.find((f) => f.key === 'desired_capacity'), { type: 'text', maxLength: 500 });
  const res = validateLecturerPortalSchema(legacy);
  assert.equal(res.valid, true, res.errors.join('; '));
  assert.equal(res.data.fields.find((f) => f.key === 'desired_capacity').type, 'capacity');
  assert.match(fs.readFileSync('public/js/form/lecturer-portal-studio.js', 'utf8'), /capacity: '/);
});

test('server přijme jen rozsah ze zastávek a uloží ho jednotně', () => {
  const check = (v) => validateLecturerPortalAnswer({ schema, entity: 'workshop', input: { name: 'WS', desired_capacity: v }, isPartial: true });
  assert.equal(check('10-30').data.desired_capacity, '10–30');
  assert.equal(check('20').data.desired_capacity, '20');
  assert.equal(check('').data.desired_capacity, '');
  for (const bad of ['7–30', '50–10', 'hodně lidí', '10–1000']) assert.equal(check(bad).valid, false, bad);
});

test('klient: převod textu ↔ jezdce; starý volný text zůstane, dokud lektor neposune jezdce', () => {
  assert.deepEqual(parseCapacity('10–30'), { min: 1, max: 4 });
  assert.deepEqual(parseCapacity('20'), { min: 3, max: 3 });
  assert.equal(parseCapacity(''), null);
  for (const old of ['25–30 osob', 'neomezeně', 'max 12', '50–10']) {
    assert.deepEqual(parseCapacity(old), { legacy: old });
    // Nedotčený starý text se do payloadu nepošle (částečná úprava ho na serveru ponechá).
    assert.equal(fieldValueToCatalog(field, fieldValueFromCatalog(field, old)), undefined);
    assert.equal(JSON.stringify({ desired_capacity: fieldValueToCatalog(field, fieldValueFromCatalog(field, old)) }), '{}');
  }
  assert.equal(serializeCapacity({ min: 1, max: 4 }), '10–30');
  assert.equal(serializeCapacity({ min: 3, max: 3 }), '20');
  assert.equal(serializeCapacity(null), '');
  assert.equal(formatCapacity({ min: 0, max: 8 }, 'en'), '5–500 people');
  assert.equal(fieldValueToCatalog(field, fieldValueFromCatalog(field, '15–50')), '15–50');
  // Koncept z doby před posuvníkem (řetězec) se vykreslí bez „undefined“.
  const html = renderPortalField(field, '25–30 osob', { id: 'old', errKey: 'x', lang: 'cs' });
  assert.doesNotMatch(html, /undefined/);
  assert.match(html, /Původně zadáno: 25–30 osob/);
  assert.match(html, /data-cap-set="0"/);
});

test('klient: dva posuvníky, nezadaná kapacita se neuloží, jezdci se nepřekříží', () => {
  const html = renderPortalField(field, null, { id: 'cap', errKey: 'workshops.0.desired_capacity', lang: 'cs' });
  assert.equal((html.match(/type="range"/g) || []).length, 2);
  assert.match(html, /max="8"/);
  // Nezadaná kapacita: celá dráha šedá (bez výplně mezi jezdci).
  assert.match(html, /id="cap-fill"[^>]*hidden/);
  const setHtml = renderPortalField(field, '10–30', { id: 'c2', errKey: 'x', lang: 'cs' });
  assert.match(setHtml, /id="c2-fill"(?![^>]*hidden)[^>]*left:calc\(11px \+ \(100% - 22px\) \* 1 \/ 8\);right:calc\(11px \+ \(100% - 22px\) \* 4 \/ 8\)/);

  const inputs = {
    min: { value: '0', id: 'cap-min', getAttribute: (a) => ({ 'data-cap-of': 'cap', 'data-cap-side': 'min' })[a] },
    max: { value: '8', id: 'cap-max', getAttribute: (a) => ({ 'data-cap-of': 'cap', 'data-cap-side': 'max' })[a] },
  };
  const box = { dataset: { capSet: '0' } };
  const label = { textContent: '' };
  const fill = { hidden: true, style: {} };
  const doc = { getElementById: (id) => ({ 'cap-min': inputs.min, 'cap-max': inputs.max, cap: box, 'cap-label': label, 'cap-fill': fill })[id] || null };
  assert.equal(readCapacityFromDom('cap', doc), null);

  inputs.min.value = '6';
  inputs.max.value = '4';
  syncCapacityInput(inputs.min, doc, 'cs');
  assert.equal(inputs.max.value, '6', 'horní jezdec se posune s dolním');
  assert.deepEqual(readCapacityFromDom('cap', doc), { min: 6, max: 6 });
  assert.equal(label.textContent, '100 osob');
  assert.equal(fill.hidden, false, 'po posunutí se úsek mezi jezdci vybarví');
  assert.equal(fill.style.left, 'calc(11px + (100% - 22px) * 6 / 8)');
  assert.equal(fill.style.right, 'calc(11px + (100% - 22px) * 2 / 8)');

  // Oba jezdce na 500: dolní je navrchu, aby šel chytit.
  inputs.min.value = '8';
  inputs.max.value = '8';
  syncCapacityInput(inputs.min, doc, 'cs');
  assert.equal(box.dataset.capTop, 'min');

  // Starý text bez posunutí jezdce zůstane zachovaný i po přečtení z DOM.
  const legacyDoc = { getElementById: (id) => ({ 'l-min': inputs.min, 'l-max': inputs.max, l: { dataset: { capSet: '0', capLegacy: 'neomezeně' } } })[id] || null };
  assert.deepEqual(readCapacityFromDom('l', legacyDoc), { legacy: 'neomezeně' });
});
