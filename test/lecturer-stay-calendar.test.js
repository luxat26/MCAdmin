import test from 'node:test';
import assert from 'node:assert/strict';
import { db, tx, getCurrentEditionFormId } from '../src/db.js';
import {
  buildDefaultLecturerPortalSchema,
  validateLecturerPortalSchema,
  validateLecturerPortalAnswer,
  CATALOG_TYPES_BY_FIELD_TYPE,
} from '../src/domain/lecturer-portal-schema.js';
import { serializeStay, parseStay, formatStay } from '../public/js/lecturer/stay-range.js';
import {
  emptyFieldValue,
  fieldValueFromCatalog,
  fieldValueToCatalog,
  validateFieldValue,
  formatFieldForSummary,
  renderPortalField,
  readFieldFromDom,
} from '../public/js/lecturer/schema-fields.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const findField = (schema, entity, key) => schema.fields.find((f) => f.entity === entity && f.key === key);

const stayField = (extra = {}) => ({
  ...findField(buildDefaultLecturerPortalSchema(), 'lecturer', 'stay_duration'),
  minDate: '2027-03-25', maxDate: '2027-03-29', ...extra,
});

test('Doména: typ pole „stay“ pro dobu pobytu lektora', async (t) => {
  await t.test('výchozí schéma má u lecturer.stay_duration typ stay napojený na textový sloupec', () => {
    assert.equal(findField(buildDefaultLecturerPortalSchema(), 'lecturer', 'stay_duration').type, 'stay');
    assert.ok(CATALOG_TYPES_BY_FIELD_TYPE.stay.includes('text'));
  });

  await t.test('uložené schéma s textovou dobou pobytu se při čtení převede na stay (úpravy zůstanou)', () => {
    const stored = buildDefaultLecturerPortalSchema();
    const field = findField(stored, 'lecturer', 'stay_duration');
    field.type = 'text';
    field.label = { cs: 'Kdy přijedete?', en: 'When do you arrive?' };
    field.required = true;
    const result = validateLecturerPortalSchema(stored);
    assert.equal(result.valid, true, result.errors.join(' '));
    const upgraded = findField(result.data, 'lecturer', 'stay_duration');
    assert.equal(upgraded.type, 'stay');
    assert.equal(upgraded.label.cs, 'Kdy přijedete?');
    assert.equal(upgraded.required, true);

    const odd = buildDefaultLecturerPortalSchema();
    Object.assign(findField(odd, 'lecturer', 'stay_duration'), { type: 'slots', options: [{ value: 'Pátek' }] });
    const oddResult = validateLecturerPortalSchema(odd);
    assert.equal(oddResult.valid, true, oddResult.errors.join(' '));
    assert.equal(findField(oddResult.data, 'lecturer', 'stay_duration').type, 'stay');
  });

  await t.test('typ stay patří jen ke sloupci lecturer.stay_duration', () => {
    const schema = buildDefaultLecturerPortalSchema();
    findField(schema, 'lecturer', 'note').type = 'stay';
    const result = validateLecturerPortalSchema(schema);
    assert.equal(result.valid, false);
    assert.match(result.errors.join(' '), /stay_duration/);
  });

  await t.test('server přijme hodnotu pobytu jako text', () => {
    const result = validateLecturerPortalAnswer({
      schema: buildDefaultLecturerPortalSchema(), entity: 'lecturer',
      input: { name: 'Jan', stay_duration: 'čt 25. 3. 2027 večer – ne 28. 3. 2027 odpoledne' },
    });
    assert.equal(result.valid, true);
    assert.equal(result.data.stay_duration, 'čt 25. 3. 2027 večer – ne 28. 3. 2027 odpoledne');
  });
});

test('Klient: kalendář příjezdu a odjezdu', async (t) => {
  const full = { from: '2027-03-25', fromPart: 'večer', to: '2027-03-28', toPart: 'odpoledne', legacy: '' };
  const stored = 'čt 25. 3. 2027 večer – ne 28. 3. 2027 odpoledne';

  await t.test('serializace do čitelného českého textu a zpět', () => {
    assert.equal(serializeStay(full), stored);
    assert.deepEqual(parseStay(stored), full);
    assert.equal(serializeStay({ from: '2027-03-26', to: '2027-03-26' }), 'pá 26. 3. 2027 – pá 26. 3. 2027');
    assert.deepEqual(parseStay('pá 26. 3. 2027 – pá 26. 3. 2027'), { from: '2027-03-26', fromPart: '', to: '2027-03-26', toPart: '', legacy: '' });
  });

  await t.test('starý volný text zůstane jako „Původně zadáno“ a bez nového výběru se zachová', () => {
    const legacy = parseStay('Pátek večer – Neděle odpoledne');
    assert.deepEqual(legacy, { from: '', fromPart: '', to: '', toPart: '', legacy: 'Pátek večer – Neděle odpoledne' });
    assert.equal(serializeStay(legacy), 'Pátek večer – Neděle odpoledne');
    assert.equal(serializeStay({ ...legacy, from: '2027-03-25', to: '2027-03-26' }), 'čt 25. 3. 2027 – pá 26. 3. 2027');
  });

  await t.test('anglické shrnutí', () => {
    assert.equal(formatStay(full, 'en'), 'Thu 25 Mar 2027 evening – Sun 28 Mar 2027 afternoon');
    assert.equal(formatStay(full, 'cs'), stored);
  });

  await t.test('napojení na pole portálu: prázdná hodnota, načtení, payload a shrnutí', () => {
    const field = stayField();
    assert.deepEqual(emptyFieldValue(field), { from: '', fromPart: '', to: '', toPart: '', legacy: '' });
    assert.deepEqual(fieldValueFromCatalog(field, stored), full);
    assert.equal(fieldValueToCatalog(field, full), stored);
    assert.equal(formatFieldForSummary(field, full, 'cs'), stored);
  });

  await t.test('validace: obě data, pořadí a rozsah akce', () => {
    const field = stayField();
    assert.equal(validateFieldValue(field, full, 'cs'), '');
    assert.match(validateFieldValue(field, { ...full, to: '' }, 'cs'), /příjezd i odjezd/);
    assert.match(validateFieldValue(field, { ...full, from: '2027-03-28', to: '2027-03-25' }, 'cs'), /dřív než příjezd/);
    assert.match(validateFieldValue(field, { ...full, from: '2027-03-27', fromPart: 'večer', to: '2027-03-27', toPart: 'dopoledne' }, 'cs'), /dřív než příjezd/);
    assert.match(validateFieldValue(field, { ...full, to: '2027-03-30' }, 'cs'), /25\. 3\. 2027 – 29\. 3\. 2027/);
    assert.match(validateFieldValue(field, { ...full, to: '' }, 'en'), /arrival and departure/);
    assert.match(validateFieldValue(field, { ...full, to: '2027-03-30' }, 'en'), /25 Mar 2027 – 29 Mar 2027/);
    assert.equal(validateFieldValue(stayField({ minDate: '', maxDate: '' }), { ...full, to: '2027-04-02' }, 'cs'), '');
    assert.match(validateFieldValue(stayField({ required: true }), emptyFieldValue(field), 'cs'), /Vyplňte/);
    assert.equal(validateFieldValue(field, parseStay('Pátek – Neděle'), 'cs'), '');
  });

  await t.test('vykreslení: 2× výběr jen ze dnů akce, části dne a skrytý původní text', () => {
    const html = renderPortalField(stayField(), parseStay('Pátek <b>večer</b>'), { id: 'lec-lecturer-stay_duration', errKey: 'lecturer.stay_duration', lang: 'cs' });
    assert.doesNotMatch(html, /type="date"/);
    const from = /<select class="field-select" id="lec-lecturer-stay_duration-from">(.*?)<\/select>/.exec(html)?.[1] || '';
    assert.deepEqual([...from.matchAll(/value="(\d{4}-\d{2}-\d{2})"/g)].map((m) => m[1]), ['2027-03-25', '2027-03-26', '2027-03-27', '2027-03-28', '2027-03-29']);
    assert.match(from, /<option value="2027-03-25">čt 25\. 3\. 2027<\/option>/);
    assert.match(html, /id="lec-lecturer-stay_duration-to">/);
    const picked = renderPortalField(stayField(), { ...emptyFieldValue(stayField()), from: '2027-03-26' }, { id: 's', errKey: 'lecturer.stay_duration', lang: 'cs' });
    assert.match(picked, /<option value="2027-03-26" selected>/);
    assert.match(html, /Příjezd/);
    assert.match(html, /Odjezd/);
    assert.match(html, /<option value="dopoledne">dopoledne<\/option>/);
    assert.match(html, /aria-label="Část dne příjezdu"/);
    assert.match(html, /Původně zadáno: Pátek &lt;b&gt;večer&lt;\/b&gt;/);
    assert.ok(!html.includes('<b>večer</b>'));

    const en = renderPortalField(stayField({ minDate: '', maxDate: '' }), emptyFieldValue(stayField()), { id: 'x', errKey: 'lecturer.stay_duration', lang: 'en' });
    assert.match(en, /Arrival/);
    assert.match(en, /<option value="večer">evening<\/option>/);
    assert.equal((en.match(/type="date"/g) || []).length, 2, 'bez dat akce zůstane kalendář');
  });

  await t.test('čtení hodnoty z DOM', () => {
    const els = {
      'f-from': { value: '2027-03-25' }, 'f-from-part': { value: 'večer' },
      'f-to': { value: '2027-03-28' }, 'f-to-part': { value: '' }, 'f-legacy': { value: 'Pátek' },
    };
    const doc = { getElementById: (id) => els[id] || null, querySelectorAll: () => [] };
    assert.deepEqual(readFieldFromDom(stayField(), 'f', doc), { from: '2027-03-25', fromPart: 'večer', to: '2027-03-28', toPart: '', legacy: 'Pátek' });
    assert.equal(readFieldFromDom(stayField(), 'missing', doc), undefined);
  });
});

test('API: schéma portálu posílá u pobytu meze podle dat akce ročníku', async (t) => {
  const formId = getCurrentEditionFormId();
  const before = db.prepare('SELECT event_start, event_end FROM forms WHERE id = ?').get(formId);
  const setDates = (start, end) => tx(() => db.prepare('UPDATE forms SET event_start = ?, event_end = ? WHERE id = ?').run(start, end, formId));
  t.after(() => setDates(before.event_start, before.event_end));

  const getStay = async () => {
    const res = await fetch(`${BASE}/api/lecturer-portal/schema`, { headers: { 'X-Requested-With': 'fetch' } });
    assert.equal(res.status, 200);
    return (await res.json()).fields.find((f) => f.entity === 'lecturer' && f.key === 'stay_duration');
  };

  setDates('2027-03-25', '2027-03-29');
  const stay = await getStay();
  assert.equal(stay.type, 'stay');
  assert.equal(stay.minDate, '2027-03-25');
  assert.equal(stay.maxDate, '2027-03-29');

  setDates('', '');
  const open = await getStay();
  assert.equal(open.minDate, '');
  assert.equal(open.maxDate, '');
});
