// Jmenný rozpis účastníků na workshop (TODOLIST P3): API s právy ke sloupcům a render v okně Rozpis místností.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { db, getCurrentEditionFormId, insertRegistration, deleteRegistration } from '../src/db.js';
import { canSeeRoster, renderRosterHtml } from '../public/js/admin/windows/workshop-logistics.js';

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

const api = (cookie, method, url, body) => fetch(`${BASE}${url}`, {
  method,
  headers: { ...(cookie ? { Cookie: cookie } : {}), 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
  body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
});

function insertUser(email, columns, accessAdmin = 1) {
  return Number(db.prepare(`
    INSERT INTO users (email, name, role, status, columns, can_catalogs, can_print, access_admin, is_test, created_at)
    VALUES (?, 'Roster Test', 'admin', 'active', ?, 0, 1, ?, 1, datetime('now'))
  `).run(email, JSON.stringify(columns), accessAdmin).lastInsertRowid);
}

test('GET /program-roster: jména po termínech jen s právem na jméno, příjmení a sloupec bloku', async () => {
  const stamp = Date.now();
  const formId = getCurrentEditionFormId();
  const userIds = [
    insertUser(`roster.noname.${stamp}@test.local`, ['first_name', 'ws_block1']),
    insertUser(`roster.noblock.${stamp}@test.local`, ['first_name', 'last_name']),
    insertUser(`roster.full.${stamp}@test.local`, ['first_name', 'last_name', 'ws_block1']),
    insertUser(`roster.noadmin.${stamp}@test.local`, ['first_name', 'last_name', 'ws_block1'], 0),
  ];
  const admin = await devLogin('superadmin@test.local');
  const wsName = `Workshop Jmenný ${stamp}`;
  const created = { term: null, workshop: null, regIds: [] };
  try {
    assert.equal((await api(null, 'GET', `/api/admin/catalogs/program-roster?formId=${formId}`)).status, 401);

    const blocks = await (await api(admin, 'GET', '/api/admin/catalogs/blocks')).json();
    const block1 = blocks.rows.find((r) => r.data.code === 'BLOK1').id;
    const ws = await api(admin, 'POST', '/api/admin/catalogs/workshops/rows', { data: { name: wsName } });
    created.workshop = (await ws.json()).id;
    const term = await api(admin, 'POST', '/api/admin/catalogs/workshop_terms/rows', { data: { block: block1, workshop: created.workshop, capacity: 5 } });
    assert.equal(term.status, 200);
    created.term = (await term.json()).id;
    for (const [first, last] of [['Zdeněk', 'Šťastný'], ['Anna', 'Novák'], ['Adam', 'Novák']]) {
      created.regIds.push(insertRegistration({ first_name: first, last_name: last, email: `roster.${last}.${first}.${stamp}@test.local`, ws_block1: wsName }, { formId }));
    }

    const noName = await api(await devLogin(`roster.noname.${stamp}@test.local`), 'GET', `/api/admin/catalogs/program-roster?formId=${formId}`);
    assert.equal(noName.status, 403);
    assert.match((await noName.json()).error, /jméno a příjmení/);

    const noAdmin = await api(await devLogin(`roster.noadmin.${stamp}@test.local`), 'GET', `/api/admin/catalogs/program-roster?formId=${formId}`);
    assert.equal(noAdmin.status, 403, 'bez modulu Administrativa žádná jména');

    const noBlock = await api(await devLogin(`roster.noblock.${stamp}@test.local`), 'GET', `/api/admin/catalogs/program-roster?formId=${formId}`);
    assert.equal(noBlock.status, 200);
    assert.equal((await noBlock.json()).byTermId[created.term], undefined, 'bez práva na ws_block1 žádná jména z bloku 1');

    const full = await api(await devLogin(`roster.full.${stamp}@test.local`), 'GET', `/api/admin/catalogs/program-roster?formId=${formId}`);
    assert.equal(full.status, 200);
    const body = await full.json();
    assert.equal(body.formId, formId);
    assert.deepEqual(body.byTermId[created.term], [
      { firstName: 'Adam', lastName: 'Novák' }, { firstName: 'Anna', lastName: 'Novák' }, { firstName: 'Zdeněk', lastName: 'Šťastný' },
    ]);
    assert.ok(!JSON.stringify(body).includes('@test.local'), 'jen jména, žádné e-maily');

    const schedule = await (await api(admin, 'GET', `/api/admin/catalogs/program-schedule?formId=${formId}`)).json();
    assert.equal(schedule.entries.find((e) => e.termId === created.term)?.taken, 3, 'počet jmen = sloupec Přihlášeno');
  } finally {
    if (created.term) await api(admin, 'DELETE', `/api/admin/catalogs/workshop_terms/rows/${created.term}`);
    if (created.workshop) await api(admin, 'DELETE', `/api/admin/catalogs/workshops/rows/${created.workshop}`);
    for (const id of created.regIds) {
      try { deleteRegistration(id); } catch {}
    }
    for (const id of userIds) db.prepare('DELETE FROM users WHERE id = ?').run(id);
  }
});

test('Jmenný rozpis UI: render escapuje, prázdný termín a viditelnost režimu podle práv', () => {
  const entries = [
    { termId: 1, workshopName: 'Zpěv <b>', blockCode: 'BLOK1', day: 'Pátek', part: 'dopoledne', time: '9:00', roomCode: 'A1', roomName: 'Učebna', lecturers: ['Jana'], capacity: 10, taken: 1 },
    { termId: 2, workshopName: 'Bible', blockCode: 'BLOK2', day: 'Pátek', roomName: '', lecturers: [], capacity: null, taken: 0 },
    { termId: 3, workshopName: 'Skrytý blok', blockCode: 'BLOK3', day: 'Pátek', roomName: '', lecturers: [], capacity: 5, taken: 4 },
  ];
  const html = renderRosterHtml(entries, { 1: [{ firstName: '<img onerror=x>', lastName: 'Nováková' }] });
  assert.ok(!html.includes('<img') && html.includes('&lt;img') && !html.includes('<b>'));
  assert.match(html, /Nováková/);
  assert.match(html, /\(1 \/ 10\)/);
  assert.match(html, /BLOK1 Pátek dopoledne · 9:00 · A1 – Učebna · Jana/);
  assert.match(html, /Zatím nikdo přihlášený/);
  assert.match(html, /Přihlášeno 4, ale tento blok v registracích nevidíte\./);
  assert.match(html, /Skrytý blok <span class="ws-log-group-sub">\(4 \/ 5\)/);
  assert.equal((html.match(/class="ws-log-group ws-roster-card"/g) || []).length, 3);
  assert.match(renderRosterHtml([], {}), /Žádné termíny/);

  assert.equal(canSeeRoster(['first_name', 'last_name'], { accessAdmin: true, canPrint: true }), true);
  assert.equal(canSeeRoster(['first_name', 'last_name'], { accessAdmin: true }), false, 'bez práva Tisk');
  assert.equal(canSeeRoster(['first_name', 'last_name'], { superadmin: true }), true);
  assert.equal(canSeeRoster(['first_name', 'last_name'], { accessAdmin: false }), false);
  assert.equal(canSeeRoster(['first_name'], { accessAdmin: true, canPrint: true }), false);
  assert.equal(canSeeRoster(undefined, undefined), false);

  const routes = read('src/routes/admin/catalogs.routes.js');
  assert.ok(routes.indexOf("'/program-roster'") > 0 && routes.indexOf("'/program-roster'") < routes.indexOf("'/:catalogId'"));
  const signed = renderRosterHtml(entries, { 1: [{ firstName: 'Eva', lastName: 'Malá' }] }, { signature: true });
  assert.equal((signed.match(/class="print-sign-col"/g) || []).length, 2, 'záhlaví + 1 řádek s prázdným podpisem');
  assert.ok(!html.includes('print-sign-col'), 'bez volby žádný sloupec pro podpis');
});
