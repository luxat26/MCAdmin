import test from 'node:test';
import assert from 'node:assert/strict';
import { db, insertRegistration, deleteRegistration } from '../src/db.js';
import { COLUMN_KEYS, FIELDS } from '../src/fields.js';
import { maskAuditRows } from '../src/domain/audit-visibility.js';
import { adminState } from '../public/js/admin/core/index.js';
import { executeKioskModeScan } from '../public/js/admin/windows/nfc-scanner.js';
import { STAFF_MODE_STORAGE_KEY, disableKioskStaffMode, initKioskStaffSupport } from '../public/js/kiosk-staff.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3456';
const HIDDEN = ['first_name', 'last_name', 'total_price', 'payment_status', 'allergies', 'tshirt_wanted', 'tshirt_size', 'tshirt_color'];
const SECRETS = /Adelaida|Skrytová|98765|Nedoplatek|Arašídy|zaplaceno|XXL|Fialov/i;

const jsonHeaders = (cookie) => ({ Cookie: cookie, 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' });

/** Creates a participant, custom modes and kiosk operators, runs `fn` and always cleans up. */
async function withKiosk(fn) {
  const ts = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const regIds = [];
  const userIds = [];
  const modeIds = [];
  const login = async (payload) => {
    const r = await fetch(`${BASE}/auth/dev/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    assert.equal(r.status, 200);
    return r.headers.get('set-cookie');
  };
  const ctx = {
    participant(fields = {}) {
      const created = insertRegistration({
        first_name: 'Adelaida', last_name: 'Skrytová', email: `blind.${ts}.${regIds.length}@test.local`,
        total_price: '98765', payment_status: 'Nedoplatek', allergies: 'Arašídy',
        tshirt_wanted: 'Ano', tshirt_size: 'XXL', tshirt_color: 'Fialové', meals: 'Pátek (O)', gdpr: 'Ano', ...fields
      }, 'Test');
      const id = Number(created?.id ?? created);
      regIds.push(id);
      const uid = `MC-CB${ts}${regIds.length}`;
      db.prepare('UPDATE registrations SET nfc_uid = ? WHERE id = ?').run(uid, id);
      return { id, uid, anon: `Účastník #${db.prepare('SELECT seq_id FROM registrations WHERE id = ?').get(id).seq_id || id}` };
    },
    mode({ checkField = '', checkExpected = '', requirePaid = 0 }) {
      const slug = `blind-${ts}-${modeIds.length}`;
      modeIds.push(Number(db.prepare(`
        INSERT INTO kiosk_modes (slug, name, icon, require_paid, check_field, check_expected, created_by, created_at)
        VALUES (?, 'Kontrola', '📌', ?, ?, ?, 'Test', datetime('now'))
      `).run(slug, requirePaid, checkField, checkExpected).lastInsertRowid));
      return slug;
    },
    async operator(columns) {
      const id = Number(db.prepare(`
        INSERT INTO users (email, name, role, status, is_test, columns, access_admin, access_kiosk, can_edit_kiosk, created_at)
        VALUES (?, 'Obsluha', 'admin', 'active', 1, ?, 0, 1, 1, datetime('now'))
      `).run(`op.${ts}.${userIds.length}@test.local`, JSON.stringify(columns)).lastInsertRowid);
      userIds.push(id);
      return login({ userId: id });
    },
    superadmin: () => login({ email: 'superadmin@test.local' }),
    async post(cookie, path, body) {
      const r = await fetch(`${BASE}/api/admin/kiosk${path}`, { method: 'POST', headers: jsonHeaders(cookie), body: JSON.stringify(body) });
      assert.equal(r.status, 200);
      return r.json();
    },
    async get(cookie, path) {
      const r = await fetch(`${BASE}/api/admin/kiosk${path}`, { headers: { Cookie: cookie } });
      assert.equal(r.status, 200);
      return r.json();
    }
  };
  try {
    await fn(ctx);
  } finally {
    for (const id of modeIds) db.prepare('DELETE FROM kiosk_modes WHERE id = ?').run(id);
    for (const id of regIds) deleteRegistration(id, 'Test');
    for (const id of userIds) db.prepare('DELETE FROM users WHERE id = ?').run(id);
  }
}

const assertNoSecrets = (json, label) => assert.doesNotMatch(JSON.stringify(json), SECRETS, label);

test('Kiosk scans never return hidden columns: checkin, tshirt, meals and custom modes (ADR-003, #346)', () => withKiosk(async (k) => {
  const blind = await k.operator(COLUMN_KEYS.filter((c) => !HIDDEN.includes(c)));
  const p = k.participant();

  for (const slug of ['checkin', 'tshirt']) {
    for (const expected of ['ok', 'already_done']) {
      const json = await k.post(blind, `/modes/${slug}/scan`, { nfcUid: p.uid });
      assert.equal(json.status, expected);
      assertNoSecrets(json, `${slug} ${expected}`);
      assert.equal(json.fullName, p.anon);
      for (const key of ['paid', 'paymentStatus', 'amountDue', 'tshirtWanted', 'tshirtSize', 'tshirtColor']) assert.equal(json[key], null, key);
    }
  }

  const noShirt = k.participant({ tshirt_wanted: 'Ne', tshirt_size: '', tshirt_color: '' });
  const denied = await k.post(blind, '/modes/tshirt/scan', { nfcUid: noShirt.uid });
  assert.equal(denied.status, 'ineligible');
  assertNoSecrets(denied, 'tshirt ineligible');

  for (const [type, expected] of [['O', 'ok'], ['O', 'already_done'], ['S', 'ineligible']]) {
    const json = await k.post(blind, '/meals/scan', { nfcUid: p.uid, day: 'Pátek', type });
    assert.equal(json.status, expected);
    assert.equal(json.fullName, p.anon);
    assertNoSecrets(json, `meal ${expected}`);
  }

  const slug = k.mode({ checkField: 'allergies', checkExpected: 'Laktóza', requirePaid: 1 });
  for (const [force, expected] of [[false, 'ineligible'], [true, 'ok'], [false, 'already_done']]) {
    const json = await k.post(blind, `/modes/${slug}/scan`, { nfcUid: p.uid, force });
    assert.equal(json.status, expected);
    assertNoSecrets(json, `custom ${expected}`);
    if (expected !== 'already_done') assert.equal(json.fieldValue, null);
    if (expected === 'ineligible') assert.equal(json.reason, 'Nesplňuje podmínky režimu.');
  }

  // The exception note stored in the log carries the raw values: history and toggle must not return them.
  const history = await k.get(blind, `/participants/${p.id}/modes`);
  assert.equal(history.modeLogs.find((l) => l.slug === slug).overrideNote, 'Výjimka');
  assertNoSecrets(history, 'mode history');
  assertNoSecrets(await k.post(blind, `/participants/${p.id}/mode-toggle`, { modeSlug: 'checkin', completed: true }), 'mode toggle');

  const audit = db.prepare("SELECT * FROM audit_log WHERE action = 'kiosk_mode_scan' AND registration_id = ?").all(p.id);
  const rec = db.prepare('SELECT * FROM registrations WHERE id = ?').get(p.id);
  const perms = { columns: COLUMN_KEYS.filter((c) => !HIDDEN.includes(c)) };
  const masked = maskAuditRows(audit, perms, new Map([[p.id, rec]]));
  assertNoSecrets(masked, 'audit log');
  assert.match(masked[0].new_value, /\(Výjimka\)$/);
  assert.equal(maskAuditRows(audit, { columns: COLUMN_KEYS }, new Map([[p.id, rec]]))[0].new_value, audit[0].new_value);
}));

test('Kiosk scans expose each value only with its own column (#346)', () => withKiosk(async (k) => {
  const p = k.participant();
  const partial = await k.operator(['first_name', 'payment_status', 'tshirt_color', 'allergies']);
  const shirt = await k.post(partial, '/modes/tshirt/scan', { nfcUid: p.uid });
  assert.equal(shirt.fullName, 'Adelaida');
  assert.equal(shirt.paid, false);
  assert.equal(shirt.paymentStatus, 'Nedoplatek');
  assert.equal(shirt.amountDue, null, 'amount due needs total_price too');
  assert.equal(shirt.tshirtSize, null);
  assert.equal(shirt.message, 'Vydat tričko: Fialové');

  const slug = k.mode({ checkField: 'allergies', checkExpected: 'Laktóza', requirePaid: 1 });
  const both = await k.post(partial, `/modes/${slug}/scan`, { nfcUid: p.uid });
  assert.match(both.reason, /stav: Nedoplatek.*hodnota: Arašídy/);

  const priceOnly = await k.operator(['total_price', 'allergies']);
  const mixed = await k.post(priceOnly, `/modes/${slug}/scan`, { nfcUid: p.uid });
  assert.equal(mixed.amountDue, null, 'amount due needs payment_status too');
  assert.match(mixed.reason, /^Nesplňuje podmínky režimu\. .*hodnota: Arašídy/);
  assert.doesNotMatch(JSON.stringify(mixed), /Nedoplatek|zaplaceno/i);
}));

test('Kiosk scans keep the full response for superadmin and an operator with the columns (#346)', () => withKiosk(async (k) => {
  const slug = k.mode({ checkField: 'allergies', checkExpected: 'Laktóza', requirePaid: 1 });
  const reason = `Nemá zaplaceno (stav: Nedoplatek). Nesplňuje podmínku „${FIELDS.find((f) => f.key === 'allergies').label}“ (hodnota: Arašídy).`;
  for (const cookie of [await k.superadmin(), await k.operator(HIDDEN)]) {
    const p = k.participant();
    const root = {
      fullName: 'Adelaida Skrytová', paid: false, paymentStatus: 'Nedoplatek', amountDue: 98765,
      tshirtWanted: 'Ano', tshirtSize: 'XXL', tshirtColor: 'Fialové'
    };
    const scan = async (mode, body = {}) => k.post(cookie, `/modes/${mode}/scan`, { nfcUid: p.uid, ...body });
    const pick = (json) => Object.fromEntries(Object.keys(root).map((key) => [key, json[key]]));

    const checkin = await scan('checkin');
    assert.deepEqual(pick(checkin), root);
    assert.equal(checkin.message, 'Příchod potvrzen: Adelaida Skrytová');
    assert.equal((await scan('tshirt')).message, 'Vydat tričko: XXL – Fialové');

    const no = await scan(slug);
    assert.deepEqual(pick(no), root);
    assert.equal(no.fieldValue, 'Arašídy');
    assert.equal(no.reason, reason);
    assert.equal(no.message, `Adelaida Skrytová: ${reason}`);
    assert.equal((await scan(slug, { force: true })).override, true);
    const logs = (await k.get(cookie, `/participants/${p.id}/modes`)).modeLogs;
    assert.equal(logs.find((l) => l.slug === slug).overrideNote, `Výjimka: ${reason}`);

    const meal = await k.post(cookie, '/meals/scan', { nfcUid: p.uid, day: 'Pátek', type: 'S' });
    assert.equal(meal.fullName, 'Adelaida Skrytová');
    assert.match(meal.message, /^Adelaida Skrytová nemá objednáno/);
  }
}));

test('Kiosk participant search matches only permitted name columns (ADR-003, #346)', () => withKiosk(async (k) => {
  const p = k.participant();
  const search = async (cookie, q) => (await k.get(cookie, `/participants?q=${encodeURIComponent(q)}`)).participants.some((r) => r.id === p.id);

  const blind = await k.operator(['diet']);
  assert.equal(await search(blind, 'Adelaida'), false);
  assert.equal(await search(blind, 'Skrytova'), false);
  assert.equal(await search(blind, p.uid), true, 'NFC UID stays searchable');
  assert.equal(await search(blind, p.anon.replace('Účastník ', '')), true, 'number stays searchable');

  const firstOnly = await k.operator(['first_name']);
  assert.equal(await search(firstOnly, 'Adelaida'), true);
  assert.equal(await search(firstOnly, 'Skrytova'), false);

  for (const cookie of [await k.operator(['first_name', 'last_name']), await k.superadmin()]) {
    assert.equal(await search(cookie, 'adelaida skrytova'), true);
  }
}));

/** Renders one scan result through both staff UIs (admin scanner window and /kiosk staff mode). */
async function renderScanCards(result) {
  const saved = { document: globalThis.document, window: globalThis.window, localStorage: globalThis.localStorage, fetch: globalThis.fetch };
  const prevView = adminState.kioskActiveView;
  const els = new Map();
  const makeEl = () => ({ style: {}, dataset: {}, classList: { add() {}, remove() {}, contains: () => false }, setAttribute() {}, removeAttribute() {}, focus() {} });
  try {
    globalThis.document = {
      querySelectorAll: () => [],
      getElementById: (id) => {
        if (!els.has(id)) els.set(id, makeEl());
        return els.get(id);
      }
    };
    globalThis.window = { location: { search: '?uid=MC-UI', pathname: '/kiosk' }, history: { replaceState() {} } };
    const store = new Map([[STAFF_MODE_STORAGE_KEY, 'tshirt']]);
    globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
    globalThis.fetch = async (url) => {
      const body = String(url).startsWith('/api/me')
        ? { user: { status: 'active', permissions: { superadmin: true } } }
        : (String(url).includes('/scan') ? result : { modes: [] });
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    adminState.kioskActiveView = 'tshirt';
    await executeKioskModeScan('MC-UI');
    await initKioskStaffSupport();
    return { admin: els.get('kioskScanResultCard').innerHTML, staff: els.get('kioskStaffResultCard').innerHTML };
  } finally {
    disableKioskStaffMode();
    adminState.kioskActiveView = prevView;
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[key]; else globalThis[key] = value;
    }
  }
}

test('Kiosk staff UI shows no payment badge when the payment status is hidden (#346)', async () => {
  const base = { status: 'already_done', modeSlug: 'tshirt', nfcUid: 'MC-UI', fullName: 'Účastník #5', message: 'Vydat tričko', scannedAt: '', tshirtSize: null, tshirtColor: null, amountDue: null, paymentStatus: null };
  const hidden = await renderScanCards({ ...base, paid: null });
  for (const html of Object.values(hidden)) {
    assert.match(html, /Účastník #5/);
    assert.doesNotMatch(html, /undefined|null|Nezaplaceno|badge-red|badge-unpaid|👕/);
  }
  const unpaid = await renderScanCards({ ...base, paid: false, paymentStatus: 'Nedoplatek' });
  for (const html of Object.values(unpaid)) assert.match(html, /⚠️ [^<]*Nedoplatek/);
});
