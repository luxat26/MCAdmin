import test from 'node:test';
import assert from 'node:assert/strict';
import {
  insertRegistration,
  getRegistration,
  deleteRegistration,
  getEmailConfig,
  saveEmailConfig,
  db
} from '../src/db.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

test('Ruční výběr účastníků a dávkové akce (v1.4.0)', async (t) => {
  const prevConfig = getEmailConfig();
  saveEmailConfig({ simulationMode: true });
  t.after(() => {
    saveEmailConfig(prevConfig);
  });
  let superCookie;
  let pepikCookie;

  await t.test('Přihlášení superadmina a omezeného uživatele', async () => {
    const sRes = await fetch(`${BASE}/auth/dev/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'superadmin@test.local' })
    });
    assert.equal(sRes.status, 200);
    superCookie = sRes.headers.get('set-cookie');
    assert.ok(superCookie);

    const pRes = await fetch(`${BASE}/auth/dev/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'pepik@test.local' })
    });
    assert.equal(pRes.status, 200);
    pepikCookie = pRes.headers.get('set-cookie');
    assert.ok(pepikCookie);
  });

  let id1, id2, id3;
  await t.test('Příprava: vytvoření 3 testovacích účastníků', () => {
    id1 = insertRegistration({
      form_id: 1,
      first_name: 'Adam',
      last_name: 'Antoš',
      email: 'adam.antos@test.local',
      city: 'Brno'
    });
    id2 = insertRegistration({
      form_id: 1,
      first_name: 'Bohumil',
      last_name: 'Bárta',
      email: 'bohumil.barta@test.local',
      city: 'Ostrava'
    });
    id3 = insertRegistration({
      form_id: 1,
      first_name: 'Ctirad',
      last_name: 'Caha',
      email: 'ctirad.caha@test.local',
      city: 'Plzeň'
    });
    assert.ok(id1 > 0);
    assert.ok(id2 > 0);
    assert.ok(id3 > 0);
  });

  await t.test('GET /api/admin/registrations?ids=X,Y vrátí pouze vybrané účastníky', async () => {
    const res = await fetch(`${BASE}/api/admin/registrations?ids=${id1},${id3}`, {
      headers: {
        'X-Requested-With': 'fetch',
        Cookie: superCookie
      }
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.total, 2);
    const returnedIds = data.rows.map((r) => r.id);
    assert.ok(returnedIds.includes(id1));
    assert.ok(returnedIds.includes(id3));
    assert.ok(!returnedIds.includes(id2));
  });

  await t.test('GET /api/admin/export?format=csv&ids=X,Y vyexportuje pouze vybrané účastníky', async () => {
    const res = await fetch(`${BASE}/api/admin/export?format=csv&ids=${id2}`, {
      headers: {
        'X-Requested-With': 'fetch',
        Cookie: superCookie
      }
    });
    assert.equal(res.status, 200);
    const csv = await res.text();
    assert.ok(csv.includes('Bohumil'));
    assert.ok(!csv.includes('Adam'));
    assert.ok(!csv.includes('Ctirad'));
  });

  await t.test('GET /api/admin/export?format=csv&ids=X bez oprávnění canExport vrátí 403', async () => {
    const res = await fetch(`${BASE}/api/admin/export?format=csv&ids=${id2}`, {
      headers: {
        'X-Requested-With': 'fetch',
        Cookie: pepikCookie
      }
    });
    assert.equal(res.status, 403);
  });

  await t.test('POST /api/admin/registrations/batch-delete bez oprávnění canDelete vrátí 403', async () => {
    const res = await fetch(`${BASE}/api/admin/registrations/batch-delete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: pepikCookie
      },
      body: JSON.stringify({ ids: [id1] })
    });
    assert.equal(res.status, 403);
    assert.ok(getRegistration(id1)); // záznam nebyl smazán
  });

  await t.test('POST /api/admin/registrations/batch-delete smaže vybrané účastníky a audituje', async () => {
    const res = await fetch(`${BASE}/api/admin/registrations/batch-delete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: superCookie
      },
      body: JSON.stringify({ ids: [id1, id2] })
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.count, 2);

    // Ověříme smazání
    assert.equal(getRegistration(id1), null);
    assert.equal(getRegistration(id2), null);
    assert.ok(getRegistration(id3)); // Ctirad zůstává

    // Ověříme zápis do audit_log
    const auditEntries = db.prepare("SELECT * FROM audit_log WHERE action = 'delete' AND note LIKE '%Hromadné smazání%'").all();
    assert.ok(auditEntries.length >= 2);
  });

  await t.test('POST /api/admin/email/send-bulk s vybranými ID rozešle zprávu právě vybraným', async () => {
    const res = await fetch(`${BASE}/api/admin/email/send-bulk`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: superCookie
      },
      body: JSON.stringify({
        recipientIds: [id3],
        customSubject: 'Individuální zpráva pro ručně vybraného',
        customBody: 'Ahoj {{first_name}}!'
      })
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.total, 1);
    assert.equal(data.sent, 1);
  });

  await t.test('POST /api/admin/email/send-bulk bez oprávnění canEmail vrátí 403', async () => {
    const res = await fetch(`${BASE}/api/admin/email/send-bulk`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: pepikCookie
      },
      body: JSON.stringify({
        recipientIds: [id3],
        customSubject: 'Zkouška neoprávněného',
        customBody: 'Text'
      })
    });
    assert.equal(res.status, 403);
  });

  await t.test('Úklid: smazání zbylého účastníka', () => {
    deleteRegistration(id3);
  });
});
