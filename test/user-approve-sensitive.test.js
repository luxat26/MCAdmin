import test from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../src/db.js';
import { COLUMNS, syncCustomFields } from '../src/fields.js';
import { openUserPermModal } from '../public/js/admin/windows/users.js';
import { adminState } from '../public/js/admin/core/index.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const getUser = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id);

async function devLogin(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, `dev-login failed for ${email}`);
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

async function call(cookie, method, path, body) {
  const res = await fetch(`${BASE}/api/admin/users${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', ...(cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

test('#481: schválení uživatele přes API bez columns neudělí citlivé sloupce (včetně vlastních)', async (t) => {
  const ids = [];
  const prefix = `apr481-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const customKey = `custom_sens_${Date.now()}`;
  const addUser = (label, fields = {}) => {
    const row = {
      email: `${prefix}-${label}@test.local`, name: label, role: 'admin', status: 'pending',
      columns: '[]', is_test: 1, created_at: '2026-01-01 00:00:00', ...fields,
    };
    const keys = Object.keys(row);
    const id = Number(db.prepare(`INSERT INTO users (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`)
      .run(...Object.values(row)).lastInsertRowid);
    ids.push(id);
    return id;
  };
  const customRowsBefore = db.prepare('SELECT * FROM custom_fields').all();
  db.prepare(`
    INSERT INTO custom_fields (key, label, type, required, group_name, options, sensitive, created_at)
    VALUES (?, 'Citlivá poznámka', 'text', 0, 'other', '[]', 1, datetime('now'))
  `).run(customKey);
  syncCustomFields(db.prepare('SELECT * FROM custom_fields').all());

  t.after(() => {
    for (const id of ids) db.prepare('DELETE FROM users WHERE id = ?').run(id);
    db.prepare('DELETE FROM custom_fields WHERE key = ?').run(customKey);
    syncCustomFields(customRowsBefore);
  });

  const superCookie = await devLogin('superadmin@test.local');
  const regularId = addUser('regular', { status: 'active', columns: '["first_name"]' });
  const regularCookie = await devLogin(getUser(regularId).email);

  await t.test('401/403 na POST /:id/approve', async () => {
    const targetId = addUser('auth-target');
    assert.equal((await call(null, 'POST', `/${targetId}/approve`, {})).status, 401);
    assert.equal((await call(regularCookie, 'POST', `/${targetId}/approve`, {})).status, 403);
    assert.equal(getUser(targetId).status, 'pending');
  });

  await t.test('bez columns vynechá birth_date, allergies i vlastní citlivé pole', async () => {
    const pendingId = addUser('default-approve');
    const res = await call(superCookie, 'POST', `/${pendingId}/approve`, {});
    assert.equal(res.status, 200);
    const granted = res.body.permissions.columns;
    assert.equal(granted.includes('birth_date'), false, 'birth_date nesmí být uděleno bez výslovného seznamu');
    assert.equal(granted.includes('allergies'), false, 'allergies nesmí být uděleno bez výslovného seznamu');
    assert.equal(granted.includes('first_name'), true, 'necitlivé sloupce mají být uděleny');
    assert.equal(granted.includes('email'), true);
    const expectedNonSensitive = COLUMNS.filter((c) => !c.sensitive).map((c) => c.key);
    assert.deepEqual([...granted].sort(), expectedNonSensitive.filter((k) => k !== customKey).sort());

    const { default: http } = await import('node:http');
    const { default: express } = await import('express');
    const { usersRouter } = await import('../src/routes/admin/users.routes.js');
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = { id: 999999, email: 'superadmin@test.local', name: 'Super' };
      req.perms = { superadmin: true, canService: true, columns: COLUMNS.map((c) => c.key) };
      next();
    });
    app.use(usersRouter);
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const customPendingId = addUser('custom-sens-approve');
      const r = await fetch(`http://127.0.0.1:${server.address().port}/${customPendingId}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(r.status, 200);
      const body = await r.json();
      assert.equal(body.permissions.columns.includes(customKey), false, 'vlastní citlivé pole nesmí být uděleno bez výslovného seznamu');
      assert.equal(body.permissions.columns.includes('birth_date'), false);
    } finally {
      server.close();
    }
  });

  await t.test('s výslovným columns od superadmina citlivý sloupec udělí', async () => {
    const pendingId = addUser('explicit-approve');
    const res = await call(superCookie, 'POST', `/${pendingId}/approve`, { columns: ['first_name', 'birth_date'] });
    assert.equal(res.status, 200);
    assert.deepEqual([...res.body.permissions.columns].sort(), ['birth_date', 'first_name']);
  });

  await t.test('existující aktivní uživatel si citlivý sloupec ponechá při PATCH bez columns', async () => {
    const activeId = addUser('existing-active', { status: 'active', columns: '["first_name","birth_date"]' });
    const res = await call(superCookie, 'PATCH', `/${activeId}`, { canExport: true });
    assert.equal(res.status, 200);
    assert.deepEqual([...res.body.permissions.columns].sort(), ['birth_date', 'first_name']);
  });
});

test('#481: openUserPermModal() nezaškrtne citlivé sloupce při schvalování, u existujícího ukáže skutečná práva', async (t) => {
  const prevDoc = globalThis.document;
  const prevFetch = globalThis.fetch;
  const prevUser = adminState.currentUser;
  const prevCols = adminState.allMetaColumns;
  const prevBackdrop = adminState.activeModals;

  const elements = new Map();
  const makeEl = (id) => {
    const el = {
      id, value: '', textContent: '', innerHTML: '', checked: false, disabled: false,
      style: {}, classList: { add() {}, remove() {}, contains: () => false, toggle() {} },
      querySelector: () => null,
      querySelectorAll: () => [],
      focus() {},
      addEventListener() {},
      removeEventListener() {},
    };
    elements.set(id, el);
    return el;
  };
  const ids = [
    'permUserId', 'userPermModalTitle', 'permUserRole', 'permUserStatus',
    'permAccessAdmin', 'permUserCanCreate', 'permUserCanEdit', 'permUserCanDelete',
    'permUserCanExport', 'permUserCanStats', 'permUserCanEmail', 'permUserCanLiveMail',
    'permUserCanPayments', 'permUserCanPrint', 'permUserCanService', 'permUserCanCatalogs',
    'permAccessKiosk', 'permCanEditKiosk', 'permAccessDatabases', 'permCanManageDatabases',
    'permAccessStudio', 'permCanManageStudio', 'permUserColsGrid',
    'permAdminDetailsBox', 'permKioskDetailsBox', 'permDatabasesDetailsBox', 'permStudioDetailsBox',
    'userPermModalBackdrop',
  ];
  for (const id of ids) makeEl(id);

  const mockUsers = [
    { id: 10, name: 'Čekající', email: 'wait@test.local', role: 'admin', status: 'pending', rawColumns: [] },
    { id: 11, name: 'Čekající s právy', email: 'wait2@test.local', role: 'admin', status: 'pending', rawColumns: ['first_name', 'birth_date'] },
    { id: 12, name: 'Existující', email: 'exist@test.local', role: 'admin', status: 'active', rawColumns: ['first_name', 'birth_date'] },
  ];

  globalThis.document = {
    getElementById: (id) => elements.get(id) || null,
    querySelectorAll: () => [],
    addEventListener() {},
    body: { classList: { add() {}, remove() {}, toggle() {} } },
  };
  globalThis.fetch = async () => new Response(JSON.stringify(mockUsers), { status: 200, headers: { 'Content-Type': 'application/json' } });
  adminState.currentUser = { id: 1, email: 'superadmin@test.local', role: 'superadmin', permissions: { superadmin: true } };
  adminState.allMetaColumns = [
    { key: 'first_name', label: 'Jméno', sensitive: false },
    { key: 'email', label: 'E-mail', sensitive: false },
    { key: 'birth_date', label: 'Datum narození', sensitive: true },
    { key: 'allergies', label: 'Alergie', sensitive: true },
  ];

  t.after(() => {
    globalThis.document = prevDoc;
    globalThis.fetch = prevFetch;
    adminState.currentUser = prevUser;
    adminState.allMetaColumns = prevCols;
    if (prevBackdrop !== undefined) adminState.activeModals = prevBackdrop;
  });

  const checkedMap = (html) => {
    const map = {};
    for (const m of html.matchAll(/value="([^"]+)"([^>]*>)/g)) {
      map[m[1]] = m[2].includes('checked');
    }
    return map;
  };

  await openUserPermModal(10, true);
  assert.deepEqual(checkedMap(elements.get('permUserColsGrid').innerHTML), {
    first_name: true,
    email: true,
    birth_date: false,
    allergies: false,
  });

  await openUserPermModal(11, true);
  assert.deepEqual(checkedMap(elements.get('permUserColsGrid').innerHTML), {
    first_name: true,
    email: false,
    birth_date: false,
    allergies: false,
  });

  await openUserPermModal(12, false);
  assert.deepEqual(checkedMap(elements.get('permUserColsGrid').innerHTML), {
    first_name: true,
    email: false,
    birth_date: true,
    allergies: false,
  });
});
