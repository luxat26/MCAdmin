// Issue #357: custom question keys never collide with reserved names, edits stay in the edition, deletion leaves no trace.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { JWT } from 'google-auth-library';
import * as fields from '../src/fields.js';
import {
  db, tx, createForm, deleteForm, getForm, getRegistration, insertRegistration, kvGet, kvSet, getSheetsSyncRevision,
  createCustomField, deleteCustomField, updateCustomField, allCustomFields,
} from '../src/db.js';
import { getFormRules, saveFormRules } from '../src/db/repos/form-rules.repo.js';
import { saveView } from '../src/db/repos/views.repo.js';
import { projectRegistrations } from '../src/services/registrations-query.service.js';
import { writeToExportedViewSheet } from '../src/services/sheets-views.js';
import { config } from '../src/config.js';
import { resolveWorkshopBlockDetails } from '../src/domain/catalog-options.js';
import { permissions } from '../src/domain/auth-policy.js';
import { evaluateCondition, normalizeRules } from '../src/domain/form-rules.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const SYNCED = 'synced_view_sheets';

async function login() {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email: 'superadmin@test.local' }),
  });
  assert.equal(res.status, 200);
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

let ipCounter = 0;
function register(body) {
  ipCounter += 1;
  return fetch(`${BASE}/api/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `10.35.7.${ipCounter}` },
    body: JSON.stringify({ gdpr_consent: true, first_name: 'Test', last_name: 'Klíč', ...body }),
  });
}

/** Two temporary editions; every question, user and synced tab created by the test is removed afterwards. */
async function withEditions(fn) {
  const stamp = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const cookie = await login();
  const api = async (method, url, body) => {
    const res = await fetch(`${BASE}/api/admin${url}`, {
      method,
      headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: body && JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const keysBefore = new Set(allCustomFields().map((f) => f.key));
  const hadSynced = db.prepare('SELECT value FROM kv WHERE key = ?').get(SYNCED);
  const userIds = [];
  const addUser = (name, columns) => {
    const id = Number(db.prepare(`
      INSERT INTO users (email, name, role, status, columns, can_export, is_test, created_at) VALUES (?, 'Test 357', 'admin', 'active', ?, 1, 1, datetime('now'))
    `).run(`k357.${name}.${stamp}@test.local`, columns).lastInsertRowid);
    userIds.push(id);
    return id;
  };
  const a = createForm({ slug: `k357-a-${stamp}`, title: `Klíče A ${stamp}` });
  const b = createForm({ slug: `k357-b-${stamp}`, title: `Klíče B ${stamp}` });
  try {
    await fn({ api, a, b, stamp, addUser });
  } finally {
    deleteForm(a);
    deleteForm(b);
    for (const f of allCustomFields()) {
      if (keysBefore.has(f.key)) continue;
      for (const form of db.prepare('SELECT id FROM forms').all()) {
        try { deleteCustomField(f.key, { formId: form.id }); } catch {}
      }
    }
    for (const id of userIds) db.prepare('DELETE FROM users WHERE id = ?').run(id);
    if (hadSynced) db.prepare('UPDATE kv SET value = ? WHERE key = ?').run(hadSynced.value, SYNCED);
    else db.prepare('DELETE FROM kv WHERE key = ?').run(SYNCED);
  }
}

const storedColumns = (id) => db.prepare('SELECT columns FROM users WHERE id = ?').get(id).columns;
const viewConfig = (id) => db.prepare('SELECT config FROM saved_views WHERE id = ?').get(id).config;

test('#357 otázka s rezervovaným klíčem dostane předponu custom_ a přihláška se uloží', () => withEditions(async ({ api, a, stamp }) => {
  const keys = {};
  for (const label of ['Website', 'payment_color', 'slug', 'Form ID', 'formId']) {
    const res = await api('POST', '/custom-fields', { label, type: 'text', formId: a });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    keys[label] = res.body.key;
  }
  assert.deepEqual(keys, {
    Website: 'custom_website', payment_color: 'custom_payment_color', slug: 'custom_slug', 'Form ID': 'custom_form_id', formId: 'custom_formid',
  });
  const again = await api('POST', '/custom-fields', { label: 'Website', formId: a });
  assert.equal(again.body.key, 'custom_website_2');

  const res = await register({
    slug: getForm(a).slug, email: `k357.${stamp}@test.local`, custom_website: 'https://example.test', custom_payment_color: 'modrá', custom_slug: 'x',
  });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  const row = getRegistration(body.internalId);
  assert.equal(row.form_id, a);
  assert.deepEqual([row.custom_website, row.custom_payment_color, row.custom_slug], ['https://example.test', 'modrá', 'x']);
}));

test('#357 rezervované jsou všechny názvy, které kód čte z přihlášky nebo k ní dopočítává', () => withEditions(async ({ a, stamp }) => {
  const fromIssue = [
    'website', 'slug', 'form_id', 'formid', 'id', 'seq_id', 'internal_note', 'updated_at', 'created_at', 'gdpr_consent',
    'payment_color', 'email_count', 'email_preview', 'live_mail_count', 'live_mail_preview', 'has_nfc', 'sibling_warning',
    'nfc_uid', 'checked_in_at', 'tshirt_picked_up_at', 'kiosk_message', 'kiosk_meal', 'payment_status_auto',
  ];
  const added = [
    'email_history', 'live_mail_history', 'form_title', 'live_message_count', 'amount', 'qr_code', 'ws_block3_room',
    'constructor', 'elements', 'reset', 'length', 'item', 'data',
  ];
  for (const key of [...fromIssue, ...added]) assert.ok(fields.RESERVED_FIELD_KEYS.has(key), key);

  // Computed keys of the registration grid (with every permission) and the non-field columns of the table.
  const regId = insertRegistration({ first_name: 'A', last_name: 'B', email: `k357.p.${stamp}@test.local`, sibling_discount: 'Ano' }, { formId: a });
  const [row] = projectRegistrations([getRegistration(regId)], ['sibling_discount'], { superadmin: true, columns: [...fields.COLUMN_KEYS] });
  assert.ok(row.sibling_warning, 'řádek má i podmíněně dopočítaný klíč');
  const standard = new Set(fields.COLUMNS.filter((c) => !c.isCustom && !c.system).map((c) => c.key));
  const physical = db.prepare('PRAGMA table_info(registrations)').all().map((c) => c.name);
  const systemColumns = physical.slice(0, 4).concat(['form_id', 'seq_id', 'nfc_uid', 'payment_status_auto']);
  for (const key of [...Object.keys(row).filter((k) => k !== 'sibling_discount'), ...systemColumns]) {
    assert.ok(fields.RESERVED_FIELD_KEYS.has(key), key);
  }
  const { templateVars } = resolveWorkshopBlockDetails({}, {});
  assert.equal(Object.keys(templateVars).length, 9 * 12);
  for (const key of Object.keys(templateVars)) assert.ok(fields.RESERVED_FIELD_KEYS.has(key), key);
  // Lowercase members of Object.prototype are the only ones a normalized key can hit.
  for (const key of Object.getOwnPropertyNames(Object.prototype).filter((k) => /^[a-z][a-z0-9_]*$/.test(k))) {
    assert.ok(fields.RESERVED_FIELD_KEYS.has(key), key);
  }
  for (const key of standard) assert.ok(!fields.RESERVED_FIELD_KEYS.has(key), `standardní pole ${key} nesmí být rezervované`);
  assert.equal(createCustomField({ label: 'constructor', formId: a }), 'custom_constructor');
  assert.equal(createCustomField({ label: '__proto__', formId: a }), 'proto');
}));

test('#357 PATCH: neexistující ročník, smazaná nebo cizí otázka 404 a nic se nezmění', () => withEditions(async ({ api, a, b, stamp }) => {
  const key = createCustomField({ label: `Úprava ${stamp}`, type: 'select', options: ['A', 'B'], formId: a });
  const read = () => JSON.stringify(allCustomFields().find((f) => f.key === key));
  const before = read();
  const patch = (formId) => api('PATCH', `/custom-fields/${key}?formId=${formId}`, { type: 'text', options: ['C'] });
  for (const formId of [999999, 0, 'abc', b]) {
    const res = await patch(formId);
    assert.equal(res.status, 404, `formId=${formId}`);
    assert.ok(res.body.error);
  }
  assert.throws(() => updateCustomField(key, { type: 'text', formId: b }), (e) => e.status === 404);
  assert.equal(read(), before);
  assert.equal((await api('PATCH', `/custom-fields/neexistuje_357?formId=${a}`, { type: 'text' })).status, 404);

  const ok = await patch(a);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.customField.type, 'text');

  // Otázku dál používá B, v A je smazaná → v A ji upravit nejde.
  const cfgB = { ...getForm(b).fieldsConfig, [key]: { enabled: true } };
  assert.equal((await api('PATCH', `/forms/${b}`, { fieldsConfig: cfgB })).status, 200);
  assert.equal((await api('DELETE', `/custom-fields/${key}?formId=${a}`)).body.removed, false);
  assert.equal((await patch(a)).status, 404);
  assert.equal((await patch(b)).status, 200);
}));

test('#357 DELETE: neexistující klíč 404, smazání vyvolá synchronizaci', () => withEditions(async ({ api, a, b, stamp }) => {
  assert.equal((await api('DELETE', `/custom-fields/neexistuje_357?formId=${a}`)).status, 404);
  assert.equal((await api('DELETE', `/custom-fields/city?formId=${a}`)).status, 404, 'standardní pole není vlastní otázka');
  const key = createCustomField({ label: `Sync ${stamp}`, formId: a });
  await api('PATCH', `/forms/${b}`, { fieldsConfig: { ...getForm(b).fieldsConfig, [key]: { enabled: true } } });
  for (const [formId, removed] of [[a, false], [b, true]]) {
    const rev = getSheetsSyncRevision();
    assert.equal((await api('DELETE', `/custom-fields/${key}?formId=${formId}`)).body.removed, removed);
    // 1× zápis v repozitáři + 1× requestSync()
    assert.equal(getSheetsSyncRevision(), rev + 2, `removed: ${removed}`);
  }
}));

/** Data that mention `key`, `${key}_x` (a different key containing the same text) and broken JSON. */
function seedReferences({ key, a, b, addUser, stamp }) {
  const similar = `${key}_x`;
  const users = {
    mixed: addUser('mixed', JSON.stringify(['first_name', key, similar])),
    only: addUser('only', JSON.stringify([key])),
    broken: addUser('broken', `["${key}"`),
    nullish: addUser('null', 'null'),
  };
  const filters = { [key]: { values: ['Ano'] }, [similar]: { text: key }, city: { text: 'Brno' } };
  const views = {
    mixed: saveView(users.mixed, `V1 ${stamp}`, { formId: a, columns: ['city', key, similar], filters, sortBy: key, sortDir: 'desc', q: key }),
    only: saveView(users.mixed, `V2 ${stamp}`, { formId: b, columns: [key], filters: {}, sortBy: similar, sortDir: 'desc' }),
    broken: saveView(users.mixed, `V3 ${stamp}`, {}),
    nullish: saveView(users.mixed, `V4 ${stamp}`, null),
  };
  db.prepare('UPDATE saved_views SET config = ? WHERE id = ?').run(`{"columns":["${key}"`, views.broken);
  const synced = [
    {
      id: `s1::${stamp}`, tabName: 'S1', formId: a, columns: ['city', key, similar], allowedColumns: ['city', key, similar], filters,
      sort: key, dir: 'desc', q: '', rowSnapshots: { 1: { city: 'Brno', [key]: 'Ano', [similar]: 'x' } },
    },
    { id: `s2::${stamp}`, tabName: 'S2', formId: a, columns: [key], allowedColumns: ['city', key], filters: {}, sort: similar, dir: 'desc', rowSnapshots: null },
    null,
  ];
  kvSet(SYNCED, synced);
  return { similar, users, views, synced };
}

test('#357 smazaná nepoužívaná otázka zmizí z práv, pohledů a listů Sheets i s auditem', () => withEditions(async (ctx) => {
  const { api, a, b, stamp } = ctx;
  const key = createCustomField({ label: `Stopa ${stamp}`, formId: a });
  const { similar, users, views } = seedReferences({ ...ctx, key });
  const before = { broken: viewConfig(views.broken), nullish: viewConfig(views.nullish) };
  const res = await api('DELETE', `/custom-fields/${key}?formId=${a}`);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.removed, true);

  assert.equal(storedColumns(users.mixed), JSON.stringify(['first_name', similar]));
  assert.equal(storedColumns(users.only), '[]');
  assert.deepEqual(permissions(db.prepare('SELECT * FROM users WHERE id = ?').get(users.only)).columns, [], 'prázdný seznam není „vše“');
  assert.equal(storedColumns(users.broken), `["${key}"`);
  assert.equal(storedColumns(users.nullish), 'null');

  const filters = { [similar]: { text: key }, city: { text: 'Brno' } };
  assert.deepEqual(JSON.parse(viewConfig(views.mixed)), { formId: a, columns: ['city', similar], filters, sortBy: 'id', sortDir: 'asc', q: key });
  assert.deepEqual(JSON.parse(viewConfig(views.only)), { formId: b, columns: ['id'], filters: {}, sortBy: similar, sortDir: 'desc' });
  assert.deepEqual({ broken: viewConfig(views.broken), nullish: viewConfig(views.nullish) }, before);

  const [s1, s2, s3] = kvGet(SYNCED);
  assert.deepEqual(s1, {
    id: `s1::${stamp}`, tabName: 'S1', formId: a, columns: ['city', similar], allowedColumns: ['city', similar], filters,
    sort: 'id', dir: 'asc', q: '', rowSnapshots: { 1: { city: 'Brno', [similar]: 'x' } },
  });
  assert.deepEqual([s2.columns, s2.allowedColumns, s2.sort, s2.dir], [['id'], ['city'], similar, 'desc']);
  assert.equal(s3, null);

  const audit = db.prepare("SELECT * FROM audit_log WHERE action = 'custom_field_cleanup' AND field = ?").all(key);
  assert.equal(audit.length, 1);
  const removed = JSON.parse(audit[0].old_value);
  assert.deepEqual(removed.users.filter((id) => Object.values(users).includes(id)), [users.mixed, users.only]);
  assert.deepEqual(removed.views, [views.mixed, views.only]);
  assert.deepEqual(removed.sheets, ['S1', 'S2']);
  assert.ok(!audit[0].old_value.includes('Brno'), 'audit nenese filtry ani odpovědi účastníků');
  assert.match(audit[0].actor, /superadmin@test\.local/);
}));

test('#357 list Sheets s jediným (smazaným) sloupcem nezačne zapisovat všechny sloupce', () => withEditions(async (ctx) => {
  const { a, stamp } = ctx;
  const key = createCustomField({ label: `Jediny ${stamp}`, formId: a });
  insertRegistration({ first_name: 'Tajne', last_name: 'Jmeno', email: `k357.s.${stamp}@test.local` }, { formId: a });
  seedReferences({ ...ctx, key });
  assert.equal(deleteCustomField(key, { formId: a }).removed, true);
  const written = [];
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const previous = { json: config.serviceAccountJson, request: JWT.prototype.request };
  config.serviceAccountJson = JSON.stringify({ type: 'service_account', client_email: 'sheets@test.local', private_key: privateKey });
  JWT.prototype.request = async (opts) => { written.push(opts); return { data: {} }; }; // no request leaves the process
  try {
    const sv = { ...kvGet(SYNCED)[1], spreadsheetId: 'test-357', allowedColumns: ['first_name', 'last_name'] };
    await writeToExportedViewSheet({ sv, actualTabName: 'S2', currentSheetRows: [] });
  } finally {
    config.serviceAccountJson = previous.json;
    JWT.prototype.request = previous.request;
  }
  assert.deepEqual(written.find((w) => w.data?.values)?.data.values, [['ID'], ['1']]);
}));

test('#357 dokud otázku používá jiný ročník, práva, pravidla ani pohledy se nemění', () => withEditions(async (ctx) => {
  const { api, a, b, stamp } = ctx;
  const key = createCustomField({ label: `Sdílená ${stamp}`, formId: a });
  await api('PATCH', `/forms/${b}`, { fieldsConfig: { ...getForm(b).fieldsConfig, [key]: { enabled: true } } });
  const { users, views, synced } = seedReferences({ ...ctx, key });
  const rules = [{ id: 'r1', enabled: true, when: { field: key, op: 'eq', value: 'Ano' }, then: [{ action: 'hide', fields: ['city'] }] }];
  tx(() => saveFormRules(b, rules));
  const snapshot = () => JSON.stringify([storedColumns(users.mixed), viewConfig(views.mixed), kvGet(SYNCED), getFormRules(b)]);
  const before = snapshot();
  assert.deepEqual(synced, kvGet(SYNCED));
  assert.equal((await api('DELETE', `/custom-fields/${key}?formId=${a}`)).body.removed, false);
  assert.equal(snapshot(), before);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'custom_field_cleanup' AND field = ?").get(key).n, 0);
}));

test('#357 pravidla všech ročníků ztratí smazanou otázku a žádné nezačne platit vždy', () => withEditions(async (ctx) => {
  const { api, a, b, stamp } = ctx;
  const key = createCustomField({ label: `Pravidlo ${stamp}`, formId: a });
  const similar = createCustomField({ label: `Pravidlo ${stamp} x`, formId: a });
  assert.equal(similar, `${key}_x`);
  const hide = [{ action: 'hide', fields: ['city'] }];
  const discount = [{ action: 'discount', label: 'Sleva', amount: 100 }];
  const q = { field: key, op: 'eq', value: 'Ano' };
  const qEmpty = { field: key, op: 'empty' };
  const diet = { field: 'diet', op: 'eq', value: 'Vegan' };
  const rule = (id, when, then = hide, enabled = true) => ({ id, enabled, when, then });
  const keep = [
    rule('other', diet),
    rule('similar', { field: similar, op: 'eq', value: key }, [{ action: 'set', field: similar, value: key, lock: true }]),
  ];
  const input = [
    ...keep,
    rule('only', q, discount),
    rule('only-empty', qEmpty, discount),
    rule('all-never', { all: [q, diet] }, discount),
    rule('all-true', { all: [qEmpty, diet] }),
    rule('any', { any: [q, diet] }),
    rule('any-lost', { any: [q, qEmpty] }, discount),
    rule('nested', { all: [{ any: [q, diet] }, { field: 'gender', op: 'not_empty' }] }),
    rule('nested-never', { any: [{ all: [q, diet] }, { field: 'gender', op: 'not_empty' }] }),
    rule('targets', diet, [{ action: 'hide', fields: ['city', key] }, { action: 'hide', fields: [key] }, { action: 'set', field: key, value: 'x', lock: false }]),
    rule('only-target', diet, [{ action: 'hide', fields: [key] }]),
    rule('disabled', q, hide, false),
  ];
  const fieldKeys = fields.FIELDS.map((f) => f.key);
  assert.deepEqual(normalizeRules(input, { fieldKeys }), input, 'vstup je platný uložený tvar');
  tx(() => { saveFormRules(a, input); saveFormRules(b, input); });
  const c = createForm({ slug: `k357-c-${stamp}`, title: `Klíče C ${stamp}` });
  try {
    db.prepare('UPDATE forms SET rules = ? WHERE id = ?').run(`[{"id":"${key}"`, c);
    assert.equal((await api('DELETE', `/custom-fields/${key}?formId=${a}`)).body.removed, true);
    const expected = [
      ...keep,
      rule('all-true', { all: [diet] }),
      rule('any', { any: [diet] }),
      rule('nested', { all: [{ any: [diet] }, { field: 'gender', op: 'not_empty' }] }),
      rule('nested-never', { any: [{ field: 'gender', op: 'not_empty' }] }),
      rule('targets', diet),
    ];
    for (const formId of [a, b]) assert.deepEqual(getFormRules(formId), expected, `ročník ${formId}`);
    assert.equal(db.prepare('SELECT rules FROM forms WHERE id = ?').get(c).rules, `[{"id":"${key}"`, 'nečitelná pravidla zůstanou');
    assert.ok(expected.every((r) => !evaluateCondition(r.when, {})), 'na prázdné přihlášce neplatí žádné pravidlo');
    assert.deepEqual(normalizeRules(expected, { fieldKeys: fieldKeys.filter((k) => k !== key) }), expected, 'pravidla jdou ve Studiu znovu uložit');

    const audit = JSON.parse(db.prepare("SELECT old_value FROM audit_log WHERE action = 'custom_field_cleanup' AND field = ?").get(key).old_value);
    assert.deepEqual(audit.rules, [{ formId: a, rules: input }, { formId: b, rules: input }]);
  } finally {
    deleteForm(c);
  }
}));

test('#357 chyba při úklidu vrátí i smazání otázky', () => withEditions(async (ctx) => {
  const { a, stamp } = ctx;
  const key = createCustomField({ label: `Rollback ${stamp}`, formId: a });
  const { users } = seedReferences({ ...ctx, key });
  const before = storedColumns(users.mixed);
  db.exec("CREATE TEMP TRIGGER fail_357 BEFORE INSERT ON audit_log WHEN NEW.action = 'custom_field_cleanup' BEGIN SELECT RAISE(ABORT, 'test 357'); END");
  try {
    assert.throws(() => deleteCustomField(key, { formId: a }), /test 357/);
  } finally {
    db.exec('DROP TRIGGER fail_357');
  }
  assert.ok(allCustomFields().some((f) => f.key === key));
  assert.equal(storedColumns(users.mixed), before);
  assert.ok(!getForm(a).fieldsConfig?.[key]?.deleted);
}));

test('#357/#458 citlivá otázka dál přeskočí klíč, který v právech zbyl z doby před úklidem', () => withEditions(async ({ a, stamp, addUser }) => {
  const user = addUser('leftover', JSON.stringify(['first_name', `zbytek_${stamp}`]));
  assert.equal(createCustomField({ label: `Zbytek ${stamp}`, sensitive: true, formId: a }), `zbytek_${stamp}_2`);
  assert.equal(storedColumns(user), JSON.stringify(['first_name', `zbytek_${stamp}`]));
}));

test('lektorský portál: změna sloupců číselníku ze Studia spustí synchronizaci do Sheets', () => withEditions(async ({ api, b }) => {
  const url = `/lecturer-portal/schema?formId=${b}`;
  const { fields: current } = (await api('GET', url)).body;
  const revisionAfter = async (next) => {
    const rev = getSheetsSyncRevision();
    const res = await api('PUT', url, { fields: next });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return getSheetsSyncRevision() - rev;
  };
  assert.equal(await revisionAfter(current), 0, 'beze změny sloupců se nesynchronizuje');
  const added = { entity: 'lecturer', key: '', type: 'text', label: { cs: 'Nová otázka 357' } };
  assert.ok(await revisionAfter([...current, added]) > 0);
}));
