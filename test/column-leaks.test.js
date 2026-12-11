// ADR-003: nepovolený sloupec (req.perms.columns) nesmí opustit server –
// ani v odpovědi POST/PATCH /registrations, ani přes GET /audit (#258).
import test from 'node:test';
import assert from 'node:assert/strict';
import { db, insertRegistration, getRegistration, deleteRegistration, audit } from '../src/db.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const ALLOWED = ['first_name', 'last_name', 'email', 'phone'];
const SECRET_KEYS = ['birth_date', 'diet', 'allergies', 'total_price', 'payment_status'];

async function devLogin(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, `dev-login failed for ${email}`);
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

function api(method, path, cookie, body) {
  return fetch(`${BASE}/api/admin${path}`, {
    method,
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function assertNoSecretKeys(obj, label) {
  for (const k of SECRET_KEYS) assert.ok(!(k in obj), `${label}: nepovolený sloupec ${k} opustil server`);
}

test('ADR-003: omezený admin nevidí nepovolené sloupce v odpovědích ani v audit logu', async (t) => {
  const run = Date.now();
  const limitedEmail = `limited-leak-${run}@test.local`;
  db.prepare(`
    INSERT INTO users (email, name, role, status, columns, can_edit, can_create, can_audit, access_admin, is_test, created_at)
    VALUES (?, 'Limited Leak Tester', 'admin', 'active', ?, 1, 1, 1, 1, 1, datetime('now'))
  `).run(limitedEmail, JSON.stringify(ALLOWED));
  const limited = await devLogin(limitedEmail);
  const superCookie = await devLogin('superadmin@test.local');

  const createdIds = [];
  t.after(() => {
    for (const id of createdIds) { try { deleteRegistration(id); } catch {} }
    try { db.prepare('DELETE FROM audit_log WHERE registration_id IN (' + createdIds.map(() => '?').join(',') + ')').run(...createdIds); } catch {}
    try { db.prepare('DELETE FROM users WHERE email = ?').run(limitedEmail); } catch {}
  });

  const regId = insertRegistration({
    first_name: 'Tajný', last_name: `Účastník${run}`, email: `tajny.${run}@example.com`, phone: '+420 600 000 001',
    birth_date: '2008-05-05', diet: 'Bezlepková', allergies: 'Arašídy', total_price: '1700', payment_status: 'Čeká na platbu',
  });
  createdIds.push(regId);

  await t.test('PATCH /registrations/:id vrací jen povolené sloupce', async () => {
    const res = await api('PATCH', `/registrations/${regId}`, limited, { field: 'phone', value: '+420 600 000 002' });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.value, '+420 600 000 002');
    assert.equal(body.registration.phone, '+420 600 000 002');
    assert.equal(body.registration.seq_id, getRegistration(regId).seq_id);
    assertNoSecretKeys(body.registration, 'PATCH');
  });

  await t.test('POST /registrations vrací jen povolené sloupce (a seq_id pro toast)', async () => {
    const res = await api('POST', '/registrations', limited, {
      first_name: 'Nový', last_name: `Omezený${run}`, email: `novy.${run}@example.com`, phone: '+420 600 000 003',
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    createdIds.push(body.id);
    assert.equal(body.registration.seq_id, body.seq_id);
    assert.equal(body.registration.first_name, 'Nový');
    assertNoSecretKeys(body.registration, 'POST');
    assert.ok(!('created_at' in body.registration), 'POST: created_at není mezi povolenými sloupci');
  });

  await t.test('GET /audit maskuje hodnoty nepovolených polí a zúží snapshot smazané registrace', async () => {
    audit({ actor: 'test', action: 'update', registrationId: regId, field: 'diet', oldValue: 'Bezlepková', newValue: 'Veganská' });
    audit({ actor: 'test', action: 'revert', registrationId: regId, field: 'allergies', oldValue: 'Arašídy', newValue: 'Ořechy', note: 'Vrácena změna pole „allergies“ na hodnotu „Ořechy“ z auditu #1' });
    const snapshot = getRegistration(regId);
    audit({ actor: 'test', action: 'delete', registrationId: regId, oldValue: JSON.stringify(snapshot), note: 'snapshot test' });

    const res = await api('GET', `/audit?registrationId=${regId}`, limited);
    assert.equal(res.status, 200);
    const { rows } = await res.json();
    const raw = JSON.stringify(rows);
    for (const secret of ['Bezlepková', 'Veganská', 'Arašídy', 'Ořechy', '2008-05-05']) {
      assert.ok(!raw.includes(secret), `audit: hodnota „${secret}“ nepovoleného sloupce opustila server`);
    }

    const phoneRow = rows.find((r) => r.action === 'update' && r.field === 'phone');
    assert.equal(phoneRow.new_value, '+420 600 000 002', 'povolený sloupec zůstává čitelný');

    const delRow = rows.find((r) => r.action === 'delete');
    const snap = JSON.parse(delRow.old_value);
    assert.equal(snap.id, regId);
    assert.equal(snap.first_name, 'Tajný');
    assertNoSecretKeys(snap, 'audit snapshot');

    const sup = await (await api('GET', `/audit?registrationId=${regId}`, superCookie)).json();
    const supRaw = JSON.stringify(sup.rows);
    for (const secret of ['Veganská', 'Ořechy', '2008-05-05']) {
      assert.ok(supRaw.includes(secret), `superadmin vidí audit beze změny (${secret})`);
    }
  });
});
