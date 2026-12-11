// #262: OAuth callback Google Disku smí uložit refresh_token jen pro přihlášeného
// uživatele s canService / superadmin a jen se state navázaným na jeho relaci.
import test from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../src/db.js';
import { createDriveOAuthState, isDriveOAuthStateBoundTo } from '../src/services/drive-oauth-state.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const DRIVE_ERR = '/service?tab=backups&drive_error=';

async function devLogin(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, `dev-login failed for ${email}`);
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

const callback = (state, cookie) => fetch(
  `${BASE}/auth/google/callback?state=${encodeURIComponent(state)}&code=attacker-code`,
  {
    redirect: 'manual',
    headers: { Cookie: [cookie, `mc_oauth_state=${encodeURIComponent(state)}`].filter(Boolean).join('; ') },
    signal: AbortSignal.timeout(15000),
  }
);

test('drive-oauth-state: state je navázaný na session token', () => {
  const state = createDriveOAuthState('session-token-A');
  assert.ok(state.startsWith('drive:'));
  assert.equal(isDriveOAuthStateBoundTo(state, 'session-token-A'), true);
  assert.equal(isDriveOAuthStateBoundTo(state, 'session-token-B'), false);
  assert.equal(isDriveOAuthStateBoundTo(state, ''), false);
  assert.equal(isDriveOAuthStateBoundTo('drive:x', 'session-token-A'), false);
  assert.equal(isDriveOAuthStateBoundTo(`${state}x`, 'session-token-A'), false);
  assert.notEqual(createDriveOAuthState('session-token-A'), state, 'nonce je náhodný');
});

test('HTTP: Drive callback bez oprávnění neuloží token a nevolá Google', async (t) => {
  const email = `no-service-${Date.now()}@test.local`;
  db.prepare(`
    INSERT INTO users (email, name, role, status, columns, access_admin, is_test, created_at)
    VALUES (?, 'No Service', 'admin', 'active', '[]', 1, 1, datetime('now'))
  `).run(email);
  t.after(() => { try { db.prepare('DELETE FROM users WHERE email = ?').run(email); } catch {} });

  await t.test('anonymní útočník s vlastní cookie i state -> forbidden', async () => {
    const res = await callback('drive:attacker', '');
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), `${DRIVE_ERR}forbidden`);
  });

  await t.test('přihlášený bez canService -> forbidden', async () => {
    const cookie = await devLogin(email);
    const res = await callback('drive:attacker', cookie);
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), `${DRIVE_ERR}forbidden`);
  });

  await t.test('superadmin se state, který nevznikl v jeho relaci -> invalid_state', async () => {
    const cookie = await devLogin('superadmin@test.local');
    const res = await callback(createDriveOAuthState('cizí-relace'), cookie);
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), `${DRIVE_ERR}invalid_state`);
  });
});
