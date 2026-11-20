import test from 'node:test';
import assert from 'node:assert/strict';
import { db, insertRegistration, deleteRegistration, getAppliedMigrations } from '../src/db.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3456';

test('NFC Kiosk režimy: migrace 005, Dorazil, Výdej trička, vlastní režimy organizátorů a RBAC', async () => {
  const applied = getAppliedMigrations(db).map((m) => m.name);
  assert.ok(applied.includes('005_kiosk_modes'), 'Migrace 005_kiosk_modes musí být aplikována');

  const ts = Date.now();
  let regPaidId = null;
  let regUnpaidId = null;
  let kioskStaffId = null;
  let createdModeId = null;

  try {
    const uidPaid = `MC-P${ts.toString(16).slice(-7).toUpperCase()}`;
    const uidUnpaid = `MC-U${ts.toString(16).slice(-7).toUpperCase()}`;

    const createdPaid = insertRegistration({
      first_name: 'Karel',
      last_name: 'Zaplacený',
      email: `karel.${ts}@test.local`,
      phone: '+420 777 111 222',
      tshirt_wanted: 'Ano',
      tshirt_size: 'M',
      tshirt_color: 'Zelené',
      payment_status: 'Zaplaceno',
      lunch_sunday: 'Lasagne s boloňskou omáčkou, salát',
      gdpr: 'Ano'
    }, 'Test');
    regPaidId = Number(createdPaid?.id ?? createdPaid);
    db.prepare('UPDATE registrations SET nfc_uid = ? WHERE id = ?').run(uidPaid, regPaidId);

    const createdUnpaid = insertRegistration({
      first_name: 'Pavel',
      last_name: 'Nezaplacený',
      email: `pavel.${ts}@test.local`,
      phone: '+420 777 333 444',
      tshirt_wanted: 'Ne',
      payment_status: 'Čeká na platbu',
      gdpr: 'Ano'
    }, 'Test');
    regUnpaidId = Number(createdUnpaid?.id ?? createdUnpaid);
    db.prepare('UPDATE registrations SET nfc_uid = ? WHERE id = ?').run(uidUnpaid, regUnpaidId);

    const staffInfo = db
      .prepare(`
        INSERT INTO users (email, name, role, status, is_test, columns,
          can_create, can_edit, can_delete, can_export, can_sync, can_backups, can_audit, can_stats, can_email, can_service,
          access_admin, access_databases, access_studio, access_kiosk, can_edit_kiosk, created_at)
        VALUES (?, 'Obsluha Kiosku', 'admin', 'active', 1, '["first_name","last_name","tshirt_wanted","tshirt_size","tshirt_color","payment_status"]',
          0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, datetime('now'))
      `)
      .run(`staff.kiosk.${ts}@test.local`);
    kioskStaffId = Number(staffInfo.lastInsertRowid);

    const loginAs = async (payload) => {
      const r = await fetch(`${BASE}/auth/dev/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      assert.equal(r.status, 200);
      return r.headers.get('set-cookie');
    };

    const superCookie = await loginAs({ email: 'superadmin@test.local' });
    const staffCookie = await loginAs({ userId: kioskStaffId });

    // 1. Seznam vestavěných režimů
    const resModes = await fetch(`${BASE}/api/admin/kiosk/modes`, { headers: { Cookie: staffCookie } });
    assert.equal(resModes.status, 200);
    const modesJson = await resModes.json();
    assert.ok(modesJson.modes.some((m) => m.slug === 'checkin' && m.isSystem));
    assert.ok(modesJson.modes.some((m) => m.slug === 'tshirt' && m.isSystem));

    // 2. Obsluha s canEditKiosk (bez canService) smí skenovat Výdej trička, ale nesmí tvořit vlastní režimy (403)
    const resStaffCreate = await fetch(`${BASE}/api/admin/kiosk/modes`, {
      method: 'POST',
      headers: { Cookie: staffCookie, 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Zakázaný režim' })
    });
    assert.equal(resStaffCreate.status, 403);

    // 3. Výdej trička: objednané -> ok -> podruhé already_done
    const resTs1 = await fetch(`${BASE}/api/admin/kiosk/modes/tshirt/scan`, {
      method: 'POST',
      headers: { Cookie: staffCookie, 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' },
      body: JSON.stringify({ nfcUid: uidPaid })
    });
    assert.equal(resTs1.status, 200);
    const ts1 = await resTs1.json();
    assert.equal(ts1.status, 'ok');
    assert.equal(ts1.tshirtSize, 'M');
    assert.equal(ts1.tshirtColor, 'Zelené');

    const resTs2 = await fetch(`${BASE}/api/admin/kiosk/modes/tshirt/scan`, {
      method: 'POST',
      headers: { Cookie: staffCookie, 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' },
      body: JSON.stringify({ nfcUid: uidPaid })
    });
    assert.equal((await resTs2.json()).status, 'already_done');

    // Výdej trička pro neobjednaného -> ineligible -> s force=true ok
    const resTsNo = await fetch(`${BASE}/api/admin/kiosk/modes/tshirt/scan`, {
      method: 'POST',
      headers: { Cookie: staffCookie, 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' },
      body: JSON.stringify({ nfcUid: uidUnpaid })
    });
    assert.equal((await resTsNo.json()).status, 'ineligible');

    const resTsForce = await fetch(`${BASE}/api/admin/kiosk/modes/tshirt/scan`, {
      method: 'POST',
      headers: { Cookie: staffCookie, 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' },
      body: JSON.stringify({ nfcUid: uidUnpaid, force: true })
    });
    const tsForce = await resTsForce.json();
    assert.equal(tsForce.status, 'ok');
    assert.equal(tsForce.override, true);

    // Veřejná karta /api/kiosk/lookup nesmí obsahovat tshirt_picked_up_at
    const resPub = await fetch(`${BASE}/api/kiosk/lookup?uid=${encodeURIComponent(uidPaid)}`);
    assert.equal(resPub.status, 200);
    const pubJson = await resPub.json();
    assert.equal(Object.prototype.hasOwnProperty.call(pubJson.participant || pubJson.card || {}, 'tshirt_picked_up_at'), false);

    // 4. Superadmin vytvoří vlastní režim "Večeře neděle" s kontrolou zaplaceno + pole lunch_sunday
    const resCreate = await fetch(`${BASE}/api/admin/kiosk/modes`, {
      method: 'POST',
      headers: { Cookie: superCookie, 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Večeře neděle', icon: '🍽️', requirePaid: true, checkField: 'lunch_sunday' })
    });
    assert.equal(resCreate.status, 200);
    const customMode = (await resCreate.json()).mode;
    createdModeId = customMode.id;

    // Obsluha pípne zaplaceného -> ok; nezaplaceného -> ineligible; ruční toggle -> ok
    const resCustomOk = await fetch(`${BASE}/api/admin/kiosk/modes/${customMode.slug}/scan`, {
      method: 'POST',
      headers: { Cookie: staffCookie, 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' },
      body: JSON.stringify({ nfcUid: uidPaid })
    });
    assert.equal((await resCustomOk.json()).status, 'ok');

    const resCustomNo = await fetch(`${BASE}/api/admin/kiosk/modes/${customMode.slug}/scan`, {
      method: 'POST',
      headers: { Cookie: staffCookie, 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' },
      body: JSON.stringify({ nfcUid: uidUnpaid })
    });
    const customNo = await resCustomNo.json();
    assert.equal(customNo.status, 'ineligible');
    assert.match(customNo.reason, /zaplaceno/i);

    const resToggle = await fetch(`${BASE}/api/admin/kiosk/participants/${regPaidId}/mode-toggle`, {
      method: 'POST',
      headers: { Cookie: staffCookie, 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' },
      body: JSON.stringify({ modeSlug: customMode.slug, completed: false })
    });
    assert.equal(resToggle.status, 200);

    // 5. SSE live stream endpoint: 401 bez přihlášení, 200 text/event-stream pro přihlášeného
    const resSseUnauth = await fetch(`${BASE}/api/admin/kiosk/events`);
    assert.equal(resSseUnauth.status, 401);

    const sseCtrl = new AbortController();
    const resSse = await fetch(`${BASE}/api/admin/kiosk/events`, {
      headers: { Cookie: staffCookie },
      signal: sseCtrl.signal
    });
    assert.equal(resSse.status, 200);
    assert.match(resSse.headers.get('content-type') || '', /text\/event-stream/i);
    sseCtrl.abort();
  } finally {
    if (createdModeId) {
      try { db.prepare('DELETE FROM kiosk_modes WHERE id = ?').run(createdModeId); } catch {}
    }
    if (regPaidId) {
      try { deleteRegistration(regPaidId); } catch {}
    }
    if (regUnpaidId) {
      try { deleteRegistration(regUnpaidId); } catch {}
    }
    if (kioskStaffId) {
      try { db.prepare('DELETE FROM users WHERE id = ?').run(kioskStaffId); } catch {}
    }
  }
});
