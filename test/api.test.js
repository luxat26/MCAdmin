import test from 'node:test';
import assert from 'node:assert/strict';
import { db, deleteRegistration } from '../src/db.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

test('API: Veřejné endpointy', async (t) => {
  await t.test('GET /api/config vrací konfiguraci sloupců a skupin', async () => {
    const res = await fetch(`${BASE}/api/config`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(data.eventName);
    assert.ok(Array.isArray(data.fields));
    assert.ok(Array.isArray(data.columns));
    assert.ok(data.groups.personal);
  });

  await t.test('GET /api/forms/hlavni-2026 vrací metadata formuláře', async () => {
    const res = await fetch(`${BASE}/api/forms/hlavni-2026`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.slug, 'hlavni-2026');
    assert.ok(data.fields.length > 0);
  });

  await t.test('GET /api/forms/neexistujici vrací 404', async () => {
    const res = await fetch(`${BASE}/api/forms/neexistujici-slug-12345`);
    assert.equal(res.status, 404);
  });

  await t.test('POST /api/register validuje a odmítne registraci bez GDPR', async () => {
    const res = await fetch(`${BASE}/api/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        first_name: 'Karel',
        last_name: 'Test',
        email: 'karel.test@example.com',
        phone: '777 111 222',
        gdpr_consent: false,
      })
    });
    assert.equal(res.status, 400);
    const data = await res.json();
    assert.ok(data.errors.gdpr_consent);
  });

  let createdId = null;
  await t.test('POST /api/register úspěšně vytvoří novou registraci', async () => {
    const testEmail = `api.test.${Date.now()}@example.com`;
    const res = await fetch(`${BASE}/api/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        first_name: 'karel',
        last_name: 'novak',
        email: testEmail,
        phone: '777 999 111',
        birth_date: '1998-04-12',
        gender: 'muž',
        street: 'Polní 5',
        city: 'brno',
        zip: '60200',
        ticket_type: 'Standard',
        tshirt_size: 'M',
        diet: 'Bez omezení',
        transport: 'Auto',
        emergency_name: 'marie novakova',
        emergency_phone: '608 222 333',
        gdpr_consent: true,
      })
    });

    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.ok(data.id > 0);
    createdId = data.internalId || data.id;

    // Ověříme, že v DB je jméno znormalizované na Title Case a telefon s +420
    const rec = db.prepare('SELECT * FROM registrations WHERE email = ?').get(testEmail);
    assert.ok(rec);
    assert.equal(rec.first_name, 'Karel');
    assert.equal(rec.last_name, 'Novak');
    assert.equal(rec.phone, '+420 777 999 111');
    assert.equal(rec.city, 'Brno');
    assert.equal(rec.zip, '602 00');
    assert.equal(rec.emergency_name, 'Marie Novakova');
    assert.equal(rec.emergency_phone, '+420 608 222 333');

    // Úklid testovacího záznamu
    deleteRegistration(rec.id);
  });
});

test('API: Zabezpečení administrace', async (t) => {
  await t.test('GET /api/admin/registrations bez přihlášení vrátí 401', async () => {
    const res = await fetch(`${BASE}/api/admin/registrations`);
    assert.equal(res.status, 401);
  });

  await t.test('GET /api/me bez přihlášení vrací user: null a devLogin: true', async () => {
    const res = await fetch(`${BASE}/api/me`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.user, null);
    assert.equal(data.devLogin, true);
  });
});
