import test from 'node:test';
import assert from 'node:assert/strict';
import {
  db,
  tx,
  runMigrations,
  getAppliedMigrations,
  insertRegistration,
  getRegistration,
  deleteRegistration,
  revertAuditAction,
  audit
} from '../src/db.js';
import { FIELDS, BASE_FIELDS } from '../src/fields.js';
import {
  KIOSK_PUBLIC_FIELDS,
  findParticipantCardByUid,
  listKioskParticipants,
  generateUniqueNfcUid,
  updateKioskData,
  scanAndCheckInByUid
} from '../src/db/repos/kiosk.repo.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

const SENSITIVE_FIELDS = [
  'email',
  'phone',
  'parent_phone',
  'birth_date',
  'street',
  'street_number',
  'city',
  'zip',
  'allergies',
  'emergency_name',
  'emergency_phone',
  'feedback_note',
  'total_price',
  'variable_symbol',
  'nfc_uid'
];

test('NFC Kiosek – DB migrace 002_nfc_kiosk a oddělení od FIELDS (AC 1)', async (t) => {
  await t.test('Migrace 002_nfc_kiosk je aplikována, idempotentní a vytvoří sloupce i parciální unikátní index', () => {
    const applied = getAppliedMigrations(db);
    assert.ok(applied.some((m) => m.name === '002_nfc_kiosk'), '002_nfc_kiosk musí být v schema_migrations');

    const rerun = runMigrations(db, tx);
    assert.equal(rerun.length, 0);

    const cols = new Set(db.prepare('PRAGMA table_info(registrations)').all().map((c) => c.name));
    assert.ok(cols.has('nfc_uid'));
    assert.ok(cols.has('checked_in_at'));
    assert.ok(cols.has('kiosk_message'));

    const indexes = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'registrations'").all();
    const uidIndex = indexes.find((idx) => idx.name === 'idx_registrations_nfc_uid');
    assert.ok(uidIndex, 'Parciální unikátní index idx_registrations_nfc_uid musí existovat');
    assert.match(uidIndex.sql, /WHERE\s+nfc_uid\s*!=\s*''/i);
  });

  await t.test('Interní sloupce nfc_uid, checked_in_at a kiosk_message NEJSOU v BASE_FIELDS ani FIELDS', () => {
    const fieldKeys = new Set([...BASE_FIELDS.map((f) => f.key), ...FIELDS.map((f) => f.key)]);
    assert.equal(fieldKeys.has('nfc_uid'), false);
    assert.equal(fieldKeys.has('checked_in_at'), false);
    assert.equal(fieldKeys.has('kiosk_message'), false);
  });
});

test('NFC Kiosek – Repozitář Vrstvy 1 (src/db/repos/kiosk.repo.js) a Time-Travel kompatibilita (AC 2, 4, 5)', async (t) => {
  let regId1 = null;
  let regId2 = null;

  try {
    regId1 = insertRegistration({
      first_name: 'Karel',
      last_name: 'Kioskový',
      email: `karel.kiosk.${Date.now()}@test.local`,
      phone: '+420 777 111 222',
      birth_date: '1999-05-12',
      street: 'Tajná ulice',
      street_number: '42',
      city: 'Ostrava',
      zip: '702 00',
      allergies: 'Ořechy, penicilin',
      emergency_name: 'Marie Kiosková',
      emergency_phone: '+420 777 333 444',
      feedback_note: 'Soukromý vzkaz',
      total_price: '2500',
      variable_symbol: '20260099',
      participant_group: 'Jsem účastník MC (přijedu na celou dobu)',
      ticket_type: 'Standard',
      payment_status: 'Zaplaceno',
      workshop_group: 'Skupina 1',
      ws_block1: 'Síla biblického příběhu - Jana Polehna',
      diet: 'Vegetariánská/Veganská',
      lunch_friday: 'Mac and cheese',
      accommodation_house: 'Hotel Rada',
      accommodation_bed: 'Pokoj 01 / Lůžko 1',
      stay_dates: '15.10. - 18.10.2026',
      tshirt_wanted: 'Ano',
      tshirt_size: 'L',
      tshirt_color: 'Zelené',
      small_group_pref: 'Ano - chci být náhodně přiřazen',
      team_role: 'Žádný'
    });

    regId2 = insertRegistration({
      first_name: 'Petr',
      last_name: 'Druhý',
      email: `petr.kiosk.${Date.now()}@test.local`,
      phone: '+420 608 111 222'
    });

    await t.test('generateUniqueNfcUid() vygeneruje unikátní identifikátor ve formátu MC-XXXXXXXX', () => {
      const uid = generateUniqueNfcUid();
      assert.match(uid, /^MC-[0-9A-F]{8}$/);
    });

    const testUid = `MC-TEST${Date.now().toString(16).slice(-4).toUpperCase()}`;

    await t.test('updateKioskData() uloží nfcUid, kioskMessage a checkedIn v tx() a zapíše změny do audit_log', () => {
      const updated = updateKioskData(regId1, {
        nfcUid: testUid,
        kioskMessage: 'Dostav se prosím na recepci pro stravenky.',
        checkedIn: true,
        actor: 'superadmin@test.local'
      });

      assert.equal(updated.id, regId1);
      assert.equal(updated.nfc_uid, testUid);
      assert.equal(updated.kiosk_message, 'Dostav se prosím na recepci pro stravenky.');
      assert.ok(updated.checked_in_at.length > 0);

      // Kolize UID u druhého účastníka vyhodí 409
      assert.throws(
        () => {
          updateKioskData(regId2, {
            nfcUid: testUid.toLowerCase(),
            actor: 'superadmin@test.local'
          });
        },
        (err) => err.status === 409 && /již přiřazeno/i.test(err.message)
      );

      // UID GUEST je vyhrazené pro kartu hosta (/kiosk?guest=1)
      assert.throws(
        () => updateKioskData(regId2, { nfcUid: ' guest ', actor: 'superadmin@test.local' }),
        (err) => err.status === 400 && /vyhrazen/i.test(err.message)
      );
    });

    await t.test('findParticipantCardByUid() vrátí pouze KIOSK_PUBLIC_FIELDS + form_title + is_checked_in a žádná citlivá pole', () => {
      assert.equal(findParticipantCardByUid(''), null);
      assert.equal(findParticipantCardByUid('NEEXISTUJE-UID-999'), null);

      const card = findParticipantCardByUid(testUid.toLowerCase());
      assert.ok(card);
      assert.equal(card.id, regId1);
      assert.equal(card.first_name, 'Karel');
      assert.equal(card.last_name, 'Kioskový');
      assert.equal(card.kiosk_message, 'Dostav se prosím na recepci pro stravenky.');
      assert.equal(card.is_checked_in, true);
      assert.equal(card.ws_block1, 'Síla biblického příběhu - Jana Polehna');
      assert.equal(card.accommodation_house, 'Hotel Rada');
      assert.equal(card.tshirt_size, 'L');

      for (const pubKey of KIOSK_PUBLIC_FIELDS) {
        assert.ok(Object.prototype.hasOwnProperty.call(card, pubKey), `Chybí povolené pole ${pubKey}`);
      }
      for (const sensitiveKey of SENSITIVE_FIELDS) {
        assert.equal(
          Object.prototype.hasOwnProperty.call(card, sensitiveKey),
          false,
          `Citlivé pole ${sensitiveKey} nesmí být ve veřejné kartě kiosku!`
        );
      }
    });

    await t.test('listKioskParticipants() správně počítá summary, filtruje a respektuje allowedColumns (ADR-003)', () => {
      const restricted = listKioskParticipants({
        filter: 'paired',
        search: 'Kioskový',
        allowedColumns: ['first_name', 'last_name']
      });

      assert.ok(restricted.summary.total >= 2);
      assert.ok(restricted.summary.paired >= 1);
      assert.ok(restricted.summary.checkedIn >= 1);
      assert.ok(restricted.summary.withMessage >= 1);

      const found = restricted.participants.find((p) => p.id === regId1);
      assert.ok(found);
      assert.equal(found.first_name, 'Karel');
      assert.equal(found.last_name, 'Kioskový');
      assert.equal(found.nfc_uid, testUid);
      // Sloupce mimo allowedColumns nesmí být přítomny
      assert.equal(Object.prototype.hasOwnProperty.call(found, 'diet'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(found, 'payment_status'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(found, 'accommodation_house'), false);
    });

    await t.test('Time-Travel (ADR-002): revertAuditAction vrátí jak update polí kiosku (nfc_uid, checked_in_at, kiosk_message), tak smazání účastníka', () => {
      // 1a. Změníme kiosk_message a vrátíme přes revertAuditAction
      updateKioskData(regId1, {
        kioskMessage: 'Nový dočasný vzkaz',
        actor: 'superadmin@test.local'
      });
      assert.equal(getRegistration(regId1).kiosk_message, 'Nový dočasný vzkaz');

      const msgAudit = db
        .prepare("SELECT id FROM audit_log WHERE registration_id = ? AND action = 'update' AND field = 'kiosk_message' ORDER BY id DESC LIMIT 1")
        .get(regId1);
      assert.ok(msgAudit);
      revertAuditAction(msgAudit.id, 'superadmin@test.local');
      assert.equal(getRegistration(regId1).kiosk_message, 'Dostav se prosím na recepci pro stravenky.');

      // 1b. Změníme nfc_uid a checked_in_at a vrátíme obojí přes revertAuditAction
      const originalCheckIn = getRegistration(regId1).checked_in_at;
      updateKioskData(regId1, { nfcUid: 'MC-TEMP0001', checkedIn: false, actor: 'superadmin@test.local' });
      assert.equal(getRegistration(regId1).nfc_uid, 'MC-TEMP0001');
      assert.equal(getRegistration(regId1).checked_in_at, '');

      const uidAudit = db
        .prepare("SELECT id FROM audit_log WHERE registration_id = ? AND action = 'update' AND field = 'nfc_uid' ORDER BY id DESC LIMIT 1")
        .get(regId1);
      const chkAudit = db
        .prepare("SELECT id FROM audit_log WHERE registration_id = ? AND action = 'update' AND field = 'checked_in_at' ORDER BY id DESC LIMIT 1")
        .get(regId1);
      revertAuditAction(uidAudit.id, 'superadmin@test.local');
      revertAuditAction(chkAudit.id, 'superadmin@test.local');
      assert.equal(getRegistration(regId1).nfc_uid, testUid);
      assert.equal(getRegistration(regId1).checked_in_at, originalCheckIn);

      // 2. Smažeme účastníka a obnovíme ho přes revertAuditAction
      const snapshot = deleteRegistration(regId1);
      audit({
        actor: 'superadmin@test.local',
        action: 'delete',
        registrationId: regId1,
        oldValue: JSON.stringify(snapshot),
        note: 'Smazání pro test obnovy NFC polí'
      });
      assert.equal(getRegistration(regId1), null);

      const delAudit = db
        .prepare("SELECT id FROM audit_log WHERE registration_id = ? AND action = 'delete' ORDER BY id DESC LIMIT 1")
        .get(regId1);
      assert.ok(delAudit);

      revertAuditAction(delAudit.id, 'superadmin@test.local');
      const restored = getRegistration(regId1);
      assert.ok(restored);
      assert.equal(restored.nfc_uid, testUid);
      assert.equal(restored.kiosk_message, 'Dostav se prosím na recepci pro stravenky.');
      assert.equal(restored.checked_in_at, originalCheckIn);
    });

    await t.test('scanAndCheckInByUid() označí příchod nepřítomného účastníka a u již přítomného vrátí alreadyCheckedIn = true', () => {
      const uid2 = generateUniqueNfcUid();
      updateKioskData(regId2, { nfcUid: uid2, checkedIn: false, actor: 'superadmin@test.local' });
      assert.equal(getRegistration(regId2).checked_in_at, '');

      const scan1 = scanAndCheckInByUid(uid2, { actor: 'Recepce', allowedColumns: ['first_name', 'last_name'] });
      assert.equal(scan1.alreadyCheckedIn, false);
      assert.ok(scan1.participant.checked_in_at.length > 0);

      const scan2 = scanAndCheckInByUid(uid2, { actor: 'Recepce', allowedColumns: ['first_name', 'last_name'] });
      assert.equal(scan2.alreadyCheckedIn, true);
    });
  } finally {
    if (regId1) {
      try { deleteRegistration(regId1); } catch {}
    }
    if (regId2) {
      try { deleteRegistration(regId2); } catch {}
    }
  }
});

test('NFC Kiosek – HTTP API integrace (/api/kiosk/lookup a /api/admin/kiosk/*) (AC 2, 3, 4, 6)', async (t) => {
  let regIdA = null;
  let regIdB = null;
  let readonlyUserId = null;

  try {
    regIdA = insertRegistration({
      first_name: 'Alena',
      last_name: 'Kartová',
      email: `alena.kiosk.${Date.now()}@test.local`,
      phone: '+420 777 888 111',
      birth_date: '2001-01-20',
      allergies: 'Laktóza',
      total_price: '1700',
      variable_symbol: '20260123',
      ticket_type: 'Student',
      payment_status: 'Zaplaceno',
      diet: 'Bez omezení',
      tshirt_wanted: 'Ano',
      tshirt_size: 'M',
      tshirt_color: 'Bílé'
    });

    regIdB = insertRegistration({
      first_name: 'Bohdan',
      last_name: 'Kolizní',
      email: `bohdan.kiosk.${Date.now()}@test.local`,
      phone: '+420 777 888 222'
    });

    // Vytvoříme dočasného admina bez práva can_edit a s omezenými sloupci
    const info = db
      .prepare(`
        INSERT INTO users (email, name, role, status, is_test, columns, can_edit, can_delete, can_export, can_stats, can_email, can_create, can_sync, can_backups, can_audit, created_at)
        VALUES (?, 'Readonly Kiosk Admin', 'admin', 'active', 1, ?, 0, 0, 0, 0, 0, 0, 0, 0, 0, datetime('now'))
      `)
      .run(`readonly.kiosk.${Date.now()}@test.local`, JSON.stringify(['first_name', 'last_name']));
    readonlyUserId = Number(info.lastInsertRowid);

    // Přihlášení superadmina
    const superLogin = await fetch(`${BASE}/auth/dev/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'superadmin@test.local' })
    });
    assert.equal(superLogin.status, 200);
    const superCookie = superLogin.headers.get('set-cookie');

    // Přihlášení omezeného readonly admina
    const roLogin = await fetch(`${BASE}/auth/dev/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: readonlyUserId })
    });
    assert.equal(roLogin.status, 200);
    const roCookie = roLogin.headers.get('set-cookie');

    await t.test('Nepřihlášené volání /api/admin/kiosk/* vrátí 401 a bez X-Requested-With u mutací vrátí 403', async () => {
      const resUnauthGet = await fetch(`${BASE}/api/admin/kiosk/participants`);
      assert.equal(resUnauthGet.status, 401);

      const resNoCsrf = await fetch(`${BASE}/api/admin/kiosk/generate-uid`, {
        method: 'POST',
        headers: { Cookie: superCookie }
      });
      assert.equal(resNoCsrf.status, 403);
    });

    await t.test('Admin bez práva canEdit dostane u mutací 403 s českou chybovou hláškou', async () => {
      const resGen = await fetch(`${BASE}/api/admin/kiosk/generate-uid`, {
        method: 'POST',
        headers: { Cookie: roCookie, 'X-Requested-With': 'fetch' }
      });
      assert.equal(resGen.status, 403);
      const genBody = await resGen.json();
      assert.match(genBody.error, /oprávnění/i);

      const resPatch = await fetch(`${BASE}/api/admin/kiosk/participants/${regIdA}`, {
        method: 'PATCH',
        headers: {
          Cookie: roCookie,
          'X-Requested-With': 'fetch',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ kioskMessage: 'Pokus bez oprávnění' })
      });
      assert.equal(resPatch.status, 403);

      const resScan = await fetch(`${BASE}/api/admin/kiosk/scan`, {
        method: 'POST',
        headers: {
          Cookie: roCookie,
          'X-Requested-With': 'fetch',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ uid: 'MC-12345678' })
      });
      assert.equal(resScan.status, 403);
    });

    let generatedUid = '';

    await t.test('Superadmin vygeneruje NFC UID, spáruje účastníka, uloží vzkaz a otestuje kolizi 409', async () => {
      const resGen = await fetch(`${BASE}/api/admin/kiosk/generate-uid`, {
        method: 'POST',
        headers: { Cookie: superCookie, 'X-Requested-With': 'fetch' }
      });
      assert.equal(resGen.status, 200);
      const genData = await resGen.json();
      assert.equal(genData.ok, true);
      assert.match(genData.nfcUid, /^MC-[0-9A-F]{8}$/);
      generatedUid = genData.nfcUid;

      const resPatch = await fetch(`${BASE}/api/admin/kiosk/participants/${regIdA}`, {
        method: 'PATCH',
        headers: {
          Cookie: superCookie,
          'X-Requested-With': 'fetch',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          nfcUid: generatedUid,
          kioskMessage: 'Vítej na Mission Campu 2026!',
          checkedIn: false
        })
      });
      assert.equal(resPatch.status, 200);
      const patchData = await resPatch.json();
      assert.equal(patchData.ok, true);
      assert.equal(patchData.participant.nfc_uid, generatedUid);
      assert.equal(patchData.participant.kiosk_message, 'Vítej na Mission Campu 2026!');

      // Pokus spárovat stejné UID s druhým účastníkem vrátí 409 Conflict
      const resConflict = await fetch(`${BASE}/api/admin/kiosk/participants/${regIdB}`, {
        method: 'PATCH',
        headers: {
          Cookie: superCookie,
          'X-Requested-With': 'fetch',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ nfcUid: generatedUid })
      });
      assert.equal(resConflict.status, 409);
      const conflictData = await resConflict.json();
      assert.match(conflictData.error, /již přiřazeno/i);

      // Neexistující účastník vrátí 404
      const resNotFound = await fetch(`${BASE}/api/admin/kiosk/participants/999999`, {
        method: 'PATCH',
        headers: {
          Cookie: superCookie,
          'X-Requested-With': 'fetch',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ kioskMessage: 'Test' })
      });
      assert.equal(resNotFound.status, 404);
      const nfPatchData = await resNotFound.json();
      assert.match(nfPatchData.error, /nebyl nalezen/i);

      // generateUid: true vygeneruje UID a nfcUid: '' jej odpáruje
      const resAutoGen = await fetch(`${BASE}/api/admin/kiosk/participants/${regIdB}`, {
        method: 'PATCH',
        headers: { Cookie: superCookie, 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' },
        body: JSON.stringify({ generateUid: true })
      });
      assert.equal(resAutoGen.status, 200);
      const autoGenData = await resAutoGen.json();
      assert.match(autoGenData.participant.nfc_uid, /^MC-[0-9A-F]{8}$/);

      const resUnpair = await fetch(`${BASE}/api/admin/kiosk/participants/${regIdB}`, {
        method: 'PATCH',
        headers: { Cookie: superCookie, 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' },
        body: JSON.stringify({ nfcUid: '' })
      });
      assert.equal(resUnpair.status, 200);
      assert.equal((await resUnpair.json()).participant.nfc_uid, '');
    });

    await t.test('POST /api/admin/kiosk/scan odbaví účastníka podle UID, při opakování vrátí alreadyCheckedIn=true a vrátí 400/404 pro neplatné UID', async () => {
      const resEmptyScan = await fetch(`${BASE}/api/admin/kiosk/scan`, {
        method: 'POST',
        headers: { Cookie: superCookie, 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' },
        body: JSON.stringify({ uid: '   ' })
      });
      assert.equal(resEmptyScan.status, 400);

      const resScan = await fetch(`${BASE}/api/admin/kiosk/scan`, {
        method: 'POST',
        headers: {
          Cookie: superCookie,
          'X-Requested-With': 'fetch',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ uid: generatedUid })
      });
      assert.equal(resScan.status, 200);
      const scanData = await resScan.json();
      assert.equal(scanData.ok, true);
      assert.equal(scanData.alreadyCheckedIn, false);
      assert.ok(scanData.participant.checked_in_at.length > 0);

      const resScanRepeat = await fetch(`${BASE}/api/admin/kiosk/scan`, {
        method: 'POST',
        headers: { Cookie: superCookie, 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' },
        body: JSON.stringify({ uid: generatedUid.toLowerCase() })
      });
      assert.equal(resScanRepeat.status, 200);
      assert.equal((await resScanRepeat.json()).alreadyCheckedIn, true);

      const resUnknown = await fetch(`${BASE}/api/admin/kiosk/scan`, {
        method: 'POST',
        headers: {
          Cookie: superCookie,
          'X-Requested-With': 'fetch',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ uid: 'MC-UNKNOWN99' })
      });
      assert.equal(resUnknown.status, 404);
    });

    await t.test('GET /api/admin/kiosk/participants pro omezeného admina vrátí pouze sloupce v req.perms.columns', async () => {
      const resList = await fetch(`${BASE}/api/admin/kiosk/participants?filter=paired`, {
        headers: { Cookie: roCookie }
      });
      assert.equal(resList.status, 200);
      const listData = await resList.json();
      assert.equal(listData.ok, true);
      const row = listData.participants.find((p) => p.id === regIdA);
      assert.ok(row);
      assert.equal(row.first_name, 'Alena');
      assert.equal(row.last_name, 'Kartová');
      assert.equal(row.nfc_uid, generatedUid);
      assert.equal(Object.prototype.hasOwnProperty.call(row, 'ticket_type'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(row, 'payment_status'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(row, 'diet'), false);
    });

    await t.test('Veřejný endpoint GET /api/kiosk/lookup vrátí 400 pro prázdné uid, 404 pro neznámé uid a 200 s GDPR-safe kartou pro platné uid', async () => {
      const resEmpty = await fetch(`${BASE}/api/kiosk/lookup?uid=%20%20`);
      assert.equal(resEmpty.status, 400);
      const emptyData = await resEmpty.json();
      assert.match(emptyData.error, /uid/i);

      const resNotFound = await fetch(`${BASE}/api/kiosk/lookup?uid=MC-NONEXISTENT`);
      assert.equal(resNotFound.status, 404);
      const nfData = await resNotFound.json();
      assert.match(nfData.error, /nebyla nalezena/i);

      const resValid = await fetch(`${BASE}/api/kiosk/lookup?uid=${encodeURIComponent(' ' + generatedUid.toLowerCase() + ' ')}`);
      assert.equal(resValid.status, 200);
      const validData = await resValid.json();
      assert.equal(validData.ok, true);
      assert.equal(validData.card.id, regIdA);
      assert.equal(validData.card.first_name, 'Alena');
      assert.equal(validData.card.kiosk_message, 'Vítej na Mission Campu 2026!');
      assert.equal(validData.card.is_checked_in, true);

      for (const pubKey of KIOSK_PUBLIC_FIELDS) {
        assert.ok(Object.prototype.hasOwnProperty.call(validData.card, pubKey), `Chybí povolené pole ${pubKey}`);
      }
      for (const sKey of SENSITIVE_FIELDS) {
        assert.equal(Object.prototype.hasOwnProperty.call(validData.card, sKey), false);
      }
    });

    await t.test('Veřejná stránka GET /kiosk vrací 200 OK s čistou čekací plochou Liquid Glass (/css/kiosk.css, bez win98.css), /admin drží win98.css a /f/hlavni-2026 vrací Liquid Glass formulář (Issue #34, #38)', async () => {
      const resPage = await fetch(`${BASE}/kiosk`);
      assert.equal(resPage.status, 200);
      const html = await resPage.text();
      assert.match(html, /<h1 class="kiosk-hero-title">Přilož visačku<\/h1>/);
      assert.match(html, /class="[^"]*\bis-idle\b[^"]*"/);
      assert.match(html, /id="kioskTitlebar"[^>]*style="display:\s*none;?"/);
      assert.match(html, /id="kioskThemeToggleBtn"/);
      assert.match(html, /\/css\/kiosk\.css/);
      assert.equal(/\/css\/win98\.css/.test(html), false, 'GET /kiosk nesmí načítat /css/win98.css');
      assert.match(html, /\/js\/kiosk-staff\.js/);

      for (const forbidden of ['kioskStaffToggleBtn', 'kioskToolsAccordion', 'kioskManualUidInput', 'kioskNfcHelpBox', 'kioskWebNfcBtn', 'kiosk-hero-subtitle']) {
        assert.equal(html.includes(forbidden), false, `GET /kiosk nesmí obsahovat ${forbidden}`);
      }

      const seenIds = new Set();
      for (const m of html.matchAll(/\bid="([^"]+)"/g)) {
        assert.equal(seenIds.has(m[1]), false, `Duplicitní id="${m[1]}" v public/kiosk.html`);
        seenIds.add(m[1]);
      }

      const resAdminPage = await fetch(`${BASE}/admin`);
      assert.equal(resAdminPage.status, 200);
      const adminHtml = await resAdminPage.text();
      assert.match(adminHtml, /\/css\/win98\.css/);
      assert.match(adminHtml, /id="kioskAdminModalBackdrop"/);
      assert.match(adminHtml, /id="kioskDesktopIcon"/);
      assert.doesNotMatch(adminHtml, /id="kioskHeaderOpenBtn"/);
      assert.doesNotMatch(adminHtml, /id="kioskToolbarOpenBtn"/);
      assert.match(adminHtml, /\/js\/admin\/windows\/kiosk-live\.js/);

      const resParticipantPage = await fetch(`${BASE}/f/hlavni-2026`);
      assert.equal(resParticipantPage.status, 200);
      const participantHtml = await resParticipantPage.text();
      assert.match(participantHtml, /lg-ambient-bg/);
      assert.match(participantHtml, /id="participantThemeToggleBtn"/);
      assert.match(participantHtml, /<script\s+type="module"\s+src="\/js\/participant\.js/);
    });
  } finally {
    if (regIdA) {
      try { deleteRegistration(regIdA); } catch {}
    }
    if (regIdB) {
      try { deleteRegistration(regIdB); } catch {}
    }
    if (readonlyUserId) {
      try { db.prepare('DELETE FROM users WHERE id = ?').run(readonlyUserId); } catch {}
    }
  }
});
