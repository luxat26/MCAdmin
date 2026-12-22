import test from 'node:test';
import assert from 'node:assert/strict';
import { db, createForm, getForm, deleteForm, allCustomFields } from '../src/db.js';
import { getFormRules } from '../src/db/repos/form-rules.repo.js';
import { permissions, publicUser } from '../src/auth.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const RULES = [{ when: { field: 'gender', op: 'eq', value: 'Muž' }, then: [{ action: 'hide', fields: ['diet'] }] }];

async function devLogin(email) {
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
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

/** Admin s danými právy (sloupec → 1); nevyjmenovaná práva mají výchozí hodnotu z DB. */
function createAdmin(email, grants) {
  const cols = Object.keys(grants);
  const r = db.prepare(`
    INSERT INTO users (email, name, role, status, columns, is_test, created_at${cols.map((c) => `, ${c}`).join('')})
    VALUES (?, 'RBAC Test', 'admin', 'active', '["first_name"]', 1, datetime('now')${cols.map(() => ', ?').join('')})
  `).run(email, ...Object.values(grants));
  return Number(r.lastInsertRowid);
}

const ROLES = {
  // Práva k registracím v tabulce nesmí otevřít správu ročníků ani Studia.
  create: { grants: { can_create: 1 }, databases: false, studio: false },
  edit: { grants: { can_edit: 1 }, databases: false, studio: false },
  delete: { grants: { can_delete: 1 }, databases: false, studio: false },
  records: { grants: { can_create: 1, can_edit: 1, can_delete: 1 }, databases: false, studio: false },
  databases: { grants: { can_manage_databases: 1 }, databases: true, studio: false },
  studio: { grants: { can_manage_studio: 1 }, databases: false, studio: true },
  superadmin: { email: 'superadmin@test.local', databases: true, studio: true },
};

test('#348 API: ročníky, pravidla a vlastní otázky jen s canManageDatabases / canManageStudio', async (t) => {
  const stamp = Date.now();
  const userIds = [];
  const formIds = new Set();
  const fieldKeys = new Set();
  // Vlastní otázky jen přes API: server drží jejich seznam v paměti a změnu z testovacího procesu by neviděl.
  const superCookie = await devLogin('superadmin@test.local');

  try {
    for (const [name, role] of Object.entries(ROLES)) {
      await t.test(`role: ${name}`, async () => {
        const email = role.email || `rbac.${name}.${stamp}@test.local`;
        if (role.grants) userIds.push(createAdmin(email, role.grants));
        const cookie = await devLogin(email);
        const expected = (allowed) => (allowed ? 200 : 403);
        const either = role.databases || role.studio;

        const formId = createForm({ slug: `rbac-${name}-${stamp}`, title: `RBAC ${name}` });
        formIds.add(formId);
        const seeded = await api(superCookie, 'POST', '/api/admin/custom-fields', { label: `Rbac ${name} ${stamp}`, type: 'text', formId });
        assert.equal(seeded.status, 200);
        const fieldKey = seeded.body.key;
        fieldKeys.add(fieldKey);

        const created = await api(cookie, 'POST', '/api/admin/forms', { title: `Nový ${name}`, slug: `rbac-new-${name}-${stamp}` });
        if (created.body.form?.id) formIds.add(created.body.form.id);
        assert.equal(created.status, expected(role.databases), 'POST /forms');

        const patched = await api(cookie, 'PATCH', `/api/admin/forms/${formId}`, { title: `Změněno ${name}` });
        assert.equal(patched.status, expected(either), 'PATCH /forms/:id');
        assert.equal(getForm(formId).title, either ? `Změněno ${name}` : `RBAC ${name}`);

        const rules = await api(cookie, 'PUT', `/api/admin/forms/${formId}/rules`, { rules: RULES });
        assert.equal(rules.status, expected(either), 'PUT /forms/:id/rules');
        assert.equal(getFormRules(formId).length, either ? 1 : 0);

        const newField = await api(cookie, 'POST', '/api/admin/custom-fields', { label: `Nová ${name} ${stamp}`, type: 'text', formId });
        if (newField.body.key) fieldKeys.add(newField.body.key);
        assert.equal(newField.status, expected(role.studio), 'POST /custom-fields');

        const fieldUrl = `/api/admin/custom-fields/${fieldKey}?formId=${formId}`;
        assert.equal((await api(cookie, 'PATCH', fieldUrl, { type: 'number' })).status, expected(role.studio), 'PATCH /custom-fields/:key');
        assert.equal(allCustomFields().find((f) => f.key === fieldKey).type, role.studio ? 'number' : 'text');

        assert.equal((await api(cookie, 'DELETE', fieldUrl)).status, expected(role.studio), 'DELETE /custom-fields/:key');
        assert.equal(allCustomFields().some((f) => f.key === fieldKey), !role.studio);

        assert.equal((await api(cookie, 'DELETE', `/api/admin/forms/${formId}`)).status, expected(role.databases), 'DELETE /forms/:id');
        assert.equal(Boolean(getForm(formId)), !role.databases);
      });
    }

    await t.test('Práva k registracím dál fungují: založit, upravit a smazat přihlášku', async () => {
      const cookie = await devLogin(`rbac.records.${stamp}@test.local`);
      const formId = createForm({ slug: `rbac-reg-${stamp}`, title: 'RBAC registrace' });
      formIds.add(formId);
      const created = await api(cookie, 'POST', '/api/admin/registrations', { formId, data: { first_name: 'Test', last_name: 'Rbac', email: `rbac.reg.${stamp}@test.local` } });
      assert.equal(created.status, 200, JSON.stringify(created.body));
      const url = `/api/admin/registrations/${created.body.id}`;
      assert.equal((await api(cookie, 'PATCH', url, { field: 'first_name', value: 'Upraveno' })).status, 200);
      assert.equal((await api(cookie, 'DELETE', url)).status, 200);
    });
  } finally {
    for (const id of formIds) { try { deleteForm(id); } catch {} }
    for (const key of fieldKeys) await api(superCookie, 'DELETE', `/api/admin/custom-fields/${key}`);
    for (const id of userIds) db.prepare('DELETE FROM users WHERE id = ?').run(id);
  }
  assert.deepEqual(allCustomFields().filter((f) => fieldKeys.has(f.key)), [], 'test po sobě uklidí vlastní otázky');
});

test('#348 permissions() a publicUser(): canManageDatabases / canManageStudio se neodvozují z práv k registracím', () => {
  const row = { id: 1, email: 'rbac@test.local', role: 'admin', status: 'active', columns: '[]', can_create: 1, can_edit: 1, can_delete: 1 };
  for (const result of [permissions(row), publicUser(row), publicUser(row).permissions]) {
    assert.equal(result.canManageDatabases, false);
    assert.equal(result.canManageStudio, false);
    assert.equal(result.canEdit, true);
  }
  assert.equal(permissions({ ...row, can_manage_databases: 1 }).canManageDatabases, true);
  assert.equal(permissions({ ...row, can_manage_studio: 1 }).canManageStudio, true);
});
