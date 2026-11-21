import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { db, insertRegistration, deleteRegistration } from '../src/db.js';
import {
  computePaymentColor,
  parsePriceNumber,
  PAYMENT_OVERDUE_MS,
} from '../src/domain/payment-status.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

async function devLogin(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, `dev-login failed for ${email}`);
  const setCookie = res.headers.get('set-cookie') || '';
  const cookie = setCookie.split(';')[0];
  assert.ok(cookie, 'Session cookie must be returned');
  return cookie;
}

test('Domain: computePaymentColor & parsePriceNumber', async (t) => {
  const nowMs = Date.parse('2026-05-20T12:00:00');

  await t.test('parsePriceNumber handles currency strings and edge values', () => {
    assert.equal(parsePriceNumber(0), 0);
    assert.equal(parsePriceNumber('0'), 0);
    assert.equal(parsePriceNumber('0 Kč'), 0);
    assert.equal(parsePriceNumber('1 700 Kč'), 1700);
    assert.equal(parsePriceNumber(''), null);
    assert.equal(parsePriceNumber(null), null);
    assert.equal(parsePriceNumber('abc'), null);
  });

  await t.test('green for Zaplaceno or explicit 0 Kč', () => {
    assert.equal(
      computePaymentColor({ payment_status: 'Zaplaceno', total_price: '1700 Kč', created_at: '2026-04-01 10:00:00' }, nowMs),
      'green'
    );
    assert.equal(
      computePaymentColor({ payment_status: 'Čeká na platbu', total_price: '0 Kč', created_at: '2026-04-01 10:00:00' }, nowMs),
      'green'
    );
    assert.equal(
      computePaymentColor({ payment_status: '', total_price: '0', created_at: '2026-04-01 10:00:00' }, nowMs),
      'green'
    );
  });

  await t.test('orange for unpaid within 7 days (including partial or empty)', () => {
    const twoDaysAgo = new Date(nowMs - 2 * 24 * 60 * 60 * 1000).toISOString();
    const exactlySevenDaysAgo = new Date(nowMs - PAYMENT_OVERDUE_MS).toISOString();
    assert.equal(
      computePaymentColor({ payment_status: 'Čeká na platbu', total_price: '1700', created_at: twoDaysAgo }, nowMs),
      'orange'
    );
    assert.equal(
      computePaymentColor({ payment_status: 'Částečně uhrazeno', total_price: '1700', created_at: twoDaysAgo }, nowMs),
      'orange'
    );
    assert.equal(
      computePaymentColor({ payment_status: '', total_price: '', created_at: exactlySevenDaysAgo }, nowMs),
      'orange'
    );
  });

  await t.test('red for unpaid strictly older than 7 days', () => {
    const overSevenDays = new Date(nowMs - PAYMENT_OVERDUE_MS - 1000).toISOString();
    assert.equal(
      computePaymentColor({ payment_status: 'Čeká na platbu', total_price: '1700', created_at: overSevenDays }, nowMs),
      'red'
    );
    assert.equal(
      computePaymentColor({ payment_status: 'Částečně uhrazeno', total_price: '1700', created_at: overSevenDays }, nowMs),
      'red'
    );
    assert.equal(
      computePaymentColor({ payment_status: '', total_price: '', created_at: overSevenDays }, nowMs),
      'red'
    );
  });
});

test('API: Interní poznámky & barevné rozlišení plateb', async (t) => {
  const superCookie = await devLogin('superadmin@test.local');
  const pepikCookie = await devLogin('pepik@test.local');

  // Create a deterministic read-only admin (can_edit = 0, no payment_status)
  const roEmail = `readonly-notes-${Date.now()}@test.local`;
  db.prepare(`
    INSERT INTO users (email, name, role, status, columns, can_edit, access_admin, is_test, created_at)
    VALUES (?, 'Readonly Tester', 'admin', 'active', '["first_name","last_name","email"]', 0, 1, 1, datetime('now'))
  `).run(roEmail);
  const roCookie = await devLogin(roEmail);

  const now = Date.now();
  const fmtSql = (ms) => {
    const d = new Date(ms);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  };

  const createdIds = [];
  const paidId = insertRegistration(
    { first_name: 'ColorGreen', last_name: 'Paid', email: 'green.paid@example.com', payment_status: 'Zaplaceno', total_price: '1700' },
    { createdAt: fmtSql(now - 10 * 24 * 60 * 60 * 1000) }
  );
  createdIds.push(paidId);

  const orangeId = insertRegistration(
    { first_name: 'ColorOrange', last_name: 'Fresh', email: 'orange.fresh@example.com', payment_status: 'Čeká na platbu', total_price: '1700' },
    { createdAt: fmtSql(now - 2 * 24 * 60 * 60 * 1000) }
  );
  createdIds.push(orangeId);

  const redId = insertRegistration(
    { first_name: 'ColorRed', last_name: 'Overdue', email: 'red.overdue@example.com', payment_status: 'Čeká na platbu', total_price: '1700' },
    { createdAt: fmtSql(now - 12 * 24 * 60 * 60 * 1000) }
  );
  createdIds.push(redId);

  t.after(() => {
    for (const id of createdIds) {
      try { deleteRegistration(id); } catch {}
    }
    try { db.prepare('DELETE FROM users WHERE email = ?').run(roEmail); } catch {}
  });

  await t.test('Superadmin saves internal_note, audited in audit_log, visible to restricted admin, excluded from CSV', async () => {
    const patchRes = await fetch(`${BASE}/api/admin/registrations/${paidId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: superCookie,
      },
      body: JSON.stringify({ field: 'internal_note', value: 'Domluvena splátka s vedoucím' }),
    });
    assert.equal(patchRes.status, 200);
    const patchBody = await patchRes.json();
    assert.equal(patchBody.value, 'Domluvena splátka s vedoucím');

    // Audit log entry exists
    const auditRow = db.prepare("SELECT * FROM audit_log WHERE registration_id = ? AND field = 'internal_note' ORDER BY id DESC LIMIT 1").get(paidId);
    assert.ok(auditRow, 'Audit entry for internal_note must exist');
    assert.equal(auditRow.new_value, 'Domluvena splátka s vedoucím');

    // Restricted admin (pepik) sees internal_note globally, but CANNOT edit it and does NOT get payment_color
    const pepikListRes = await fetch(`${BASE}/api/admin/registrations?ids=${paidId}`, {
      headers: { Cookie: pepikCookie },
    });
    assert.equal(pepikListRes.status, 200);
    const pepikList = await pepikListRes.json();
    assert.equal(pepikList.rows.length, 1);
    assert.equal(pepikList.rows[0].internal_note, 'Domluvena splátka s vedoucím');
    assert.equal(pepikList.rows[0].payment_color, undefined);

    // Read-only admin (can_edit = 0) sees internal_note globally, but CANNOT edit it (403)
    const roPatchRes = await fetch(`${BASE}/api/admin/registrations/${paidId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: roCookie,
      },
      body: JSON.stringify({ field: 'internal_note', value: 'Pokus o přepsání' }),
    });
    assert.equal(roPatchRes.status, 403);

    // CSV export must NOT include internal_note
    const csvRes = await fetch(`${BASE}/api/admin/export?format=csv&ids=${paidId}`, {
      headers: { Cookie: superCookie },
    });
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.ok(!csvText.includes('Domluvena splátka s vedoucím'), 'internal_note must never be exported to CSV');
  });

  await t.test('Superadmin gets payment_color, filters by _payment_color, and receives _payment_color counts', async () => {
    const idsParam = createdIds.join(',');
    const allRes = await fetch(`${BASE}/api/admin/registrations?ids=${idsParam}`, {
      headers: { Cookie: superCookie },
    });
    assert.equal(allRes.status, 200);
    const allData = await allRes.json();
    const byId = Object.fromEntries(allData.rows.map((r) => [r.id, r]));
    assert.equal(byId[paidId].payment_color, 'green');
    assert.equal(byId[orangeId].payment_color, 'orange');
    assert.equal(byId[redId].payment_color, 'red');

    // Filter only red
    const filtersRed = encodeURIComponent(JSON.stringify({ _payment_color: { values: ['red'] } }));
    const redRes = await fetch(`${BASE}/api/admin/registrations?ids=${idsParam}&filters=${filtersRed}`, {
      headers: { Cookie: superCookie },
    });
    assert.equal(redRes.status, 200);
    const redData = await redRes.json();
    assert.deepEqual(redData.rows.map((r) => r.id), [redId]);

    // Filter green + orange
    const filtersGO = encodeURIComponent(JSON.stringify({ _payment_color: { values: ['green', 'orange'] } }));
    const goRes = await fetch(`${BASE}/api/admin/registrations?ids=${idsParam}&filters=${filtersGO}`, {
      headers: { Cookie: superCookie },
    });
    assert.equal(goRes.status, 200);
    const goData = await goRes.json();
    assert.deepEqual(goData.rows.map((r) => r.id).sort((a, b) => a - b), [paidId, orangeId].sort((a, b) => a - b));

    // column-values exposes _payment_color for superadmin, hides it for pepik
    const superValsRes = await fetch(`${BASE}/api/admin/column-values`, { headers: { Cookie: superCookie } });
    const superVals = await superValsRes.json();
    assert.ok(Array.isArray(superVals._payment_color));
    assert.equal(superVals._payment_color.length, 3);

    const pepikValsRes = await fetch(`${BASE}/api/admin/column-values`, { headers: { Cookie: pepikCookie } });
    const pepikVals = await pepikValsRes.json();
    assert.equal(pepikVals._payment_color, undefined);
  });

  await t.test('Static HTML UI: Detail & E-mail buttons removed, switches bar & note modal present', () => {
    const html = fs.readFileSync(path.join(process.cwd(), 'public', 'admin.html'), 'utf8');
    assert.ok(!html.includes('id="btnOpenCardToolbar"'), 'Detail button should be removed');
    assert.ok(!html.includes('id="btnMailFiltered"'), 'E-mail button in Registrace toolbar should be removed');
    assert.ok(html.includes('id="registrationsSwitchesBar"'), 'Switches bar should be present');
    assert.ok(html.includes('id="switchShowNotes"'), 'Notes switch should be present');
    assert.ok(html.includes('id="switchPaymentColors"'), 'Payment colors switch should be present');
    assert.ok(html.includes('id="internalNoteModalBackdrop"'), 'Quick internal note modal should be present');
    assert.ok(html.includes('id="m_internal_note"'), 'Internal note textarea in participant modal should be present');
  });
});
