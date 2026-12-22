// Issue #458: a new sensitive question is visible to the superadmin only until its column is granted by hand.
import test from 'node:test';
import assert from 'node:assert/strict';
import { db, createForm, deleteForm, getForm, insertRegistration, deleteRegistration } from '../src/db.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const SECRET = 'tajna-odpoved-458';

async function login(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, `dev-login failed for ${email}`);
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

async function api(cookie, method, url, body) {
  const res = await fetch(`${BASE}${url}`, {
    method,
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: body && JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, text, json };
}

const storedColumns = (id) => JSON.parse(db.prepare('SELECT columns FROM users WHERE id = ?').get(id).columns);

/** Temporary edition with one registration and three admins; everything is removed afterwards. */
async function withEdition(fn) {
  const stamp = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const root = await login('superadmin@test.local');
  const formId = createForm({ slug: `sens-458-${stamp}`, title: `Citlivé otázky ${stamp}` });
  const userIds = [];
  const keys = new Set();
  let regId = 0;
  const admin = async (name, grants) => {
    const cols = Object.keys(grants);
    const email = `sens458.${name}.${stamp}@test.local`;
    const id = Number(db.prepare(`
      INSERT INTO users (email, name, role, status, columns, is_test, created_at, ${cols.join(', ')})
      VALUES (?, 'Test 458', 'admin', 'active', '["first_name"]', 1, datetime('now'), ${cols.map(() => '?').join(', ')})
    `).run(email, ...Object.values(grants)).lastInsertRowid);
    userIds.push(id);
    return { id, cookie: await login(email) };
  };
  try {
    regId = insertRegistration({ first_name: 'Test', last_name: 'Účastník', email: `sens458.reg.${stamp}@test.local` }, { formId });
    const editor = await admin('editor', { can_edit: 1, can_export: 1 });
    const creator = await admin('creator', { can_create: 1, can_export: 1 });
    // Export is on only so that the same reads can be checked; the account has no edit or create right.
    const studio = await admin('studio', { can_manage_studio: 1, can_export: 1 });
    const createQuestion = async (cookie, label, sensitive) => {
      const res = await api(cookie, 'POST', '/api/admin/custom-fields', { label: `${label} ${stamp}`, type: 'text', sensitive, formId });
      if (res.json?.key) keys.add(res.json.key);
      assert.equal(res.status, 200, res.text);
      return res.json.key;
    };
    const answer = (key) => db.prepare(`UPDATE registrations SET "${key}" = ? WHERE id = ?`).run(SECRET, regId);
    await fn({ root, formId, regId, editor, creator, studio, createQuestion, answer });
  } finally {
    if (regId) deleteRegistration(regId, 'Test');
    for (const key of keys) await api(root, 'DELETE', `/api/admin/custom-fields/${key}?formId=${formId}`);
    deleteForm(formId);
    for (const id of userIds) {
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
      db.prepare('DELETE FROM users WHERE id = ?').run(id);
    }
  }
}

/** Everything an account can read about the question: rows, detail, export and column metadata. */
async function readEverywhere(cookie, { formId, regId, key }) {
  const get = async (url) => {
    const res = await api(cookie, 'GET', url);
    assert.equal(res.status, 200, `${url}: ${res.text}`);
    return res;
  };
  const list = await get(`/api/admin/registrations?formId=${formId}`);
  const asked = await get(`/api/admin/registrations?formId=${formId}&columns=first_name,${key}`);
  const detail = await get(`/api/admin/registrations/${regId}`);
  const csv = await get(`/api/admin/export?format=csv&formId=${formId}&columns=first_name,${key}`);
  const values = await get(`/api/admin/column-values?formId=${formId}`);
  const options = await get(`/api/admin/forms/${formId}/field-options`);
  return {
    texts: { list: list.text, asked: asked.text, detail: detail.text, csv: csv.text, values: values.text },
    listed: list.json.columns.includes(key),
    inDetail: key in detail.json,
    inValues: key in values.json,
    inMeta: values.text.includes(`"${key}"`),
    inOptions: key in options.json.fieldOptions,
  };
}

function assertHidden(seen, who) {
  for (const [where, text] of Object.entries(seen.texts)) assert.ok(!text.includes(SECRET), `${who}: ${where} returned the answer`);
  const { listed, inDetail, inValues, inMeta, inOptions } = seen;
  assert.deepEqual({ listed, inDetail, inValues, inMeta, inOptions }, { listed: false, inDetail: false, inValues: false, inMeta: false, inOptions: false }, who);
}

function assertVisible(seen, who) {
  for (const [where, text] of Object.entries(seen.texts)) assert.ok(text.includes(SECRET), `${who}: ${where} is missing the answer`);
  assert.ok(seen.listed && seen.inDetail && seen.inValues && seen.inOptions, who);
}

test('#458 citlivou otázku po založení vidí jen superadmin, ostatní až po ručním přidělení', () => withEdition(async (ctx) => {
  const { root, editor, creator, createQuestion, answer } = ctx;
  const key = await createQuestion(root, 'Citliva', true);
  answer(key);
  for (const [who, user] of [['canEdit', editor], ['canCreate', creator]]) {
    assert.deepEqual(storedColumns(user.id), ['first_name'], who);
    assertHidden(await readEverywhere(user.cookie, { ...ctx, key }), who);
  }
  assertVisible(await readEverywhere(root, { ...ctx, key }), 'superadmin');

  const granted = await api(root, 'PATCH', `/api/admin/users/${editor.id}`, { columns: ['first_name', key] });
  assert.equal(granted.status, 200, granted.text);
  assertVisible(await readEverywhere(editor.cookie, { ...ctx, key }), 'canEdit after the grant');
  assertHidden(await readEverywhere(creator.cookie, { ...ctx, key }), 'canCreate');
}));

test('#458 běžná otázka se dál přidělí adminům s canEdit / canCreate, ostatním ne', () => withEdition(async (ctx) => {
  const { root, editor, creator, studio, createQuestion, answer } = ctx;
  const key = await createQuestion(root, 'Bezna', false);
  answer(key);
  for (const user of [editor, creator]) {
    assert.deepEqual(storedColumns(user.id), ['first_name', key]);
    assertVisible(await readEverywhere(user.cookie, { ...ctx, key }), 'ordinary question');
  }
  assert.deepEqual(storedColumns(studio.id), ['first_name']);
}));

test('#458 běžná otázka smazaná a založená znovu jako citlivá nezdědí dřívější přidělení', () => withEdition(async (ctx) => {
  const { root, formId, editor, creator, createQuestion, answer } = ctx;
  const ordinary = await createQuestion(root, 'Znovu', false);
  assert.equal((await api(root, 'DELETE', `/api/admin/custom-fields/${ordinary}?formId=${formId}`)).json.columnDropped, true);
  const before = [editor, creator].map((u) => storedColumns(u.id));
  const key = await createQuestion(root, 'Znovu', true);
  answer(key);
  for (const user of [editor, creator]) assertHidden(await readEverywhere(user.cookie, { ...ctx, key }), 'recreated question');
  assertVisible(await readEverywhere(root, { ...ctx, key }), 'superadmin');
  assert.deepEqual([editor, creator].map((u) => storedColumns(u.id)), before, 'existing rights stay as they were');
}));

test('#458 uživatel jen s právem na Studio citlivou otázku založí, upraví i odebere', () => withEdition(async (ctx) => {
  const { formId, studio, createQuestion, answer } = ctx;
  const key = await createQuestion(studio.cookie, 'Studio', true);
  answer(key);
  assert.deepEqual(storedColumns(studio.id), ['first_name']);
  assertHidden(await readEverywhere(studio.cookie, { ...ctx, key }), 'Studio');

  const definitions = await api(studio.cookie, 'GET', '/api/admin/custom-fields');
  assert.equal(definitions.json.customFields.find((f) => f.key === key)?.sensitive, true);
  const url = `/api/admin/custom-fields/${key}?formId=${formId}`;
  const edited = await api(studio.cookie, 'PATCH', url, { type: 'select', options: ['A', 'B'], sensitive: false });
  assert.equal(edited.status, 200, edited.text);
  assert.deepEqual([edited.json.customField.type, edited.json.customField.sensitive], ['select', true], 'the flag is fixed at creation');
  const config = { ...getForm(formId).fieldsConfig, [key]: { formLabel: 'Nový text', required: true } };
  assert.equal((await api(studio.cookie, 'PATCH', `/api/admin/forms/${formId}`, { fieldsConfig: config })).status, 200);
  assert.deepEqual(storedColumns(studio.id), ['first_name']);

  const removed = await api(studio.cookie, 'DELETE', url);
  assert.equal(removed.status, 200, removed.text);
  assert.equal(removed.json.removed, true);
}));
