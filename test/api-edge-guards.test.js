// #360, #361, #364, #372, #374, #382: okrajové vstupy administrace, kiosku, exportů a migrací.
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import ExcelJS from 'exceljs';
import { db, insertRegistration, deleteRegistration } from '../src/db.js';
import { runMigrations } from '../src/db/migrations.js';
import { parseCookies, permissions } from '../src/domain/auth-policy.js';
import { matchesColumnFilter, buildColumnFilterMetadata } from '../src/domain/column-filters.js';
import { eventDays } from '../src/domain/edition-days.js';
import { buildProgramSchedule } from '../src/domain/workshop-logistics.js';
import { sanitizeCsvCell, toXLSX } from '../src/exporters.js';
import { createFeedbackTicket, deleteFeedbackTicket } from '../src/db/repos/feedback.repo.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

async function login(email) {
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
  headers: { Cookie: cookie, 'X-Requested-With': 'fetch', ...(body ? { 'Content-Type': 'application/json' } : {}) },
  body: body ? JSON.stringify(body) : undefined,
});

const newRegistration = (suffix, extra = {}) => Number(insertRegistration({
  first_name: 'Hrana', last_name: `Test${suffix}`, email: `edge.${suffix}.${Date.now()}@test.local`, ...extra,
}, { gdpr: 'Ano', formId: 1 }));

function insertAdmin(email, flags = {}) {
  const cols = { can_edit: 0, can_sync: 0, can_service: 0, ...flags };
  const keys = Object.keys(cols);
  return Number(db.prepare(`
    INSERT INTO users (email, name, role, status, is_test, columns, access_admin, ${keys.join(', ')}, created_at)
    VALUES (?, 'Edge', 'admin', 'active', 1, '["first_name"]', 1, ${keys.map(() => '?').join(', ')}, datetime('now'))
  `).run(email, ...Object.values(cols)).lastInsertRowid);
}

test('#360: záznam jiného ročníku, neexistující ročník a opakované smazání', async () => {
  const cookie = await login('superadmin@test.local');
  const id = newRegistration('360');
  try {
    assert.equal((await api(cookie, 'GET', `/api/admin/registrations/${id}?formId=999999`)).status, 404);
    assert.equal((await api(cookie, 'GET', `/api/admin/registrations/${id}?formId=1`)).status, 200);
    assert.equal((await api(cookie, 'GET', `/api/admin/registrations/${id}`)).status, 200);

    const before = db.prepare('SELECT COUNT(*) AS n FROM registrations').get().n;
    const data = { first_name: 'Nikam', last_name: 'Nepatří', email: `nowhere.${Date.now()}@test.local` };
    assert.equal((await api(cookie, 'POST', '/api/admin/registrations', { formId: 999999, data })).status, 404);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM registrations').get().n, before);

    const statuses = await Promise.all([1, 2].map(async () => (await api(cookie, 'DELETE', `/api/admin/registrations/${id}`)).status));
    assert.deepEqual(statuses.sort(), [200, 404]);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'delete' AND registration_id = ?").get(id).n, 1);
  } finally {
    deleteRegistration(id);
  }
});

test('#360: deleteRegistration neexistujícího ID nezapíše tombstone', () => {
  const missing = 987654321;
  assert.equal(deleteRegistration(missing), undefined);
  assert.equal(db.prepare('SELECT 1 FROM deleted_registrations WHERE id = ?').get(missing), undefined);
});

test('#360: neplatná hodnota v PATCH nezapíše nic z požadavku', async () => {
  const cookie = await login('superadmin@test.local');
  const id = newRegistration('360patch');
  try {
    const res = await api(cookie, 'PATCH', `/api/admin/registrations/${id}`, { data: { first_name: 'Změna', variable_symbol: 'neplatný' } });
    assert.equal(res.status, 400);
    assert.equal(db.prepare('SELECT first_name FROM registrations WHERE id = ?').get(id).first_name, 'Hrana');
    assert.equal((await api(cookie, 'PATCH', '/api/admin/registrations/987654321', { field: 'first_name', value: 'X' })).status, 404);
  } finally {
    deleteRegistration(id);
  }
});

test('#361: poškozená cookie a poškozené sloupce uživatele neshodí požadavek', async () => {
  assert.deepEqual(parseCookies({ headers: { cookie: 'bad=%E0%A4%A; ok=a%20b' } }), { bad: '%E0%A4%A', ok: 'a b' });
  for (const columns of ['{}', '123', 'null', 'neplatné']) {
    assert.deepEqual(permissions({ status: 'active', role: 'admin', columns }).columns, [], columns);
  }
  const status = await new Promise((resolve, reject) => {
    http.get(`${BASE}/api/me`, { headers: { Cookie: 'bad=%E0%A4%A' } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  });
  assert.equal(status, 200);
});

test('#361: kontext ticketu jen ze známých krátkých textů, ticket bez autora nikomu nepatří', async () => {
  const email = `edge.ticket.${Date.now()}@test.local`;
  const userId = insertAdmin(email);
  const ticket = createFeedbackTicket({
    authorEmail: '', subject: 'Bez autora', description: 'Popis ticketu',
    context: { path: '/admin', userAgent: 'x'.repeat(5000), viewport: { w: 1 }, blob: 'y'.repeat(5000) },
  });
  try {
    assert.deepEqual(Object.keys(ticket.context).sort(), ['path', 'userAgent']);
    assert.equal(ticket.context.userAgent.length, 300);
    assert.equal((await api(await login(email), 'GET', `/api/admin/feedback/${ticket.id}`)).status, 403);
  } finally {
    deleteFeedbackTicket(ticket.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(userId);
  }
});

test('#364: základní sken přijme celou adresu z QR kódu a neplatný ročník odmítne', async () => {
  const cookie = await login('superadmin@test.local');
  const uid = `MC-${Date.now().toString(16).slice(-8).toUpperCase()}`;
  const id = newRegistration('364');
  db.prepare('UPDATE registrations SET nfc_uid = ? WHERE id = ?').run(uid, id);
  try {
    const res = await api(cookie, 'POST', '/api/admin/kiosk/scan', { uid: `https://example.test/kiosk?uid=${uid}` });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).participant.id, id);
    assert.ok(db.prepare('SELECT checked_in_at FROM registrations WHERE id = ?').get(id).checked_in_at);

    for (const [formId, status] of [['abc', 400], ['0', 400], ['999999', 404], ['1', 200], ['', 200]]) {
      assert.equal((await api(cookie, 'GET', `/api/admin/kiosk/links?formId=${formId}`)).status, status, `links ${formId}`);
      assert.equal((await api(cookie, 'GET', `/api/admin/kiosk/meals/summary?formId=${formId}`)).status, status, `summary ${formId}`);
    }
  } finally {
    deleteRegistration(id);
  }
});

test('#372: vzorec za úvodní mezerou nebo odřádkováním se v CSV zneškodní', () => {
  for (const value of [' =CMD(1)', '  +SUM(1,2)', '\n=1+1', '\u00A0=HYPERLINK("x")', ' -15', ' +420 777 123 456']) {
    assert.equal(sanitizeCsvCell(value), `"'${value.replaceAll('"', '""')}"`, JSON.stringify(value));
  }
  assert.equal(sanitizeCsvCell(' běžný text'), ' běžný text');
});

test('#372: XLSX zneškodní vzorec, ponechá číslo a opraví název listu', async () => {
  const columns = [{ key: 'a', label: '=1+1' }, { key: 'b', label: 'B' }, { key: 'c', label: 'C' }];
  const buf = await toXLSX(columns, [{ a: '=HYPERLINK("https://evil.example","klik")', b: -5, c: '+420 777 123 456' }], 'Bad/Name:Here*LongerThan31CharsForSure');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const [ws] = wb.worksheets;
  assert.equal(ws.name, 'Bad Name Here LongerThan31Chars');
  assert.deepEqual(ws.getRow(1).values.slice(1), ["'=1+1", 'B', 'C']);
  assert.deepEqual(ws.getRow(2).values.slice(1), [`'=HYPERLINK("https://evil.example","klik")`, -5, '+420 777 123 456']);
  for (const name of ["'''", '[]:*', '', null]) await toXLSX(columns, [], name);
});

test('#372: export všech ročníků rozlišuje ročník, export jednoho ne', async () => {
  const cookie = await login('superadmin@test.local');
  const header = async (query) => (await (await api(cookie, 'GET', `/api/admin/export?columns=first_name&${query}`)).text()).replace(/^\uFEFF/, '').split('\r\n')[0];
  assert.match(await header('formId=all'), /^ID;Ročník;/);
  assert.match(await header('formId=1'), /^ID;(?!Ročník)/);
});

test('#374: migrace s vypnutými cizími klíči bez helperu skončí chybou', () => {
  const mem = new DatabaseSync(':memory:');
  let ran = false;
  const migrations = [{ name: 'x_fk_off', foreignKeysOff: true, up: () => { ran = true; } }];
  assert.throws(() => runMigrations(mem, (fn) => fn(), migrations), /x_fk_off.*ADR-010/);
  assert.equal(ran, false);
  assert.equal(mem.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
  mem.close();
});

test('#374: poškozený JSON vrací 400 a CSP zakazuje base a object', async () => {
  const cookie = await login('superadmin@test.local');
  const res = await fetch(`${BASE}/api/admin/email/preview`, {
    method: 'POST', headers: { Cookie: cookie, 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' }, body: '{broken',
  });
  assert.equal(res.status, 400);
  const csp = res.headers.get('content-security-policy');
  assert.match(csp, /base-uri 'self'/);
  assert.match(csp, /object-src 'none'/);
});

test('#382: prázdný rozsah nefiltruje, krok posuvníku odpovídá datům', () => {
  assert.equal(matchesColumnFilter({ total_price: '500' }, 'total_price', { ranges: [{ from: null, to: null }] }), true);
  const step = (...prices) => buildColumnFilterMetadata(prices.map((total_price) => ({ total_price })), ['total_price']).total_price.step;
  assert.equal(step(100, 200), 1);
  assert.equal(step(100.5, 200), 0.1);
  assert.equal(step(100.25, 200.5), 0.01);
});

test('#382: neplatný konec akce nedá žádný den, místnosti bez kódu drží pohromadě', () => {
  assert.deepEqual(eventDays('2027-03-25', 'neplatne-datum'), []);
  assert.equal(eventDays('2027-03-25', '').length, 1);

  const { entries } = buildProgramSchedule({
    blocks: { rows: [{ id: 1, data: { code: 'B1', day: 'Pátek' } }] },
    rooms: { rows: [{ id: 1, data: { name: 'Sál' } }, { id: 2, data: { name: 'Altán' } }] },
    workshops: { rows: ['A', 'B', 'C', 'D'].map((name, i) => ({ id: i + 1, data: { name } })) },
    workshop_terms: { rows: [[1, 1], [2, 2], [3, 1], [4, 2]].map(([workshop, room]) => ({ id: workshop, data: { block: 1, workshop, room, capacity: -1 } })) },
  });
  assert.deepEqual(entries.map((e) => `${e.roomName}:${e.workshopName}`), ['Altán:B', 'Altán:D', 'Sál:A', 'Sál:C']);
  assert.ok(entries.every((e) => e.capacity === 0 && e.full), 'záporná kapacita = plno, stejně jako ve formuláři');
});
