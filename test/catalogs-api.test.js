import test from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../src/db.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

async function devLogin(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, `dev-login failed for ${email}`);
  const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(cookie, 'Session cookie must exist');
  return cookie;
}

function api(cookie, method, url, body, { ajax = true } = {}) {
  const headers = { Cookie: cookie, 'Content-Type': 'application/json' };
  if (ajax) headers['X-Requested-With'] = 'fetch';
  return fetch(`${BASE}${url}`, { method, headers, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
}

function createTempUser(email, canCatalogs) {
  const r = db.prepare(`
    INSERT INTO users (email, name, role, status, columns, can_catalogs, access_admin, is_test, created_at)
    VALUES (?, 'Catalogs Test', 'admin', 'active', '["first_name"]', ?, 1, 1, datetime('now'))
  `).run(email, canCatalogs ? 1 : 0);
  return Number(r.lastInsertRowid);
}

test('API /api/admin/catalogs: čtení, oprávnění canCatalogs a CRUD', async (t) => {
  const stamp = Date.now();
  const readerEmail = `catalogs.reader.${stamp}@test.local`;
  const editorEmail = `catalogs.editor.${stamp}@test.local`;
  const readerId = createTempUser(readerEmail, false);
  const editorId = createTempUser(editorEmail, true);
  let catalogId = null;

  try {
    const reader = await devLogin(readerEmail);
    const editor = await devLogin(editorEmail);

    await t.test('bez přihlášení 401', async () => {
      const res = await fetch(`${BASE}/api/admin/catalogs`, { headers: { 'X-Requested-With': 'fetch' } });
      assert.equal(res.status, 401);
    });

    await t.test('každý aktivní admin číselníky čte', async () => {
      assert.equal((await api(reader, 'GET', '/api/admin/catalogs')).status, 400);
      assert.equal((await api(reader, 'GET', '/api/admin/catalogs?formId=999999')).status, 404);
      const list = await (await api(reader, 'GET', '/api/admin/catalogs?formId=1')).json();
      assert.ok(list.some((c) => c.slug === 'workshops' && c.activeRows > 0));
      const res = await api(reader, 'GET', '/api/admin/catalogs/workshops');
      assert.equal(res.status, 200);
      const detail = await res.json();
      assert.ok(detail.columns.some((c) => c.key === 'lecturers' && c.type === 'link'));
      assert.equal((await api(reader, 'GET', '/api/admin/catalogs/neexistuje')).status, 404);
    });

    await t.test('/me hlásí právo canCatalogs', async () => {
      const me = await (await api(editor, 'GET', '/api/me')).json();
      const perms = me.permissions || me.user?.permissions || {};
      assert.equal(perms.canCatalogs, true);
    });

    await t.test('bez canCatalogs jsou zápisy zakázané (403)', async () => {
      const lecturers = await (await api(reader, 'GET', '/api/admin/catalogs/lecturers')).json();
      for (const [method, url, body] of [
        ['POST', '/api/admin/catalogs', { name: `X ${stamp}`, formId: 1 }],
        ['POST', `/api/admin/catalogs/${lecturers.id}/rows`, { data: { name: 'Nový lektor' } }],
        ['PATCH', `/api/admin/catalogs/${lecturers.id}/rows/${lecturers.rows[0].id}`, { data: { note: 'x' } }],
        ['DELETE', `/api/admin/catalogs/${lecturers.id}/rows/${lecturers.rows[0].id}`],
      ]) {
        const res = await api(reader, method, url, body);
        assert.equal(res.status, 403, `${method} ${url}`);
      }
    });

    await t.test('mutace bez X-Requested-With je odmítnutá (CSRF)', async () => {
      const res = await api(editor, 'POST', '/api/admin/catalogs', { name: `CSRF ${stamp}`, formId: 1 }, { ajax: false });
      assert.equal(res.status, 403);
    });

    await t.test('editor založí tabulku, sloupec a záznam; chyby vrací česky', async () => {
      assert.equal((await api(editor, 'POST', '/api/admin/catalogs', { name: `ChybíForm ${stamp}` })).status, 400);
      assert.equal((await api(editor, 'POST', '/api/admin/catalogs', { name: `NeexForm ${stamp}`, formId: 999999 })).status, 404);
      const created = await api(editor, 'POST', '/api/admin/catalogs', { name: `Technika ${stamp}`, group: 'Program', formId: 1 });
      assert.equal(created.status, 200);
      catalogId = (await created.json()).id;

      const col = await api(editor, 'POST', `/api/admin/catalogs/${catalogId}/columns`, { label: 'Kusů', type: 'number' });
      assert.equal(col.status, 200);

      const row = await api(editor, 'POST', `/api/admin/catalogs/${catalogId}/rows`, { data: { name: 'Projektor', kusu: '3' } });
      assert.equal(row.status, 200);
      const rowBody = await row.json();
      assert.deepEqual(rowBody.data, { name: 'Projektor', kusu: 3 });

      const bad = await api(editor, 'POST', `/api/admin/catalogs/${catalogId}/rows`, { data: { name: 'Plátno', kusu: 'hodně' } });
      assert.equal(bad.status, 400);
      assert.match((await bad.json()).error, /musí být číslo/);

      const dup = await api(editor, 'POST', `/api/admin/catalogs/${catalogId}/rows`, { data: { name: 'projektor' } });
      assert.equal(dup.status, 409);

      const archived = await api(editor, 'POST', `/api/admin/catalogs/${catalogId}/rows/${rowBody.id}/archive`, { archived: true });
      assert.equal((await archived.json()).archived, true);

      const usage = await api(editor, 'GET', `/api/admin/catalogs/${catalogId}/rows/${rowBody.id}/usage`);
      assert.deepEqual(await usage.json(), []);

      const del = await api(editor, 'DELETE', `/api/admin/catalogs/${catalogId}`);
      assert.equal(del.status, 200);
      catalogId = null;
    });

    await t.test('systémovou tabulku nejde smazat ani editorovi', async () => {
      const res = await api(editor, 'DELETE', '/api/admin/catalogs/workshops');
      assert.equal(res.status, 409);
    });
  } finally {
    if (catalogId) db.prepare('DELETE FROM catalogs WHERE id = ?').run(catalogId);
    db.prepare('DELETE FROM sessions WHERE user_id IN (?, ?)').run(readerId, editorId);
    db.prepare('DELETE FROM users WHERE id IN (?, ?)').run(readerId, editorId);
  }
});
