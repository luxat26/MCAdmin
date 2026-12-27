// #482: Správce bez práva na povinnou citlivou otázku může založit registraci;
// skrytý údaj zůstane prázdný a odpověď neprozradí název ani hodnotu skrytého sloupce.
import test from 'node:test';
import assert from 'node:assert/strict';
import { db, tx, createForm, deleteForm, getRegistration } from '../src/db.js';
import { validateRegistration } from '../src/validate.js';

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

const api = (cookie, method, url, body) => fetch(`${BASE}${url}`, {
  method,
  headers: { ...(cookie ? { Cookie: cookie } : {}), 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
  body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
});

function insertCreatorUser(email, columns) {
  return Number(tx(() => db.prepare(`
    INSERT INTO users (email, name, role, status, columns, can_create, access_admin, is_test, created_at)
    VALUES (?, 'Limited Creator', 'admin', 'active', ?, 1, 1, 1, datetime('now'))
  `).run(email, JSON.stringify(columns))).lastInsertRowid);
}

test('#482: validateRegistration respektuje allowedKeys pro povinné text/date/select/bool pole', () => {
  const fieldsConfig = {
    first_name: { enabled: true, required: true },
    last_name: { enabled: true, required: true },
    email: { enabled: true, required: true },
    birth_date: { enabled: true, required: true },
    allergies: { enabled: true, required: true },
    diet: { enabled: true, required: true },
    photo_consent: { enabled: true, required: true },
  };
  const allowedKeys = ['first_name', 'last_name', 'email'];

  // Chybějící skrytá povinná pole neblokují; bool mimo allowedKeys má '' (ne 'Ne')
  const ok = validateRegistration(
    { first_name: 'Jan', last_name: 'Novák', email: 'jan.novak@test.local' },
    fieldsConfig,
    { allowedKeys },
  );
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  assert.equal(ok.data.birth_date, '');
  assert.equal(ok.data.allergies, '');
  assert.equal(ok.data.diet, '');
  assert.equal(ok.data.photo_consent, '');
  assert.deepEqual(ok.errors, {});

  // Podvržené i neplatné hodnoty v polích mimo allowedKeys se tiše zahodí
  const spoofed = validateRegistration(
    {
      first_name: 'Jan',
      last_name: 'Novák',
      email: 'jan.novak@test.local',
      birth_date: 'neplatne-datum',
      allergies: 'tajná alergie',
      diet: 'neexistuje',
      photo_consent: 'Ano',
    },
    fieldsConfig,
    { allowedKeys },
  );
  assert.equal(spoofed.ok, true, JSON.stringify(spoofed.errors));
  assert.equal(spoofed.data.birth_date, '');
  assert.equal(spoofed.data.allergies, '');
  assert.equal(spoofed.data.diet, '');
  assert.equal(spoofed.data.photo_consent, '');

  // Povinné pole uvnitř allowedKeys se stále vynucuje
  const missingAllowed = validateRegistration(
    { first_name: 'Jan', last_name: 'Novák' },
    fieldsConfig,
    { allowedKeys },
  );
  assert.equal(missingAllowed.ok, false);
  assert.deepEqual(Object.keys(missingAllowed.errors), ['email']);

  // Bez allowedKeys (superadmin / veřejný formulář) platí všechna povinná pole beze změny
  const unrestricted = validateRegistration(
    { first_name: 'Jan', last_name: 'Novák', email: 'jan.novak@test.local' },
    fieldsConfig,
  );
  assert.equal(unrestricted.ok, false);
  assert.ok(unrestricted.errors.birth_date);
  assert.ok(unrestricted.errors.allergies);
  assert.ok(unrestricted.errors.diet);
});

test('#482: POST /api/admin/registrations pro omezeného správce, superadmina i veřejný formulář', async () => {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const slug = `reg-482-${stamp}`;
  const fieldsConfig = {
    first_name: { enabled: true, required: true },
    last_name: { enabled: true, required: true },
    email: { enabled: true, required: true },
    birth_date: { enabled: true, required: true },
    allergies: { enabled: true, required: true },
    photo_consent: { enabled: true, required: true },
  };
  const formId = createForm({ slug, title: `Hidden Req ${stamp}`, fieldsConfig });
  const creatorEmail = `creator.482.${stamp}@test.local`;
  const userId = insertCreatorUser(creatorEmail, ['first_name', 'last_name', 'email']);

  try {
    const limited = await devLogin(creatorEmail);
    const admin = await devLogin('superadmin@test.local');

    // 1) Omezený správce založí registraci jen s povolenými údaji → 200, bez skrytých klíčů
    const res1 = await api(limited, 'POST', '/api/admin/registrations', {
      formId,
      data: { first_name: 'Eva', last_name: 'Malá', email: `eva.${stamp}@test.local` },
    });
    const body1 = await res1.json();
    assert.equal(res1.status, 200, JSON.stringify(body1));
    assert.equal('birth_date' in body1.registration, false);
    assert.equal('allergies' in body1.registration, false);
    assert.equal('photo_consent' in body1.registration, false);

    // Superadmin vidí, že skryté údaje jsou prázdné
    const seen1 = await (await api(admin, 'GET', `/api/admin/registrations/${body1.id}`)).json();
    assert.equal(seen1.birth_date, '');
    assert.equal(seen1.allergies, '');
    assert.equal(seen1.photo_consent, '');

    // 2) Podvržená/neplatná hodnota ve skrytém sloupci se neuloží ani nevrátí chybu s názvem sloupce
    const res2 = await api(limited, 'POST', '/api/admin/registrations', {
      formId,
      data: {
        first_name: 'Petr',
        last_name: 'Král',
        email: `petr.${stamp}@test.local`,
        birth_date: 'spatne-datum',
        allergies: 'tajna-hodnota',
        photo_consent: 'Ano',
      },
    });
    const body2 = await res2.json();
    assert.equal(res2.status, 200, JSON.stringify(body2));
    assert.equal(JSON.stringify(body2).includes('tajna-hodnota'), false);
    assert.equal(JSON.stringify(body2).includes('birth_date'), false);
    const stored2 = getRegistration(body2.id);
    assert.equal(stored2.birth_date, '');
    assert.equal(stored2.allergies, '');
    assert.equal(stored2.photo_consent, '');

    // 3) Chybějící povolené povinné pole → 400 jen s email, bez skrytých klíčů
    const res3 = await api(limited, 'POST', '/api/admin/registrations', {
      formId,
      data: { first_name: 'Ota', last_name: 'Bílý' },
    });
    const body3 = await res3.json();
    assert.equal(res3.status, 400);
    assert.deepEqual(Object.keys(body3.errors || {}), ['email']);
    assert.equal(JSON.stringify(body3).includes('birth_date'), false);
    assert.equal(JSON.stringify(body3).includes('allergies'), false);

    // 4) Superadmin bez povinné citlivé otázky dostane chybu jako dnes
    const res4 = await api(admin, 'POST', '/api/admin/registrations', {
      formId,
      data: { first_name: 'Ana', last_name: 'Nová', email: `ana.${stamp}@test.local` },
    });
    const body4 = await res4.json();
    assert.equal(res4.status, 400);
    assert.ok(body4.errors?.birth_date, 'superadmin musí dostat chybu na chybějící birth_date');
    assert.ok(body4.errors?.allergies, 'superadmin musí dostat chybu na chybějící allergies');

    // 5) Veřejný formulář POST /api/register stále vyžaduje povinnou citlivou otázku
    const res5 = await fetch(`${BASE}/api/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.48.2.1' },
      body: JSON.stringify({
        slug,
        gdpr_consent: true,
        first_name: 'Veřejný',
        last_name: 'Účastník',
        email: `pub.${stamp}@test.local`,
      }),
    });
    const body5 = await res5.json();
    assert.equal(res5.status, 400);
    assert.ok(body5.errors?.birth_date, 'veřejný formulář musí dál vyžadovat birth_date');
    assert.ok(body5.errors?.allergies, 'veřejný formulář musí dál vyžadovat allergies');
  } finally {
    tx(() => db.prepare('DELETE FROM users WHERE id = ?').run(userId));
    deleteForm(formId);
  }
});

test('#482: prázdná oprávnění sloupců bezpečně skryjí jméno, e-mail, VS i ubytování bez úniku do warnings či audit_log', async () => {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const slug = `reg-482-empty-${stamp}`;
  const fieldsConfig = {
    first_name: { enabled: true, required: true },
    last_name: { enabled: true, required: true },
    email: { enabled: true, required: true },
    variable_symbol: { enabled: true, required: true },
    accommodation_house: { enabled: true, required: true },
    accommodation_bed: { enabled: true, required: true },
  };
  const formId = createForm({ slug, title: `Hidden Core ${stamp}`, fieldsConfig });
  const creatorEmail = `creator.482.empty.${stamp}@test.local`;
  const userId = insertCreatorUser(creatorEmail, []);

  try {
    const limited = await devLogin(creatorEmail);
    const res = await api(limited, 'POST', '/api/admin/registrations', {
      formId,
      data: {
        first_name: 'TajneJmeno',
        last_name: 'TajnePrijmeni',
        email: `tajne.${stamp}@test.local`,
        variable_symbol: 'neplatny-vs',
        accommodation_house: 'NeexistujiciObjekt',
        accommodation_bed: 'Pokoj 99',
      },
    });
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.ok, true);
    assert.deepEqual(body.warnings, []);
    const serialized = JSON.stringify(body);
    for (const secret of [
      'TajneJmeno', 'TajnePrijmeni', `tajne.${stamp}@test.local`,
      'neplatny-vs', 'NeexistujiciObjekt', 'Pokoj 99',
      'first_name', 'last_name', 'email', 'variable_symbol', 'accommodation_house', 'accommodation_bed',
    ]) {
      assert.equal(serialized.includes(secret), false, `odpověď nesmí obsahovat ${secret}`);
    }
    const stored = getRegistration(body.id);
    for (const key of ['first_name', 'last_name', 'email', 'variable_symbol', 'accommodation_house', 'accommodation_bed']) {
      assert.equal(stored[key], '', `uložené pole ${key} musí být prázdné`);
    }
    const auditRows = db.prepare('SELECT note, old_value, new_value FROM audit_log WHERE registration_id = ?').all(body.id);
    assert.ok(auditRows.length >= 1, 'audit_log musí obsahovat zápis o vytvoření');
    const auditText = JSON.stringify(auditRows);
    for (const secret of ['TajneJmeno', 'TajnePrijmeni', `tajne.${stamp}@test.local`, 'neplatny-vs', 'NeexistujiciObjekt', 'Pokoj 99']) {
      assert.equal(auditText.includes(secret), false, `audit_log nesmí obsahovat ${secret}`);
    }
  } finally {
    tx(() => db.prepare('DELETE FROM users WHERE id = ?').run(userId));
    deleteForm(formId);
  }
});
