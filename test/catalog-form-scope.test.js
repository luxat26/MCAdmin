// Issue #356: číselník jiného ročníku se s uvedeným formId nikdy nepřečte ani nezmění.
import test from 'node:test';
import assert from 'node:assert/strict';
import { db, getCurrentEditionFormId, insertRegistration } from '../src/db.js';
import { createForm, deleteForm } from '../src/db/repos/forms.repo.js';
import { createCatalog, createColumn, findCatalog, getCatalogDetail, listCatalogs, updateColumn } from '../src/db/repos/catalogs.repo.js';
import { createRow } from '../src/db/repos/catalog-rows.repo.js';
import { CatalogError } from '../src/domain/catalog-values.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const API = '/api/admin/catalogs';
const ACTOR = 'scope@test.local';
const INVALID = ['formId=-1', 'formId=1.5', 'formId=0', 'formId=abc', 'formId=1&formId=2'];

async function login() {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email: 'superadmin@test.local' }),
  });
  assert.equal(res.status, 200);
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

/** Ročník A = aktuální, ročník B = nový; v A je vlastní tabulka s řádkem a sloupcem. */
async function withEditions(run) {
  const stamp = `${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
  const cookie = await login();
  const api = async (method, url, body) => {
    const res = await fetch(`${BASE}${API}${url}`, {
      method,
      headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const a = getCurrentEditionFormId();
  const b = createForm({ slug: `scope-${stamp}`, title: `Scope ${stamp}`, actor: ACTOR });
  let custom = null;
  try {
    custom = createCatalog({ name: `Scope ${stamp}` }, ACTOR, { formId: a });
    custom = createColumn(custom.id, { label: 'Poznámka', type: 'text' }, ACTOR);
    const row = createRow(custom.id, { name: 'Řádek', poznamka: 'původní' }, ACTOR);
    await run({ api, a, b, custom, row, column: custom.columns.find((c) => c.key === 'poznamka'), stamp });
  } finally {
    if (custom) db.prepare('DELETE FROM catalogs WHERE id = ?').run(custom.id);
    db.prepare('DELETE FROM registrations WHERE form_id = ?').run(b);
    deleteForm(b, { actor: ACTOR });
  }
}

/** Všechny endpointy s `:catalogId`. */
const endpoints = (key, rowId, columnId) => [
  ['GET', `/${key}`],
  ['GET', `/${key}/occupancy`],
  ['GET', `/${key}/rows/${rowId}/impact`],
  ['GET', `/${key}/rows/${rowId}/usage`],
  ['PATCH', `/${key}`, { name: 'Změněno' }],
  ['POST', `/${key}/columns`, { label: 'Nový', type: 'text' }],
  ['PATCH', `/${key}/columns/${columnId}`, { label: 'Změněno' }],
  ['DELETE', `/${key}/columns/${columnId}`],
  ['POST', `/${key}/rows`, { data: { name: 'Nový' } }],
  ['PATCH', `/${key}/rows/${rowId}`, { data: { name: 'Změněno' } }],
  ['POST', `/${key}/rows/${rowId}/archive`, { archived: true }],
  ['DELETE', `/${key}/rows/${rowId}`],
  ['DELETE', `/${key}`],
];

test('Issue #356: ID i slug číselníku jiného ročníku vrátí 404 a nic nezmění', () => withEditions(async ({ api, a, b, custom, row, column }) => {
  const before = JSON.stringify(getCatalogDetail(custom.id));
  for (const key of [custom.id, custom.slug]) {
    for (const [method, url, body] of endpoints(key, row.id, column.id)) {
      assert.equal((await api(method, `${url}?formId=${b}`, body)).status, 404, `${method} ${url}?formId=B`);
      assert.equal((await api(method, `${url}?formId=999999`, body)).status, 404, `${method} ${url}?formId=999999`);
      if (method !== 'GET') {
        const inBody = await api(method, url, { ...body, formId: b });
        assert.equal(inBody.status, 404, `${method} ${url} s formId v těle`);
      }
    }
  }
  assert.equal(JSON.stringify(getCatalogDetail(custom.id)), before);

  // Vlastní ročník a požadavek bez formId fungují dál.
  for (const key of [custom.id, custom.slug]) {
    for (const query of ['', '?formId=', `?formId=${a}`]) {
      assert.equal((await api('GET', `/${key}${query}`)).body.formId, a, `/${key}${query}`);
      assert.equal((await api('GET', `/${key}/occupancy${query}`)).status, 200);
      assert.equal((await api('GET', `/${key}/rows/${row.id}/impact${query}`)).status, 200);
      assert.equal((await api('GET', `/${key}/rows/${row.id}/usage${query}`)).status, 200);
    }
  }
}));

test('Issue #356: neplatné formId vrátí 400 v adrese i v těle a nenahradí se aktuálním ročníkem', () => withEditions(async ({ api, a, b, custom, row, column }) => {
  const before = JSON.stringify(getCatalogDetail(custom.id));
  const general = [
    ['GET', ''], ['GET', '/program-schedule'], ['GET', '/program-roster'], ['GET', '/picker-options'], ['GET', '/workshop-plan'],
    ['GET', '/workshops'], ['POST', '', { name: 'Neplatný ročník' }], ['POST', '/workshop-plan'], ['POST', '/workshop-detail'],
  ];
  const all = [...general, ...endpoints(custom.id, row.id, column.id), ...endpoints(custom.slug, row.id, column.id)];
  for (const [method, url, body] of all) {
    for (const query of INVALID) {
      const res = await api(method, `${url}?${query}`, body);
      assert.equal(res.status, 400, `${method} ${url}?${query}`);
      assert.ok(res.body.error);
    }
    if (method === 'GET') continue;
    for (const formId of [-1, 1.5, 0, 'abc', true, [a]]) {
      assert.equal((await api(method, url, { ...body, formId })).status, 400, `${method} ${url} tělo ${JSON.stringify(formId)}`);
    }
    // Rozpor mezi adresou a tělem se odmítne v obou směrech.
    assert.equal((await api(method, `${url}?formId=${a}`, { ...body, formId: b })).status, 400, `${method} ${url} rozpor A/B`);
    assert.equal((await api(method, `${url}?formId=${b}`, { ...body, formId: a })).status, 400, `${method} ${url} rozpor B/A`);
  }
  assert.equal(JSON.stringify(getCatalogDetail(custom.id)), before);
}));

test('Issue #356: tisk a výběry – neexistující ročník 404, prázdné formId = aktuální ročník', () => withEditions(async ({ api, a, b }) => {
  for (const url of ['/program-schedule', '/program-roster', '/picker-options']) {
    assert.equal((await api('GET', `${url}?formId=999999`)).status, 404, url);
    for (const query of ['', '?formId=', `?formId=${b}`]) assert.equal((await api('GET', `${url}${query}`)).status, 200, `${url}${query}`);
  }
  assert.equal((await api('GET', '/program-schedule')).body.formId, a);
  assert.equal((await api('GET', `/program-roster?formId=${b}`)).body.formId, b);
}));

test('Issue #356: zápis se shodným formId v adrese i těle a bez formId podle ID funguje i ve starším ročníku', () => withEditions(async ({ api, b, stamp }) => {
  const lecturers = findCatalog('lecturers', { formId: b });
  const created = await api('POST', `/lecturers/rows?formId=${b}`, { data: { name: `Lektor ${stamp}` }, formId: b });
  assert.equal(created.status, 200);
  assert.equal(created.body.catalogId, lecturers.id);
  // Okno Číselníky posílá zápisy podle ID bez formId, i když je otevřený jiný než aktuální ročník.
  assert.equal((await api('GET', `/${lecturers.id}`)).body.formId, b);
  assert.equal((await api('PATCH', `/${lecturers.id}/rows/${created.body.id}`, { data: { note: 'x' } })).status, 200);
  assert.equal((await api('GET', `/${lecturers.id}/rows/${created.body.id}/impact?formId=${b}`)).body.formId, b);
  // Slug lektorů existuje v obou ročnících, řádek jen v B.
  assert.equal((await api('GET', `/lecturers/rows/${created.body.id}/impact`)).status, 404);
  assert.equal((await api('DELETE', `/${lecturers.id}/rows/${created.body.id}`)).status, 200);
}));

test('Issue #356: řádek a sloupec musí patřit číselníku v adrese', () => withEditions(async ({ api, a, b, custom, row, column, stamp }) => {
  const foreign = createRow('workshops', { name: `Cizí ${stamp}` }, ACTOR, { formId: b });
  const before = JSON.stringify(getCatalogDetail(custom.id));
  for (const [method, url, body] of endpoints('workshops', row.id, column.id).filter(([, u]) => u.includes(`/${row.id}`) || u.includes(`/${column.id}`))) {
    assert.equal((await api(method, `${url}?formId=${a}`, body)).status, 404, `${method} ${url}`);
  }
  assert.equal(JSON.stringify(getCatalogDetail(custom.id)), before);
  assert.equal((await api('GET', `/workshops/rows/${foreign.id}/impact?formId=${a}`)).status, 404);
  assert.equal((await api('GET', `/workshops/rows/${foreign.id}/impact?formId=${b}`)).body.totalAffected, 0);
}));

test('Issue #356: repo – neplatné formId je CatalogError 400, ID mimo ročník se nenajde', () => withEditions(async ({ a, b, custom }) => {
  const is400 = (e) => e instanceof CatalogError && e.status === 400;
  for (const formId of [-1, 1.5, 0, 'abc']) {
    assert.throws(() => findCatalog('workshops', { formId }), is400);
    assert.throws(() => findCatalog(custom.id, { formId }), is400);
    assert.throws(() => listCatalogs(formId), is400);
  }
  assert.throws(() => findCatalog('workshops'), is400);
  assert.equal(findCatalog(custom.id, { formId: b }), null);
  assert.equal(findCatalog(custom.id, { formId: a }).id, custom.id);
  assert.equal(findCatalog(custom.id).id, custom.id);
}));

test('Issue #356: změna zápisu možnosti se propíše do řádků i registrací ročníku', () => withEditions(async ({ api, b, stamp }) => {
  const wasLive = (await api('GET', '/live')).body.enabled;
  try {
    assert.equal((await api('PUT', '/live', { enabled: true })).status, 200);
    const from = `Bílé ${stamp}`;
    const to = `bile ${stamp}`;
    const shirts = getCatalogDetail('tshirts', { formId: b });
    const color = shirts.columns.find((c) => c.key === 'color');
    const size = shirts.columns.find((c) => c.key === 'size').options[0];
    const url = `/tshirts/columns/${color.id}?formId=${b}`;
    assert.equal((await api('PATCH', url, { options: [from, 'Zelené'] })).status, 200);
    const shirt = createRow(shirts.id, { size, color: from, stock: 5 }, ACTOR);
    const regId = insertRegistration({
      first_name: 'Test', last_name: 'Zápis', email: `respell.${stamp}@test.local`, tshirt_wanted: 'Ano', tshirt_size: size, tshirt_color: from,
    }, { formId: b });

    assert.equal((await api('PATCH', url, { options: ['Zelené'] })).status, 409, 'odebrat používanou možnost nejde');
    const res = await api('PATCH', url, { options: [to, 'Zelené'] });
    assert.equal(res.status, 200);
    const saved = res.body.rows.find((r) => r.id === shirt.id);
    assert.equal(saved.data.color, to);
    assert.deepEqual(saved.aliases.color, [from]);
    assert.equal(db.prepare('SELECT tshirt_color AS c FROM registrations WHERE id = ?').get(regId).c, to);
    assert.equal((await api('GET', `/tshirts/occupancy?formId=${b}`)).body.counts[shirt.id], 1);
    const cascade = db.prepare("SELECT old_value FROM audit_log WHERE action = 'catalog_cascade' AND field = 'catalog:tshirts' ORDER BY id DESC LIMIT 1").get();
    assert.deepEqual(JSON.parse(cascade.old_value), [{ field: 'tshirt_color', from, to, count: 1, ids: [regId] }]);
  } finally {
    if (!wasLive) await api('PUT', '/live', { enabled: false });
  }
}));

test('Issue #356: možnost s pevným významem v kódu si používaný zápis nechá', () => withEditions(async ({ b, stamp }) => {
  const rooms = getCatalogDetail('rooms_accommodation', { formId: b });
  const audience = rooms.columns.find((c) => c.key === 'audience');
  const house = createRow('houses', { name: `Dům ${stamp}` }, ACTOR, { formId: b });
  createRow(rooms.id, { house: house.id, name: 'Pokoj 1', beds: 2, audience: 'Jen ženy' }, ACTOR);
  const options = audience.options.map((o) => (o === 'Jen ženy' ? 'jen zeny' : o));
  assert.throws(() => updateColumn(rooms.id, audience.id, { options }, ACTOR), (e) => e.status === 409);
}));
