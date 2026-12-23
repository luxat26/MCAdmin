import test from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../src/db.js';
import { COLUMN_KEYS, COLUMNS } from '../src/fields.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const OWN_COLUMNS = ['first_name', 'last_name', 'email'];
const NO_DEFAULTS = { canExport: false, canEdit: false, canCreate: false };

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

/** Runs `fn` with a user factory and a logged-in service user (no canDelete, no accessStudio, no birth_date). */
async function withServiceUser(fn) {
  const ids = [];
  const prefix = `act-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const addUser = (label, fields = {}) => {
    const row = {
      email: `${prefix}-${label}@test.local`, name: label, role: 'admin', status: 'active',
      columns: JSON.stringify(OWN_COLUMNS), is_test: 1, created_at: '2026-01-01 00:00:00', ...fields,
    };
    const keys = Object.keys(row);
    const id = Number(db.prepare(`INSERT INTO users (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`)
      .run(...Object.values(row)).lastInsertRowid);
    ids.push(id);
    return id;
  };
  try {
    const svcId = addUser('svc', { can_service: 1, access_studio: 0 });
    const svc = await devLogin(getUser(svcId).email);
    await fn({ addUser, svcId, svc });
  } finally {
    for (const id of ids) db.prepare('DELETE FROM users WHERE id = ?').run(id);
  }
}

const PRIVILEGED = { access_studio: 0, can_delete: 1, columns: JSON.stringify([...OWN_COLUMNS, 'birth_date']) };

test('#347: servisák neaktivuje vypnutý ani čekající účet s právy, která sám nemá', async () => {
  await withServiceUser(async ({ addUser, svc }) => {
    for (const status of ['disabled', 'pending']) {
      const id = addUser(`priv-${status}`, { ...PRIVILEGED, status });
      const patched = await call(svc, 'PATCH', `/${id}`, { status: 'active' });
      assert.equal(patched.status, 403);
      assert.match(patched.body.error, /canDelete.*birth_date/);
      assert.equal((await call(svc, 'POST', `/${id}/approve`, { status: 'active' })).status, 403);
      assert.equal((await call(svc, 'POST', `/${id}/approve`, { ...NO_DEFAULTS, accessStudio: false, canDelete: true, columns: ['birth_date'] })).status, 403);
      assert.equal(getUser(id).status, status);
    }

    // A single right or column beyond the actor's own is enough
    const onlyFlag = addUser('only-flag', { status: 'disabled', access_studio: 0, can_payments: 1 });
    assert.equal((await call(svc, 'PATCH', `/${onlyFlag}`, { status: 'active' })).status, 403);
    const onlyColumn = addUser('only-column', { status: 'disabled', access_studio: 0, columns: '["birth_date"]' });
    assert.equal((await call(svc, 'PATCH', `/${onlyColumn}`, { status: 'active' })).status, 403);
  });
});

test('#347: výchozí přístupy z DB u čekajícího účtu neprojdou, pokud je schvalující nemá', async () => {
  await withServiceUser(async ({ addUser, svc }) => {
    const id = addUser('defaults', { status: 'pending', columns: '[]' });
    assert.equal(getUser(id).access_studio, 1);
    const patched = await call(svc, 'PATCH', `/${id}`, { status: 'active' });
    assert.equal(patched.status, 403);
    assert.match(patched.body.error, /accessStudio/);
    assert.equal((await call(svc, 'POST', `/${id}/approve`, { ...NO_DEFAULTS, columns: ['email'] })).status, 403);
    assert.equal(getUser(id).status, 'pending');

    assert.equal((await call(svc, 'PATCH', `/${id}`, { status: 'active', accessStudio: false })).status, 200);
    assert.equal(getUser(id).status, 'active');
  });
});

test('#347: práva nejde získat ani ve dvou krocích přes neaktivní stav', async () => {
  await withServiceUser(async ({ addUser, svc }) => {
    const id = addUser('two-step', { ...PRIVILEGED });
    // Disabling and moving to pending is allowed, coming back with the old rights is not
    assert.equal((await call(svc, 'PATCH', `/${id}`, { status: 'disabled' })).status, 200);
    assert.equal((await call(svc, 'PATCH', `/${id}`, { status: 'active' })).status, 403);
    assert.equal((await call(svc, 'PATCH', `/${id}`, { status: 'pending' })).status, 200);
    assert.equal((await call(svc, 'POST', `/${id}/approve`, { ...NO_DEFAULTS, accessStudio: false, canDelete: true, columns: ['email'] })).status, 403);

    // Rights cannot be planted on an inactive account for somebody else to activate
    const plain = addUser('plant', { status: 'disabled', access_studio: 0 });
    assert.equal((await call(svc, 'PATCH', `/${plain}`, { canDelete: true })).status, 403);
    assert.equal((await call(svc, 'PATCH', `/${plain}`, { columns: ['birth_date'] })).status, 403);
    assert.equal((await call(svc, 'PATCH', `/${plain}`, { status: 'pending', accessStudio: true })).status, 403);
    assert.equal((await call(svc, 'PATCH', `/${plain}`, { status: 'active', role: 'superadmin' })).status, 403);
    const row = getUser(plain);
    assert.equal(row.status, 'disabled');
    assert.equal(row.can_delete, 0);
    assert.deepEqual(JSON.parse(row.columns), OWN_COLUMNS);
  });
});

test('#347: /approve odmítne vlastní účet i účet, který nečeká na schválení', async () => {
  await withServiceUser(async ({ addUser, svcId, svc }) => {
    const grantable = { ...NO_DEFAULTS, accessStudio: false, columns: ['email'] };
    const before = getUser(svcId);
    assert.equal((await call(svc, 'POST', `/${svcId}/approve`, grantable)).status, 400);
    assert.deepEqual(getUser(svcId), before);

    const superCookie = await devLogin('superadmin@test.local');
    for (const status of ['disabled', 'active']) {
      const id = addUser(`not-pending-${status}`, { status, access_studio: 0 });
      const row = getUser(id);
      assert.equal((await call(svc, 'POST', `/${id}/approve`, grantable)).status, 400);
      assert.equal((await call(superCookie, 'POST', `/${id}/approve`, grantable)).status, 400);
      assert.deepEqual(getUser(id), row);
    }
  });
});

test('#347: schválení s columns: [] dá 0 sloupců, bez columns dává výchozí necitlivou sadu', async () => {
  await withServiceUser(async ({ addUser, svc }) => {
    const id = addUser('zero', { status: 'pending', columns: '[]' });
    const approved = await call(svc, 'POST', `/${id}/approve`, { ...NO_DEFAULTS, accessStudio: false, columns: [] });
    assert.equal(approved.status, 200);
    assert.equal(approved.body.status, 'active');
    assert.deepEqual(approved.body.permissions.columns, []);
    assert.equal(getUser(id).columns, '[]');

    const defaultId = addUser('default-cols', { status: 'pending', columns: '[]' });
    const superCookie = await devLogin('superadmin@test.local');
    const all = await call(superCookie, 'POST', `/${defaultId}/approve`, {});
    assert.equal(all.status, 200);
    const nonSensitive = COLUMNS.filter((c) => !c.sensitive).map((c) => c.key);
    const sensitive = COLUMNS.filter((c) => c.sensitive).map((c) => c.key);
    assert.ok(sensitive.every((k) => !all.body.permissions.columns.includes(k)));
    assert.ok(nonSensitive.every((k) => all.body.permissions.columns.includes(k)));
    assert.equal(COLUMN_KEYS.length, nonSensitive.length + sensitive.length);
  });
});

test('#347: běžná práce servisáka a superadmina funguje dál', async () => {
  await withServiceUser(async ({ addUser, svc }) => {
    // Service user: accounts within their own rights
    const own = addUser('own', { status: 'disabled', access_studio: 0 });
    assert.equal((await call(svc, 'PATCH', `/${own}`, { status: 'active' })).status, 200);
    assert.equal(getUser(own).status, 'active');
    const pending = addUser('pending', { status: 'pending', columns: '[]' });
    const approved = await call(svc, 'POST', `/${pending}/approve`, { ...NO_DEFAULTS, accessStudio: false, columns: ['email'] });
    assert.equal(approved.status, 200);
    assert.deepEqual(approved.body.permissions.columns, ['email']);

    // The admin dialog approves through PATCH with the complete form
    const viaDialog = addUser('dialog', { status: 'pending', columns: '[]' });
    const dialogBody = {
      role: 'admin', status: 'active', accessAdmin: true, canCreate: false, canEdit: false, canDelete: false, canExport: false,
      canStats: false, canEmail: false, canLiveMail: false, canPayments: false, canPrint: false, canService: false, canSync: false,
      canBackups: false, canAudit: false, accessKiosk: true, canEditKiosk: false, accessDatabases: true, canManageDatabases: false,
      accessStudio: false, canManageStudio: false, canCatalogs: false, columns: OWN_COLUMNS,
    };
    const saved = await call(svc, 'PATCH', `/${viaDialog}`, dialogBody);
    assert.equal(saved.status, 200);
    assert.equal(saved.body.status, 'active');
    assert.deepEqual([...saved.body.permissions.columns].sort(), [...OWN_COLUMNS].sort());

    // Higher-privileged accounts can still be edited without adding rights, and disabled
    const priv = addUser('priv', { ...PRIVILEGED });
    assert.equal((await call(svc, 'PATCH', `/${priv}`, { accessKiosk: false })).status, 200);
    assert.equal((await call(svc, 'PATCH', `/${priv}`, { status: 'disabled' })).status, 200);
    assert.equal((await call(svc, 'PATCH', `/${priv}`, { accessDatabases: false })).status, 200);
    // Reactivation passes once the excess rights are dropped
    assert.equal((await call(svc, 'PATCH', `/${priv}`, { status: 'active', canDelete: false, columns: ['email'] })).status, 200);

    // Superadmin: anyone
    const superCookie = await devLogin('superadmin@test.local');
    const disabled = addUser('super-disabled', { ...PRIVILEGED, status: 'disabled' });
    const reactivated = await call(superCookie, 'PATCH', `/${disabled}`, { status: 'active' });
    assert.equal(reactivated.status, 200);
    assert.equal(reactivated.body.permissions.canDelete, true);
    assert.ok(reactivated.body.permissions.columns.includes('birth_date'));
    const superPending = addUser('super-pending', { status: 'pending', columns: '[]' });
    assert.equal((await call(superCookie, 'POST', `/${superPending}/approve`, { canDelete: true, columns: ['birth_date'] })).status, 200);
    assert.equal(getUser(superPending).can_delete, 1);
  });
});

test('#347: poškozené columns v DB nezpůsobí 500', async () => {
  await withServiceUser(async ({ addUser, svc }) => {
    for (const [i, columns] of ['{broken', '', 'null'].entries()) {
      const id = addUser(`broken-${i}`, { columns, access_studio: 0 });
      assert.equal((await call(svc, 'PATCH', `/${id}`, { accessKiosk: false })).status, 200, `columns = ${columns}`);
      assert.equal(getUser(id).columns, '[]');
    }
  });
});

test('#347: 401/403 pro nepřihlášené, neaktivní a neservisní; hláška bez e-mailu vlastníka', async () => {
  await withServiceUser(async ({ addUser, svc }) => {
    const target = addUser('target', { status: 'pending' });
    const regular = await devLogin(getUser(addUser('regular')).email);
    const inactiveId = addUser('inactive', { can_service: 1 });
    const inactive = await devLogin(getUser(inactiveId).email);
    db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(inactiveId);

    for (const [cookie, expected] of [[null, 401], [regular, 403], [inactive, 403]]) {
      assert.equal((await call(cookie, 'GET', '/')).status, expected);
      assert.equal((await call(cookie, 'PATCH', `/${target}`, { status: 'active' })).status, expected);
      assert.equal((await call(cookie, 'POST', `/${target}/approve`, {})).status, expected);
      assert.equal((await call(cookie, 'DELETE', `/${target}`)).status, expected);
    }
    assert.equal(getUser(target).status, 'pending');

    const denied = await call(svc, 'PATCH', `/${target}`, { role: 'superadmin' });
    assert.equal(denied.status, 403);
    assert.doesNotMatch(denied.body.error, /@/);
  });
});
