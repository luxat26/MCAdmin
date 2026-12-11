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
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

function createUser(email, { status = 'active', canService = 0, columns = '["first_name","last_name","email"]' } = {}) {
  const r = db.prepare(`
    INSERT INTO users (email, name, role, status, columns, can_service, access_admin, is_test, created_at)
    VALUES (?, ?, 'admin', ?, ?, ?, 1, 1, datetime('now'))
  `).run(email, email, status, columns, canService);
  return Number(r.lastInsertRowid);
}

test('API: servisní uživatel si nemůže sám přidělit práva ani dát jinému víc, než má (#271)', async (t) => {
  const ts = Date.now();
  const svcId = createUser(`esc-svc-${ts}@test.local`, { canService: 1 });
  const otherId = createUser(`esc-other-${ts}@test.local`);
  const pendingId = createUser(`esc-pending-${ts}@test.local`, { status: 'pending', columns: '[]' });
  t.after(() => {
    for (const id of [svcId, otherId, pendingId]) db.prepare('DELETE FROM users WHERE id = ?').run(id);
  });
  const svcCookie = await devLogin(`esc-svc-${ts}@test.local`);
  const call = (url, method, body) => fetch(`${BASE}/api/admin/users${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: svcCookie },
    body: JSON.stringify(body),
  });

  // Vlastní oprávnění: příznak ani sloupec
  assert.equal((await call(`/${svcId}`, 'PATCH', { canDelete: true })).status, 403);
  assert.equal((await call(`/${svcId}`, 'PATCH', { columns: ['first_name', 'last_name', 'email', 'birth_date'] })).status, 403);
  const self = db.prepare('SELECT can_delete, columns FROM users WHERE id = ?').get(svcId);
  assert.equal(self.can_delete, 0);
  assert.ok(!JSON.parse(self.columns).includes('birth_date'));
  // Uložení beze změny projde
  assert.equal((await call(`/${svcId}`, 'PATCH', {})).status, 200);
  // UI posílá canSync/canBackups/canAudit odvozené z canService – efektivně beze změny, projde
  assert.equal((await call(`/${svcId}`, 'PATCH', {
    status: 'active', canService: true, canSync: true, canBackups: true, canAudit: true, accessAdmin: true,
    columns: ['first_name', 'last_name', 'email'],
  })).status, 200);

  // Jinému účtu nelze přidělit, co servisní uživatel sám nemá
  const denied = await call(`/${otherId}`, 'PATCH', { canPayments: true, columns: ['first_name', 'birth_date'] });
  assert.equal(denied.status, 403);
  assert.match((await denied.json()).error, /canPayments.*birth_date/);
  assert.equal(db.prepare('SELECT can_payments FROM users WHERE id = ?').get(otherId).can_payments, 0);

  // Co sám má, přidělit i odebrat smí
  const ok = await call(`/${otherId}`, 'PATCH', { canService: true, columns: ['first_name'] });
  assert.equal(ok.status, 200);
  assert.deepEqual(JSON.parse(db.prepare('SELECT columns FROM users WHERE id = ?').get(otherId).columns), ['first_name']);

  // Schválení s výchozími (všemi) sloupci = víc, než má → odmítnuto; s vlastními sloupci projde
  assert.equal((await call(`/${pendingId}/approve`, 'POST', {})).status, 403);
  assert.equal(db.prepare('SELECT status FROM users WHERE id = ?').get(pendingId).status, 'pending');
  const approved = await call(`/${pendingId}/approve`, 'POST', { columns: ['email'], canExport: false, canEdit: false, canCreate: false });
  assert.equal(approved.status, 200);
});
