import test from 'node:test';
import assert from 'node:assert/strict';
import {
  db,
  insertRegistration,
  getRegistration,
  updateRegistrationField,
  deleteRegistration,
  restoreRegistration,
  revertAuditAction,
  rollbackAuditTo,
  audit
} from '../src/db.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

test('Audit Log: restoreRegistration()', async (t) => {
  let createdId;
  let originalRec;

  await t.test('Vloží účastníka a následně ho smaže', () => {
    createdId = insertRegistration({
      first_name: 'Zdeněk',
      last_name: 'Palička',
      email: `zdenek.${Date.now()}@example.com`,
      phone: '+420 777 888 999',
      city: 'Olomouc'
    });
    assert.ok(createdId > 0);
    originalRec = getRegistration(createdId);
    assert.ok(originalRec);

    const deleted = deleteRegistration(createdId);
    assert.ok(deleted);
    assert.equal(getRegistration(createdId), null);

    // Zkontrolujeme zápis do deleted_registrations
    const delRecord = db.prepare('SELECT * FROM deleted_registrations WHERE id = ?').get(createdId);
    assert.ok(delRecord);
  });

  await t.test('restoreRegistration() vrátí smazaného účastníka se stejným ID a vymaže záznam o smazání', () => {
    const restored = restoreRegistration(originalRec);
    assert.ok(restored);
    assert.equal(restored.id, originalRec.id);
    assert.equal(restored.seq_id, originalRec.seq_id);
    assert.equal(restored.first_name, 'Zdeněk');
    assert.equal(restored.email, originalRec.email);

    // V tabulce smazaných už nesmí být
    const delRecord = db.prepare('SELECT * FROM deleted_registrations WHERE id = ?').get(createdId);
    assert.equal(delRecord, undefined);

    // Úklid
    deleteRegistration(createdId);
  });
});

test('Audit Log: Jednotlivé vrácení akce revertAuditAction()', async (t) => {
  let regId;
  let regData;

  await t.test('Příprava: Vytvoření testovacího účastníka', () => {
    regId = insertRegistration({
      first_name: 'Monika',
      last_name: 'Bílá',
      email: `monika.${Date.now()}@example.com`,
      phone: '+420 601 234 567',
      city: 'Praha'
    });
    regData = getRegistration(regId);
    assert.ok(regId > 0);
  });

  let updateAuditId;
  await t.test('Vrácení úpravy buňky (update): z Brna zpět na Prahu', () => {
    updateRegistrationField(regId, 'city', 'Brno');
    assert.equal(getRegistration(regId).city, 'Brno');

    audit({
      actor: 'tester@test.local',
      action: 'update',
      registrationId: regId,
      field: 'city',
      oldValue: 'Praha',
      newValue: 'Brno',
      note: 'Změna města'
    });

    const entry = db.prepare('SELECT * FROM audit_log WHERE registration_id = ? AND action = ? ORDER BY id DESC LIMIT 1').get(regId, 'update');
    assert.ok(entry);
    updateAuditId = entry.id;

    const result = revertAuditAction(updateAuditId, 'superadmin@test.local');
    assert.equal(result.type, 'update');
    assert.equal(result.to, 'Praha');

    // Ověříme hodnotu v databázi
    const current = getRegistration(regId);
    assert.equal(current.city, 'Praha');

    // Zkontrolujeme označení v audit_log
    const updatedEntry = db.prepare('SELECT * FROM audit_log WHERE id = ?').get(updateAuditId);
    assert.ok(updatedEntry.reverted_at);
    assert.equal(updatedEntry.reverted_by, 'superadmin@test.local');
  });

  let deleteAuditId;
  await t.test('Vrácení smazání řádku (delete): okamžitá obnova účastníka', () => {
    const backupRec = deleteRegistration(regId);
    assert.equal(getRegistration(regId), null);

    audit({
      actor: 'tester@test.local',
      action: 'delete',
      registrationId: regId,
      oldValue: JSON.stringify(backupRec),
      note: 'Smazání Moniky'
    });

    const entry = db.prepare('SELECT * FROM audit_log WHERE registration_id = ? AND action = ? ORDER BY id DESC LIMIT 1').get(regId, 'delete');
    assert.ok(entry);
    deleteAuditId = entry.id;

    const result = revertAuditAction(deleteAuditId, 'superadmin@test.local');
    assert.equal(result.type, 'restore');
    assert.equal(result.id, regId);

    // Ověříme, že Monika je zpět v DB
    const restored = getRegistration(regId);
    assert.ok(restored);
    assert.equal(restored.first_name, 'Monika');
    assert.equal(restored.city, 'Praha');
  });

  await t.test('Vrácení vytvoření účastníka (create): účastník je smazán', () => {
    const tempId = insertRegistration({
      first_name: 'Dočasný',
      last_name: 'Smazatelný',
      email: `temp.${Date.now()}@example.com`,
      phone: '+420 600 000 000'
    });

    audit({
      actor: 'tester@test.local',
      action: 'create',
      registrationId: tempId,
      note: 'Vytvořen nový účastník'
    });

    const entry = db.prepare('SELECT * FROM audit_log WHERE registration_id = ? AND action = ? ORDER BY id DESC LIMIT 1').get(tempId, 'create');
    assert.ok(entry);

    const result = revertAuditAction(entry.id, 'superadmin@test.local');
    assert.equal(result.type, 'delete');
    assert.equal(getRegistration(tempId), null);
  });

  // Úklid
  deleteRegistration(regId);
});

test('Audit Log: Hromadný návrat v čase rollbackAuditTo()', async (t) => {
  let idA;
  let idB;

  await t.test('Příprava: vytvoření dvou účastníků A a B', () => {
    idA = insertRegistration({
      first_name: 'Adam',
      last_name: 'První',
      email: `adam.${Date.now()}@example.com`,
      phone: '+420 111 111 111',
      city: 'Plzeň'
    });

    idB = insertRegistration({
      first_name: 'Bára',
      last_name: 'Druhá',
      email: `bara.${Date.now()}@example.com`,
      phone: '+420 222 222 222',
      city: 'Liberec'
    });

    assert.ok(idA > 0 && idB > 0);
  });

  let pointAuditId;
  await t.test('Provedení série úprav a smazání', () => {
    // 1. Změna telefonu Adama
    updateRegistrationField(idA, 'phone', '+420 999 999 999');
    audit({
      actor: 'admin1',
      action: 'update',
      registrationId: idA,
      field: 'phone',
      oldValue: '+420 111 111 111',
      newValue: '+420 999 999 999',
      note: 'Změna telefonu A'
    });
    const entry1 = db.prepare('SELECT id FROM audit_log ORDER BY id DESC LIMIT 1').get();
    pointAuditId = entry1.id; // Záchytný bod pro návrat

    // 2. Změna města Adama
    updateRegistrationField(idA, 'city', 'Ostrava');
    audit({
      actor: 'admin1',
      action: 'update',
      registrationId: idA,
      field: 'city',
      oldValue: 'Plzeň',
      newValue: 'Ostrava',
      note: 'Změna města A'
    });

    // 3. Smazání Báry
    const recB = deleteRegistration(idB);
    audit({
      actor: 'admin2',
      action: 'delete',
      registrationId: idB,
      oldValue: JSON.stringify(recB),
      note: 'Smazání Báry'
    });

    assert.equal(getRegistration(idB), null);
    assert.equal(getRegistration(idA).phone, '+420 999 999 999');
    assert.equal(getRegistration(idA).city, 'Ostrava');
  });

  await t.test('Návrat v čase k bodu 1 vrátí všechny následující změny i bod 1', () => {
    const res = rollbackAuditTo(pointAuditId, 'superadmin@test.local');
    assert.ok(res.count >= 3);

    // Bára musí být obnovena
    const restoredB = getRegistration(idB);
    assert.ok(restoredB);
    assert.equal(restoredB.first_name, 'Bára');

    // Adam musí mít původní telefon i původní město
    const restoredA = getRegistration(idA);
    assert.ok(restoredA);
    assert.equal(restoredA.city, 'Plzeň');
    assert.equal(restoredA.phone, '+420 111 111 111');
  });

  // Úklid
  deleteRegistration(idA);
  deleteRegistration(idB);
});

test('API: Endpointy pro vrácení změn v audit logu', async (t) => {
  await t.test('POST /api/admin/audit/1/revert bez X-Requested-With vrátí 403 (CSRF ochrana)', async () => {
    const res = await fetch(`${BASE}/api/admin/audit/1/revert`, { method: 'POST' });
    assert.equal(res.status, 403);
  });

  await t.test('POST /api/admin/audit/1/revert bez přihlášení vrátí 401', async () => {
    const res = await fetch(`${BASE}/api/admin/audit/1/revert`, {
      method: 'POST',
      headers: { 'X-Requested-With': 'fetch' }
    });
    assert.equal(res.status, 401);
  });

  await t.test('POST /api/admin/audit/1/rollback-to bez přihlášení vrátí 401', async () => {
    const res = await fetch(`${BASE}/api/admin/audit/1/rollback-to`, {
      method: 'POST',
      headers: { 'X-Requested-With': 'fetch' }
    });
    assert.equal(res.status, 401);
  });

  await t.test('Přihlášený superadmin úspěšně vrátí akci přes API POST /api/admin/audit/:id/revert', async () => {
    const loginRes = await fetch(`${BASE}/auth/dev/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'superadmin@test.local' })
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get('set-cookie');
    assert.ok(cookie);

    // Vytvoříme testovacího účastníka, upravíme pole a revertujeme přes HTTP API
    const regId = insertRegistration({
      first_name: 'Endpoint',
      last_name: 'Test',
      email: `api.endpoint.${Date.now()}@example.com`,
      phone: '+420 777 000 111',
      city: 'Brno'
    });
    updateRegistrationField(regId, 'city', 'Praha');
    audit({
      actor: 'superadmin@test.local',
      action: 'update',
      registrationId: regId,
      field: 'city',
      oldValue: 'Brno',
      newValue: 'Praha',
      note: 'API test'
    });

    const entry = db.prepare('SELECT id FROM audit_log WHERE registration_id = ? AND action = ? ORDER BY id DESC LIMIT 1').get(regId, 'update');
    assert.ok(entry);

    const revertRes = await fetch(`${BASE}/api/admin/audit/${entry.id}/revert`, {
      method: 'POST',
      headers: {
        'Cookie': cookie,
        'X-Requested-With': 'fetch'
      }
    });
    assert.equal(revertRes.status, 200);
    const data = await revertRes.json();
    assert.equal(data.ok, true);
    assert.equal(data.result.type, 'update');
    assert.equal(data.result.to, 'Brno');

    // Ověříme, že hodnota v DB je zpět Brno
    assert.equal(getRegistration(regId).city, 'Brno');

    // Úklid
    deleteRegistration(regId);
  });
});
