import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { db, getCurrentEditionFormId } from '../src/db.js';
import { getCatalogDetail } from '../src/db/repos/catalogs.repo.js';
import { createRow, setRowArchived } from '../src/db/repos/catalog-rows.repo.js';
import { createForm, deleteForm } from '../src/db/repos/forms.repo.js';
import { saveWorkshopDetail } from '../src/services/workshop-detail.service.js';
import {
  WORKSHOP_BOARD_ID,
  withWorkshopBoard,
  buildWorkshopBoardRows,
  filterWorkshopBoardRows,
  sortWorkshopBoardRows,
  renderWorkshopBoardGrid,
  renderWorkshopCardPreviewHtml
} from '../public/js/admin/windows/workshop-board.js';

const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const ACTOR = 'Test (workshop-board)';
const FORM_ID = getCurrentEditionFormId();

function countBegins(fn) {
  const original = db.exec;
  let begins = 0;
  db.exec = function patchedExec(sql, ...rest) {
    if (/^\s*BEGIN IMMEDIATE/i.test(String(sql))) begins++;
    return original.call(this, sql, ...rest);
  };
  try {
    const result = fn();
    return { begins, result };
  } finally {
    delete db.exec;
  }
}
const auditCount = () => db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'catalog_change'").get().n;
const detail = (slug) => getCatalogDetail(slug, { formId: FORM_ID });

// ------------------------------------------------ L0 / frontend helpers ----

const fx = {
  blocks: { rows: [{ id: 1, data: { code: 'BLOK1', day: 'Pátek', part: 'dopoledne' } }, { id: 2, data: { code: 'BLOK2', day: 'Sobota', part: '' } }] },
  lecturers: { rows: [{ id: 11, data: { name: 'Jan' } }, { id: 12, data: { name: 'Eva' } }] },
  workshops: { rows: [
    { id: 21, data: { name: 'Zpěv', lecturers: [11, 12] } },
    { id: 22, data: { name: 'Bible', lecturers: [] } },
    { id: 23, data: { name: 'Nový z portálu', lecturers: [12] } },
    { id: 24, data: { name: 'Starý', lecturers: [] }, archived: '2026-01-01' }
  ] },
  terms: { rows: [
    { id: 31, data: { block: 2, workshop: 21, capacity: 40 } },
    { id: 32, data: { block: 1, workshop: 21, capacity: 25 } },
    { id: 33, data: { block: 1, workshop: 22 } }
  ] }
};

test('Kapacita termínu jako pevný sloupec: hodnota, prázdná u workshopu bez termínu, řazení', () => {
  const rows = buildWorkshopBoardRows(fx);
  assert.deepEqual(rows.map((r) => [r.key, r.capacity]), [['t:33', null], ['t:32', 25], ['t:31', 40], ['w:23', null], ['w:24', null]]);
  assert.deepEqual(sortWorkshopBoardRows(rows, { key: 'capacity', dir: 'desc' }).map((r) => r.key).slice(0, 2), ['t:31', 't:32']);
  // Prázdná kapacita zůstává na konci v obou směrech (jako ostatní tabulky číselníků).
  assert.deepEqual(sortWorkshopBoardRows(rows, { key: 'capacity', dir: 'asc' }).map((r) => r.key).slice(0, 2), ['t:32', 't:31']);
  const zero = buildWorkshopBoardRows({ ...fx, terms: { rows: [{ id: 35, data: { block: 1, workshop: 22, capacity: 0 } }, { id: 36, data: { block: 2, workshop: 22, capacity: '12' } }] } });
  assert.deepEqual(zero.filter((r) => r.termId).map((r) => r.capacity), [0, 12]);

  const table = { innerHTML: '' };
  renderWorkshopBoardGrid(table, { catalogsState: { sorts: new Map(), selectedRowId: null }, details: fx });
  assert.match(table.innerHTML, /<th data-sort-key="block">Blok<\/th><th data-sort-key="capacity">Kapacita<\/th>/);
  assert.match(table.innerHTML, /<td class="catalog-num">40<\/td>/);
});

test('#21: řádek = termín, workshop bez termínu má vlastní řádek, řazení podle bloků', () => {
  const rows = buildWorkshopBoardRows(fx);
  assert.deepEqual(rows.map((r) => r.key), ['t:33', 't:32', 't:31', 'w:23', 'w:24']);
  const zpev = rows.find((r) => r.key === 't:32');
  assert.equal(zpev.lecturers, 'Jan, Eva');
  assert.equal(zpev.block, 'BLOK1 – Pátek dopoledne');
  assert.equal(rows.find((r) => r.key === 'w:23').block, '');
  assert.equal(rows.find((r) => r.key === 'w:24').archived, true);
  // Jediný termín archivovaný → workshop zůstane vidět jako řádek bez termínu, termín jako archivovaný.
  const archivedTerm = buildWorkshopBoardRows({ ...fx, terms: { rows: [{ id: 34, data: { block: 1, workshop: 22 }, archived: '2026-01-01' }] } });
  assert.deepEqual(archivedTerm.filter((r) => r.workshopId === 22).map((r) => [r.key, r.archived]), [['t:34', true], ['w:22', false]]);
});

test('#21: hledání (bez diakritiky), archivované a řazení sloupců', () => {
  const rows = buildWorkshopBoardRows(fx);
  assert.equal(filterWorkshopBoardRows(rows).length, 4);
  assert.equal(filterWorkshopBoardRows(rows, { showArchived: true }).length, 5);
  assert.deepEqual(filterWorkshopBoardRows(rows, { search: 'zpev sobota' }).map((r) => r.key), []);
  assert.deepEqual(filterWorkshopBoardRows(rows, { search: 'sobota' }).map((r) => r.key), ['t:31']);
  assert.deepEqual(filterWorkshopBoardRows(rows, { search: 'EVA' }).map((r) => r.key), ['t:32', 't:31', 'w:23']);
  assert.deepEqual(sortWorkshopBoardRows(rows, { key: 'name', dir: 'asc' }).map((r) => r.name)[0], 'Bible');
  assert.deepEqual(sortWorkshopBoardRows(rows, { key: 'block', dir: 'desc' }).map((r) => r.key).slice(0, 3), ['w:23', 'w:24', 't:31']);
});

test('#21: levý seznam – Workshopy a Termíny nahradí jedna položka, Lektoři a Místnosti zůstanou', () => {
  const list = [
    { id: 1, slug: 'blocks', name: 'Časové bloky', group: 'Program', activeRows: 9 },
    { id: 2, slug: 'lecturers', name: 'Lektoři', group: 'Program', activeRows: 5 },
    { id: 3, slug: 'rooms', name: 'Místnosti', group: 'Program', activeRows: 2 },
    { id: 4, slug: 'workshops', name: 'Workshopy', group: 'Program', activeRows: 7 },
    { id: 5, slug: 'workshop_terms', name: 'Termíny workshopů', group: 'Program', activeRows: 12 },
    { id: 6, slug: 'diets', name: 'Strava', group: 'Služby', activeRows: 3 }
  ];
  const out = withWorkshopBoard(list);
  assert.deepEqual(out.map((c) => c.slug), ['blocks', 'lecturers', 'rooms', 'workshop_board', 'diets']);
  const board = out.find((c) => c.id === WORKSHOP_BOARD_ID);
  assert.equal(board.name, 'Workshopy');
  assert.equal(board.activeRows, 7);
});

test('#28: počet u Workshopů = aktivní workshopy, i když ještě nemají termín', () => {
  const out = withWorkshopBoard([
    { id: 4, slug: 'workshops', name: 'Workshopy', group: 'Program', activeRows: 2 },
    { id: 5, slug: 'workshop_terms', name: 'Termíny workshopů', group: 'Program', activeRows: 0 }
  ]);
  assert.equal(out.find((c) => c.id === WORKSHOP_BOARD_ID).activeRows, 2);
});

test('#21: vizitka v detailu escapuje text a fotku bere z prvního lektora s fotkou', () => {
  const html = renderWorkshopCardPreviewHtml(
    { name: '<b>X</b>', category: 'Testimonies', interaction_rate: 'High', brief_description: 'a<script>' },
    [{ name: 'Jan', photoId: '' }, { name: 'Eva', photoId: 7 }]
  );
  assert.ok(!html.includes('<b>X</b>') && !html.includes('<script>'));
  assert.match(html, /&lt;b&gt;X&lt;\/b&gt;/);
  assert.match(html, /src="\/api\/public\/catalog-attachments\/7"/);
  assert.match(html, /data-lightbox-src="\/api\/public\/catalog-attachments\/7" data-lightbox-name="Jan, Eva"/);
  assert.match(html, /Svědectví/);
  assert.match(html, /Vysoká interakce/);
  assert.match(renderWorkshopCardPreviewHtml({}, []), /Nový workshop/);
});

// ------------------------------------------------ L2 service (DB) ----

test('#21: uložení detailu – nový workshop, nový lektor, nová místnost a termín v jedné tx()', () => {
  const stamp = Date.now();
  const block = detail('blocks').rows.find((r) => !r.archived);
  const { begins, result } = countBegins(() => saveWorkshopDetail(FORM_ID, {
    workshop: { data: { name: `Detail ${stamp}`, brief_description: 'Anotace' } },
    lecturers: [{ data: { name: `Lektor ${stamp}`, stay_duration: 'Celý pobyt' } }],
    room: { data: { code: `R${stamp}`, name: `Sál ${stamp}`, location: 'Přízemí' } },
    term: { block: block.id, capacity: '25' }
  }, ACTOR));
  assert.equal(begins, 1, 'jedna transakce');
  const lecturer = detail('lecturers').rows.find((r) => r.data.name === `Lektor ${stamp}`);
  const room = detail('rooms').rows.find((r) => r.data.code === `R${stamp}`);
  const ws = detail('workshops').rows.find((r) => r.id === result.workshopId);
  const term = detail('workshop_terms').rows.find((r) => r.id === result.termId);
  assert.equal(lecturer.data.stay_duration, 'Celý pobyt');
  assert.equal(room.data.location, 'Přízemí');
  assert.deepEqual(ws.data.lecturers, [lecturer.id]);
  assert.equal(ws.data.brief_description, 'Anotace');
  assert.deepEqual([term.data.block, term.data.workshop, term.data.room, term.data.capacity], [block.id, ws.id, room.id, 25]);

  // Úprava: lektor změní dobu pobytu, místnost se odebere; nezměněný workshop se do auditu nepíše.
  const before = auditCount();
  saveWorkshopDetail(FORM_ID, {
    workshop: { id: ws.id, data: { name: ws.data.name } },
    lecturers: [{ id: lecturer.id, data: { stay_duration: 'Jen sobota' } }],
    room: null,
    term: { id: term.id, block: block.id, capacity: '25' }
  }, ACTOR);
  assert.equal(detail('lecturers').rows.find((r) => r.id === lecturer.id).data.stay_duration, 'Jen sobota');
  assert.equal(detail('workshop_terms').rows.find((r) => r.id === term.id).data.room, null);
  assert.equal(auditCount() - before, 2, 'audit jen u lektora a termínu');
});

test('#21: chyba kdekoli v detailu vrátí celou transakci (nic se neuloží)', () => {
  const stamp = Date.now();
  const lecturersBefore = detail('lecturers').rows.length;
  const workshopsBefore = detail('workshops').rows.length;
  assert.throws(() => saveWorkshopDetail(FORM_ID, {
    workshop: { data: { name: `Rollback ${stamp}` } },
    lecturers: [{ data: { name: `Rollback lektor ${stamp}` } }],
    term: { block: 99999999 }
  }, ACTOR), /neexistuje/);
  assert.equal(detail('lecturers').rows.length, lecturersBefore);
  assert.equal(detail('workshops').rows.length, workshopsBefore);

  const ws = createRow(detail('workshops').id, { name: `Bez bloku ${stamp}` }, ACTOR);
  const block = detail('blocks').rows[0];
  const term = createRow(detail('workshop_terms').id, { block: block.id, workshop: ws.id }, ACTOR);
  assert.throws(() => saveWorkshopDetail(FORM_ID, { workshop: { id: ws.id, data: { name: 'Přejmenováno' } }, term: { id: term.id, block: null } }, ACTOR), /musí mít blok/);
  assert.equal(detail('workshops').rows.find((r) => r.id === ws.id).data.name, `Bez bloku ${stamp}`);
  assert.throws(() => saveWorkshopDetail(FORM_ID, { workshop: { data: {} } }, ACTOR), /Vyplňte/);
  assert.throws(() => saveWorkshopDetail(FORM_ID, {}, ACTOR), /Chybí údaje workshopu/);
});

test('#21: další termín existujícího workshopu, místnost bez bloku a termín cizího workshopu', () => {
  const stamp = Date.now();
  const [b1, b2] = detail('blocks').rows.filter((r) => !r.archived);
  const first = saveWorkshopDetail(FORM_ID, { workshop: { data: { name: `Dva termíny ${stamp}` } }, term: { block: b1.id } }, ACTOR);
  const second = saveWorkshopDetail(FORM_ID, { workshop: { id: first.workshopId, data: {} }, term: { id: null, block: b2.id } }, ACTOR);
  assert.notEqual(second.termId, first.termId);
  assert.equal(detail('workshop_terms').rows.filter((r) => r.data.workshop === first.workshopId).length, 2);

  const roomsBefore = detail('rooms').rows.length;
  assert.throws(() => saveWorkshopDetail(FORM_ID, { workshop: { id: first.workshopId, data: {} }, room: { data: { code: `X${stamp}`, name: `X ${stamp}` } }, term: {} }, ACTOR), /vyberte nejdřív blok/);
  assert.equal(detail('rooms').rows.length, roomsBefore);

  const other = saveWorkshopDetail(FORM_ID, { workshop: { data: { name: `Cizí ${stamp}` } } }, ACTOR);
  assert.throws(() => saveWorkshopDetail(FORM_ID, { workshop: { id: other.workshopId, data: {} }, term: { id: first.termId, block: b1.id } }, ACTOR), /jinému workshopu/);
  assert.equal(detail('workshop_terms').rows.find((r) => r.id === first.termId).data.workshop, first.workshopId);
  setRowArchived(detail('workshop_terms').id, second.termId, true, ACTOR);
});

test('#21: lektor, blok ani workshop z jiného ročníku se nepřijmou', () => {
  const stamp = Date.now();
  let form2Id = null;
  try {
    form2Id = createForm({ slug: `wb-${stamp}`, title: `WB ${stamp}`, cloneCatalogsFrom: FORM_ID, actor: ACTOR });
    const foreignLecturer = detail('lecturers').rows[0];
    const foreignBlock = detail('blocks').rows[0];
    const foreignWorkshop = detail('workshops').rows[0];
    assert.throws(() => saveWorkshopDetail(form2Id, { workshop: { data: { name: `A ${stamp}` } }, lecturers: [{ id: foreignLecturer.id }] }, ACTOR), /nebyl nalezen/);
    assert.throws(() => saveWorkshopDetail(form2Id, { workshop: { data: { name: `B ${stamp}` } }, term: { block: foreignBlock.id } }, ACTOR), /neexistuje/);
    assert.throws(() => saveWorkshopDetail(form2Id, { workshop: { id: foreignWorkshop.id, data: {} } }, ACTOR), /nebyl nalezen/);
    assert.equal(getCatalogDetail('workshops', { formId: form2Id }).rows.filter((r) => String(r.data.name).endsWith(String(stamp))).length, 0);
  } finally {
    if (form2Id) { try { deleteForm(form2Id); } catch { /* úklid */ } }
  }
});

test('#21: API POST /workshop-detail – 400 bez formId, 403 bez canCatalogs', async () => {
  const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
  const stamp = Date.now();
  const mkUser = (email, can) => Number(db.prepare(`INSERT INTO users (email, name, role, status, columns, can_catalogs, access_admin, is_test, created_at)
    VALUES (?, 'WB Test', 'admin', 'active', '["first_name"]', ?, 1, 1, datetime('now'))`).run(email, can ? 1 : 0).lastInsertRowid);
  const login = async (email) => {
    const res = await fetch(`${BASE}/auth/dev/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ email }) });
    assert.equal(res.status, 200);
    return (res.headers.get('set-cookie') || '').split(';')[0];
  };
  const post = (cookie, url) => fetch(`${BASE}${url}`, { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ workshop: { data: { name: `API ${stamp}` } } }) });
  const ids = [mkUser(`wb.reader.${stamp}@test.local`, false), mkUser(`wb.editor.${stamp}@test.local`, true)];
  try {
    const reader = await login(`wb.reader.${stamp}@test.local`);
    const editor = await login(`wb.editor.${stamp}@test.local`);
    assert.equal((await post(reader, `/api/admin/catalogs/workshop-detail?formId=${FORM_ID}`)).status, 403);
    assert.equal((await post(editor, '/api/admin/catalogs/workshop-detail')).status, 400);
    const ok = await post(editor, `/api/admin/catalogs/workshop-detail?formId=${FORM_ID}`);
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).termId, null);
  } finally {
    for (const id of ids) db.prepare('DELETE FROM users WHERE id = ?').run(id);
  }
});

// ------------------------------------------------ Zapojení ----

test('#21: zapojení – route před /:catalogId, toolbar, ikona Rozpisu na ploše, Delete v mřížce', () => {
  const routes = read('src/routes/admin/catalogs.routes.js');
  assert.ok(routes.indexOf("'/workshop-detail', canWrite") > 0 && routes.indexOf("'/workshop-detail'") < routes.indexOf("catalogsRouter.patch('/:catalogId'"));
  const html = read('public/admin.html');
  assert.ok(!html.includes('catalogScheduleBtn'), 'tlačítko Rozpisu z Číselníků pryč');
  assert.match(html, /id="desktopIconSchedule" onclick="openWorkshopLogisticsWindow\(\)" style="display: none;"/);
  assert.match(html, /onclick="newCatalogRow\(\)">➕ Nový záznam/);
  assert.ok(!html.includes('deleteSelectedCatalogRow()'), 'mazání jen klávesou Delete a v dialogu záznamu (#327)');
  assert.match(html, /onclick="openCurrentCatalogColumns\(\)"/);
  assert.match(read('public/js/admin/windows/auth-session.js'), /setVisibleFlex\('desktopIconSchedule', flags\.canCatalogs\)/);
  assert.match(read('public/js/admin/core/keyboard-nav.js'), /w\?\.deleteSelectedCatalogRow\?\.\(\)/);
  const mod = read('public/js/admin/windows/workshop-board.js');
  assert.ok(!/\bconfirm\(/.test(mod));
  for (const f of ['public/js/admin/windows/workshop-board.js', 'public/js/admin/windows/catalogs.js', 'src/services/workshop-detail.service.js']) {
    assert.ok(read(f).split('\n').length < 600, `${f} do 600 řádků`);
  }
});
