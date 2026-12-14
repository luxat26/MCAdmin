import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { db, tx, kvGet, kvSet, getCurrentEditionFormId } from '../src/db.js';
import {
  buildDefaultLecturerPortalSchema,
  listVisibleLecturerPortalFields,
  validateLecturerPortalAnswer,
  validateLecturerPortalSchema,
} from '../src/domain/lecturer-portal-schema.js';
import { deleteRow } from '../src/db/repos/catalog-rows.repo.js';
import { deleteColumn, listColumns, requireCatalog } from '../src/db/repos/catalogs.repo.js';
import { deleteLecturerAccount, findLecturerAccountByEmail } from '../src/db/repos/lecturer-portal.repo.js';
import { findLecturerPortalSchema, schemaKeyForForm } from '../src/db/repos/lecturer-portal-schema.repo.js';
import { migrateLecturerEquipmentOptions, seedLecturerPortalSchema } from '../src/db/migrations-lecturer.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const FORM_ID = getCurrentEditionFormId();
const SCHEMA_KV_KEY = schemaKeyForForm(FORM_ID);

let ipCounter = 1;
const nextIp = () => `10.71.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`;

const findField = (schema, entity, key) => schema.fields.find((f) => f.entity === entity && f.key === key);

async function devLogin(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, `dev-login failed for ${email}`);
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

function adminApi(cookie, method, url, body, { ajax = true } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (cookie) headers.Cookie = cookie;
  if (ajax) headers['X-Requested-With'] = 'fetch';
  return fetch(`${BASE}${url}`, { method, headers, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
}

function portalApi(method, url, body) {
  return fetch(`${BASE}${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', 'X-Forwarded-For': nextIp() },
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  });
}

function createTempAdmin(email, canManageStudio) {
  return tx(() => Number(db.prepare(`
    INSERT INTO users (email, name, role, status, columns, can_manage_studio, access_admin, is_test, created_at)
    VALUES (?, 'Lecturer Schema Test', 'admin', 'active', '["first_name"]', ?, 1, 1, datetime('now'))
  `).run(email, canManageStudio ? 1 : 0).lastInsertRowid));
}

test('L0 lecturer-portal-schema: výchozí schéma odpovídá dnešním polím portálu', () => {
  const schema = buildDefaultLecturerPortalSchema();
  const keysOf = (entity) => schema.fields.filter((f) => f.entity === entity).map((f) => f.key);
  assert.deepEqual(keysOf('lecturer'), ['name', 'stay_type', 'stay_duration', 'accommodation_wanted', 'meals_wanted', 'meals', 'lang', 'note', 'photo_attachment_id']);
  assert.deepEqual(keysOf('workshop'), [
    'name', 'category', 'brief_description', 'interaction_rate', 'desired_capacity', 'what_to_bring',
    'target_audience', 'programme_detail', 'preferred_slots', 'note', 'recording_consent', 'external_links', 'attachment_ids',
  ]);
  assert.equal(validateLecturerPortalSchema(schema).valid, true);
  assert.equal(findField(schema, 'lecturer', 'name').required, true);
  assert.equal(findField(schema, 'workshop', 'name').required, true);
  assert.equal(findField(schema, 'workshop', 'recording_consent').required, true);
  assert.equal(findField(schema, 'workshop', 'brief_description').maxWords, 250);
  assert.equal(findField(schema, 'lecturer', 'photo_attachment_id').type, 'photo');
  assert.equal(findField(schema, 'workshop', 'attachment_ids').type, 'attachments');
  assert.equal(findField(schema, 'workshop', 'note').type, 'equipment');
  assert.deepEqual(findField(schema, 'workshop', 'note').options, [
    { value: 'Projektor', label: { cs: 'Projektor', en: 'Projector' }, desc: { cs: '', en: '' } },
  ]);
  assert.equal(findField(schema, 'workshop', 'preferred_slots').type, 'slots');
  const langField = findField(schema, 'lecturer', 'lang');
  assert.deepEqual(langField.options.map((o) => ({ value: o.value, cs: o.label.cs, en: o.label.en })), [
    { value: 'cs', cs: 'Čeština', en: 'Czech' },
    { value: 'en', cs: 'Angličtina', en: 'English' },
  ]);
  const category = findField(schema, 'workshop', 'category');
  assert.equal(category.type, 'choice_cards');
  assert.deepEqual(category.options.map((o) => o.value), ['Lifestyle', 'Testimonies', 'Bible gems', 'Hands on']);
  assert.deepEqual(category.options.map((o) => o.label.cs), ['Životní styl', 'Osobní zkušenosti', 'Tajemství Bible', 'Na vlastní kůži']);
  assert.ok(category.options.every((o) => o.label.cs && o.label.en && o.desc.cs && o.desc.en));
  assert.equal(findField(schema, 'workshop', 'name').label.en, 'Workshop title');
  // Každé volání vrací čerstvou kopii (mutace nesmí prosáknout)
  schema.fields[0].label.cs = 'X';
  assert.notEqual(buildDefaultLecturerPortalSchema().fields[0].label.cs, 'X');
});

test('L0 validateLecturerPortalSchema: odmítne rozbité schéma s českou chybou', () => {
  const base = () => buildDefaultLecturerPortalSchema();
  const expectInvalid = (mutate, pattern) => {
    const schema = base();
    mutate(schema);
    const r = validateLecturerPortalSchema(schema);
    assert.equal(r.valid, false, `čekal jsem chybu ${pattern}`);
    assert.match(r.errors.join(' '), pattern);
  };
  expectInvalid((s) => { findField(s, 'lecturer', 'name').visible = false; }, /Jméno/);
  expectInvalid((s) => { findField(s, 'workshop', 'name').required = false; }, /povinn/i);
  expectInvalid((s) => { s.fields = s.fields.filter((f) => !(f.entity === 'workshop' && f.key === 'name')); }, /chybí/i);
  expectInvalid((s) => { s.fields.push({ ...findField(s, 'lecturer', 'stay_duration') }); }, /dvakrát/);
  expectInvalid((s) => { findField(s, 'lecturer', 'note').type = 'video'; }, /typ/i);
  expectInvalid((s) => { findField(s, 'lecturer', 'note').type = 'photo'; }, /photo_attachment_id/);
  expectInvalid((s) => { findField(s, 'workshop', 'attachment_ids').type = 'text'; }, /attachments/);
  expectInvalid((s) => { findField(s, 'workshop', 'category').options = []; }, /možnost/);
  expectInvalid((s) => { findField(s, 'lecturer', 'note').maxLength = 5000; }, /500/);
  expectInvalid((s) => { findField(s, 'lecturer', 'note').label = { cs: '  ', en: 'Note' }; }, /popisek/i);
  expectInvalid((s) => { findField(s, 'lecturer', 'note').entity = 'room'; }, /entit/i);
  expectInvalid((s) => { findField(s, 'lecturer', 'note').key = 'Bad Key!'; }, /klíč/i);
  expectInvalid((s) => { s.fields.push({ entity: 'workshop', key: '', type: 'photo', label: { cs: 'Druhá fotka' } }); }, /photo_attachment_id/);

  // Nové pole bez klíče je platné (sloupec doplní repo) a pořadí se přečísluje
  const fresh = base();
  fresh.fields.push({ entity: 'workshop', key: '', type: 'text', label: { cs: 'Nová otázka' }, order: 1 });
  const ok = validateLecturerPortalSchema(fresh);
  assert.equal(ok.valid, true, ok.errors.join(' '));
  const added = ok.data.fields.find((f) => f.label.cs === 'Nová otázka');
  assert.equal(added.key, '');
  assert.equal(added.visible, true);
  assert.equal(added.required, false);
  assert.equal(added.label.en, '');
  assert.deepEqual(ok.data.fields.map((f) => f.order), ok.data.fields.map((_, i) => (i + 1) * 10));
  assert.equal(ok.data.fields[0], added);

  // Ano/Ne má vždy pevné možnosti
  const yesNo = base();
  findField(yesNo, 'lecturer', 'meals_wanted').options = [{ value: 'Možná' }];
  const ynResult = validateLecturerPortalSchema(yesNo);
  assert.equal(ynResult.valid, true);
  assert.deepEqual(findField(ynResult.data, 'lecturer', 'meals_wanted').options.map((o) => o.value), ['Ano', 'Ne']);

  // Equipment smí mít 0 možností i více upravitelných možností (duplicity odmítne)
  const eqEmpty = base();
  findField(eqEmpty, 'workshop', 'note').options = [];
  const eqEmptyRes = validateLecturerPortalSchema(eqEmpty);
  assert.equal(eqEmptyRes.valid, true, eqEmptyRes.errors.join(' '));
  assert.deepEqual(findField(eqEmptyRes.data, 'workshop', 'note').options, []);

  const eqMulti = base();
  findField(eqMulti, 'workshop', 'note').options = [
    { value: 'Projektor', label: { cs: 'Projektor', en: 'Projector' } },
    { value: 'Mic', label: { cs: 'Mikrofon', en: 'Microphone' } },
  ];
  const eqMultiRes = validateLecturerPortalSchema(eqMulti);
  assert.equal(eqMultiRes.valid, true, eqMultiRes.errors.join(' '));
  assert.deepEqual(findField(eqMultiRes.data, 'workshop', 'note').options.map((o) => o.value), ['Projektor', 'Mic']);

  expectInvalid((s) => {
    findField(s, 'workshop', 'note').options = [{ value: 'Projektor' }, { value: 'projektor' }];
  }, /dvakrát/);
});

test('L0 validateLecturerPortalAnswer: viditelnost, povinnost, délky, slova a možnosti', () => {
  const schema = buildDefaultLecturerPortalSchema();
  findField(schema, 'lecturer', 'stay_duration').visible = false;

  const lec = validateLecturerPortalAnswer({
    schema, entity: 'lecturer',
    input: { name: '  Jan  ', stay_duration: 'skryté', unknown_key: 'x', email: 'a@b.cz', lang: 'EN', meals_wanted: 'ano' },
  });
  assert.equal(lec.valid, true, JSON.stringify(lec.errors));
  assert.deepEqual(lec.data, { name: 'Jan', lang: 'en', meals_wanted: 'Ano' });

  const missing = validateLecturerPortalAnswer({ schema, entity: 'workshop', input: { name: 'WS' } });
  assert.equal(missing.valid, false);
  assert.match(missing.errors.recording_consent, /^Vyplňte „Souhlas s nahráváním“\.$/);

  const partial = validateLecturerPortalAnswer({ schema, entity: 'workshop', input: { desired_capacity: '20' }, isPartial: true });
  assert.equal(partial.valid, true);
  assert.deepEqual(partial.data, { desired_capacity: '20' });

  const clearedRequired = validateLecturerPortalAnswer({ schema, entity: 'workshop', input: { name: '  ' }, isPartial: true });
  assert.equal(clearedRequired.valid, false);
  assert.match(clearedRequired.errors.name, /Vyplňte/);

  const badOption = validateLecturerPortalAnswer({ schema, entity: 'workshop', input: { name: 'W', recording_consent: 'Ano', category: 'Sport' }, isPartial: true });
  assert.match(badOption.errors.category, /povolené hodnoty/);

  const tooLong = validateLecturerPortalAnswer({ schema, entity: 'lecturer', input: { note: 'x'.repeat(501) }, isPartial: true });
  assert.match(tooLong.errors.note, /500 znaků/);

  const words = Array.from({ length: 251 }, (_, i) => `w${i}`).join(' ');
  const tooManyWords = validateLecturerPortalAnswer({ schema, entity: 'workshop', input: { brief_description: words }, isPartial: true });
  assert.match(tooManyWords.errors.brief_description, /250 slov/);

  const objectValue = validateLecturerPortalAnswer({ schema, entity: 'lecturer', input: { note: { a: 1 } }, isPartial: true });
  assert.ok(objectValue.errors.note);

  // Přílohy a fotka projdou beze změny (limity a vlastnictví hlídá router)
  const passthrough = validateLecturerPortalAnswer({ schema, entity: 'workshop', input: { attachment_ids: [1, 2] }, isPartial: true });
  assert.deepEqual(passthrough.data.attachment_ids, [1, 2]);

  const visibleKeys = listVisibleLecturerPortalFields(schema, 'lecturer').map((f) => f.key);
  assert.equal(visibleKeys.includes('stay_duration'), false);
  assert.equal(listVisibleLecturerPortalFields(schema).length, schema.fields.length - 1);
});

test('Migrace 016/017: výchozí schéma je uložené v kv pod formId a čte se přes repo', () => {
  const applied = db.prepare("SELECT name FROM schema_migrations WHERE name = '016_lecturer_portal_schema'").get();
  assert.ok(applied, 'Migrace 016_lecturer_portal_schema musí být aplikovaná');
  const stored = kvGet(SCHEMA_KV_KEY, null);
  assert.ok(stored && Array.isArray(stored.fields));
  assert.equal(findLecturerPortalSchema(FORM_ID).fields.length, stored.fields.length);

  // Opakovaný seed je no-op a upravené schéma nepřepíše
  const custom = buildDefaultLecturerPortalSchema();
  findField(custom, 'lecturer', 'note').visible = false;
  kvSet(SCHEMA_KV_KEY, custom);
  try {
    tx(() => seedLecturerPortalSchema(db));
    assert.equal(findField(kvGet(SCHEMA_KV_KEY, null), 'lecturer', 'note').visible, false);
  } finally {
    kvSet(SCHEMA_KV_KEY, stored);
    tx(() => db.prepare("DELETE FROM kv WHERE key = 'lecturer_portal_schema'").run());
  }
});

test('Migrace 029: doplní výchozí možnosti techniky jen když chybí nebo jsou prázdné (#325)', () => {
  const applied = db.prepare("SELECT name FROM schema_migrations WHERE name = '029_lecturer_equipment_options'").get();
  assert.ok(applied, 'Migrace 029_lecturer_equipment_options musí být aplikovaná');

  const mem = new DatabaseSync(':memory:');
  mem.exec('CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT)');
  const ins = mem.prepare('INSERT INTO kv (key, value) VALUES (?, ?)');
  const read = (key) => mem.prepare('SELECT value FROM kv WHERE key = ?').get(key).value;

  const withoutOptions = { fields: [{ entity: 'workshop', key: 'note', type: 'equipment' }] };
  const emptyOptions = { fields: [{ entity: 'workshop', key: 'note', type: 'equipment', options: [] }] };
  const customOptions = {
    fields: [{
      entity: 'workshop',
      key: 'note',
      type: 'equipment',
      options: [{ value: 'Mic', label: { cs: 'Mikrofon', en: 'Microphone' }, desc: { cs: '', en: '' } }],
    }],
  };

  ins.run('lecturer_portal_schema', JSON.stringify(withoutOptions));
  ins.run('lecturer_portal_schema:2', JSON.stringify(emptyOptions));
  ins.run('lecturer_portal_schema:3', JSON.stringify(customOptions));
  ins.run('lecturer_portal_schema:4', 'broken-json{');
  ins.run('payment_settings', JSON.stringify({ note: 'keep' }));

  migrateLecturerEquipmentOptions(mem);
  migrateLecturerEquipmentOptions(mem);

  const expectedDefault = [{ value: 'Projektor', label: { cs: 'Projektor', en: 'Projector' }, desc: { cs: '', en: '' } }];
  assert.deepEqual(JSON.parse(read('lecturer_portal_schema')).fields[0].options, expectedDefault);
  assert.deepEqual(JSON.parse(read('lecturer_portal_schema:2')).fields[0].options, expectedDefault);
  assert.deepEqual(JSON.parse(read('lecturer_portal_schema:3')).fields[0].options, customOptions.fields[0].options);
  assert.equal(read('lecturer_portal_schema:4'), 'broken-json{');
  assert.equal(read('payment_settings'), JSON.stringify({ note: 'keep' }));
});

test('API schématu lektorského portálu: veřejné GET, admin GET/PUT, validace submit/session', async (t) => {
  const stamp = Date.now();
  const originalSchema = kvGet(SCHEMA_KV_KEY, null);
  const superadmin = await devLogin('superadmin@test.local');
  const studioEmail = `lec.schema.studio.${stamp}@test.local`;
  const plainEmail = `lec.schema.plain.${stamp}@test.local`;
  const studioId = createTempAdmin(studioEmail, true);
  const plainId = createTempAdmin(plainEmail, false);
  const createdAccountIds = [];
  const createdLecturerIds = [];
  const createdWorkshopIds = [];
  const createdColumnKeys = [];

  const submit = (email, { lecturer = {}, workshop = {} } = {}) => portalApi('POST', '/api/lecturer-portal/submit', {
    email,
    lecturer: { name: `Schema Lektor ${email}`, ...lecturer },
    workshops: [{ name: `Schema WS ${email}`, recording_consent: 'Ano', ...workshop }],
  });
  const remember = async (res, email) => {
    const body = await res.json();
    createdAccountIds.push(findLecturerAccountByEmail(email, { formId: FORM_ID }).id);
    createdLecturerIds.push(body.lecturer.id);
    createdWorkshopIds.push(...body.workshops.map((w) => w.id));
    return body;
  };

  try {
    await t.test('GET /api/lecturer-portal/schema je veřejné a vrací jen viditelná pole', async () => {
      const res = await fetch(`${BASE}/api/lecturer-portal/schema`);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.ok, true);
      assert.ok(body.fields.some((f) => f.entity === 'workshop' && f.key === 'recording_consent'));
      assert.ok(body.fields.every((f) => f.visible === true));
    });

    await t.test('Admin GET/PUT: 401 bez přihlášení, 403 bez práva / bez X-Requested-With, 200 s canManageStudio', async () => {
      assert.equal((await adminApi(null, 'GET', '/api/admin/lecturer-portal/schema')).status, 401);
      const plain = await devLogin(plainEmail);
      assert.equal((await adminApi(plain, 'GET', '/api/admin/lecturer-portal/schema')).status, 403);
      assert.equal((await adminApi(plain, 'PUT', '/api/admin/lecturer-portal/schema', buildDefaultLecturerPortalSchema())).status, 403);

      const studio = await devLogin(studioEmail);
      const getRes = await adminApi(studio, 'GET', '/api/admin/lecturer-portal/schema');
      assert.equal(getRes.status, 200);
      const current = await getRes.json();
      assert.equal(current.fields.length, buildDefaultLecturerPortalSchema().fields.length);
      assert.equal((await adminApi(studio, 'PUT', '/api/admin/lecturer-portal/schema', current, { ajax: false })).status, 403);

      const broken = { fields: current.fields.map((f) => (f.entity === 'lecturer' && f.key === 'name' ? { ...f, visible: false } : f)) };
      const badRes = await adminApi(studio, 'PUT', '/api/admin/lecturer-portal/schema', broken);
      assert.equal(badRes.status, 400);
      assert.match((await badRes.json()).error, /Jméno/);
    });

    await t.test('Skryté pole zmizí z veřejného schématu a server ho neuloží; zápis jde do auditu', async () => {
      const schema = buildDefaultLecturerPortalSchema();
      findField(schema, 'lecturer', 'stay_duration').visible = false;
      findField(schema, 'workshop', 'desired_capacity').required = true;
      const putRes = await adminApi(superadmin, 'PUT', '/api/admin/lecturer-portal/schema', schema);
      assert.equal(putRes.status, 200);
      assert.equal((await putRes.json()).ok, true);

      const auditRow = db.prepare("SELECT actor, new_value FROM audit_log WHERE action = 'lecturer_portal_schema' ORDER BY id DESC LIMIT 1").get();
      assert.ok(auditRow);
      assert.match(auditRow.actor, /superadmin@test\.local/);
      assert.equal(findField(JSON.parse(auditRow.new_value), 'lecturer', 'stay_duration').visible, false);

      const pub = await (await fetch(`${BASE}/api/lecturer-portal/schema`)).json();
      assert.equal(pub.fields.some((f) => f.entity === 'lecturer' && f.key === 'stay_duration'), false);

      const email = `schema.hidden.${stamp}@test.local`;
      const missingCap = await submit(email, { lecturer: { stay_duration: 'Skryto' } });
      assert.equal(missingCap.status, 400);
      const missingBody = await missingCap.json();
      assert.match(missingBody.error, /Vyplňte „Požadovaná kapacita“/);
      assert.ok(missingBody.errors['workshops.0.desired_capacity']);

      const okRes = await submit(email, { lecturer: { stay_duration: 'Skryto' }, workshop: { desired_capacity: '15', lecturers: [999999] } });
      assert.equal(okRes.status, 200);
      const body = await remember(okRes, email);
      assert.equal(body.lecturer.data.stay_duration ?? '', '');
      assert.deepEqual(body.workshops[0].data.lecturers, [body.lecturer.id]);

      // PUT session: skryté pole se zahodí, vymazání povinného pole → 400
      const tokenRes = await portalApi('PUT', '/api/lecturer-portal/session', {
        token: body.token, lecturer: { stay_duration: 'Pořád skryto' },
      });
      assert.equal(tokenRes.status, 200);
      assert.equal((await tokenRes.json()).lecturer.data.stay_duration ?? '', '');
      const clearRes = await portalApi('PUT', '/api/lecturer-portal/session', {
        token: body.token, workshops: [{ id: body.workshops[0].id, desired_capacity: '' }],
      });
      assert.equal(clearRes.status, 400);
      assert.match((await clearRes.json()).error, /Požadovaná kapacita/);
      const newWsRes = await portalApi('PUT', '/api/lecturer-portal/session', {
        token: body.token, workshops: [{ name: `Druhý WS ${stamp}`, recording_consent: 'Ne' }],
      });
      assert.equal(newWsRes.status, 400);
    });

    await t.test('Nové pole bez klíče založí sloupec v číselníku a odpověď lektora se do něj uloží', async () => {
      const schema = buildDefaultLecturerPortalSchema();
      const label = `Dieta lektora ${stamp}`;
      schema.fields.push({
        entity: 'lecturer', key: '', type: 'select', required: true,
        label: { cs: label, en: 'Diet' },
        options: [{ value: 'Vegan', label: { cs: 'Veganská', en: 'Vegan' } }, { value: 'Bez omezení' }],
      });
      const putRes = await adminApi(superadmin, 'PUT', '/api/admin/lecturer-portal/schema', schema);
      assert.equal(putRes.status, 200);
      const saved = await putRes.json();
      const added = saved.fields.find((f) => f.label.cs === label);
      assert.match(added.key, /^[a-z][a-z0-9_]*$/);
      createdColumnKeys.push(added.key);
      const column = listColumns(requireCatalog('lecturers', { formId: FORM_ID }).id).find((c) => c.key === added.key);
      assert.equal(column.type, 'select');
      assert.deepEqual(column.options, ['Vegan', 'Bez omezení']);

      const email = `schema.newfield.${stamp}@test.local`;
      const missing = await submit(email);
      assert.equal(missing.status, 400);
      const okRes = await submit(email, { lecturer: { [added.key]: 'vegan' } });
      assert.equal(okRes.status, 200);
      const body = await remember(okRes, email);
      assert.equal(body.lecturer.data[added.key], 'Vegan');
    });
  } finally {
    if (originalSchema) kvSet(SCHEMA_KV_KEY, originalSchema);
    for (const wsId of createdWorkshopIds) { try { deleteRow('workshops', wsId, 'Test cleanup', { formId: FORM_ID }); } catch {} }
    for (const accId of createdAccountIds) { try { deleteLecturerAccount(accId, { actor: 'Test cleanup' }); } catch {} }
    for (const lecId of createdLecturerIds) { try { deleteRow('lecturers', lecId, 'Test cleanup', { formId: FORM_ID }); } catch {} }
    for (const key of createdColumnKeys) {
      try {
        const catalog = requireCatalog('lecturers', { formId: FORM_ID });
        const col = listColumns(catalog.id).find((c) => c.key === key);
        if (col) deleteColumn(catalog.id, col.id, 'Test cleanup');
      } catch {}
    }
    try { tx(() => db.prepare('DELETE FROM users WHERE id IN (?, ?)').run(studioId, plainId)); } catch {}
  }
});
