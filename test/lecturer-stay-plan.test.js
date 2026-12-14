// Lektor: celý MC / na otočku, ubytování a výběr jídel s cenami (issue #277).
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  STAY_TYPE_FULL, STAY_TYPE_SHORT, availableLecturerMeals, clearedStayKeys, hiddenStayKeys, lecturerMealsTotal,
} from '../src/domain/lecturer-stay.js';
import { buildDefaultLecturerPortalSchema, validateLecturerPortalAnswer, validateLecturerPortalSchema } from '../src/domain/lecturer-portal-schema.js';
import { buildLecturerOffer, buildPriceList, normalizeMealsForPlan } from '../src/domain/pricing.js';
import { eventDays } from '../src/domain/edition-days.js';
import { ensureLecturerStayColumns, migrateLecturerStayPlan, migrateLecturerTokensAndStayCols } from '../src/db/migrations-lecturer.js';
import { getCurrentEditionFormId, getForm, updateForm } from '../src/db.js';
import { deleteRow } from '../src/db/repos/catalog-rows.repo.js';
import { deleteLecturerAccount, findLecturerAccountByEmail } from '../src/db/repos/lecturer-portal.repo.js';
import { formatMealsSummary, readMealsFromDom, renderMealsControl, stayFieldNotice, stayRedrawFocus, visibleLecturerFields } from '../public/js/lecturer/stay-plan.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
// MC2027: čtvrtek 25. 3. – pondělí 29. 3. 2027
const DAYS = eventDays('2027-03-25', '2027-03-29');
const PLAN = { Čtvrtek: ['V'], Pátek: ['S', 'O', 'V'], Sobota: ['S', 'O', 'V'], Neděle: ['S', 'O', 'V'], Pondělí: ['S'] };
const PRICES = { S: 80, O: 150, V: 150 };
const stay = (from, fromPart, to, toPart) => ({ from, fromPart, to, toPart });
const meals = (s) => availableLecturerMeals({ days: DAYS, mealPlan: PLAN, stay: s }).map((d) => `${d.day}:${d.types.join('')}`);

test('#277 L0: jídla v termínu pobytu podle části dne příjezdu a odjezdu', () => {
  assert.deepEqual(meals(stay('2027-03-26', 'dopoledne', '2027-03-26', 'odpoledne')), ['Pátek:O']);
  assert.deepEqual(meals(stay('2027-03-26', 'odpoledne', '2027-03-27', 'dopoledne')), ['Pátek:V', 'Sobota:S']);
  assert.deepEqual(meals(stay('2027-03-26', 'večer', '2027-03-27', 'večer')), ['Sobota:SOV']);
  assert.deepEqual(meals(stay('2027-03-25', '', '2027-03-29', '')), ['Čtvrtek:V', 'Pátek:SOV', 'Sobota:SOV', 'Neděle:SOV', 'Pondělí:S']);
  assert.deepEqual(meals(stay('2027-03-28', 'odpoledne', '2027-03-28', 'večer')), ['Neděle:V']);
  assert.deepEqual(meals(stay('', '', '', '')), [], 'bez termínu nic');
  assert.deepEqual(meals(stay('2027-03-28', '', '2027-03-26', '')), [], 'odjezd před příjezdem');
  assert.deepEqual(availableLecturerMeals({ days: [], mealPlan: { Pátek: ['O'] }, stay: {} }), [{ day: 'Pátek', date: '', types: ['O'] }], 'bez dat akce celá nabídka');
  assert.equal(lecturerMealsTotal({ Pátek: ['S', 'O'], Sobota: ['V'] }, PRICES), 380);
});

test('#277 L0: skrytá a mazaná pole podle délky pobytu a zájmu o stravu', () => {
  const visible = new Set(['stay_type', 'stay_duration', 'accommodation_wanted', 'meals_wanted', 'meals']);
  const all = ['stay_duration', 'accommodation_wanted', 'meals_wanted', 'meals'];
  assert.deepEqual([...hiddenStayKeys({ stay_type: STAY_TYPE_FULL }, visible)], all);
  assert.deepEqual([...hiddenStayKeys({ stay_type: '' }, visible)], all, 'nevybraná délka skryje');
  assert.deepEqual([...clearedStayKeys({ stay_type: '' }, visible)], [], 'nevybraná délka nic nemaže');
  assert.deepEqual([...clearedStayKeys({ stay_type: STAY_TYPE_FULL }, visible)], all);
  assert.deepEqual([...hiddenStayKeys({ stay_type: STAY_TYPE_SHORT, meals_wanted: 'Ano' }, visible)], []);
  assert.deepEqual([...hiddenStayKeys({ stay_type: STAY_TYPE_SHORT, meals_wanted: '' }, visible)], ['meals']);
  assert.deepEqual([...clearedStayKeys({ stay_type: STAY_TYPE_SHORT, meals_wanted: 'Ne' }, visible)], ['meals']);
  assert.deepEqual([...hiddenStayKeys({ meals_wanted: 'Ne' }, new Set(['meals_wanted', 'meals']))], ['meals'], 'bez pole délky pobytu platí jen pravidlo stravy');
  assert.deepEqual([...hiddenStayKeys({}, visible)], [], 'částečná úprava bez řídicích odpovědí nic neskrývá');
});

test('#277 L0: schéma má délku pobytu, ubytování a jídla; validace maže jen po volbě „Celý MC“', () => {
  const schema = buildDefaultLecturerPortalSchema();
  assert.equal(validateLecturerPortalSchema(schema).valid, true);
  const stayType = schema.fields.find((f) => f.key === 'stay_type');
  assert.deepEqual(stayType.options.map((o) => o.value), [STAY_TYPE_FULL, STAY_TYPE_SHORT]);
  const tampered = structuredClone(schema);
  tampered.fields.find((f) => f.key === 'stay_type').options = [{ value: 'Jiné' }];
  assert.deepEqual(validateLecturerPortalSchema(tampered).data.fields.find((f) => f.key === 'stay_type').options.map((o) => o.value), [STAY_TYPE_FULL, STAY_TYPE_SHORT], 'možnosti jsou pevné');

  const answer = (input) => validateLecturerPortalAnswer({ schema, entity: 'lecturer', input: { name: 'Eva', ...input } });
  const full = answer({ stay_type: 'celý mc', stay_duration: 'x', accommodation_wanted: 'Ano', meals_wanted: 'Ano', meals: 'Pátek (S)' });
  assert.deepEqual(full.data, { name: 'Eva', stay_type: STAY_TYPE_FULL, stay_duration: '', accommodation_wanted: '', meals_wanted: '', meals: '' });
  const blank = answer({ stay_type: '', stay_duration: 'x', meals: 'Pátek (S)' });
  assert.deepEqual(blank.data, { name: 'Eva', stay_type: '' }, 'bez volby se uložené hodnoty nepřepíšou');
  const short = answer({ stay_type: STAY_TYPE_SHORT, accommodation_wanted: 'ano', meals_wanted: 'Ne', meals: 'Pátek (S)' });
  assert.deepEqual(short.data, { name: 'Eva', stay_type: STAY_TYPE_SHORT, accommodation_wanted: 'Ano', meals_wanted: 'Ne', meals: '' });
  assert.equal(answer({ stay_type: 'Týden' }).valid, false);
});

test('#277 L0: nabídka pro lektora nezávisí na ceně Standard, ubytování za noc z ceníku', () => {
  const rows = [
    { data: { code: 'meal_breakfast', amount_czk: 80 } }, { data: { code: 'meal_lunch', amount_czk: '150' } },
    { data: { code: 'meal_plan', value: 'Pátek (S, O), Pondělí (S)' } }, { data: { code: 'lecturer_night', amount_czk: 300 } },
    { archived: true, data: { code: 'meal_dinner', amount_czk: 999 } },
  ];
  assert.equal(buildPriceList(rows), null);
  assert.deepEqual(buildLecturerOffer(rows), { mealPlan: { Pátek: ['S', 'O'], Pondělí: ['S'] }, mealPrices: { S: 80, O: 150, V: 0 }, nightPrice: 300 });
  assert.equal(buildLecturerOffer([]).nightPrice, null);
});

test('#277 migrace 025: sloupce lektorů, řádek ceníku a pole schémat; opakování je no-op', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE catalogs (id INTEGER PRIMARY KEY, slug TEXT);
    CREATE TABLE catalog_columns (id INTEGER PRIMARY KEY AUTOINCREMENT, catalog_id INTEGER, key TEXT, label TEXT, type TEXT, options TEXT,
      link_catalog_id INTEGER, link_multi INTEGER, is_locked INTEGER, is_required INTEGER, sort_order INTEGER, UNIQUE (catalog_id, key));
    CREATE TABLE catalog_rows (id INTEGER PRIMARY KEY AUTOINCREMENT, catalog_id INTEGER, data TEXT, sort_order INTEGER, created_at TEXT, updated_at TEXT);
    INSERT INTO catalogs (id, slug) VALUES (1, 'lecturers'), (2, 'pricing'), (3, 'lecturers'), (4, 'pricing');
    INSERT INTO catalog_rows (catalog_id, data, sort_order) VALUES (4, '{"code":"lecturer_night","amount_czk":450}', 10);
  `);
  const old = buildDefaultLecturerPortalSchema();
  old.fields = old.fields.filter((f) => !['stay_type', 'accommodation_wanted', 'meals'].includes(f.key));
  old.fields.find((f) => f.key === 'meals_wanted').label.cs = 'Strava?';
  db.prepare('INSERT INTO kv (key, value) VALUES (?, ?), (?, ?), (?, ?)')
    .run('lecturer_portal_schema:1', JSON.stringify(old), 'lecturer_portal_schema:2', 'not json', 'other', '{}');

  migrateLecturerStayPlan(db);
  migrateLecturerStayPlan(db);

  for (const catalogId of [1, 3]) {
    const cols = db.prepare('SELECT key, type, options FROM catalog_columns WHERE catalog_id = ? ORDER BY sort_order').all(catalogId);
    assert.deepEqual(cols.map((c) => `${c.key}:${c.type}`), ['stay_type:select', 'accommodation_wanted:select', 'meals:text']);
  }
  const nights = (id) => db.prepare("SELECT json_extract(data, '$.amount_czk') AS a FROM catalog_rows WHERE catalog_id = ?").all(id).map((r) => r.a);
  assert.deepEqual(nights(2), [300]);
  assert.deepEqual(nights(4), [450], 'existující řádek zůstane');

  const saved = JSON.parse(db.prepare("SELECT value FROM kv WHERE key = 'lecturer_portal_schema:1'").get().value);
  const result = validateLecturerPortalSchema(saved);
  assert.equal(result.valid, true, result.errors.join(' '));
  assert.deepEqual(result.data.fields.filter((f) => f.entity === 'lecturer').map((f) => f.key),
    ['name', 'stay_type', 'stay_duration', 'accommodation_wanted', 'meals_wanted', 'meals', 'lang', 'note', 'photo_attachment_id']);
  assert.equal(result.data.fields.find((f) => f.key === 'meals_wanted').label.cs, 'Strava?', 'úpravy organizátora zůstanou');
  assert.equal(db.prepare("SELECT value FROM kv WHERE key = 'lecturer_portal_schema:2'").get().value, 'not json');
});

test('#277 UI: mřížka jídel s cenami a součtem, upozornění a skrytá pole', () => {
  const offer = { days: DAYS, mealPlan: PLAN, mealPrices: PRICES, nightPrice: 300 };
  const field = { entity: 'lecturer', key: 'meals', type: 'meals' };
  const html = renderMealsControl(field, 'Pátek (S, V), Neděle (S)', { id: 'm', lang: 'cs', offer, stay: stay('2027-03-26', 'dopoledne', '2027-03-27', 'dopoledne') });
  assert.match(html, /Pátek 26\. 3\./);
  assert.match(html, /Sobota 27\. 3\./);
  assert.doesNotMatch(html, /Neděle/, 'jídla mimo termín se nenabízí');
  assert.match(html, /150 Kč/);
  assert.doesNotMatch(html, /meal-picker-empty/, 'nabízená jídla dne začínají hned u dne, bez prázdných mezer');
  assert.match(html, /Celkem za stravu: 150 Kč/, 'počítá jen vybraná jídla v termínu (snídaně před příjezdem ne)');
  assert.match(renderMealsControl(field, '', { id: 'm', lang: 'en', offer, stay: stay('2027-03-26', '', '2027-03-26', '') }), /Friday 26 Mar[\s\S]*CZK 80/);
  assert.match(renderMealsControl(field, '', { id: 'm', lang: 'cs', offer, stay: stay('', '', '', '') }), /Nejdřív vyplňte příjezd a odjezd/);
  assert.match(renderMealsControl(field, '', { id: 'm', lang: 'cs', offer: { ...offer, mealPlan: {} }, stay: {} }), /Nabídka jídel zatím není/);

  const boxes = [
    { checked: true, getAttribute: (a) => ({ 'data-meal-day': 'Sobota', 'data-meal-type': 'V' })[a] },
    { checked: false, getAttribute: (a) => ({ 'data-meal-day': 'Sobota', 'data-meal-type': 'S' })[a] },
    { checked: true, getAttribute: (a) => ({ 'data-meal-day': 'Pátek', 'data-meal-type': 'O' })[a] },
  ];
  assert.equal(readMealsFromDom('m', { querySelectorAll: () => boxes, getElementById: () => null }), 'Sobota (V), Pátek (O)');
  assert.equal(readMealsFromDom('m', { querySelectorAll: () => [], getElementById: () => null }), undefined);
  assert.equal(formatMealsSummary('Pátek (S, O), Sobota (V)', 'cs', offer), 'Pátek: Snídaně, Oběd · Sobota: Večeře (Celkem za stravu: 380 Kč)');

  assert.equal(stayFieldNotice({ entity: 'lecturer', key: 'stay_type' }, { stay_type: STAY_TYPE_FULL }, offer, 'cs'), 'Nezapomeňte se přihlásit i přes běžný přihlašovací formulář na Mission Camp, až bude přihlašování spuštěno');
  assert.equal(stayFieldNotice({ entity: 'lecturer', key: 'stay_type' }, { stay_type: STAY_TYPE_FULL }, offer, 'en'), 'Please don’t forget to also register via the regular Mission Camp registration form once registration opens.');
  assert.equal(stayFieldNotice({ entity: 'lecturer', key: 'stay_type' }, { stay_type: STAY_TYPE_SHORT }, offer, 'cs'), '');
  assert.match(stayFieldNotice({ entity: 'lecturer', key: 'accommodation_wanted' }, {}, offer, 'cs'), /300 Kč za noc/);
  assert.equal(stayFieldNotice({ entity: 'lecturer', key: 'accommodation_wanted' }, {}, { ...offer, nightPrice: null }, 'cs'), '');

  const fields = buildDefaultLecturerPortalSchema().fields.filter((f) => f.entity === 'lecturer');
  const keys = (values) => visibleLecturerFields(fields, values).map((f) => f.key);
  assert.deepEqual(keys({ stay_type: STAY_TYPE_FULL }), ['name', 'stay_type', 'lang', 'note', 'photo_attachment_id']);
  assert.deepEqual(keys({ stay_type: STAY_TYPE_SHORT, meals_wanted: 'Ano' }), ['name', 'stay_type', 'stay_duration', 'accommodation_wanted', 'meals_wanted', 'meals', 'lang', 'note', 'photo_attachment_id']);
});

test('#277 API: schéma vrací nabídku, submit uloží jídla z nabídky a „Celý MC“ je vymaže', async () => {
  const formId = getCurrentEditionFormId();
  const email = `stay.plan.${Date.now()}@test.local`;
  const ip = `10.77.${Date.now() % 250}.${(process.pid % 250) + 1}`;
  const api = (method, url, body, token) => fetch(`${BASE}${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', 'X-Forwarded-For': ip, ...(token ? { 'x-lecturer-token': token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let created = null;
  try {
    const schema = await (await api('GET', '/api/lecturer-portal/schema')).json();
    assert.equal(schema.stayOffer.nightPrice, 300);
    assert.ok(Array.isArray(schema.stayOffer.days));
    assert.ok(Object.keys(schema.stayOffer.mealPlan).length > 0);
    assert.ok(schema.fields.some((f) => f.key === 'stay_type' && f.type === 'stay_type'));

    const picked = 'Sobota (V, S), Úterý (O), Pondělí (S)';
    const res = await api('POST', '/api/lecturer-portal/submit', {
      email, lang: 'cs', website: '',
      lecturer: { name: 'Lektor Otočka', stay_type: STAY_TYPE_SHORT, stay_duration: 'pá 26. 3. 2027 dopoledne – so 27. 3. 2027 večer', accommodation_wanted: 'Ano', meals_wanted: 'Ano', meals: picked },
      workshops: [{ name: `Otočka WS ${Date.now()}`, recording_consent: 'Ano' }],
    });
    created = await res.json();
    assert.equal(res.status, 200, JSON.stringify(created));
    const data = created.lecturer.data;
    assert.equal(data.stay_type, STAY_TYPE_SHORT);
    assert.equal(data.accommodation_wanted, 'Ano');
    assert.equal(data.meals, normalizeMealsForPlan(picked, schema.stayOffer.mealPlan));
    assert.doesNotMatch(data.meals, /Úterý/);

    const put = await api('PUT', '/api/lecturer-portal/session', {
      token: created.token, lang: 'cs',
      lecturer: { name: 'Lektor Otočka', stay_type: STAY_TYPE_FULL, stay_duration: '', accommodation_wanted: 'Ano', meals_wanted: 'Ano', meals: picked },
      workshops: [],
    }, created.token);
    const updated = await put.json();
    assert.equal(put.status, 200, JSON.stringify(updated));
    assert.deepEqual(
      ['stay_type', 'stay_duration', 'accommodation_wanted', 'meals_wanted', 'meals'].map((k) => updated.lecturer.data[k]),
      [STAY_TYPE_FULL, '', '', '', ''],
    );
  } finally {
    for (const w of created?.workshops || []) { try { deleteRow('workshops', w.id, 'Test cleanup', { formId }); } catch {} }
    const account = findLecturerAccountByEmail(email, { formId });
    if (account) { try { deleteLecturerAccount(account.id, { actor: 'Test cleanup' }); } catch {} }
    if (created?.lecturer?.id) { try { deleteRow('lecturers', created.lecturer.id, 'Test cleanup', { formId }); } catch {} }
  }
});

test('#277 UI: profil se překreslí jen při změně, která mění pole pobytu nebo jídla (fokus zůstane)', () => {
  const input = (props, attrs = {}) => ({ closest: (sel) => (sel === '#lecProfileContainer' ? {} : null), getAttribute: (a) => attrs[a] ?? null, ...props });
  assert.equal(stayRedrawFocus(input({ type: 'radio', value: 'Na otočku' }, { name: 'lec-lecturer-stay_type' })), 'input[name="lec-lecturer-stay_type"][value="Na otočku"]');
  assert.equal(stayRedrawFocus(input({ type: 'radio', value: 'Ano' }, { name: 'lec-lecturer-accommodation_wanted' })), '', 'jiné Ano/Ne se nepřekreslí');
  assert.equal(stayRedrawFocus(input({ type: 'checkbox' }, { 'data-meal-of': 'm', 'data-meal-day': 'Pátek', 'data-meal-type': 'V' })), 'input[data-meal-of="m"][data-meal-day="Pátek"][data-meal-type="V"]');
  const date = (value) => input({ type: 'date', id: 'lec-lecturer-stay_duration-from', value, min: '2027-03-25', max: '2027-03-29' });
  assert.equal(stayRedrawFocus(date('0002-03-26')), '', 'rozepsaný rok nepřekreslí');
  assert.equal(stayRedrawFocus(date('2027-04-26')), '', 'mimo dny akce nepřekreslí');
  assert.equal(stayRedrawFocus(date('2027-03-26')), '#lec-lecturer-stay_duration-from');
  assert.equal(stayRedrawFocus(input({ type: 'select-one', id: 'lec-lecturer-stay_duration-to-part', value: 'večer' })), '#lec-lecturer-stay_duration-to-part');
  assert.equal(stayRedrawFocus({ ...input({ type: 'radio' }, { name: 'lec-lecturer-stay_type' }), closest: () => null }), '', 'workshopy ne');
});

test('#277 UI: bez nabídky jídel se uložený výběr nepřepíše', () => {
  const html = renderMealsControl({ key: 'meals' }, 'Pátek (S)', { id: 'm', lang: 'cs', offer: { days: DAYS, mealPlan: {}, mealPrices: {} }, stay: {} });
  assert.doesNotMatch(html, /id="m-hint"/);
  assert.equal(readMealsFromDom('m', { querySelectorAll: () => [], getElementById: () => null }), undefined);
});

test('#277 migrace 025: nová pole převezmou skrytí od doby pobytu / zájmu o stravu', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT); CREATE TABLE catalogs (id INTEGER PRIMARY KEY, slug TEXT);
    CREATE TABLE catalog_columns (id INTEGER PRIMARY KEY AUTOINCREMENT, catalog_id INTEGER, key TEXT, label TEXT, type TEXT, options TEXT,
      link_catalog_id INTEGER, link_multi INTEGER, is_locked INTEGER, is_required INTEGER, sort_order INTEGER, UNIQUE (catalog_id, key));
    CREATE TABLE catalog_rows (id INTEGER PRIMARY KEY AUTOINCREMENT, catalog_id INTEGER, data TEXT, sort_order INTEGER, created_at TEXT, updated_at TEXT);`);
  const old = buildDefaultLecturerPortalSchema();
  old.fields = old.fields.filter((f) => !['stay_type', 'accommodation_wanted', 'meals'].includes(f.key));
  old.fields.find((f) => f.key === 'meals_wanted').visible = false;
  db.prepare('INSERT INTO kv (key, value) VALUES (?, ?)').run('lecturer_portal_schema:1', JSON.stringify(old));
  migrateLecturerStayPlan(db);
  const saved = JSON.parse(db.prepare('SELECT value FROM kv').get().value);
  const visible = Object.fromEntries(saved.fields.filter((f) => f.entity === 'lecturer').map((f) => [f.key, f.visible]));
  assert.equal(visible.meals, false);
  assert.equal(visible.stay_type, true);
  assert.equal(visible.accommodation_wanted, true);
});

test('#316 API: server při vyplněných datech akce ořízne meals podle stay_duration při POST /submit i PUT /session', async () => {
  const formId = getCurrentEditionFormId();
  const prevForm = getForm(formId);
  const email = `stay.meals.${Date.now()}@test.local`;
  const ip = `10.78.${Date.now() % 250}.${(process.pid % 250) + 1}`;
  const api = (method, url, body, token) => fetch(`${BASE}${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', 'X-Forwarded-For': ip, ...(token ? { 'x-lecturer-token': token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });

  let created = null;
  try {
    updateForm(formId, { eventStart: '2027-03-25', eventEnd: '2027-03-29' });

    const submitRes = await api('POST', '/api/lecturer-portal/submit', {
      email, lang: 'cs', website: '',
      lecturer: {
        name: 'Lektor Ořez Jídel',
        stay_type: STAY_TYPE_SHORT,
        stay_duration: 'pá 26. 3. 2027 dopoledne – so 27. 3. 2027 dopoledne',
        accommodation_wanted: 'Ano',
        meals_wanted: 'Ano',
        meals: 'Pátek (S, O, V), Sobota (S, O, V), Neděle (S)',
      },
      workshops: [{ name: `Ořez WS ${Date.now()}`, recording_consent: 'Ano' }],
    });
    created = await submitRes.json();
    assert.equal(submitRes.status, 200, JSON.stringify(created));
    assert.equal(created.lecturer.data.meals, 'Pátek (O, V), Sobota (S)');

    // PUT s novými jídly i stay_duration ořízne podle nového termínu
    const put1 = await api('PUT', '/api/lecturer-portal/session', {
      token: created.token,
      lang: 'cs',
      lecturer: {
        stay_duration: 'so 27. 3. 2027 dopoledne – ne 28. 3. 2027 dopoledne',
        meals: 'Pátek (O, V), Sobota (S, O, V), Neděle (S, O)',
      },
      workshops: [],
    }, created.token);
    const updated1 = await put1.json();
    assert.equal(put1.status, 200, JSON.stringify(updated1));
    assert.equal(updated1.lecturer.data.meals, 'Sobota (O, V), Neděle (S)');

    // PUT se zúžením stay_duration bez poslání meals ořízne i dříve uložená jídla
    const put2 = await api('PUT', '/api/lecturer-portal/session', {
      token: created.token,
      lang: 'cs',
      lecturer: {
        stay_duration: 'so 27. 3. 2027 večer – ne 28. 3. 2027 dopoledne',
      },
      workshops: [],
    }, created.token);
    const updated2 = await put2.json();
    assert.equal(put2.status, 200, JSON.stringify(updated2));
    assert.equal(updated2.lecturer.data.meals, 'Neděle (S)');
  } finally {
    updateForm(formId, { eventStart: prevForm.event_start || '', eventEnd: prevForm.event_end || '' });
    for (const w of created?.workshops || []) { try { deleteRow('workshops', w.id, 'Test cleanup', { formId }); } catch {} }
    const account = findLecturerAccountByEmail(email, { formId });
    if (account) { try { deleteLecturerAccount(account.id, { actor: 'Test cleanup' }); } catch {} }
    if (created?.lecturer?.id) { try { deleteRow('lecturers', created.lecturer.id, 'Test cleanup', { formId }); } catch {} }
  }
});

test('#316 migrace 028 / ensureLecturerStayColumns opraví předchozí nekompatibilní vlastní sloupce a zachová label/pořadí', () => {
  const memDb = new DatabaseSync(':memory:');
  memDb.exec(`
    CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE catalogs (id INTEGER PRIMARY KEY, slug TEXT);
    CREATE TABLE catalog_rows (id INTEGER PRIMARY KEY AUTOINCREMENT, catalog_id INTEGER, data TEXT, sort_order INTEGER, created_at TEXT, updated_at TEXT);
    CREATE TABLE lecturer_accounts (id INTEGER PRIMARY KEY AUTOINCREMENT, lecturer_row_id INTEGER NOT NULL, email TEXT NOT NULL, token_hash TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE catalog_columns (
      id INTEGER PRIMARY KEY AUTOINCREMENT, catalog_id INTEGER, key TEXT, label TEXT, type TEXT, options TEXT,
      link_catalog_id INTEGER, link_multi INTEGER, is_locked INTEGER, is_required INTEGER, sort_order INTEGER,
      UNIQUE (catalog_id, key)
    );
    INSERT INTO catalogs (id, slug) VALUES (1, 'lecturers');
    INSERT INTO catalog_columns (catalog_id, key, label, type, options, link_catalog_id, link_multi, is_locked, is_required, sort_order) VALUES
      (1, 'stay_type', 'Můj pobyt', 'text', '[]', 99, 1, 0, 0, 15),
      (1, 'accommodation_wanted', 'Chce spát?', 'select', '["Ano"]', NULL, 0, 0, 0, 25),
      (1, 'meals', 'Strava detail', 'select', '["X"]', NULL, 0, 0, 0, 35);
  `);
  const legacySchema = buildDefaultLecturerPortalSchema();
  legacySchema.fields.find((f) => f.key === 'accommodation_wanted').type = 'text';
  legacySchema.fields.find((f) => f.key === 'stay_type').type = 'text';
  legacySchema.fields.find((f) => f.key === 'meals').type = 'text';
  memDb.prepare('INSERT INTO kv (key, value) VALUES (?, ?)').run('lecturer_portal_schema:1', JSON.stringify(legacySchema));

  migrateLecturerTokensAndStayCols(memDb);
  ensureLecturerStayColumns(memDb);

  const cols = memDb.prepare('SELECT key, label, type, options, link_catalog_id, link_multi, is_locked, sort_order FROM catalog_columns WHERE catalog_id = 1 ORDER BY sort_order').all();
  assert.deepEqual(cols.map((c) => ({
    key: c.key,
    label: c.label,
    type: c.type,
    options: JSON.parse(c.options),
    link_catalog_id: c.link_catalog_id,
    link_multi: c.link_multi,
    is_locked: c.is_locked,
    sort_order: c.sort_order,
  })), [
    { key: 'stay_type', label: 'Můj pobyt', type: 'select', options: ['Celý MC', 'Na otočku'], link_catalog_id: null, link_multi: 0, is_locked: 1, sort_order: 15 },
    { key: 'accommodation_wanted', label: 'Chce spát?', type: 'select', options: ['Ano', 'Ne'], link_catalog_id: null, link_multi: 0, is_locked: 1, sort_order: 25 },
    { key: 'meals', label: 'Strava detail', type: 'text', options: [], link_catalog_id: null, link_multi: 0, is_locked: 1, sort_order: 35 },
  ]);

  const savedSchema = JSON.parse(memDb.prepare("SELECT value FROM kv WHERE key = 'lecturer_portal_schema:1'").get().value);
  assert.equal(savedSchema.fields.find((f) => f.key === 'accommodation_wanted').type, 'yes_no');
  assert.equal(validateLecturerPortalSchema(savedSchema).valid, true);
  assert.ok(memDb.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'lecturer_lookup_tokens'").get());
});
