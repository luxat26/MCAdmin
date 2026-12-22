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

test('ADR-003: zbytek úniků přes audit – revert/rollback, poznámky, smazaná pole, kaskáda (#260)', async (t) => {
  const run = Date.now();
  const actor = `leak-left-${run}`;
  const email = `phone-only-${run}@test.local`;
  db.prepare(`
    INSERT INTO users (email, name, role, status, columns, can_edit, can_create, can_audit, access_admin, is_test, created_at)
    VALUES (?, 'Phone Only', 'admin', 'active', '["phone"]', 1, 1, 1, 1, 1, datetime('now'))
  `).run(email);
  const limited = await devLogin(email);
  const superCookie = await devLogin('superadmin@test.local');

  const regIds = [];
  t.after(() => {
    for (const id of regIds) { try { deleteRegistration(id); } catch {} }
    try { db.prepare('DELETE FROM audit_log WHERE actor = ? OR actor LIKE ?').run(actor, '%Phone Only%'); } catch {}
    try { db.prepare('DELETE FROM audit_log WHERE registration_id IN (' + regIds.map(() => '?').join(',') + ')').run(...regIds); } catch {}
    try { db.prepare('DELETE FROM users WHERE email = ?').run(email); } catch {}
  });

  const mail = `skryta.${run}@example.com`;
  const regId = insertRegistration({
    first_name: 'Jarmila', last_name: `Skrytá${run}`, email: mail, phone: '+420 600 100 001', diet: 'Bezlaktózová',
  });
  regIds.push(regId);

  const rowId = (r) => db.prepare('SELECT MAX(id) AS id FROM audit_log WHERE actor = ?').get(r).id;
  audit({ actor, action: 'create', registrationId: regId, note: `Vytvořeno v adminu: Jarmila Skrytá${run} (MC #1)` });
  audit({ actor, action: 'email_autoconfirm', registrationId: regId, note: `Potvrzovací e-mail odeslán na ${mail} (VS: 1, 900 Kč)` });
  audit({ actor, action: 'update', registrationId: regId, field: `cf_removed_${run}`, oldValue: 'StaráTajnost', newValue: 'NováTajnost' });
  audit({ actor, action: 'catalog_cascade', field: 'catalog_aliases', oldValue: JSON.stringify([
    { field: 'diet', from: 'Laktóza', to: 'Bezlaktózová', count: 1, ids: [regId] },
    { field: 'phone', from: 'A', to: 'B', count: 1, ids: [regId] },
  ]), note: 'Kaskáda' });
  audit({ actor, action: 'update', registrationId: regId, field: 'diet', oldValue: 'Normální', newValue: 'Bezlaktózová' });
  const dietAuditId = rowId(actor);
  audit({ actor, action: 'update', registrationId: regId, field: 'phone', oldValue: '+420 600 100 000', newValue: '+420 600 100 001' });
  const phoneAuditId = rowId(actor);

  await t.test('GET /audit skryje jméno, e-mail, smazané pole i kaskádu nepovoleného sloupce', async () => {
    const res = await api('GET', `/audit?actor=${encodeURIComponent(actor)}`, limited);
    assert.equal(res.status, 200);
    const { rows } = await res.json();
    const raw = JSON.stringify(rows);
    for (const secret of [`Skrytá${run}`, 'Jarmila', mail, 'StaráTajnost', 'NováTajnost', 'Laktóza', 'Bezlaktózová']) {
      assert.ok(!raw.includes(secret), `audit: „${secret}“ opustilo server`);
    }
    const cascade = JSON.parse(rows.find((r) => r.action === 'catalog_cascade').old_value);
    assert.deepEqual(cascade.map((c) => c.field), ['phone']);
    assert.ok(rows.find((r) => r.action === 'create').note.startsWith('Vytvořeno v adminu: •••'));

    const sup = JSON.stringify((await (await api('GET', `/audit?actor=${encodeURIComponent(actor)}`, superCookie)).json()).rows);
    for (const secret of [`Skrytá${run}`, mail, 'StaráTajnost', 'Laktóza']) assert.ok(sup.includes(secret), `superadmin vidí ${secret}`);
  });

  await t.test('Revert ani rollback nepovoleného pole nejde (403), hodnota v DB beze změny', async () => {
    const r1 = await api('POST', `/audit/${dietAuditId}/revert`, limited);
    assert.equal(r1.status, 403);
    const r2 = await api('POST', `/audit/${dietAuditId}/rollback-to`, limited);
    assert.equal(r2.status, 403);
    assert.equal(getRegistration(regId).diet, 'Bezlaktózová');
  });

  await t.test('Revert povoleného pole projde, odpověď bez hodnot', async () => {
    const res = await api('POST', `/audit/${phoneAuditId}/revert`, limited);
    assert.equal(res.status, 200);
    const { result } = await res.json();
    assert.ok(!('from' in result) && !('to' in result), 'revert: hodnoty v odpovědi');
    assert.equal(getRegistration(regId).phone, '+420 600 100 000');
  });

  await t.test('Obnova smazaného účastníka nevrací jméno', async () => {
    const delId = insertRegistration({ first_name: 'Smazaný', last_name: `Tajný${run}`, email: `del.${run}@example.com` });
    regIds.push(delId);
    const snap = getRegistration(delId);
    deleteRegistration(delId);
    audit({ actor, action: 'delete', registrationId: delId, oldValue: JSON.stringify(snap), note: `Smazaný Tajný${run} (#${snap.seq_id})` });
    const res = await api('POST', `/audit/${rowId(actor)}/revert`, limited);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(!JSON.stringify(body).includes(`Tajný${run}`), 'restore: jméno v odpovědi');
    assert.ok(getRegistration(delId), 'účastník obnoven');
  });
});
