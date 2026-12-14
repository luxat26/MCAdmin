import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { db, tx, kvGet, kvSet, getCurrentEditionFormId } from '../src/db.js';
import { makeColumnKey } from '../src/domain/catalog-values.js';
import { buildDefaultLecturerPortalSchema, validateLecturerPortalSchema } from '../src/domain/lecturer-portal-schema.js';
import { deleteColumn, listColumns, requireCatalog, updateColumn } from '../src/db/repos/catalogs.repo.js';
import { findLecturerPortalSchema, schemaKeyForForm, setLecturerPortalOpen, updateLecturerPortalSchema } from '../src/db/repos/lecturer-portal-schema.repo.js';
import {
  formatPortalOptionsText, parsePortalOptionsText, movePortalField, PORTAL_SELECT_VALUE, renderPortalBlockRow,
  initLecturerPortalStudio, showLecturerPortalEditor, hideLecturerPortalEditor,
  saveLecturerPortalSchema, toggleLecturerPortalOpen, isLecturerPortalActive,
  openLecturerPortalFieldModal, submitLecturerPortalFieldModal,
} from '../public/js/form/lecturer-portal-studio.js';
import { onSelectPublicForm } from '../public/js/form/studio-shell.js';
import { studio } from '../public/js/form/studio-state.js';
import { clearActionToast } from '../public/js/admin/core/toast.js';
import { loadPortalSchema, portalState, resetPortalStateForTest } from '../public/js/lecturer.js';
import { t } from '../public/js/lecturer/i18n.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const FORM_ID = getCurrentEditionFormId();
const SCHEMA_KV_KEY = schemaKeyForForm(FORM_ID);

let ipCounter = 1;
const nextIp = () => `10.73.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`;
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

const api = (cookie, method, url, body) => fetch(`${BASE}${url}`, {
  method,
  headers: {
    'Content-Type': 'application/json', 'X-Requested-With': 'fetch', 'X-Forwarded-For': nextIp(), ...(cookie ? { Cookie: cookie } : {}),
  },
  body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
});

test('L0: schéma nese stav otevřeno/uzavřeno a odmítá rezervované klíče', () => {
  const schema = buildDefaultLecturerPortalSchema();
  assert.equal(schema.isOpen, true);
  assert.equal(validateLecturerPortalSchema(schema).data.isOpen, true);
  assert.equal(validateLecturerPortalSchema({ ...schema, isOpen: false }).data.isOpen, false);

  for (const key of ['id', 'archived', 'email', 'token']) {
    const bad = buildDefaultLecturerPortalSchema();
    bad.fields.push({ entity: 'workshop', key, type: 'text', label: { cs: `Pole ${key}` } });
    const r = validateLecturerPortalSchema(bad);
    assert.equal(r.valid, false, key);
    assert.match(r.errors.join(' '), /rezervovan/);
  }
});

test('makeColumnKey: nový sloupec nikdy nedostane rezervovaný klíč', () => {
  assert.equal(makeColumnKey('ID', []), 'id_2');
  assert.equal(makeColumnKey('Archived', []), 'archived_2');
  assert.equal(makeColumnKey('Email', ['name']), 'email_2');
  assert.equal(makeColumnKey('Token', []), 'token_2');
});

test('Studio helpery: možnosti jako řádky „hodnota | CS | EN | popis CS | popis EN“ a posun pole', () => {
  assert.equal(PORTAL_SELECT_VALUE, '__lecturer_portal__');
  const options = [
    { value: 'Low', label: { cs: 'Nízká', en: 'Low' }, desc: { cs: 'Přednáška', en: 'Talk' } },
    { value: 'High', label: { cs: 'High', en: '' }, desc: { cs: '', en: '' } },
  ];
  const text = formatPortalOptionsText(options);
  assert.equal(text, 'Low | Nízká | Low | Přednáška | Talk\nHigh');
  assert.deepEqual(parsePortalOptionsText(text), options);
  assert.deepEqual(parsePortalOptionsText('  \nA\n A |  | B  \n'), [
    { value: 'A', label: { cs: 'A', en: '' }, desc: { cs: '', en: '' } },
    { value: 'A', label: { cs: 'A', en: 'B' }, desc: { cs: '', en: '' } },
  ]);

  const fields = buildDefaultLecturerPortalSchema().fields;
  const lecturerKeys = () => fields.filter((f) => f.entity === 'lecturer').sort((a, b) => a.order - b.order).map((f) => f.key);
  movePortalField(fields, 'lecturer', 'stay_type', -1);
  assert.deepEqual(lecturerKeys().slice(0, 2), ['stay_type', 'name']);
  movePortalField(fields, 'lecturer', 'stay_type', -1); // už je první – beze změny
  assert.deepEqual(lecturerKeys().slice(0, 2), ['stay_type', 'name']);
  movePortalField(fields, 'lecturer', 'photo_attachment_id', 1); // už je poslední – beze změny
  assert.equal(lecturerKeys().at(-1), 'photo_attachment_id');
  assert.equal(fields.find((f) => f.entity === 'workshop' && f.key === 'name').order, 100, 'workshop pole se nehýbou');
});

test('Studio: nadpis bloku (sekce) jde upravit přímo v řádku bloku (ticket #32)', () => {
  const html = renderPortalBlockRow({ entity: 'workshop', key: 'preferred_slots', block: { cs: 'Technické <zajištění>', en: 'Technical' } });
  assert.match(html, /<tr class="portal-block-row" data-entity="workshop" data-key="preferred_slots">/);
  assert.match(html, /data-prop="block\.cs"[^>]*value="Technické &lt;zajištění&gt;"/);
  assert.match(html, /data-prop="block\.en"[^>]*value="Technical"/);
  assert.equal(renderPortalBlockRow({ entity: 'lecturer', key: 'email', block: { cs: '', en: '' } }), '');
});

test('/lektori: uzavřený portál se pozná ze schématu a má hlášku CS/EN', async () => {
  const origFetch = globalThis.fetch;
  const fields = buildDefaultLecturerPortalSchema().fields;
  const respond = (isOpen) => async () => new Response(JSON.stringify({ ok: true, isOpen, fields }), { status: 200 });
  try {
    resetPortalStateForTest('cs');
    globalThis.fetch = respond(false);
    assert.equal(await loadPortalSchema(), true);
    assert.equal(portalState.isClosed, true);
    globalThis.fetch = respond(true);
    await loadPortalSchema();
    assert.equal(portalState.isClosed, false);
  } finally {
    globalThis.fetch = origFetch;
    resetPortalStateForTest('cs');
  }
  assert.match(t('cs', 'portalClosed'), /uzavřený/);
  assert.match(t('en', 'portalClosed'), /closed/);
  const source = fs.readFileSync('public/js/lecturer.js', 'utf8');
  assert.match(source, /portalState\.isClosed\) \{ portalState\.mode = 'loading'/, 'init při uzavření nezobrazí formulář');
});

test('Studio HTML: kontejner editoru portálu, modal pole a zvýšené verze skriptů', () => {
  const html = fs.readFileSync('public/index.html', 'utf8');
  assert.match(html, /id="lecturerPortalView"/);
  assert.match(html, /id="portalFieldModalBackdrop"/);
  assert.doesNotMatch(html, /form\.js\?v=38"/);
  const lecturerHtml = fs.readFileSync('public/lecturer.html', 'utf8');
  assert.doesNotMatch(lecturerHtml, /lecturer\.js\?v=1"/);
});

test('Repo + číselníky: stav portálu, PUT bez isOpen ho zachová a sloupec portálu chrání Číselníky', () => {
  const original = kvGet(SCHEMA_KV_KEY, null);
  const stamp = Date.now();
  let createdKey = '';
  try {
    setLecturerPortalOpen(false, { actor: 'Test', formId: FORM_ID });
    assert.equal(findLecturerPortalSchema(FORM_ID).isOpen, false);
    const audit = db.prepare("SELECT note FROM audit_log WHERE action = 'lecturer_portal_schema' ORDER BY id DESC LIMIT 1").get();
    assert.match(audit.note, /uzavřen/);

    const schema = buildDefaultLecturerPortalSchema();
    delete schema.isOpen;
    const label = `Studio otázka ${stamp}`;
    schema.fields.push({ entity: 'workshop', key: '', type: 'select', label: { cs: label }, options: [{ value: 'A' }, { value: 'B' }] });
    const saved = updateLecturerPortalSchema(schema, { actor: 'Test', formId: FORM_ID }).schema;
    assert.equal(saved.isOpen, false, 'PUT bez isOpen nesmí portál otevřít');
    createdKey = saved.fields.find((f) => f.label.cs === label).key;
    assert.equal(updateLecturerPortalSchema({ fields: saved.fields, isOpen: 'true' }, { actor: 'Test', formId: FORM_ID }).schema.isOpen, false, 'jen boolean mění stav');
    assert.equal(updateLecturerPortalSchema(saved.fields, { actor: 'Test', formId: FORM_ID }).schema.isOpen, false, 'holé pole polí stav nemění');

    const catalog = requireCatalog('workshops', { formId: FORM_ID });
    const column = listColumns(catalog.id).find((c) => c.key === createdKey);
    assert.throws(() => deleteColumn(catalog.id, column.id, 'Test'), (err) => err.status === 409 && /lektorský portál/i.test(err.message));
    assert.throws(() => updateColumn(catalog.id, column.id, { options: ['A'] }, 'Test'), (err) => err.status === 409 && /Form Studi/.test(err.message));
    // Přejmenování sloupce i uložení se stejnými možnostmi projde
    updateColumn(catalog.id, column.id, { label: `${label} (přejmenováno)`, options: ['A', 'B'] }, 'Test');

    setLecturerPortalOpen(true, { actor: 'Test', formId: FORM_ID });
    assert.equal(findLecturerPortalSchema(FORM_ID).isOpen, true);
  } finally {
    if (original) kvSet(SCHEMA_KV_KEY, original);
    if (createdKey) {
      const catalog = requireCatalog('workshops', { formId: FORM_ID });
      const col = listColumns(catalog.id).find((c) => c.key === createdKey);
      if (col) deleteColumn(catalog.id, col.id, 'Test cleanup');
    }
  }
});

test('API: PATCH stavu portálu (403 bez práva), uzavřený portál odmítá zápisy, veřejné GET vrací isOpen', async () => {
  const original = kvGet(SCHEMA_KV_KEY, null);
  const stamp = Date.now();
  const plainEmail = `lec.studio.plain.${stamp}@test.local`;
  const plainId = tx(() => Number(db.prepare(`
    INSERT INTO users (email, name, role, status, columns, can_manage_studio, access_admin, is_test, created_at)
    VALUES (?, 'Lecturer Studio Test', 'admin', 'active', '["first_name"]', 0, 1, 1, datetime('now'))
  `).run(plainEmail).lastInsertRowid));
  try {
    const superadmin = await devLogin('superadmin@test.local');
    const plain = await devLogin(plainEmail);
    assert.equal((await api(plain, 'PATCH', '/api/admin/lecturer-portal/status', { isOpen: false })).status, 403);
    assert.equal((await api(superadmin, 'PATCH', '/api/admin/lecturer-portal/status', { isOpen: 'ne' })).status, 400);

    const closeRes = await api(superadmin, 'PATCH', '/api/admin/lecturer-portal/status', { isOpen: false });
    assert.equal(closeRes.status, 200);
    assert.equal((await closeRes.json()).isOpen, false);

    const pub = await (await api(null, 'GET', '/api/lecturer-portal/schema')).json();
    assert.equal(pub.isOpen, false);
    assert.ok(pub.fields.length > 0, 'schéma se vrací i při uzavření');

    const email = `closed.${stamp}@test.local`;
    const submit = await api(null, 'POST', '/api/lecturer-portal/submit', {
      email, lecturer: { name: 'Zavřeno' }, workshops: [{ name: `WS ${stamp}`, recording_consent: 'Ano' }],
    });
    assert.equal(submit.status, 403);
    assert.match((await submit.json()).error, /uzavřen/);
    assert.equal((await api(null, 'POST', '/api/lecturer-portal/lookup', { email })).status, 403);
    assert.equal((await api(null, 'PUT', '/api/lecturer-portal/session', { token: 'x', lecturer: { name: 'X' } })).status, 403);

    const adminGet = await (await api(superadmin, 'GET', '/api/admin/lecturer-portal/schema')).json();
    assert.equal(adminGet.isOpen, false);

    const openRes = await api(superadmin, 'PATCH', '/api/admin/lecturer-portal/status', { isOpen: true });
    assert.equal((await openRes.json()).isOpen, true);
    assert.equal((await (await api(null, 'GET', '/api/lecturer-portal/schema')).json()).isOpen, true);
  } finally {
    if (original) kvSet(SCHEMA_KV_KEY, original);
    tx(() => db.prepare('DELETE FROM users WHERE id = ?').run(plainId));
  }
});

test('Fáze 4b Studio: per-edition formId v schema/PUT/PATCH, badge aktuálního ročníku a přepnutí v studio-shell.js', async () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const origFetch = globalThis.fetch;
  const origUser = studio.currentUser;
  const origForm = studio.currentForm;
  const origForms = studio.availableForms;

  const makeClassList = () => {
    const set = new Set();
    return { add: (c) => set.add(c), remove: (c) => set.delete(c), toggle: (c, f) => (f ? set.add(c) : set.delete(c)), contains: (c) => set.has(c) };
  };
  const makeEl = (id) => ({
    id, textContent: '', innerHTML: '', className: '', hidden: false, value: '',
    classList: makeClassList(), style: {}, addEventListener() {},
  });
  const ids = [
    'builderModeView', 'lecturerPortalView', 'participantShareUrl', 'quickStatusToggleBtn',
    'portalEditionBadge', 'portalLecturerTbody', 'portalWorkshopTbody', 'winActionToast',
  ];
  const dom = new Map(ids.map((id) => [id, makeEl(id)]));
  const sheetEl = makeEl('sheet');
  globalThis.document = {
    body: { appendChild() {} },
    getElementById: (id) => dom.get(id) || null,
    createElement: (tag) => makeEl(tag),
    querySelector: (sel) => (sel === '.studio-topbar-sheet' ? sheetEl : null),
  };
  globalThis.window = { location: { origin: 'https://mc.test' } };

  const requests = [];
  const defaultFields = buildDefaultLecturerPortalSchema().fields;
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    requests.push({ url: String(url), method, body });
    if (String(url).includes('/api/admin/lecturer-portal/schema') && method === 'GET') {
      const fid = new URL(url, 'https://mc.test').searchParams.get('formId');
      return new Response(JSON.stringify({ ok: true, isOpen: fid !== '22', fields: defaultFields }), { status: 200 });
    }
    if (String(url).endsWith('/api/admin/lecturer-portal/schema') && method === 'PUT') {
      return new Response(JSON.stringify({ ok: true, isOpen: true, fields: body.fields }), { status: 200 });
    }
    if (String(url).endsWith('/api/admin/lecturer-portal/status') && method === 'PATCH') {
      return new Response(JSON.stringify({ ok: true, isOpen: body.isOpen }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  try {
    const form1 = { id: 11, slug: 'mc-2026', title: 'MC 2026', is_current_edition: true };
    const form2 = { id: 22, slug: 'mc-2027', title: 'MC 2027', is_current_edition: false };
    studio.currentUser = { permissions: { superadmin: true } };
    studio.availableForms = [form1, form2];
    studio.currentForm = form1;
    initLecturerPortalStudio();

    await showLecturerPortalEditor();
    assert.equal(isLecturerPortalActive(), true);
    assert.ok(requests.some((r) => r.method === 'GET' && r.url.includes('/api/admin/lecturer-portal/schema?formId=11')));
    assert.match(dom.get('portalEditionBadge').textContent, /MC 2026.*⭐ Aktuální ročník \(živě na \/lektori\)/);
    assert.equal(dom.get('portalEditionBadge').classList.contains('is-non-current'), false);
    assert.equal(dom.get('quickStatusToggleBtn').textContent, '🟢 Otevřeno');

    await saveLecturerPortalSchema();
    const putReq = requests.find((r) => r.method === 'PUT');
    assert.equal(putReq.body.formId, 11);

    // Přepnutí ročníku v studio-shell.js musí přenačíst schéma pro formId=22 a zobrazit varování
    await onSelectPublicForm('mc-2027');
    assert.equal(studio.currentForm.id, 22);
    assert.ok(requests.some((r) => r.method === 'GET' && r.url.includes('/api/admin/lecturer-portal/schema?formId=22')));
    assert.match(dom.get('portalEditionBadge').textContent, /MC 2027.*⚠️ Jiný než aktuální ročník – \/lektori běží nad aktuálním ročníkem/);
    assert.equal(dom.get('portalEditionBadge').classList.contains('is-non-current'), true);
    assert.equal(dom.get('quickStatusToggleBtn').textContent, '🔴 Uzavřeno');

    await toggleLecturerPortalOpen();
    const patchReq = requests.find((r) => r.method === 'PATCH');
    assert.deepEqual(patchReq.body, { formId: 22, isOpen: true });
    assert.equal(dom.get('quickStatusToggleBtn').textContent, '🟢 Otevřeno');
  } finally {
    clearActionToast();
    hideLecturerPortalEditor();
    studio.currentUser = origUser;
    studio.currentForm = origForm;
    studio.availableForms = origForms;
    globalThis.document = origDoc;
    globalThis.window = origWin;
    globalThis.fetch = origFetch;
  }
});

test('Studio #325: modal pole typu equipment (workshop.note) zobrazí a uloží upravené Možnosti', async () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const origFetch = globalThis.fetch;
  const origUser = studio.currentUser;
  const origForm = studio.currentForm;
  const origForms = studio.availableForms;

  const makeEl = (id) => ({
    id, textContent: '', innerHTML: '', className: '', hidden: false, disabled: false, checked: false, value: '',
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    style: {}, addEventListener() {}, querySelectorAll: () => [],
  });
  const ids = [
    'builderModeView', 'lecturerPortalView', 'participantShareUrl', 'quickStatusToggleBtn',
    'portalEditionBadge', 'portalLecturerTbody', 'portalWorkshopTbody', 'winActionToast',
    'portalFieldModalBackdrop', 'pfModalTitle', 'pfEntity', 'pfType', 'pfKeyInfo',
    'pfLabelCs', 'pfLabelEn', 'pfBlockCs', 'pfBlockEn', 'pfHelpCs', 'pfHelpEn', 'pfPlaceholderCs', 'pfPlaceholderEn',
    'pfOptions', 'pfOptionsGroup', 'pfMaxWords', 'pfMaxWordsGroup', 'pfVisible', 'pfRequired', 'pfRemoveBtn', 'pfSubmitBtn',
  ];
  const dom = new Map(ids.map((id) => [id, makeEl(id)]));
  globalThis.document = {
    body: { appendChild() {} },
    getElementById: (id) => dom.get(id) || null,
    createElement: (tag) => makeEl(tag),
    querySelector: () => null,
  };
  globalThis.window = { location: { origin: 'https://mc.test' } };

  let savedFields = null;
  const defaultFields = buildDefaultLecturerPortalSchema().fields;
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    if (String(url).includes('/api/admin/lecturer-portal/schema') && method === 'GET') {
      return new Response(JSON.stringify({ ok: true, isOpen: true, fields: defaultFields }), { status: 200 });
    }
    if (String(url).endsWith('/api/admin/lecturer-portal/schema') && method === 'PUT') {
      const body = JSON.parse(init.body);
      savedFields = body.fields;
      return new Response(JSON.stringify({ ok: true, isOpen: true, fields: body.fields }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  try {
    const form1 = { id: 11, slug: 'mc-2026', title: 'MC 2026', is_current_edition: true };
    studio.currentUser = { permissions: { superadmin: true } };
    studio.availableForms = [form1];
    studio.currentForm = form1;
    await showLecturerPortalEditor();

    openLecturerPortalFieldModal('workshop', 'note');
    assert.equal(dom.get('pfOptionsGroup').hidden, false);
    assert.equal(dom.get('pfOptions').value, 'Projektor |  | Projector');

    dom.get('pfOptions').value = 'Projektor | Projektor | Projector\nFlipchart\nOzvučení | Ozvučení sálu | Sound system';
    await submitLecturerPortalFieldModal();
    await saveLecturerPortalSchema();

    const savedNote = savedFields.find((f) => f.entity === 'workshop' && f.key === 'note');
    assert.deepEqual(savedNote.options, [
      { value: 'Projektor', label: { cs: 'Projektor', en: 'Projector' }, desc: { cs: '', en: '' } },
      { value: 'Flipchart', label: { cs: 'Flipchart', en: '' }, desc: { cs: '', en: '' } },
      { value: 'Ozvučení', label: { cs: 'Ozvučení sálu', en: 'Sound system' }, desc: { cs: '', en: '' } },
    ]);
  } finally {
    clearActionToast();
    hideLecturerPortalEditor();
    studio.currentUser = origUser;
    studio.currentForm = origForm;
    studio.availableForms = origForms;
    globalThis.document = origDoc;
    globalThis.window = origWin;
    globalThis.fetch = origFetch;
  }
});
