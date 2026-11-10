import test from 'node:test';
import assert from 'node:assert/strict';
import { permissions, publicUser, parseCookies } from '../src/auth.js';
import { requireAuth, requirePermission, requireSuperadmin } from '../src/routes/admin/middleware.js';
import { systemRouter } from '../src/routes/admin/system.routes.js';
import { COLUMN_KEYS } from '../src/fields.js';

test('Autentizace a oprávnění: permissions()', async (t) => {
  await t.test('Nepřihlášený nebo neaktivní uživatel nemá žádná práva', () => {
    const unauth = permissions(null);
    assert.equal(unauth.superadmin, false);
    assert.equal(unauth.canEdit, false);
    assert.equal(unauth.canDelete, false);
    assert.equal(unauth.columns.length, 0);

    const pending = permissions({ role: 'admin', status: 'pending' });
    assert.equal(pending.superadmin, false);
    assert.equal(pending.canEdit, false);
    assert.equal(pending.columns.length, 0);
  });

  await t.test('Superadmin má přístup ke všem sloupcům a všem akcím', () => {
    const superUser = {
      role: 'superadmin',
      status: 'active',
      email: 'admin@mc.cz'
    };

    const perms = permissions(superUser);
    assert.equal(perms.superadmin, true);
    assert.equal(perms.canEdit, true);
    assert.equal(perms.canDelete, true);
    assert.equal(perms.canCreate, true);
    assert.equal(perms.canExport, true);
    assert.equal(perms.canSync, true);
    assert.equal(perms.canBackups, true);
    assert.equal(perms.canAudit, true);
    assert.equal(perms.canEmail, true);
    assert.equal(perms.columns.length, COLUMN_KEYS.length);
  });

  await t.test('Omezený správce má pouze explicitně přidělené sloupce a akce', () => {
    const limitedUser = {
      role: 'admin',
      status: 'active',
      columns: JSON.stringify(['first_name', 'last_name', 'diet']),
      can_edit: 1,
      can_delete: 0,
      can_export: 0,
      can_create: 0,
      can_sync: 0,
      can_backups: 0,
      can_audit: 0,
      can_email: 0
    };

    const perms = permissions(limitedUser);
    assert.equal(perms.superadmin, false);
    assert.equal(perms.canEdit, true);
    assert.equal(perms.canDelete, false);
    assert.equal(perms.canExport, false);
    assert.equal(perms.canEmail, false);
    assert.deepEqual(perms.columns, ['first_name', 'last_name', 'diet']);
  });
});

test('publicUser() formátuje profil bezpečně pro klienta', () => {
  const dbUser = {
    id: 1,
    email: 'test@mc.cz',
    name: 'Jan Novák',
    picture: 'https://example.com/pic.jpg',
    role: 'superadmin',
    status: 'active',
    is_test: 0,
    created_at: '2026-01-01 10:00:00',
    last_login_at: '2026-01-02 12:00:00',
    columns: '[]',
    can_export: 1,
    can_edit: 1,
    can_delete: 1,
    can_create: 1,
    can_sync: 1,
    can_backups: 1,
    can_audit: 1
  };

  const pub = publicUser(dbUser);
  assert.equal(pub.id, 1);
  assert.equal(pub.email, 'test@mc.cz');
  assert.equal(pub.permissions.superadmin, true);
});

test('parseCookies() správně parsuje hlavičku Cookie', () => {
  const req = { headers: { cookie: 'mc_sid=abcdef123456; theme=w98; other=value%20with%20spaces' } };
  const cookies = parseCookies(req);
  assert.equal(cookies.mc_sid, 'abcdef123456');
  assert.equal(cookies.theme, 'w98');
  assert.equal(cookies.other, 'value with spaces');
});

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    }
  };
}

test('Admin Middleware (src/routes/admin/middleware.js): requireAuth, requirePermission, requireSuperadmin', async (t) => {
  await t.test('requireAuth blokuje mutující požadavky bez X-Requested-With (403) a nepřihlášené požadavky (401)', () => {
    const makeReq = (method, headers = {}, user = null) => ({
      method,
      headers,
      user,
      get(name) {
        return this.headers[String(name).toLowerCase()];
      }
    });

    let nextCalled = false;
    const res1 = createMockRes();
    requireAuth(makeReq('POST'), res1, () => { nextCalled = true; });
    assert.equal(nextCalled, false);
    assert.equal(res1.statusCode, 403);

    const res2 = createMockRes();
    requireAuth(makeReq('GET', {}, null), res2, () => { nextCalled = true; });
    assert.equal(nextCalled, false);
    assert.equal(res2.statusCode, 401);

    const res3 = createMockRes();
    requireAuth(
      makeReq('POST', { 'x-requested-with': 'fetch' }, { status: 'active' }),
      res3,
      () => { nextCalled = true; }
    );
    assert.equal(nextCalled, true);
  });

  await t.test('requirePermission(permKey, customMessage) povolí superadmina a uživatele s daným právem, jinak vrátí 403', () => {
    const mw = requirePermission('canBackups', 'Nemáte oprávnění k zobrazení záloh.');

    let nextCalled = false;
    const resDenied = createMockRes();
    mw({ perms: { superadmin: false, canBackups: false } }, resDenied, () => { nextCalled = true; });
    assert.equal(nextCalled, false);
    assert.equal(resDenied.statusCode, 403);
    assert.equal(resDenied.body?.error, 'Nemáte oprávnění k zobrazení záloh.');

    let nextAllowedPerm = false;
    mw({ perms: { superadmin: false, canBackups: true } }, createMockRes(), () => { nextAllowedPerm = true; });
    assert.equal(nextAllowedPerm, true);

    let nextAllowedSuper = false;
    mw({ perms: { superadmin: true, canBackups: false } }, createMockRes(), () => { nextAllowedSuper = true; });
    assert.equal(nextAllowedSuper, true);
  });

  await t.test('requireSuperadmin podporuje přímé volání i volání s vlastní chybovou hláškou', () => {
    let nextCalled = false;
    const resDirectDenied = createMockRes();
    requireSuperadmin({ perms: { superadmin: false } }, resDirectDenied, () => { nextCalled = true; });
    assert.equal(nextCalled, false);
    assert.equal(resDirectDenied.statusCode, 403);

    const customMw = requireSuperadmin('Pouze superadmin smí mazat záznamy z audit logu.');
    const resCustomDenied = createMockRes();
    customMw({ perms: { superadmin: false } }, resCustomDenied, () => { nextCalled = true; });
    assert.equal(nextCalled, false);
    assert.equal(resCustomDenied.statusCode, 403);
    assert.equal(resCustomDenied.body?.error, 'Pouze superadmin smí mazat záznamy z audit logu.');

    let superAllowed = false;
    customMw({ perms: { superadmin: true } }, createMockRes(), () => { superAllowed = true; });
    assert.equal(superAllowed, true);
  });

  await t.test('systemRouter (src/routes/admin/system.routes.js) registruje všechny /backups* a /audit* endpointy', () => {
    const routes = systemRouter.stack
      .filter((layer) => layer.route)
      .map((layer) => ({
        path: layer.route.path,
        methods: Object.keys(layer.route.methods)
      }));

    const hasRoute = (method, path) => routes.some((r) => r.path === path && r.methods.includes(method));
    assert.ok(hasRoute('get', '/backups'));
    assert.ok(hasRoute('post', '/backups'));
    assert.ok(hasRoute('get', '/backups/:name/:file'));
    assert.ok(hasRoute('get', '/audit'));
    assert.ok(hasRoute('delete', '/audit/:id'));
    assert.ok(hasRoute('post', '/audit/:id/revert'));
    assert.ok(hasRoute('post', '/audit/:id/rollback-to'));
    assert.ok(hasRoute('delete', '/audit'));
  });
});
