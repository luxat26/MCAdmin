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

function api(cookie, method, url) {
  return fetch(`${BASE}${url}`, {
    method,
    headers: { Cookie: cookie, 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' },
    body: method === 'GET' ? undefined : '{}',
  });
}

function createTempUser(email, canSync) {
  const r = db.prepare(`
    INSERT INTO users (email, name, role, status, columns, can_sync, access_admin, is_test, created_at)
    VALUES (?, 'Sync Test', 'admin', 'active', '["first_name"]', ?, 1, 1, datetime('now'))
  `).run(email, canSync ? 1 : 0);
  return Number(r.lastInsertRowid);
}

function insertIssue(reason) {
  const r = db.prepare(`
    INSERT INTO sync_issues (ts, kind, reason, fingerprint, resolved)
    VALUES (datetime('now'), 'test', ?, ?, 0)
  `).run(reason, `fp-${reason}`);
  return Number(r.lastInsertRowid);
}

test('API /sync/issues: oprávnění canSync, výpis a vyřešení chyb', async (t) => {
  const stamp = Date.now();
  const deniedEmail = `sync.denied.${stamp}@test.local`;
  const allowedEmail = `sync.allowed.${stamp}@test.local`;
  const deniedId = createTempUser(deniedEmail, false);
  const allowedId = createTempUser(allowedEmail, true);
  const issueA = insertIssue(`A-${stamp}`);
  const issueB = insertIssue(`B-${stamp}`);

  try {
    const denied = await devLogin(deniedEmail);
    const allowed = await devLogin(allowedEmail);

    await t.test('uživatel bez canSync dostane 403 na všech sync routách', async () => {
      for (const [method, url] of [
        ['GET', '/api/admin/sync/status'],
        ['GET', '/api/admin/sync/issues'],
        ['POST', `/api/admin/sync/issues/${issueA}/resolve`],
        ['POST', '/api/admin/sync/issues/resolve-all'],
      ]) {
        const res = await api(denied, method, url);
        assert.equal(res.status, 403, `${method} ${url}`);
      }
      const row = db.prepare('SELECT resolved FROM sync_issues WHERE id = ?').get(issueA);
      assert.equal(row.resolved, 0, 'zamítnutý požadavek nesmí chybu vyřešit');
    });

    await t.test('uživatel s canSync vidí otevřené chyby', async () => {
      const res = await api(allowed, 'GET', '/api/admin/sync/issues');
      assert.equal(res.status, 200);
      const ids = (await res.json()).map((i) => i.id);
      assert.ok(ids.includes(issueA) && ids.includes(issueB));
    });

    await t.test('resolve vyřeší jen jednu chybu a ta přejde do ?resolved=1', async () => {
      const res = await api(allowed, 'POST', `/api/admin/sync/issues/${issueA}/resolve`);
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { ok: true });

      const open = (await (await api(allowed, 'GET', '/api/admin/sync/issues')).json()).map((i) => i.id);
      assert.equal(open.includes(issueA), false);
      assert.ok(open.includes(issueB));

      const done = (await (await api(allowed, 'GET', '/api/admin/sync/issues?resolved=1')).json()).map((i) => i.id);
      assert.ok(done.includes(issueA));
    });

    await t.test('resolve-all vyřeší všechny otevřené chyby', async () => {
      const res = await api(allowed, 'POST', '/api/admin/sync/issues/resolve-all');
      assert.equal(res.status, 200);
      const open = await (await api(allowed, 'GET', '/api/admin/sync/issues')).json();
      assert.equal(open.length, 0);
    });
  } finally {
    db.prepare('DELETE FROM sync_issues WHERE id IN (?, ?)').run(issueA, issueB);
    db.prepare('DELETE FROM users WHERE id IN (?, ?)').run(deniedId, allowedId);
  }
});
