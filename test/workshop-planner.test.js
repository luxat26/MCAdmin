// Rozvrh workshopů (issue #317): mapa „kdy kdo může“ a automatické rozvržení termínů.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { db, getCurrentEditionFormId, insertRegistration, deleteRegistration } from '../src/db.js';
import { requireCatalog, listRows } from '../src/db/repos/catalogs.repo.js';
import { createRow, deleteRow, setRowArchived } from '../src/db/repos/catalog-rows.repo.js';
import { invalidateCatalogState } from '../src/services/catalog-options.service.js';
import { getWorkshopPlanData, saveWorkshopPlan } from '../src/services/workshop-plan.service.js';
import {
  parsePreferredBlocks, blocksOutsideStay, buildPlannerModel, emptyDraft, effectivePlan, pruneDraft, toggleDraftCell,
  draftChanges, blockLoads, describeCell, proposeWorkshopPlan, cellKey,
} from '../src/domain/workshop-planner.js';
import { renderPlannerGridHtml, plannerSummary, groupBlocksByDay } from '../public/js/admin/windows/workshop-planner.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const ACTOR = 'Test (workshop-planner)';

const BLOCKS = [
  [1, 'BLOK1', 'Pátek', 'dopoledne 1. část'], [2, 'BLOK2', 'Pátek', 'dopoledne 2. část'], [3, 'BLOK3', 'Pátek', 'odpoledne 1. část'],
  [4, 'BLOK4', 'Pátek', 'odpoledne 2. část'], [5, 'BLOK5', 'Sobota', 'dopoledne'], [6, 'BLOK6', 'Neděle', 'dopoledne 1. část'],
  [7, 'BLOK7', 'Neděle', 'dopoledne 2. část'], [8, 'BLOK8', 'Neděle', 'odpoledne 1. část'], [9, 'BLOK9', 'Neděle', 'odpoledne 2. část'],
].map(([id, code, day, part]) => ({ id, code, day, part, time: '' }));
const SLOTS = [['Pátek dopoledne', 'Friday morning'], ['Pátek odpoledne', 'Friday afternoon'], ['Sobota dopoledne', 'Saturday morning'],
  ['Neděle dopoledne', 'Sunday morning'], ['Neděle odpoledne', 'Sunday afternoon']].map(([value, labelEn]) => ({ value, label: value, labelEn }));
const DAYS = [['2027-03-25', 'Čtvrtek'], ['2027-03-26', 'Pátek'], ['2027-03-27', 'Sobota'], ['2027-03-28', 'Neděle'], ['2027-03-29', 'Pondělí']]
  .map(([date, day]) => ({ date, day }));
const SHORT_STAY = { stayType: 'Na otočku', stayDuration: 'pá 26. 3. 2027 odpoledne – so 27. 3. 2027 večer' };

/** 16 workshopů jako na MC2027: většina chce pátek dopoledne, lektor 1 má dva workshopy, lektor 4 je na otočku. */
function fixture({ terms = [] } = {}) {
  const prefs = ['Pátek dopoledne', 'Pátek dopoledne', 'Pátek dopoledne, Sobota dopoledne', 'Pátek dopoledne', 'Neděle odpoledne', '',
    'Pátek odpoledne', 'Pátek dopoledne, jen po 10:00', 'Sobota dopoledne', 'Neděle dopoledne', 'Pátek dopoledne', 'Pátek dopoledne', '',
    'Friday afternoon', 'Pátek dopoledne', 'Pátek dopoledne'];
  const lecturers = prefs.map((_, i) => ({ id: 100 + i, name: `Lektor ${String.fromCharCode(65 + i)}`, stayType: 'Celý MC', stayDuration: '' }));
  Object.assign(lecturers[3], SHORT_STAY);
  const workshops = prefs.map((p, i) => ({ id: 200 + i, name: `WS ${String(i).padStart(2, '0')}`, lecturers: [i === 15 ? 101 : 100 + i], preferredSlots: p }));
  return buildPlannerModel({ blocks: BLOCKS, workshops, lecturers: lecturers.slice(0, 15), terms, slotOptions: SLOTS, days: DAYS });
}
const rowOf = (model, id) => model.rows.find((r) => r.workshopId === id);
const planOf = (model, added) => {
  const draft = emptyDraft();
  for (const a of added) draft.added.add(cellKey(a.workshopId, a.blockId));
  return effectivePlan(model, draft);
};

// ------------------------------------------------ L0: mapa ----

test('L0: preferované časy → bloky (CS, EN, označení bloku, samotný den), zbytek jako poznámka', () => {
  const ids = (text) => [...parsePreferredBlocks(text, { blocks: BLOCKS, slotOptions: SLOTS }).blockIds].sort((a, b) => a - b);
  assert.deepEqual(ids('Pátek dopoledne'), [1, 2]);
  assert.deepEqual(ids('Friday afternoon, sunday morning'), [3, 4, 6, 7]);
  assert.deepEqual(ids('BLOK5, neděle'), [5, 6, 7, 8, 9]);
  assert.deepEqual(ids(''), []);
  assert.deepEqual(parsePreferredBlocks('Pátek dopoledne, jen po 10:00', { blocks: BLOCKS, slotOptions: SLOTS }).note, 'jen po 10:00');
  assert.equal(parsePreferredBlocks('Sobota odpoledne', { blocks: BLOCKS, slotOptions: SLOTS }).note, 'Sobota odpoledne', 'čas bez bloku zůstane vidět');
});

test('L0: pobyt na otočku vyloučí bloky mimo pobyt, celý MC a nerozpoznaný text nic', () => {
  assert.deepEqual([...blocksOutsideStay(SHORT_STAY, { blocks: BLOCKS, days: DAYS })], [1, 2, 6, 7, 8, 9]);
  assert.equal(blocksOutsideStay({ stayType: 'Celý MC', stayDuration: SHORT_STAY.stayDuration }, { blocks: BLOCKS, days: DAYS }).size, 0);
  assert.equal(blocksOutsideStay({ stayType: 'Na otočku', stayDuration: 'Pátek – Neděle' }, { blocks: BLOCKS, days: DAYS }).size, 0);
  assert.equal(blocksOutsideStay(SHORT_STAY, { blocks: BLOCKS, days: [] }).size, 0, 'bez dat akce bez omezení');
});

test('L0: model – řazení podle lektora, uložené termíny, stav buňky, kolize lektora', () => {
  const model = fixture({ terms: [{ id: 900, blockId: 1, workshopId: 200, taken: 3 }, { id: 901, blockId: 99, workshopId: 201 }] });
  assert.deepEqual(model.rows.slice(0, 3).map((r) => r.name), ['WS 00', 'WS 01', 'WS 15'], 'workshopy lektora B pod sebou');
  assert.equal(model.saved.size, 1, 'termín v neznámém bloku se ignoruje');
  const draft = emptyDraft();
  draft.added.add(cellKey(201, 3));
  const plan = effectivePlan(model, draft);
  const ws15 = rowOf(model, 215);
  assert.deepEqual(describeCell(model, plan, ws15, 3, draft), {
    level: 'unavailable', preferred: false, outsideStay: false, busyWith: ['WS 01'], assigned: false, change: null, taken: 0, locked: false, conflict: false,
  });
  assert.equal(describeCell(model, plan, rowOf(model, 200), 1, draft).locked, true);
  assert.equal(describeCell(model, plan, rowOf(model, 201), 3, draft).change, 'added');
  assert.equal(describeCell(model, plan, rowOf(model, 203), 1, draft).level, 'unavailable', 'mimo pobyt');
  assert.equal(describeCell(model, plan, rowOf(model, 203), 3, draft).level, 'possible');
  assert.equal(describeCell(model, plan, rowOf(model, 200), 2, draft).level, 'preferred');
});

test('L0: koncept – přepnutí, zamčený termín s přihláškami, změny pro API, úklid po znovunačtení', () => {
  const model = fixture({ terms: [{ id: 900, blockId: 1, workshopId: 200, taken: 3 }, { id: 902, blockId: 5, workshopId: 202, taken: 0 }] });
  const draft = emptyDraft();
  assert.equal(toggleDraftCell(model, draft, 200, 1).ok, false);
  assert.match(toggleDraftCell(model, draft, 200, 1).error, /přihlášky \(3\)/);
  assert.equal(toggleDraftCell(model, draft, 202, 5).ok, true);
  toggleDraftCell(model, draft, 202, 2);
  toggleDraftCell(model, draft, 204, 8);
  toggleDraftCell(model, draft, 204, 8);
  assert.deepEqual(draftChanges(model, draft), { add: [{ workshopId: 202, blockId: 2 }], remove: [902] });
  assert.deepEqual([...effectivePlan(model, draft).get(202)], [2]);
  draft.added.add(cellKey(999, 1));
  const pruned = pruneDraft(fixture({ terms: [] }), draft);
  assert.deepEqual([...pruned.added], [cellKey(202, 2)]);
  assert.equal(pruned.removed.size, 0, 'termín, který mezitím zmizel, se z konceptu odebere');
});

// ------------------------------------------------ L0: optimalizace ----

test('L0: automatické rozvržení – preference, pobyt, lektor nikdy 2× zároveň, rovnoměrně, deterministicky', () => {
  const model = fixture({ terms: [{ id: 900, blockId: 1, workshopId: 200, taken: 3 }] });
  const result = proposeWorkshopPlan(model, effectivePlan(model), { repeats: 1 });
  assert.equal(result.added.length, 15, 'všechny kromě už rozvrženého');
  assert.deepEqual(result.unplaced, []);
  assert.ok(!result.added.some((a) => a.workshopId === 200), 'uložený termín zůstává');
  const plan = planOf(model, result.added);
  for (const row of model.rows) {
    assert.equal(plan.get(row.workshopId).size, 1, row.name);
    for (const b of plan.get(row.workshopId)) {
      assert.ok(!row.unavailable.has(b), `${row.name} mimo pobyt`);
      assert.equal(describeCell(model, plan, row, b).conflict, false, `${row.name} kolize`);
      if (row.hasPreferences && [...row.preferred].some((p) => !row.unavailable.has(p))) assert.ok(row.preferred.has(b), `${row.name} v preferovaném čase`);
    }
  }
  const loads = [...blockLoads(model, plan).values()];
  assert.ok(Math.max(...loads) <= 4, `souběh ${loads}`);
  assert.deepEqual(proposeWorkshopPlan(model, effectivePlan(model), { repeats: 1 }), result, 'stejný vstup = stejný návrh');
});

test('L0: automatické rozvržení – limit souběhu, opakování v jiný den, neumístitelné workshopy', () => {
  const model = fixture();
  const capped = proposeWorkshopPlan(model, effectivePlan(model), { repeats: 2, maxPerBlock: 4 });
  const plan = planOf(model, capped.added);
  assert.ok([...blockLoads(model, plan).values()].every((n) => n <= 4));
  assert.equal(capped.added.length + capped.unplaced.reduce((n, u) => n + u.missing, 0), 32);
  const sundayOnly = buildPlannerModel({
    blocks: BLOCKS, slotOptions: SLOTS, days: DAYS,
    lecturers: [{ id: 1, name: 'Eva' }], workshops: [{ id: 1, name: 'Opakovaný', lecturers: [1], preferredSlots: 'Neděle' }],
  });
  const twice = proposeWorkshopPlan(sundayOnly, effectivePlan(sundayOnly), { repeats: 2 }).added.map((a) => a.blockId);
  assert.equal(twice.length, 2);
  assert.ok(twice.every((b) => b >= 6), 'oba termíny v preferované neděli');
  const busyModel = buildPlannerModel({
    blocks: BLOCKS.slice(0, 1), slotOptions: SLOTS, days: DAYS, lecturers: [{ id: 1, name: 'Eva' }],
    workshops: [{ id: 1, name: 'A', lecturers: [1] }, { id: 2, name: 'B', lecturers: [1] }],
  });
  const busy = proposeWorkshopPlan(busyModel, effectivePlan(busyModel));
  assert.equal(busy.added.length, 1);
  assert.deepEqual(busy.unplaced.map((u) => [u.name, u.missing]), [['B', 1]]);
  const full = proposeWorkshopPlan(fixture(), effectivePlan(fixture()), { maxPerBlock: 1 });
  assert.equal(full.added.length, 9, 'víc workshopů než míst');
  assert.equal(full.unplaced.length, 7);
});

// ------------------------------------------------ UI helpery ----

test('UI: mřížka – dny, sloučený lektor, stav buněk, počty termínů, souběh nad limit, escapování', () => {
  const model = fixture({ terms: [{ id: 900, blockId: 1, workshopId: 200, taken: 3 }] });
  model.rows[0].name = 'WS <b>00</b>';
  const draft = emptyDraft();
  draft.added.add(cellKey(201, 1));
  const plan = effectivePlan(model, draft);
  const html = renderPlannerGridHtml(model, plan, draft, { canEdit: true, repeats: 1, maxPerBlock: 1 });
  assert.deepEqual(groupBlocksByDay(BLOCKS).map((d) => [d.day, d.blocks.length]), [['Pátek', 4], ['Sobota', 1], ['Neděle', 4]]);
  assert.match(html, /<th colspan="4" class="ws-plan-day">Pátek<\/th>/);
  assert.match(html, /class="ws-plan-who" rowspan="2">Lektor B/);
  assert.match(html, /WS &lt;b&gt;00&lt;\/b&gt;/);
  assert.match(html, /ws-plan-cell is-preferred is-assigned"><button[^>]*data-plan-w="200" data-plan-b="1"[^>]*>●<small>🔒3<\/small>/);
  assert.match(html, /is-assigned is-added"><button[^>]*data-plan-w="201" data-plan-b="1"[^>]*>◆/);
  assert.match(html, /ws-plan-load is-over">2 \/ 1/);
  assert.match(html, /ws-plan-count is-missing">0×/);
  assert.match(html, /🚗 pá 26\. 3\. 2027 odpoledne – so 27\. 3\. 2027 večer/);
  assert.match(html, /⏱ jen po 10:00/);
  assert.doesNotMatch(html, /disabled/);
  assert.match(renderPlannerGridHtml(model, plan, draft, { canEdit: false }), /disabled/);
  assert.match(renderPlannerGridHtml({ blocks: [], rows: [], saved: new Map() }, new Map(), draft), /Žádné časové bloky/);
  assert.deepEqual(plannerSummary(model, plan, draft, 1), { workshops: 16, missing: 14, preferredAssigned: 2, preferredTotal: 2, conflicts: 0, changes: 1 });
});

test('UI: zapojení – tlačítko v Číselníkách, okno přes openModal, sdílený modul, routy před /:catalogId', () => {
  const html = read('public/admin.html');
  assert.match(html, /id="catalogPlannerBtn" onclick="openCatalogWorkshopPlanner\(\)" style="display: none;"/);
  assert.match(html, /id="workshopPlannerBackdrop"/);
  for (const fn of ['autoPlanWorkshops()', 'saveWorkshopPlanner()', 'discardWorkshopPlanner()', 'closeWorkshopPlanner()']) assert.ok(html.includes(`onclick="${fn}"`), fn);
  const catalogs = read('public/js/admin/windows/catalogs.js');
  assert.match(catalogs, /btn\('catalogPlannerBtn', isBoard\(\) \|\| \['blocks', 'lecturers'\]\.includes\(detail\?\.slug\)\)/);
  assert.match(read('public/js/admin/core/window-manager.js'), /isVisible\('workshopPlannerBackdrop'\)\) return '\/catalogs'/);
  const mod = read('public/js/admin/windows/workshop-planner.js');
  assert.match(mod, /openModal\(BACKDROP_ID\)/);
  assert.ok(!/\bconfirm\(|\bfetch\('\/api/.test(mod));
  assert.match(read('src/server.js'), /'\/js\/shared\/workshop-planner\.js'.*src', 'domain', 'workshop-planner\.js'/);
  const routes = read('src/routes/admin/catalogs.routes.js');
  assert.ok(routes.indexOf("catalogsRouter.post('/workshop-plan', canWrite") > 0);
  assert.ok(routes.indexOf("'/workshop-plan'") < routes.indexOf("catalogsRouter.get('/:catalogId'"));
  for (const f of ['public/js/admin/windows/catalogs.js', 'public/js/admin/windows/workshop-planner.js', 'src/domain/workshop-planner.js', 'src/services/workshop-plan.service.js']) {
    assert.ok(read(f).split('\n').length < 600, `${f} do 600 řádků`);
  }
});

// ------------------------------------------------ Service & API ----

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

/** Dočasný lektor + 2 workshopy v aktuálním ročníku; úklid smaže i jejich termíny a přihlášky. */
function tempProgram(t, stamp) {
  const formId = getCurrentEditionFormId();
  const lecturer = createRow('lecturers', { name: `Plán Lektor ${stamp}` }, ACTOR, { formId });
  const ws = [1, 2].map((i) => createRow('workshops', { name: `Plán WS${i} ${stamp}`, lecturers: [lecturer.id], preferred_slots: 'Pátek dopoledne' }, ACTOR, { formId }));
  const blocks = Object.fromEntries(listRows(requireCatalog('blocks', { formId }).id).map((r) => [r.data.code, r.id]));
  const regs = [];
  t.after(() => {
    for (const id of regs) { try { deleteRegistration(id, ACTOR); } catch {} }
    const termsCatalog = requireCatalog('workshop_terms', { formId });
    for (const term of listRows(termsCatalog.id).filter((r) => ws.some((w) => w.id === Number(r.data.workshop)))) deleteRow(termsCatalog.id, term.id, ACTOR);
    for (const w of ws) deleteRow('workshops', w.id, ACTOR, { formId });
    deleteRow('lecturers', lecturer.id, ACTOR, { formId });
    invalidateCatalogState(formId);
  });
  const termsOf = (workshopId) => listRows(requireCatalog('workshop_terms', { formId }).id).filter((r) => Number(r.data.workshop) === workshopId);
  return { formId, lecturer, ws, blocks, regs, termsOf };
}

test('Service: uložení konceptu v jedné tx() – nový termín, přesun se zachovanou kapacitou, zrušení, obnova archivovaného', (t) => {
  const p = tempProgram(t, Date.now());
  const terms = requireCatalog('workshop_terms', { formId: p.formId });
  const moved = createRow(terms.id, { block: p.blocks.BLOK3, workshop: p.ws[0].id, capacity: 25 }, ACTOR);
  const archived = createRow(terms.id, { block: p.blocks.BLOK6, workshop: p.ws[1].id }, ACTOR);
  setRowArchived(terms.id, archived.id, true, ACTOR);
  const gone = createRow(terms.id, { block: p.blocks.BLOK9, workshop: p.ws[1].id }, ACTOR);
  invalidateCatalogState(p.formId);

  const data = getWorkshopPlanData(p.formId);
  assert.ok(data.workshops.some((w) => w.id === p.ws[0].id && w.preferredSlots === 'Pátek dopoledne'));
  assert.ok(data.terms.some((x) => x.id === moved.id && x.taken === 0) && !data.terms.some((x) => x.id === archived.id));
  assert.ok(data.slotOptions.some((o) => o.value === 'Pátek dopoledne'));

  const { begins, result } = countBegins(() => saveWorkshopPlan(p.formId, {
    add: [{ workshopId: p.ws[0].id, blockId: p.blocks.BLOK1 }, { workshopId: p.ws[1].id, blockId: p.blocks.BLOK6 }, { workshopId: p.ws[1].id, blockId: p.blocks.BLOK2 }],
    remove: [moved.id, gone.id],
  }, ACTOR));
  assert.equal(begins, 1, 'celý koncept v jedné transakci');
  assert.deepEqual(result, { formId: p.formId, added: 1, moved: 2, removed: 0 });
  const ws0 = p.termsOf(p.ws[0].id);
  assert.deepEqual(ws0.map((r) => [r.id, r.data.block, r.data.capacity]), [[moved.id, p.blocks.BLOK1, 25]], 'přesun ponechá kapacitu i ID');
  const ws1 = p.termsOf(p.ws[1].id).filter((r) => !r.archived).map((r) => r.data.block).sort();
  assert.deepEqual(ws1, [p.blocks.BLOK6, p.blocks.BLOK2].sort(), 'archivovaný termín obnoven, zrušený přesunut');

  const removed = saveWorkshopPlan(p.formId, { remove: [moved.id] }, ACTOR);
  assert.equal(removed.removed, 1);
  assert.equal(p.termsOf(p.ws[0].id).length, 0);
  assert.throws(() => saveWorkshopPlan(p.formId, {}, ACTOR), /žádné změny/);
  assert.throws(() => saveWorkshopPlan(p.formId, { add: [{ workshopId: p.ws[0].id, blockId: 999999 }] }, ACTOR), /blok #999999 nebyl nalezen/);
});

test('Service: termín s přihláškami nejde přesunout ani zrušit (409), nic se nezapíše', (t) => {
  const stamp = Date.now();
  const p = tempProgram(t, stamp);
  const terms = requireCatalog('workshop_terms', { formId: p.formId });
  const term = createRow(terms.id, { block: p.blocks.BLOK1, workshop: p.ws[0].id }, ACTOR);
  invalidateCatalogState(p.formId);
  p.regs.push(insertRegistration({ first_name: 'Plán', last_name: 'Test', email: `plan.${stamp}@test.local`, ws_block1: p.ws[0].data.name }, { formId: p.formId }));
  invalidateCatalogState(p.formId);
  assert.equal(getWorkshopPlanData(p.formId).terms.find((x) => x.id === term.id).taken, 1);
  assert.throws(
    () => saveWorkshopPlan(p.formId, { add: [{ workshopId: p.ws[1].id, blockId: p.blocks.BLOK2 }], remove: [term.id] }, ACTOR),
    (err) => err.status === 409 && /přihlášky \(1\)/.test(err.message),
  );
  assert.equal(p.termsOf(p.ws[1].id).length, 0, 'rollback i nového termínu');
  assert.equal(p.termsOf(p.ws[0].id)[0].data.block, p.blocks.BLOK1);
});

test('Service: přesun ponechá místnost, jen když je v novém bloku volná', (t) => {
  const stamp = Date.now();
  const p = tempProgram(t, stamp);
  const rooms = requireCatalog('rooms', { formId: p.formId });
  const terms = requireCatalog('workshop_terms', { formId: p.formId });
  const room = createRow(rooms.id, { code: `PL${stamp}`, name: `Plán místnost ${stamp}` }, ACTOR);
  t.after(() => {
    for (const term of listRows(terms.id).filter((r) => Number(r.data.room) === room.id)) { try { deleteRow(terms.id, term.id, ACTOR); } catch {} }
    try { deleteRow(rooms.id, room.id, ACTOR); } catch {}
    invalidateCatalogState(p.formId);
  });
  const first = createRow(terms.id, { block: p.blocks.BLOK1, workshop: p.ws[0].id, room: room.id, capacity: 12 }, ACTOR);
  const second = createRow(terms.id, { block: p.blocks.BLOK3, workshop: p.ws[1].id, room: room.id }, ACTOR);
  invalidateCatalogState(p.formId);

  const result = saveWorkshopPlan(p.formId, {
    add: [{ workshopId: p.ws[0].id, blockId: p.blocks.BLOK2 }, { workshopId: p.ws[1].id, blockId: p.blocks.BLOK2 }],
    remove: [first.id, second.id],
  }, ACTOR);
  assert.deepEqual(result, { formId: p.formId, added: 0, moved: 2, removed: 0 });
  const [a] = p.termsOf(p.ws[0].id);
  const [b] = p.termsOf(p.ws[1].id);
  assert.deepEqual([a.id, a.data.block, a.data.room, a.data.capacity], [first.id, p.blocks.BLOK2, room.id, 12], 'volná místnost i kapacita zůstanou');
  assert.deepEqual([b.id, b.data.block], [second.id, p.blocks.BLOK2]);
  assert.ok(!b.data.room, 'místnost obsazená v novém bloku se uvolní');

  // Místnost v cílovém bloku drží termín, který stejný koncept ruší → přesouvaný termín ji ponechá.
  const third = createRow(terms.id, { block: p.blocks.BLOK3, workshop: p.ws[1].id, room: room.id }, ACTOR);
  invalidateCatalogState(p.formId);
  const freedResult = saveWorkshopPlan(p.formId, {
    add: [{ workshopId: p.ws[0].id, blockId: p.blocks.BLOK3 }],
    remove: [first.id, third.id],
  }, ACTOR);
  assert.deepEqual(freedResult, { formId: p.formId, added: 0, moved: 1, removed: 1 });
  assert.deepEqual(p.termsOf(p.ws[0].id).map((r) => [r.id, r.data.block, r.data.room]), [[first.id, p.blocks.BLOK3, room.id]]);
  assert.deepEqual(p.termsOf(p.ws[1].id).map((r) => r.id), [second.id]);
});

test('API: /workshop-plan bez přihlášení 401, mutace bez X-Requested-With 403', async () => {
  const url = `${BASE}/api/admin/catalogs/workshop-plan?formId=${getCurrentEditionFormId()}`;
  const body = JSON.stringify({ add: [{ workshopId: 1, blockId: 1 }] });
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body })).status, 401);
  assert.equal((await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })).status, 403);
});

test('API: GET /workshop-plan pro čtenáře, POST jen canCatalogs a s platným formId', async (t) => {
  const stamp = Date.now();
  const p = tempProgram(t, stamp);
  const mkUser = (email, can) => Number(db.prepare(`INSERT INTO users (email, name, role, status, columns, can_catalogs, access_admin, is_test, created_at)
    VALUES (?, 'Plan Test', 'admin', 'active', '["first_name"]', ?, 1, 1, datetime('now'))`).run(email, can ? 1 : 0).lastInsertRowid);
  const login = async (email) => {
    const res = await fetch(`${BASE}/auth/dev/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ email }) });
    assert.equal(res.status, 200);
    return (res.headers.get('set-cookie') || '').split(';')[0];
  };
  const call = (cookie, method, url, body) => fetch(`${BASE}${url}`, { method, headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: body ? JSON.stringify(body) : undefined });
  const ids = [mkUser(`plan.reader.${stamp}@test.local`, false), mkUser(`plan.editor.${stamp}@test.local`, true)];
  t.after(() => { for (const id of ids) db.prepare('DELETE FROM users WHERE id = ?').run(id); });
  const reader = await login(`plan.reader.${stamp}@test.local`);
  const editor = await login(`plan.editor.${stamp}@test.local`);
  const url = `/api/admin/catalogs/workshop-plan?formId=${p.formId}`;
  const body = { add: [{ workshopId: p.ws[0].id, blockId: p.blocks.BLOK2 }] };

  const got = await call(reader, 'GET', url);
  assert.equal(got.status, 200);
  const data = await got.json();
  assert.ok(data.workshops.some((w) => w.id === p.ws[0].id) && Array.isArray(data.days) && Number.isInteger(data.roomCount));
  assert.equal((await call(reader, 'GET', '/api/admin/catalogs/workshop-plan')).status, 400);
  assert.equal((await call(reader, 'POST', url, body)).status, 403);
  assert.equal((await call(editor, 'POST', '/api/admin/catalogs/workshop-plan', body)).status, 400);
  const saved = await call(editor, 'POST', url, body);
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { formId: p.formId, added: 1, moved: 0, removed: 0 });
  const shared = await fetch(`${BASE}/js/shared/workshop-planner.js`);
  assert.equal(shared.status, 200);
  assert.match(await shared.text(), /export function proposeWorkshopPlan/);
});
