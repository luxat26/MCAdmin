import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  permissions,
  publicUser,
  parseCookies,
  isLocalRequest,
  devLoginEnabled,
  PROXY_OR_TUNNEL_HEADERS,
  getRequestBaseUrl,
} from '../src/auth.js';
import { config } from '../src/config.js';
import { db, tx } from '../src/db.js';
import {
  createUserSession,
  deleteSessionByTokenHash,
  deleteUserById,
  deleteUserSessions,
  findUserByEmail,
  findUserByIdOrEmail,
  findUserBySessionTokenHash,
  listDevUsers,
  upsertOAuthUser,
} from '../src/db/repos/users.repo.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

test('OAuth v produkci ignoruje podvržené proxy hlavičky', () => {
  const previous = process.env.RAILWAY_ENVIRONMENT_NAME;
  process.env.RAILWAY_ENVIRONMENT_NAME = 'production';
  try {
    assert.equal(getRequestBaseUrl({
      protocol: 'https',
      headers: { host: 'evil.example', 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'https' },
    }), config.baseUrl);
  } finally {
    if (previous === undefined) delete process.env.RAILWAY_ENVIRONMENT_NAME;
    else process.env.RAILWAY_ENVIRONMENT_NAME = previous;
  }
});
function httpGetWithCustomHeaders(urlStr, headers = {}) {
  const url = new URL(urlStr);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method: 'GET',
        headers,
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          let json = null;
          try {
            json = JSON.parse(data);
          } catch {}
          resolve({
            status: res.statusCode,
            body: data,
            json: async () => json ?? JSON.parse(data),
          });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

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

test('Ochrana dev-login: isLocalRequest() a devLoginEnabled() jednotkové testy', async (t) => {
  await t.test('isLocalRequest() vrátí false pro neplatný požadavek (null, undefined, prázdný)', () => {
    assert.equal(isLocalRequest(null), false);
    assert.equal(isLocalRequest(undefined), false);
    assert.equal(isLocalRequest({}), false);
    assert.equal(isLocalRequest({ socket: {} }), false);
  });

  await t.test('isLocalRequest() povolí přímý lokální požadavek z 127.0.0.1, ::1 a ::ffff:127.0.0.1', () => {
    assert.equal(
      isLocalRequest({
        socket: { remoteAddress: '127.0.0.1' },
        headers: { host: 'localhost:3000' }
      }),
      true
    );
    assert.equal(
      isLocalRequest({
        socket: { remoteAddress: '127.0.0.1' },
        headers: { host: '127.0.0.1:3000' }
      }),
      true
    );
    assert.equal(
      isLocalRequest({
        socket: { remoteAddress: '::1' },
        headers: { host: '[::1]:3000' }
      }),
      true
    );
    assert.equal(
      isLocalRequest({
        socket: { remoteAddress: '::ffff:127.0.0.1' },
        headers: { host: 'localhost:3456' }
      }),
      true
    );
    assert.equal(
      isLocalRequest({
        connection: { remoteAddress: '127.0.0.1' },
        headers: { host: 'localhost:3000' }
      }),
      true
    );
  });

  await t.test('isLocalRequest() striktně odmítne každou proxy/tunnel hlavičku z PROXY_OR_TUNNEL_HEADERS', () => {
    for (const header of PROXY_OR_TUNNEL_HEADERS) {
      const deniedReq = {
        socket: { remoteAddress: '127.0.0.1' },
        headers: {
          host: 'localhost:3000',
          [header]: '203.0.113.195'
        }
      };
      assert.equal(isLocalRequest(deniedReq), false, `Hlavička ${header} nebyla odmítnuta!`);
    }
  });

  await t.test('isLocalRequest() detekuje zakázané proxy hlavičky bez ohledu na velikost písmen', () => {
    assert.equal(
      isLocalRequest({
        socket: { remoteAddress: '127.0.0.1' },
        headers: {
          host: 'localhost:3000',
          'CF-Connecting-IP': '203.0.113.195'
        }
      }),
      false
    );
    assert.equal(
      isLocalRequest({
        socket: { remoteAddress: '127.0.0.1' },
        headers: {
          host: 'localhost:3000',
          'X-Forwarded-For': '198.51.100.24'
        }
      }),
      false
    );
    assert.equal(
      isLocalRequest({
        socket: { remoteAddress: '127.0.0.1' },
        headers: {
          host: 'localhost:3000',
          'X-Real-IP': '198.51.100.24'
        }
      }),
      false
    );
  });

  await t.test('isLocalRequest() odmítne požadavek s cizí nebo veřejnou doménou v Host', () => {
    assert.equal(
      isLocalRequest({
        socket: { remoteAddress: '127.0.0.1' },
        headers: { host: 'mc.example.com' }
      }),
      false
    );
    assert.equal(
      isLocalRequest({
        socket: { remoteAddress: '127.0.0.1' },
        headers: { host: 'mcadmin.mojedomena.cz:443' }
      }),
      false
    );
    assert.equal(
      isLocalRequest({
        socket: { remoteAddress: '127.0.0.1' },
        headers: { host: '192.168.1.50:3000' }
      }),
      false
    );
  });

  await t.test('isLocalRequest() odmítne požadavek z nelokální IP adresy i při Host: localhost', () => {
    assert.equal(
      isLocalRequest({
        socket: { remoteAddress: '192.168.1.100' },
        headers: { host: 'localhost:3000' }
      }),
      false
    );
    assert.equal(
      isLocalRequest({
        socket: { remoteAddress: '8.8.8.8' },
        headers: { host: 'localhost:3000' }
      }),
      false
    );
  });

  await t.test('devLoginEnabled() vrátí false pro jakýkoliv proxy/tunnel požadavek i při ALLOW_DEV_LOGIN=1', () => {
    const proxyReq = {
      socket: { remoteAddress: '127.0.0.1' },
      headers: {
        host: 'localhost:3000',
        'cf-connecting-ip': '203.0.113.195'
      }
    };
    assert.equal(devLoginEnabled(proxyReq), false);

    const publicHostReq = {
      socket: { remoteAddress: '127.0.0.1' },
      headers: { host: 'mcadmin.example.com' }
    };
    assert.equal(devLoginEnabled(publicHostReq), false);
  });
});

test('Ochrana dev-login: HTTP API integrace endpointů (/auth/dev/* a /api/me)', async (t) => {
  await t.test('GET /auth/dev/users projde pro přímý lokální požadavek bez proxy hlaviček (200 OK)', async () => {
    const res = await fetch(`${BASE}/auth/dev/users`);
    assert.equal(res.status, 200);
    const users = await res.json();
    assert.ok(Array.isArray(users));
  });

  await t.test('POST /auth/dev/login a /auth/dev/switch projdou pro přímý lokální požadavek (200 OK)', async () => {
    const resLogin = await fetch(`${BASE}/auth/dev/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: 1 })
    });
    assert.equal(resLogin.status, 200);
    const dataLogin = await resLogin.json();
    assert.equal(dataLogin.ok, true);

    const resSwitch = await fetch(`${BASE}/auth/dev/switch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: 1 })
    });
    assert.equal(resSwitch.status, 200);
    const dataSwitch = await resSwitch.json();
    assert.equal(dataSwitch.ok, true);
  });

  await t.test('Cloudflare Tunnel hlavičky (cf-connecting-ip, cf-ray, cf-visitor) vrátí 403 Forbidden', async () => {
    const resCfIp = await fetch(`${BASE}/auth/dev/users`, {
      headers: { 'cf-connecting-ip': '203.0.113.195' }
    });
    assert.equal(resCfIp.status, 403);
    const dataCfIp = await resCfIp.json();
    assert.equal(dataCfIp.error, 'Nedostupné');

    const resCfRay = await fetch(`${BASE}/auth/dev/users`, {
      headers: { 'cf-ray': '8dcba987654321-PRG' }
    });
    assert.equal(resCfRay.status, 403);
    const dataCfRay = await resCfRay.json();
    assert.equal(dataCfRay.error, 'Nedostupné');

    const resCfVisitor = await fetch(`${BASE}/auth/dev/users`, {
      headers: { 'cf-visitor': '{"scheme":"https"}' }
    });
    assert.equal(resCfVisitor.status, 403);
  });

  await t.test('Proxy hlavičky (x-forwarded-for, x-forwarded-host, x-forwarded-proto, x-real-ip, forwarded) vrátí 403', async () => {
    const testHeaders = [
      { 'x-forwarded-for': '203.0.113.195' },
      { 'x-forwarded-host': 'mc.example.com' },
      { 'x-forwarded-proto': 'https' },
      { 'x-real-ip': '203.0.113.195' },
      { forwarded: 'for=203.0.113.195;proto=https' }
    ];

    for (const h of testHeaders) {
      const res = await fetch(`${BASE}/auth/dev/users`, { headers: h });
      assert.equal(res.status, 403, `Požadavek s ${JSON.stringify(h)} nevrátil 403!`);
      const body = await res.json();
      assert.equal(body.error, 'Nedostupné');
    }
  });

  await t.test('POST /auth/dev/login a POST /auth/dev/switch s cf-connecting-ip vrátí 403 Forbidden', async () => {
    const resLogin = await fetch(`${BASE}/auth/dev/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'cf-connecting-ip': '203.0.113.195'
      },
      body: JSON.stringify({ userId: 1 })
    });
    assert.equal(resLogin.status, 403);
    const dataLogin = await resLogin.json();
    assert.equal(dataLogin.error, 'Nedostupné');

    const resSwitch = await fetch(`${BASE}/auth/dev/switch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'cf-connecting-ip': '203.0.113.195'
      },
      body: JSON.stringify({ userId: 1 })
    });
    assert.equal(resSwitch.status, 403);
    const dataSwitch = await resSwitch.json();
    assert.equal(dataSwitch.error, 'Nedostupné');
  });

  await t.test('Požadavek s veřejnou doménou v Host vrátí 403 Forbidden', async () => {
    const res = await httpGetWithCustomHeaders(`${BASE}/auth/dev/users`, { host: 'mc.example.com' });
    assert.equal(res.status, 403);
    const body = await res.json();
    assert.equal(body.error, 'Nedostupné');
  });

  await t.test('GET /api/me: devLogin je true při přímém volání a false při přítomnosti proxy hlavičky či veřejného Host', async () => {
    const resDirect = await fetch(`${BASE}/api/me`);
    assert.equal(resDirect.status, 200);
    const dataDirect = await resDirect.json();
    assert.equal(dataDirect.devLogin, true);

    const resProxy = await fetch(`${BASE}/api/me`, {
      headers: { 'cf-connecting-ip': '203.0.113.195' }
    });
    assert.equal(resProxy.status, 200);
    const dataProxy = await resProxy.json();
    assert.equal(dataProxy.devLogin, false);

    const resXff = await fetch(`${BASE}/api/me`, {
      headers: { 'x-forwarded-for': '198.51.100.24' }
    });
    assert.equal(resXff.status, 200);
    const dataXff = await resXff.json();
    assert.equal(dataXff.devLogin, false);

    const resHost = await httpGetWithCustomHeaders(`${BASE}/api/me`, { host: 'mcadmin.mojedomena.cz' });
    assert.equal(resHost.status, 200);
    const dataHost = await resHost.json();
    assert.equal(dataHost.devLogin, false);
  });
});

test('Dockerfile obsahuje ENV TZ=Europe/Prague', () => {
  const dockerfile = fs.readFileSync(path.join(process.cwd(), 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /^ENV TZ=Europe\/Prague$/m);
});

test('users.repo.js: OAuth upsert a správa sessions v tx()', () => {
  const stamp = Date.now();
  const email = `oauth.repo.${stamp}@test.local`;
  const tokenHash1 = `test_hash_1_${stamp}`;
  const tokenHash2 = `test_hash_2_${stamp}`;
  let userId = null;

  try {
    const created = upsertOAuthUser({ email, name: 'První Jméno', picture: 'https://img/1.png', isSuper: false });
    userId = created.id;
    assert.equal(created.email, email);
    assert.equal(created.role, 'admin');
    assert.equal(created.status, 'pending');

    const updated = upsertOAuthUser({ email: `  ${email.toUpperCase()} `, name: 'Nové Jméno', picture: 'https://img/2.png', isSuper: true });
    assert.equal(updated.id, userId);
    assert.equal(updated.name, 'Nové Jméno');
    assert.equal(updated.role, 'superadmin');
    assert.equal(updated.status, 'active');

    assert.equal(findUserByEmail(email).id, userId);
    assert.equal(findUserByIdOrEmail({ userId }).id, userId);
    assert.equal(findUserByIdOrEmail({ email }).id, userId);
    assert.ok(listDevUsers().some((u) => u.id === userId));

    const futureMs = Date.now() + 3600_000;
    createUserSession({ tokenHash: tokenHash1, userId, expiresAt: futureMs, loginAt: '2026-12-14 10:00:00' });
    createUserSession({ tokenHash: tokenHash2, userId, expiresAt: futureMs, loginAt: '2026-12-14 10:05:00' });

    const loaded1 = findUserBySessionTokenHash(tokenHash1, Date.now());
    assert.equal(loaded1?.id, userId);
    assert.equal(loaded1?.last_login_at, '2026-12-14 10:05:00');
    assert.equal(findUserBySessionTokenHash(tokenHash1, futureMs + 1), null);

    deleteSessionByTokenHash(tokenHash1);
    assert.equal(findUserBySessionTokenHash(tokenHash1, Date.now()), null);
    assert.equal(findUserBySessionTokenHash(tokenHash2, Date.now())?.id, userId);

    deleteUserSessions(userId);
    assert.equal(findUserBySessionTokenHash(tokenHash2, Date.now()), null);
  } finally {
    if (userId) {
      try { deleteUserSessions(userId); } catch {}
      try { deleteUserById(userId); } catch {}
    }
    try { tx(() => db.prepare('DELETE FROM audit_log WHERE note LIKE ?').run(`%${email}%`)); } catch {}
  }
});
