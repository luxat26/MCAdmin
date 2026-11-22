import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { db, tx, runMigrations, getAppliedMigrations } from '../src/db.js';
import { permissions, publicUser } from '../src/auth.js';
import {
  redactSensitiveText,
  insertServiceLog,
  queryServiceLogs,
  formatServiceLogsForCopy,
  clearServiceLogs
} from '../src/db/repos/service-log.repo.js';
import { systemRouter } from '../src/routes/admin/system.routes.js';
import {
  registerKioskSseClient,
  registerLiveMailSseClient,
  registerPublicCardSseClient,
  getKioskSseClientCount,
  getLiveMailSseClientCount,
  getPublicCardSseClientCount,
  closeAllSseClients
} from '../src/services/kiosk-events.service.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3456';

async function devLoginCookie(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email })
  });
  assert.equal(res.status, 200, `Dev login pro ${email} selhal`);
  const setCookie = res.headers.get('set-cookie') || '';
  const sidMatch = setCookie.match(/mc_sid=([^;]+)/);
  assert.ok(sidMatch, 'Chybí session cookie mc_sid');
  return `mc_sid=${sidMatch[1]}`;
}

test('Migrace 003_service_error_logs: idempotence, tabulka service_logs a sloupec users.can_service', () => {
  const secondRun = runMigrations(db, tx);
  assert.deepEqual(secondRun, [], 'Opakované runMigrations musí být no-op');

  const applied = getAppliedMigrations(db).map((m) => m.name);
  assert.ok(applied.includes('003_service_error_logs'));

  const userCols = db.prepare('PRAGMA table_info(users)').all().map((r) => r.name);
  assert.ok(userCols.includes('can_service'));

  const logCols = db.prepare('PRAGMA table_info(service_logs)').all().map((r) => r.name);
  for (const col of ['id', 'ts', 'level', 'source', 'method', 'path', 'status_code', 'actor', 'message', 'details']) {
    assert.ok(logCols.includes(col), `Chybí sloupec service_logs.${col}`);
  }
});

test('Servisní oprávnění (canService): permissions() a publicUser()', () => {
  assert.equal(permissions(null).canService, false);
  assert.equal(permissions({ role: 'admin', status: 'pending', can_service: 1 }).canService, false);
  assert.equal(permissions({ role: 'superadmin', status: 'active', can_service: 0 }).canService, true);
  assert.equal(permissions({ role: 'admin', status: 'active', columns: '[]', can_service: 0 }).canService, false);
  assert.equal(permissions({ role: 'admin', status: 'active', columns: '[]', can_service: 1 }).canService, true);

  const pub = publicUser({
    id: 99,
    email: 'srv@mc.cz',
    name: 'Servisák',
    role: 'admin',
    status: 'active',
    columns: '[]',
    can_service: 1
  });
  assert.equal(pub.canService, true);
  assert.equal(pub.permissions.canService, true);
});

test('service-log.repo.js: redakce tajných údajů, ukládání, filtrování a export pro kopírování', () => {
  clearServiceLogs();

  const redacted = redactSensitiveText(
    'secret=GOCSPX-abc123XYZ Authorization: Bearer tok_999 cookie mc_sid=mysecretval {"smtp_pass":"tajne123"}'
  );
  assert.ok(!redacted.includes('GOCSPX-abc123XYZ'));
  assert.ok(!redacted.includes('tok_999'));
  assert.ok(!redacted.includes('mysecretval'));
  assert.ok(!redacted.includes('tajne123'));
  assert.ok(redacted.includes('[REDACTED'));

  const id1 = insertServiceLog({
    level: 'error',
    source: 'auth',
    method: 'GET',
    path: '/auth/google/callback',
    statusCode: 500,
    actor: 'test@mc.cz',
    message: 'Token exchange selhal s GOCSPX-secretValue123',
    details: { stack: 'Error: boom', client_secret: 'super-secret' }
  });
  const id2 = insertServiceLog({
    level: 'warn',
    source: 'client',
    method: 'CLIENT',
    path: '/f/hlavni-2026',
    message: 'Drobná klientská výstraha'
  });

  assert.ok(id1 > 0);
  assert.ok(id2 > id1);

  const all = queryServiceLogs({ pageSize: 50 });
  assert.equal(all.total, 2);
  assert.equal(all.summary.errors, 1);
  assert.equal(all.summary.warnings, 1);

  const authOnly = queryServiceLogs({ source: 'auth', level: 'error' });
  assert.equal(authOnly.total, 1);
  assert.ok(!authOnly.rows[0].message.includes('GOCSPX-secretValue123'));
  assert.ok(!authOnly.rows[0].details.includes('super-secret'));

  const exported = formatServiceLogsForCopy({ limit: 10, appVersion: '2.6.2' });
  assert.equal(exported.count, 2);
  assert.ok(exported.text.includes('=== MCAdmin Servisní Error Log ==='));
  assert.ok(exported.text.includes('Verze aplikace: 2.6.2'));
  assert.ok(exported.text.includes('[auth]'));
  assert.ok(exported.text.includes('[client]'));
});

test('systemRouter registruje servisní endpointy /service-logs, /service-logs/export a DELETE /service-logs', () => {
  const routes = systemRouter.stack
    .filter((l) => l.route)
    .map((l) => ({ path: l.route.path, methods: Object.keys(l.route.methods) }));
  const has = (method, p) => routes.some((r) => r.path === p && r.methods.includes(method));
  assert.ok(has('get', '/service-logs'));
  assert.ok(has('get', '/service-logs/export'));
  assert.ok(has('delete', '/service-logs'));
});

test('HTTP integrace servisních logů: RBAC (401/403/200), CSRF, klient error a OAuth callback logování', async (t) => {
  const superCookie = await devLoginCookie('superadmin@test.local');
  const pepikCookie = await devLoginCookie('pepik@test.local');

  await t.test('Nepřihlášený požadavek na /api/admin/service-logs vrátí 401', async () => {
    const res = await fetch(`${BASE}/api/admin/service-logs`);
    assert.equal(res.status, 401);
  });

  await t.test('Admin bez can_service (Pepík) dostane 403 na čtení, export i mazání', async () => {
    const r1 = await fetch(`${BASE}/api/admin/service-logs`, { headers: { Cookie: pepikCookie } });
    assert.equal(r1.status, 403);

    const r2 = await fetch(`${BASE}/api/admin/service-logs/export`, { headers: { Cookie: pepikCookie } });
    assert.equal(r2.status, 403);

    const r3 = await fetch(`${BASE}/api/admin/service-logs`, {
      method: 'DELETE',
      headers: { Cookie: pepikCookie, 'X-Requested-With': 'fetch' }
    });
    assert.equal(r3.status, 403);
  });

  await t.test('DELETE /api/admin/service-logs bez X-Requested-With hlavičky je zablokováno CSRF ochranou (403)', async () => {
    const res = await fetch(`${BASE}/api/admin/service-logs`, {
      method: 'DELETE',
      headers: { Cookie: superCookie }
    });
    assert.equal(res.status, 403);
  });

  await t.test('POST /api/client-error a OAuth callback chyba se uloží do servisního logu a Superadmin je vyexportuje', async () => {
    // Promažeme log pro čistý stav
    const delRes = await fetch(`${BASE}/api/admin/service-logs`, {
      method: 'DELETE',
      headers: { Cookie: superCookie, 'X-Requested-With': 'fetch' }
    });
    assert.equal(delRes.status, 200);

    // 1. Klientská chyba
    const clientRes = await fetch(`${BASE}/api/client-error`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        level: 'error',
        message: 'Testovací JS trouble z prohlížeče',
        path: '/f/hlavni-2026',
        stack: 'TypeError: Cannot read properties of null'
      })
    });
    assert.equal(clientRes.status, 200);
    const clientJson = await clientRes.json();
    assert.equal(clientJson.ok, true);

    // 2. Simulovaná OAuth callback chyba -> přesměrování na /admin?login_error=... + zápis do logu
    const oauthRes = await fetch(`${BASE}/auth/google/callback?error=access_denied`, { redirect: 'manual' });
    assert.equal(oauthRes.status, 302);
    assert.equal(oauthRes.headers.get('location'), '/admin?login_error=access_denied');

    // 3. Superadmin načte log i copy-ready export
    const listRes = await fetch(`${BASE}/api/admin/service-logs`, {
      headers: { Cookie: superCookie }
    });
    assert.equal(listRes.status, 200);
    const listData = await listRes.json();
    assert.ok(listData.rows.some((r) => r.source === 'client' && r.message.includes('Testovací JS trouble')));
    assert.ok(listData.rows.some((r) => r.source === 'auth' && r.message.includes('access_denied')));

    const exportRes = await fetch(`${BASE}/api/admin/service-logs/export`, {
      headers: { Cookie: superCookie }
    });
    assert.equal(exportRes.status, 200);
    const exportData = await exportRes.json();
    assert.equal(exportData.ok, true);
    assert.ok(exportData.text.includes('Testovací JS trouble z prohlížeče'));
    assert.ok(exportData.text.includes('access_denied'));
  });

  await t.test('Po udělení servisního oprávnění (canService: true) získá Pepík přístup a po odebrání jej ztratí', async () => {
    const grantRes = await fetch(`${BASE}/api/admin/users/2`, {
      method: 'PATCH',
      headers: {
        Cookie: superCookie,
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch'
      },
      body: JSON.stringify({ canService: true })
    });
    assert.equal(grantRes.status, 200);
    const grantedUser = await grantRes.json();
    assert.equal(grantedUser.canService, true);

    const allowedRes = await fetch(`${BASE}/api/admin/service-logs`, { headers: { Cookie: pepikCookie } });
    assert.equal(allowedRes.status, 200);

    // Vrátíme Pepíkovi původní stav (canService: false)
    const revokeRes = await fetch(`${BASE}/api/admin/users/2`, {
      method: 'PATCH',
      headers: {
        Cookie: superCookie,
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch'
      },
      body: JSON.stringify({ canService: false })
    });
    assert.equal(revokeRes.status, 200);

    const deniedAgain = await fetch(`${BASE}/api/admin/service-logs`, { headers: { Cookie: pepikCookie } });
    assert.equal(deniedAgain.status, 403);
  });
});

test('UI struktura: public/admin.html obsahuje záložku Servisní log, checkbox canService a OAuth chybový banner', () => {
  const html = fs.readFileSync(path.join(process.cwd(), 'public', 'admin.html'), 'utf8');
  assert.ok(html.includes('id="tabService"'));
  assert.ok(html.includes('id="view-service"'));
  assert.ok(html.includes('id="srvCopyAllBtn"'));
  assert.ok(html.includes('id="permUserCanService"'));
  assert.ok(html.includes('id="loginErrorAlert"'));
  assert.ok(html.includes('id="roleSwitcherBar"'));
});

test('HTTP OAuth callback: tiché přesměrování pro aktivní session bez state cookie, přísná CSRF & Drive kontrola', async (t) => {
  const superCookie = await devLoginCookie('superadmin@test.local');

  const clearLogs = async () => {
    const res = await fetch(`${BASE}/api/admin/service-logs`, {
      method: 'DELETE',
      headers: { Cookie: superCookie, 'X-Requested-With': 'fetch' }
    });
    assert.equal(res.status, 200);
  };

  const countAuthWarns = async () => {
    const res = await fetch(`${BASE}/api/admin/service-logs`, {
      headers: { Cookie: superCookie }
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    return data.rows.filter((r) => r.source === 'auth' && r.level === 'warn').length;
  };

  await clearLogs();

  await t.test('1. Nepřihlášený požadavek ?state=stale&code=abc -> 302 na invalid_state a zapíše WARN [auth]', async () => {
    const before = await countAuthWarns();
    const res = await fetch(`${BASE}/auth/google/callback?state=stale&code=abc`, { redirect: 'manual' });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/admin?login_error=invalid_state');
    assert.equal(await countAuthWarns(), before + 1);
  });

  await t.test('2. Přihlášená aktivní session bez mc_oauth_state -> 302 na /admin bez login_error a BEZ WARN [auth]', async () => {
    const before = await countAuthWarns();
    const res = await fetch(`${BASE}/auth/google/callback?state=stale&code=abc`, {
      redirect: 'manual',
      headers: { Cookie: superCookie }
    });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/admin');
    assert.equal(await countAuthWarns(), before);
  });

  await t.test('3. Přihlášená aktivní session s nesouhlasnou mc_oauth_state cookie -> 302 na invalid_state a zapíše WARN [auth]', async () => {
    const before = await countAuthWarns();
    const res = await fetch(`${BASE}/auth/google/callback?state=wrong&code=abc`, {
      redirect: 'manual',
      headers: { Cookie: `${superCookie}; mc_oauth_state=expected` }
    });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/admin?login_error=invalid_state');
    assert.equal(await countAuthWarns(), before + 1);
  });

  await t.test('4. Přihlášený Drive flow bez mc_oauth_state -> 302 na drive_error=invalid_state a zapíše WARN [auth]', async () => {
    const before = await countAuthWarns();
    const res = await fetch(`${BASE}/auth/google/callback?state=drive:stale&code=abc`, {
      redirect: 'manual',
      headers: { Cookie: superCookie }
    });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/admin?open=service&tab=backups&drive_error=invalid_state');
    assert.equal(await countAuthWarns(), before + 1);
  });
});

test('closeAllSseClients() ukončí všechny aktivní SSE proudy a vynuluje čítače', () => {
  const createMockSse = () => {
    const req = { on() {} };
    const res = {
      ended: false,
      setHeader() {},
      write() {},
      end() { this.ended = true; }
    };
    return { req, res };
  };

  try {
    closeAllSseClients();
    const kiosk = createMockSse();
    const liveMail = createMockSse();
    const publicCard = createMockSse();

    registerKioskSseClient(kiosk.req, kiosk.res);
    registerLiveMailSseClient(liveMail.req, liveMail.res);
    registerPublicCardSseClient('AA:BB:CC:DD', publicCard.req, publicCard.res);

    assert.equal(getKioskSseClientCount(), 1);
    assert.equal(getLiveMailSseClientCount(), 1);
    assert.equal(getPublicCardSseClientCount(), 1);

    const closed = closeAllSseClients();
    assert.equal(closed, 3);
    assert.equal(kiosk.res.ended, true);
    assert.equal(liveMail.res.ended, true);
    assert.equal(publicCard.res.ended, true);
    assert.equal(getKioskSseClientCount(), 0);
    assert.equal(getLiveMailSseClientCount(), 0);
    assert.equal(getPublicCardSseClientCount(), 0);
  } finally {
    closeAllSseClients();
  }
});
