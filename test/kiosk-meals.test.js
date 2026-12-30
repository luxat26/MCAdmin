import test from 'node:test';
import assert from 'node:assert/strict';
import { db, insertRegistration, deleteRegistration, getAppliedMigrations } from '../src/db.js';
import {
  parseMealEntitlements, defaultMealType, defaultMealDay, normalizeMealChoice
} from '../src/domain/kiosk-meals.js';
import { getScanSoundMode, playScanSound, scanSoundKind, SCAN_SOUND_STORAGE_KEY } from '../public/js/admin/windows/scanner-sound.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3456';

test('parseMealEntitlements: dny a S/O/V z meals, sobotáři, nečitelný text = known false', () => {
  assert.deepEqual(parseMealEntitlements({ meals: 'Pátek (S, O, V), Sobota (O, V), Pondělí (S)' }), {
    known: true, byDay: { 'Pátek': ['S', 'O', 'V'], 'Sobota': ['O', 'V'], 'Pondělí': ['S'] }
  });
  assert.deepEqual(parseMealEntitlements({ meals: 'patek (o)' }).byDay, { 'Pátek': ['O'] });
  assert.deepEqual(parseMealEntitlements({ sobotar_meals: 'Ano, oběd i večeře' }), { known: true, byDay: { 'Sobota': ['O', 'V'] } });
  assert.deepEqual(parseMealEntitlements({ sobotar_meals: 'Ano, večeře (150 Kč)' }).byDay, { 'Sobota': ['V'] });
  assert.deepEqual(parseMealEntitlements({ sobotar_meals: 'Ne' }), { known: true, byDay: {} });
  assert.equal(parseMealEntitlements({ meals: 'Celý pobyt' }).known, false);
  assert.equal(parseMealEntitlements({}).known, false);
  assert.equal(parseMealEntitlements({ meals: 'Pátek (O)', sobotar_meals: 'Ne' }).known, true);
  assert.equal(parseMealEntitlements({ meals: 'Pátek (O)', sobotar_meals: 'Ano' }).known, false, 'sobotář bez jídla = nečitelné');
  assert.equal(parseMealEntitlements({ meals: 'Sobota (oběd)' }).known, false, 'den bez S/O/V = nečitelné');
});

test('defaultMealType / defaultMealDay / normalizeMealChoice', () => {
  assert.equal(defaultMealType(new Date(2027, 2, 26, 10, 29)), 'S');
  assert.equal(defaultMealType(new Date(2027, 2, 26, 10, 30)), 'O');
  assert.equal(defaultMealType(new Date(2027, 2, 26, 15, 30)), 'V');
  const days = [{ date: '2027-03-25', day: 'Čtvrtek' }, { date: '2027-03-26', day: 'Pátek' }, { date: '2027-03-29', day: 'Pondělí' }];
  assert.equal(defaultMealDay(days, new Date(2027, 2, 26, 12)), 'Pátek');
  assert.equal(defaultMealDay(days, new Date(2027, 1, 1, 12)), 'Čtvrtek');
  assert.equal(defaultMealDay(days, new Date(2027, 5, 1, 12)), 'Pondělí');
  assert.equal(defaultMealDay([], new Date(2027, 2, 27, 12)), 'Sobota');
  assert.deepEqual(normalizeMealChoice('sobota', 'o'), { day: 'Sobota', type: 'O' });
  assert.throws(() => normalizeMealChoice('Svátek', 'O'), /den/);
  assert.throws(() => normalizeMealChoice('Pátek', 'X'), /S, O nebo V/);
});

test('scanner-sound: režim z localStorage, Jen chyba hraje jen alarm, Ticho nic', async () => {
  const store = new Map();
  const played = [];
  const prevStorage = globalThis.localStorage;
  const prevWin = globalThis.window;
  try {
    globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
    class FakeCtx {
      constructor() { this.currentTime = 0; this.state = 'suspended'; this.destination = {}; }
      resume() { return Promise.reject(new Error('AudioContext is not allowed')); }
      createOscillator() { return { frequency: {}, connect: (g) => g, start: () => played.push('tone'), stop() {} }; }
      createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect: (d) => d }; }
    }
    globalThis.window = { AudioContext: FakeCtx };
    assert.equal(getScanSoundMode(), 'errors');
    assert.equal(playScanSound('ok'), false);
    const unhandled = [];
    const onUnhandled = (reason) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    assert.equal(playScanSound('error'), true);
    await new Promise((resolve) => setImmediate(resolve));
    process.off('unhandledRejection', onUnhandled);
    assert.deepEqual(unhandled, []);
    store.set(SCAN_SOUND_STORAGE_KEY, 'off');
    assert.equal(playScanSound('error'), false);
    store.set(SCAN_SOUND_STORAGE_KEY, 'all');
    assert.equal(playScanSound('ok'), true);
    assert.ok(played.length >= 4);
    assert.equal(scanSoundKind({ status: 'ok' }), 'ok');
    assert.equal(scanSoundKind({ status: 'ok', warning: 'x' }), 'warn');
    assert.equal(scanSoundKind({ status: 'already_done' }), 'error');
  } finally {
    if (prevStorage === undefined) delete globalThis.localStorage; else globalThis.localStorage = prevStorage;
    if (prevWin === undefined) delete globalThis.window; else globalThis.window = prevWin;
  }
});

test('Výdej jídla: migrace 021, nárok, dvojí výdej, výjimka, neověřený nárok, práva a sloupce', async () => {
  assert.ok(getAppliedMigrations(db).map((m) => m.name).includes('021_kiosk_meal_logs'));
  const ts = Date.now();
  const formId = Number(db.prepare('SELECT MIN(id) AS id FROM forms').get().id);
  const ids = [];
  const userIds = [];
  try {
    const mk = (fields, uid) => {
      const created = insertRegistration({ form_id: formId, email: `meal.${uid}.${ts}@test.local`, gdpr: 'Ano', ...fields }, 'Test');
      const id = Number(created?.id ?? created);
      db.prepare('UPDATE registrations SET nfc_uid = ? WHERE id = ?').run(uid, id);
      ids.push(id);
      return uid;
    };
    const uidA = mk({ first_name: 'Jídlo', last_name: 'Pátek', meals: 'Pátek (O, V)', diet: 'Bezlepková', lunch_friday: 'Mac and cheese', allergies: 'Ořechy' }, `MC-MA${ts.toString(16).slice(-6).toUpperCase()}`);
    const uidB = mk({ first_name: 'Jídlo', last_name: 'Neznámé', meals: '' }, `MC-MB${ts.toString(16).slice(-6).toUpperCase()}`);

    const mkUser = (email, cols, editKiosk) => {
      const id = Number(db.prepare(`
        INSERT INTO users (email, name, role, status, is_test, columns, access_admin, access_kiosk, can_edit_kiosk, can_edit, created_at)
        VALUES (?, 'Výdej', 'admin', 'active', 1, ?, 0, 1, ?, 0, datetime('now'))
      `).run(email, JSON.stringify(cols), editKiosk ? 1 : 0).lastInsertRowid);
      userIds.push(id);
      return id;
    };
    const kitchenId = mkUser(`kitchen.${ts}@test.local`, ['first_name', 'last_name', 'diet', 'lunch_friday'], true);
    const blindId = mkUser(`blind.${ts}@test.local`, ['first_name', 'last_name'], true);
    const readOnlyId = mkUser(`ro.${ts}@test.local`, ['first_name'], false);

    const loginAs = async (payload) => {
      const r = await fetch(`${BASE}/auth/dev/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      assert.equal(r.status, 200);
      return r.headers.get('set-cookie');
    };
    const kitchen = await loginAs({ userId: kitchenId });
    const blind = await loginAs({ userId: blindId });
    const ro = await loginAs({ userId: readOnlyId });
    const scan = async (cookie, body) => {
      const r = await fetch(`${BASE}/api/admin/kiosk/meals/scan`, {
        method: 'POST',
        headers: { Cookie: cookie, 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      return { status: r.status, json: await r.json() };
    };

    assert.equal((await scan(ro, { nfcUid: uidA, day: 'Pátek', type: 'O' })).status, 403);
    assert.equal((await scan(kitchen, { nfcUid: uidA, day: 'Svátek', type: 'O' })).status, 400);

    const ok = await scan(kitchen, { nfcUid: uidA, day: 'Pátek', type: 'O' });
    assert.equal(ok.json.status, 'ok');
    assert.equal(ok.json.meal.dish, 'Mac and cheese');
    assert.equal(ok.json.meal.diet, 'Bezlepková');
    assert.equal(ok.json.meal.allergies, undefined, 'alergie bez práva na sloupec nesmí odejít');
    assert.equal(ok.json.warning, '');

    assert.equal((await scan(kitchen, { nfcUid: uidA, day: 'Pátek', type: 'O' })).json.status, 'already_done');

    const no = await scan(blind, { nfcUid: uidA, day: 'Pátek', type: 'S' });
    assert.equal(no.json.status, 'ineligible');
    assert.deepEqual(no.json.meal, {}, 'bez práv na sloupce žádné údaje o stravě');
    const forced = await scan(kitchen, { nfcUid: uidA, day: 'Pátek', type: 'S', force: true });
    assert.equal(forced.json.status, 'ok');

    const unknown = await scan(kitchen, { nfcUid: uidB, day: 'Sobota', type: 'V' });
    assert.equal(unknown.json.status, 'ok');
    assert.match(unknown.json.warning, /ověřit/);

    assert.equal((await scan(kitchen, { nfcUid: 'MC-NEEXISTUJE', day: 'Pátek', type: 'O' })).json.status, 'not_found');

    const notes = db.prepare('SELECT meal_day, meal_type, override_note FROM kiosk_meal_logs WHERE registration_id IN (?, ?) ORDER BY id').all(ids[0], ids[1]);
    assert.deepEqual(notes.map((n) => `${n.meal_day}:${n.meal_type}:${n.override_note}`), ['Pátek:O:', 'Pátek:S:výjimka', 'Sobota:V:nárok neověřen']);
    assert.ok(db.prepare("SELECT 1 FROM audit_log WHERE action = 'kiosk_meal' AND registration_id = ?").get(ids[0]));

    const summary = await (await fetch(`${BASE}/api/admin/kiosk/meals/summary?formId=${formId}&day=Pátek&type=O`, { headers: { Cookie: ro } })).json();
    assert.ok(summary.issued >= 1);
    assert.ok(Array.isArray(summary.eventDays));
  } finally {
    for (const id of ids) deleteRegistration(id, 'Test');
    for (const id of userIds) db.prepare('DELETE FROM users WHERE id = ?').run(id);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM kiosk_meal_logs WHERE registration_id IN (' + ids.map(() => '?').join(',') + ')').get(...ids).n, 0, 'logy se smažou s registrací (CASCADE)');
});
