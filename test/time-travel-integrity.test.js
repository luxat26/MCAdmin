// Time-Travel nesmí smazat cizí data, opakovat vrácení, obejít canDelete ani zapsat půlku návratu (#349).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  db,
  createForm,
  deleteForm,
  insertRegistration,
  getRegistration,
  updateRegistrationField,
  deleteRegistration,
  restoreRegistration,
  revertAuditAction,
  rollbackAuditTo,
  audit,
} from '../src/db.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const ACTOR = 'time-travel@test.local';
const run = Date.now();
let n = 0;

function addReg(data = {}, options = {}) {
  n += 1;
  return insertRegistration({ first_name: `Cestovatel${n}`, last_name: 'Časem', email: `tt.${run}.${n}@test.local`, ...data }, options);
}
const lastAuditId = () => Number(db.prepare('SELECT MAX(id) AS id FROM audit_log').get().id);
const auditRow = (id) => db.prepare('SELECT * FROM audit_log WHERE id = ?').get(id);
function log(entry) {
  audit({ actor: ACTOR, ...entry });
  return lastAuditId();
}
function editLogged(id, field, value) {
  const oldValue = getRegistration(id)[field];
  updateRegistrationField(id, field, value);
  return log({ action: 'update', registrationId: id, field, oldValue, newValue: value });
}
function deleteLogged(id) {
  const rec = getRegistration(id);
  deleteRegistration(id);
  return log({ action: 'delete', registrationId: id, oldValue: JSON.stringify(rec) });
}
const setNfc = (id, uid) => db.prepare('UPDATE registrations SET nfc_uid = ? WHERE id = ?').run(uid, id);
const isTombstoned = (id) => Boolean(db.prepare('SELECT 1 FROM deleted_registrations WHERE id = ?').get(id));
function cleanup(...ids) {
  for (const id of ids.filter(Boolean)) {
    db.prepare('DELETE FROM registrations WHERE id = ?').run(id);
    db.prepare('DELETE FROM audit_log WHERE registration_id = ?').run(id);
    db.prepare('DELETE FROM deleted_registrations WHERE id = ?').run(id);
  }
}

async function devLogin(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200);
  return (res.headers.get('set-cookie') || '').split(';')[0];
}
async function post(path, cookie) {
  const res = await fetch(`${BASE}/api/admin${path}`, { method: 'POST', headers: { Cookie: cookie, 'X-Requested-With': 'fetch' } });
  return { status: res.status, body: await res.json() };
}
/** Přihlásí dočasného admina s canAudit a danými právy, po testu ho smaže. */
async function withAuditor({ canDelete = 0, canCreate = 0, columns = ['first_name', 'last_name'] }, fn) {
  const email = `tt-auditor-${run}-${++n}@test.local`;
  db.prepare(`
    INSERT INTO users (email, name, role, status, columns, can_delete, can_create, can_audit, access_admin, is_test, created_at)
    VALUES (?, 'Auditor', 'admin', 'active', ?, ?, ?, 1, 1, 1, datetime('now'))
  `).run(email, JSON.stringify(columns), canDelete, canCreate);
  try {
    await fn(await devLogin(email));
  } finally {
    db.prepare('DELETE FROM users WHERE email = ?').run(email);
  }
}

test('Obnova účastníka nesmaže nikoho, kdo mezitím dostal jeho NFC visačku', () => {
  const a = addReg();
  let b;
  try {
    setNfc(a, `MC-TAG1-${run}`);
    const delId = deleteLogged(a);
    b = addReg();
    setNfc(b, `mc-tag1-${run}`); // skener páruje bez ohledu na velikost písmen
    db.prepare("INSERT INTO kiosk_meal_logs (registration_id, meal_day, meal_type, scanned_at) VALUES (?, 'Pátek', 'O', '2027-03-26 12:00:00')").run(b);

    revertAuditAction(delId, ACTOR);

    assert.equal(getRegistration(b)?.nfc_uid, `mc-tag1-${run}`);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM kiosk_meal_logs WHERE registration_id = ?').get(b).c, 1);
    assert.equal(getRegistration(a)?.nfc_uid, '');
    assert.match(auditRow(lastAuditId()).note, /NFC/);
  } finally { cleanup(a, b); }
});

test('Obnova se stejnou velikostí písmen v NFC UID (UNIQUE index) také zachová druhého účastníka', () => {
  const a = addReg();
  let b;
  try {
    setNfc(a, `MC-TAG2-${run}`);
    const delId = deleteLogged(a);
    b = addReg();
    setNfc(b, `MC-TAG2-${run}`);
    revertAuditAction(delId, ACTOR);
    assert.ok(getRegistration(b));
    assert.equal(getRegistration(a).nfc_uid, '');
  } finally { cleanup(a, b); }
});

test('Obnova vrátí celý řádek včetně nekolidující visačky, čísla přihlášky a typů', () => {
  const a = addReg({ city: 'Olomouc' });
  try {
    setNfc(a, `MC-TAG3-${run}`);
    const before = getRegistration(a);
    const delId = deleteLogged(a);
    assert.ok(isTombstoned(a));
    revertAuditAction(delId, ACTOR);
    assert.deepEqual(getRegistration(a), before);
    assert.equal(isTombstoned(a), false);
  } finally { cleanup(a); }
});

test('Obnova existující registrace je odmítnuta a nic nepřepíše', () => {
  const a = addReg({ city: 'Praha' });
  try {
    const stale = getRegistration(a);
    updateRegistrationField(a, 'city', 'Brno');
    assert.throws(() => restoreRegistration(stale), /už existuje/);
    const delId = log({ action: 'delete', registrationId: a, oldValue: JSON.stringify(stale) });
    assert.throws(() => revertAuditAction(delId, ACTOR), /už existuje/);
    assert.equal(getRegistration(a).city, 'Brno');
    assert.ok(!auditRow(delId).reverted_at);
  } finally { cleanup(a); }
});

test('Starý snapshot bez novějších sloupců se doplní výchozími hodnotami, ne prázdným textem', () => {
  const a = addReg();
  try {
    const rec = getRegistration(a);
    deleteRegistration(a);
    const old = { ...rec, payment_status_auto: null, form_id: null, column_that_no_longer_exists: 'x' };
    delete old.seq_id;
    delete old.tshirt_picked_up_at;
    const restored = restoreRegistration(old);
    assert.equal(restored.payment_status_auto, 0);
    assert.equal(restored.form_id, 1);
    assert.equal(restored.tshirt_picked_up_at, '');
    assert.ok(Number.isInteger(restored.seq_id) && restored.seq_id > 0);
  } finally { cleanup(a); }
});

test('Druhé vrácení téže akce vrátí 400 a nezmění data', async () => {
  const a = addReg({ city: 'Praha' });
  try {
    const superCookie = await devLogin('superadmin@test.local');
    const entryId = editLogged(a, 'city', 'Brno');
    assert.equal((await post(`/audit/${entryId}/revert`, superCookie)).status, 200);
    assert.equal(getRegistration(a).city, 'Praha');
    updateRegistrationField(a, 'city', 'Zlín');
    const second = await post(`/audit/${entryId}/revert`, superCookie);
    assert.equal(second.status, 400);
    assert.match(second.body.error, /již byl vrácen/);
    assert.equal(getRegistration(a).city, 'Zlín');
  } finally { cleanup(a); }
});

test('Výdej trička (tshirt_picked_up_at) jde vrátit přes API', async () => {
  const a = addReg();
  try {
    db.prepare("UPDATE registrations SET tshirt_picked_up_at = '2027-03-25 10:00:00' WHERE id = ?").run(a);
    const entryId = log({ action: 'update', registrationId: a, field: 'tshirt_picked_up_at', oldValue: '', newValue: '2027-03-25 10:00:00' });
    assert.equal((await post(`/audit/${entryId}/revert`, await devLogin('superadmin@test.local'))).status, 200);
    assert.equal(getRegistration(a).tshirt_picked_up_at, '');
  } finally { cleanup(a); }
});

test('Vrácení NFC UID, které mezitím dostal někdo jiný, skončí českou chybou', () => {
  const a = addReg();
  const b = addReg();
  try {
    const entryId = log({ action: 'update', registrationId: a, field: 'nfc_uid', oldValue: `MC-TAG4-${run}`, newValue: '' });
    setNfc(b, `mc-tag4-${run}`);
    assert.throws(() => revertAuditAction(entryId, ACTOR), /visačka.*jinému účastníkovi/i);
    assert.equal(getRegistration(a).nfc_uid, '');
    assert.equal(getRegistration(b).nfc_uid, `mc-tag4-${run}`);
  } finally { cleanup(a, b); }
});

test('Vrácení vytvoření uloží snapshot, jde obnovit a pak znovu vrátit', () => {
  const a = addReg({ city: 'Plzeň' });
  try {
    const createId = log({ action: 'create', registrationId: a });
    updateRegistrationField(a, 'city', 'Cheb');
    const before = getRegistration(a);

    assert.equal(revertAuditAction(createId, ACTOR).type, 'delete');
    assert.equal(getRegistration(a), null);
    assert.ok(isTombstoned(a));
    const snap = db.prepare("SELECT * FROM audit_log WHERE action = 'delete' AND registration_id = ?").get(a);
    assert.deepEqual(JSON.parse(snap.old_value), { ...before });

    revertAuditAction(snap.id, ACTOR);
    assert.deepEqual(getRegistration(a), before);
    assert.equal(isTombstoned(a), false);
    assert.ok(!auditRow(createId).reverted_at, 'vytvoření po obnově znovu platí');
    revertAuditAction(createId, ACTOR);
    assert.equal(getRegistration(a), null);
  } finally { cleanup(a); }
});

test('Vrácení vytvoření už neexistující registrace je chyba, ne tichý úspěch', () => {
  const a = addReg();
  try {
    const createId = log({ action: 'create', registrationId: a });
    deleteRegistration(a);
    assert.throws(() => revertAuditAction(createId, ACTOR), /neexistuje/);
    assert.ok(!auditRow(createId).reverted_at);
  } finally { cleanup(a); }
});

test('canAudit bez canDelete nesmí vrátit vytvoření – ani přes hromadný návrat', async () => {
  const a = addReg({ first_name: 'Původní' });
  try {
    const editId = editLogged(a, 'first_name', 'Změněný');
    const createId = log({ action: 'create', registrationId: a });
    editLogged(a, 'last_name', 'Nový');
    await withAuditor({ canCreate: 1 }, async (cookie) => {
      assert.equal((await post(`/audit/${createId}/revert`, cookie)).status, 403);
      assert.equal((await post(`/audit/${editId}/rollback-to`, cookie)).status, 403);
    });
    assert.equal(getRegistration(a)?.last_name, 'Nový', 'kontrola práv proběhla před prvním zápisem');
    await withAuditor({ canDelete: 1 }, async (cookie) => {
      assert.equal((await post(`/audit/${createId}/revert`, cookie)).status, 200);
    });
    assert.equal(getRegistration(a), null);
  } finally { cleanup(a); }
});

test('canAudit bez canCreate nesmí obnovit smazaného – ani přes hromadný návrat', async () => {
  const a = addReg();
  try {
    const delId = deleteLogged(a);
    await withAuditor({ canDelete: 1 }, async (cookie) => {
      assert.equal((await post(`/audit/${delId}/revert`, cookie)).status, 403);
      assert.equal((await post(`/audit/${delId}/rollback-to`, cookie)).status, 403);
    });
    assert.equal(getRegistration(a), null);
    await withAuditor({ canCreate: 1 }, async (cookie) => {
      assert.equal((await post(`/audit/${delId}/revert`, cookie)).status, 200);
    });
    assert.ok(getRegistration(a));
  } finally { cleanup(a); }
});

test('Chyba uprostřed hromadného návratu vrátí vše zpět a pojmenuje záznam', async () => {
  const a = addReg({ city: 'Praha' });
  const b = addReg();
  try {
    const targetId = editLogged(a, 'city', 'Brno');
    deleteRegistration(b);
    const brokenId = log({ action: 'delete', registrationId: b, oldValue: '{poškozeno' });
    const lastEdit = editLogged(a, 'city', 'Zlín');
    const maxBefore = lastAuditId();

    const res = await post(`/audit/${targetId}/rollback-to`, await devLogin('superadmin@test.local'));
    assert.equal(res.status, 400);
    assert.match(res.body.error, new RegExp(`#${brokenId}\\b`));
    assert.match(res.body.error, new RegExp(`#${b}\\b`));
    assert.equal(getRegistration(a).city, 'Zlín');
    assert.ok(!auditRow(lastEdit).reverted_at);
    assert.equal(lastAuditId(), maxBefore, 'žádný zápis do auditu');
  } finally { cleanup(a, b); }
});

test('Hromadný návrat: víc kroků, vrácené přeskočí, vytvořené smaže, smazané obnoví', () => {
  const a = addReg({ city: 'Praha' });
  const b = addReg();
  let c;
  try {
    const targetId = editLogged(a, 'city', 'Brno');
    const reverted = editLogged(a, 'phone', '+420 600 000 001');
    revertAuditAction(reverted, ACTOR);
    setNfc(b, `MC-TAG5-${run}`);
    deleteLogged(b);
    c = addReg();
    log({ action: 'create', registrationId: c });
    setNfc(c, `MC-TAG5-${run}`);
    log({ action: 'update', registrationId: c, field: 'nfc_uid', oldValue: '', newValue: `MC-TAG5-${run}` });
    editLogged(a, 'city', 'Zlín');

    const res = rollbackAuditTo(targetId, ACTOR);
    assert.equal(res.count, 5);
    assert.equal(res.skipped, 0);
    assert.equal(getRegistration(a).city, 'Praha');
    assert.equal(getRegistration(b)?.nfc_uid, `MC-TAG5-${run}`);
    assert.equal(getRegistration(c), null);
    assert.ok(isTombstoned(c));

    // Opakovaný návrat nesmí oživit účastníka, který v cílovém bodě ještě neexistoval.
    assert.throws(() => rollbackAuditTo(targetId, ACTOR), /Žádné akce/);
    assert.equal(getRegistration(c), null);
  } finally { cleanup(a, b, c); }
});

test('Návrat před vytvoření neobnoví účastníka, jehož vytvoření už bylo vráceno; návrat za něj ano', () => {
  const a = addReg({ city: 'Praha' });
  const b = addReg();
  try {
    const targetId = editLogged(a, 'city', 'Brno');
    const createId = log({ action: 'create', registrationId: b });
    const afterCreate = editLogged(a, 'phone', '+420 600 000 002');
    revertAuditAction(createId, ACTOR);

    rollbackAuditTo(afterCreate, ACTOR);
    assert.ok(getRegistration(b), 'v bodě po vytvoření účastník existoval');
    revertAuditAction(createId, ACTOR);
    rollbackAuditTo(targetId, ACTOR);
    assert.equal(getRegistration(b), null);
    assert.equal(getRegistration(a).city, 'Praha');
  } finally { cleanup(a, b); }
});

test('Nevratné kroky (smazaný ročník, zrušená otázka) se přeskočí a vypíšou, ostatní proběhnou', () => {
  const a = addReg({ city: 'Praha' });
  const formId = Number(createForm({ slug: `tt-${run}`, title: `Time travel ${run}` }));
  const gone = addReg({}, { formId });
  try {
    const targetId = editLogged(a, 'city', 'Brno');
    const goneEdit = editLogged(gone, 'city', 'Cheb');
    const unknownField = log({ action: 'update', registrationId: a, field: 'removed_question', oldValue: 'x', newValue: 'y' });
    deleteForm(formId, { actor: ACTOR });

    const res = rollbackAuditTo(targetId, ACTOR);
    assert.equal(res.count, 1);
    assert.equal(res.skipped, 3);
    assert.equal(getRegistration(a).city, 'Praha');
    assert.equal(getRegistration(gone), null);
    const note = db.prepare("SELECT note FROM audit_log WHERE action = 'rollback_point' ORDER BY id DESC LIMIT 1").get().note;
    assert.match(note, new RegExp(`#${goneEdit}\\b`));
    assert.match(note, new RegExp(`#${unknownField}\\b`));

    assert.throws(() => rollbackAuditTo(targetId, ACTOR), /nelze vrátit/, '0 vrácených kroků = chyba');
  } finally {
    cleanup(a, gone);
    try { deleteForm(formId); } catch {}
  }
});
