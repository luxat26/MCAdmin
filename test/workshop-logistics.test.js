import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { db, getCurrentEditionFormId, insertRegistration, deleteRegistration } from '../src/db.js';
import { buildProgramSchedule } from '../src/domain/workshop-logistics.js';
import {
  filterSchedule,
  groupSchedule,
  formatScheduleOccupancy,
  renderScheduleHtml,
  renderDoorCardsHtml,
} from '../public/js/admin/windows/workshop-logistics.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

async function devLogin(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, `dev-login failed for ${email}`);
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

function api(cookie, method, url, body) {
  return fetch(`${BASE}${url}`, {
    method,
    headers: { ...(cookie ? { Cookie: cookie } : {}), 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  });
}

const fixture = () => ({
  blocks: { rows: [
    { id: 1, data: { code: 'BLOK1', day: 'Pátek', part: 'odpoledne', time: '15:00–16:30' } },
    { id: 2, data: { code: 'BLOK4', day: 'Sobota', part: 'dopoledne', time: '9:00' } },
    { id: 3, data: { code: 'BLOKX', day: 'Neděle' }, archived: true },
  ] },
  rooms: { rows: [
    { id: 10, data: { code: 'B2', name: 'Velký sál', location: 'Přízemí vlevo' } },
    { id: 11, data: { code: 'A1', name: 'Učebna', location: '1. patro' } },
  ] },
  lecturers: { rows: [{ id: 20, data: { name: 'Jana Lektorová', email: 'tajny@lektor.cz', note: 'soukromé' } }] },
  workshops: { rows: [
    { id: 30, data: { name: 'Zpěv', lecturers: [20], note: '2× mikrofon', recording_consent: 'Ano', desired_capacity: '20', programme_detail: 'interní' } },
    { id: 31, data: { name: 'Bible', lecturers: [], note: '', recording_consent: 'Ne' } },
    { id: 32, data: { name: 'Zrušený' }, archived: true },
  ] },
  workshop_terms: { rows: [
    { id: 100, data: { block: 2, workshop: 30, room: 10, capacity: 2 } },
    { id: 101, data: { block: 1, workshop: 31, room: 10, capacity: null } },
    { id: 102, data: { block: 1, workshop: 30, room: 11, capacity: 30 } },
    { id: 103, data: { block: 1, workshop: 32, room: 11 } },
    { id: 104, data: { block: 3, workshop: 31, room: 11 } },
    { id: 105, data: { block: 2, workshop: 31, room: null }, archived: false },
    { id: 106, data: { block: 2, workshop: 31, room: 11 }, archived: true },
  ] },
});

test('Issue #146: L0 buildProgramSchedule – řazení, archivace, obsazenost, bez PII', () => {
  const { entries, days, rooms } = buildProgramSchedule(fixture(), { 100: 2, 102: 7 });
  assert.deepEqual(entries.map((e) => e.termId), [102, 101, 100, 105], 'den → blok → místnost (bez místnosti na konec)');
  assert.deepEqual(days, ['Pátek', 'Sobota']);
  assert.deepEqual(rooms.map((r) => r.code), ['A1', 'B2']);
  const zpev = entries.find((e) => e.termId === 100);
  assert.equal(zpev.roomName, 'Velký sál');
  assert.equal(zpev.roomLocation, 'Přízemí vlevo');
  assert.equal(zpev.time, '9:00');
  assert.deepEqual(zpev.lecturers, ['Jana Lektorová']);
  assert.equal(zpev.techNote, '2× mikrofon');
  assert.equal(zpev.recordingConsent, 'Ano');
  assert.equal(zpev.desiredCapacity, '20');
  assert.equal(zpev.taken, 2);
  assert.equal(zpev.capacity, 2);
  assert.equal(zpev.full, true);
  const bible = entries.find((e) => e.termId === 101);
  assert.equal(bible.capacity, null);
  assert.equal(bible.full, false);
  assert.equal(entries.find((e) => e.termId === 105).roomName, '');
  const raw = JSON.stringify({ entries, rooms });
  assert.ok(!raw.includes('tajny@lektor.cz') && !raw.includes('soukromé') && !raw.includes('interní'), 'žádné kontakty ani interní program');
  assert.deepEqual(buildProgramSchedule({}, {}), { entries: [], days: [], rooms: [] });
});

test('Issue #146: GET /program-schedule – 401 bez přihlášení, čtení pro každého admina, bez PII', async () => {
  const stamp = Date.now();
  const readerEmail = `schedule.reader.${stamp}@test.local`;
  const readerId = Number(db.prepare(`
    INSERT INTO users (email, name, role, status, columns, can_catalogs, access_admin, is_test, created_at)
    VALUES (?, 'Schedule Test', 'admin', 'active', '["first_name"]', 0, 1, 1, datetime('now'))
  `).run(readerEmail).lastInsertRowid);
  const formId = getCurrentEditionFormId();
  const admin = await devLogin('superadmin@test.local');
  const wsName = `Workshop Rozpis ${stamp}`;
  const created = { term: null, workshop: null, room: null, regIds: [] };
  try {
    assert.equal((await api(null, 'GET', `/api/admin/catalogs/program-schedule?formId=${formId}`)).status, 401);

    const blocks = await (await api(admin, 'GET', '/api/admin/catalogs/blocks')).json();
    const block1 = blocks.rows.find((r) => r.data.code === 'BLOK1').id;
    const room = await api(admin, 'POST', '/api/admin/catalogs/rooms/rows', { data: { code: `R${stamp}`, name: `Sál ${stamp}`, location: 'Za kaplí' } });
    assert.equal(room.status, 200);
    created.room = (await room.json()).id;
    const ws = await api(admin, 'POST', '/api/admin/catalogs/workshops/rows', { data: { name: wsName, note: 'projektor + HDMI', recording_consent: 'Ano' } });
    assert.equal(ws.status, 200);
    created.workshop = (await ws.json()).id;
    const term = await api(admin, 'POST', '/api/admin/catalogs/workshop_terms/rows', { data: { block: block1, workshop: created.workshop, room: created.room, capacity: 2 } });
    assert.equal(term.status, 200);
    created.term = (await term.json()).id;
    for (let i = 0; i < 2; i += 1) {
      created.regIds.push(insertRegistration({ first_name: 'Tajne', last_name: `Jmeno${i}`, email: `rozpis.${i}.${stamp}@test.local`, ws_block1: wsName }, { formId }));
    }

    const reader = await devLogin(readerEmail);
    const res = await api(reader, 'GET', `/api/admin/catalogs/program-schedule?formId=${formId}`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.formId, formId);
    const entry = body.entries.find((e) => e.termId === created.term);
    assert.ok(entry, 'rozpis obsahuje nový termín');
    assert.equal(entry.blockCode, 'BLOK1');
    assert.equal(entry.roomName, `Sál ${stamp}`);
    assert.equal(entry.roomLocation, 'Za kaplí');
    assert.equal(entry.techNote, 'projektor + HDMI');
    assert.equal(entry.recordingConsent, 'Ano');
    assert.equal(entry.taken, 2);
    assert.equal(entry.capacity, 2);
    assert.equal(entry.full, true);
    const raw = JSON.stringify(body);
    assert.ok(!raw.includes('Tajne') && !raw.includes('Jmeno') && !raw.includes('@test.local'), 'odpověď nesmí obsahovat PII');
  } finally {
    if (created.term) await api(admin, 'DELETE', `/api/admin/catalogs/workshop_terms/rows/${created.term}`);
    if (created.workshop) await api(admin, 'DELETE', `/api/admin/catalogs/workshops/rows/${created.workshop}`);
    if (created.room) await api(admin, 'DELETE', `/api/admin/catalogs/rooms/rows/${created.room}`);
    for (const id of created.regIds) {
      try { deleteRegistration(id); } catch {}
    }
    db.prepare('DELETE FROM users WHERE id = ?').run(readerId);
  }
});

test('Issue #146: UI – filtry, seskupení, render a karty na dveře (escapované)', () => {
  const { entries } = buildProgramSchedule(fixture(), { 100: 2 });
  assert.deepEqual(filterSchedule(entries, { day: 'Sobota' }).map((e) => e.termId), [100, 105]);
  assert.deepEqual(filterSchedule(entries, { room: 'Bez místnosti' }).map((e) => e.termId), [105]);
  assert.equal(filterSchedule(entries, {}).length, entries.length);

  const byRoom = groupSchedule(entries, 'rooms');
  assert.deepEqual(byRoom.map((g) => g.title), ['A1 – Učebna', 'B2 – Velký sál', 'Bez místnosti']);
  assert.equal(byRoom[1].subtitle, 'Přízemí vlevo');
  const byBlock = groupSchedule(entries, 'blocks');
  assert.deepEqual(byBlock.map((g) => g.key), ['BLOK1', 'BLOK4']);
  assert.equal(byBlock[0].title, 'BLOK1 – Pátek odpoledne');

  assert.deepEqual(formatScheduleOccupancy({ taken: 3, capacity: null }), { text: '3', full: false });
  assert.deepEqual(formatScheduleOccupancy({ taken: 2, capacity: 2, full: true }), { text: '2 / 2', full: true });

  const evil = [{ ...entries[0], workshopName: '<img onerror=x>', techNote: '<b>', roomName: 'S<script>', roomCode: '' }];
  const html = renderScheduleHtml(groupSchedule(evil, 'rooms'), 'rooms');
  assert.ok(!html.includes('<img') && !html.includes('<script>') && html.includes('&lt;img'));
  assert.match(renderScheduleHtml(groupSchedule(entries, 'blocks'), 'blocks'), /catalog-full">PLNO/);
  assert.match(renderScheduleHtml([], 'rooms'), /Žádné termíny/);

  const doors = renderDoorCardsHtml(entries);
  assert.equal((doors.match(/class="ws-door-card"/g) || []).length, 2, 'jedna karta na místnost, bez „Bez místnosti“');
  assert.ok(!doors.includes('mikrofon') && !doors.includes('PLNO'), 'karta na dveře bez techniky a počtů');
});

test('Issue #146: zapojení – trasa před /:catalogId, okno přes openModal/closeModal, tisk a mobilní CSS', () => {
  const routes = read('src/routes/admin/catalogs.routes.js');
  assert.ok(routes.indexOf("'/program-schedule'") > 0 && routes.indexOf("'/program-schedule'") < routes.indexOf("'/:catalogId'"));
  const mod = read('public/js/admin/windows/workshop-logistics.js');
  assert.match(mod, /openModal\(BACKDROP_ID\)/);
  assert.match(mod, /closeModal\(BACKDROP_ID\)/);
  assert.ok(!/\bconfirm\(/.test(mod));
  assert.ok(mod.split('\n').length < 400, 'workshop-logistics.js do 400 řádků');
  assert.ok(read('src/domain/workshop-logistics.js').split('\n').length < 200, 'L0 modul do 200 řádků');
  assert.match(read('public/js/admin.js'), /import '\.\/admin\/windows\/workshop-logistics\.js'/);
  const html = read('public/admin.html');
  assert.match(html, /id="workshopLogisticsBackdrop"/);
  assert.match(html, /onclick="openWorkshopLogisticsWindow\(\)"/);
  const css = read('public/css/win98.css');
  assert.match(css, /@media print \{[\s\S]*body\[data-ws-print\] > \*:not\(#wsLogisticsPrintArea\)/);
  const mobileAt = css.indexOf('/* Rozpis místností (issue #146)');
  assert.ok(mobileAt > css.indexOf('/* Mobile Layout (Issue #82)'), 'mobilní pravidla v sekci Mobile Layout');
});
