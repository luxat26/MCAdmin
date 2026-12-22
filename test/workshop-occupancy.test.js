// Obsazenost termínů workshopů podle polí ročníku a ukládání rozvrhu bez kolizí místností (issue #355).
import test from 'node:test';
import assert from 'node:assert/strict';
import { db, insertRegistration, deleteRegistration } from '../src/db.js';
import { FIELDS } from '../src/fields.js';
import { createForm, updateForm, findFormById, deleteForm } from '../src/db/repos/forms.repo.js';
import { createCustomField, deleteCustomField } from '../src/db/repos/custom-fields.repo.js';
import { requireCatalog, listRows, listColumns, createCatalog, createColumn } from '../src/db/repos/catalogs.repo.js';
import { createRow, updateRow, setRowArchived } from '../src/db/repos/catalog-rows.repo.js';
import { createLecturerSubmission, updateLecturerSubmission } from '../src/db/repos/lecturer-portal.repo.js';
import {
  invalidateCatalogState, getCatalogOccupancy, getProgramRowImpact, getProgramRoster, getFieldOptionsMeta,
  checkRegistrationLimits, findCapacityWarnings, setCatalogsLive, isCatalogsLive,
} from '../src/services/catalog-options.service.js';
import { updateRowWithCascade } from '../src/services/catalog-migration.service.js';
import { getWorkshopPlanData, saveWorkshopPlan } from '../src/services/workshop-plan.service.js';
import { saveWorkshopDetail } from '../src/services/workshop-detail.service.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const ACTOR = 'Test (workshop-occupancy)';
const WS_FIELDS = Array.from({ length: 9 }, (_, i) => `ws_block${i + 1}`);
let counter = 0;

/** Samostatný dočasný ročník s dvěma workshopy; úklid smaže vlastní otázky, přihlášky i celý ročník. */
function withEdition(fn) {
  const stamp = `${Date.now()}-${++counter}`;
  const forms = [];
  const customKeys = [];
  const wasLive = isCatalogsLive();
  const newForm = (name) => {
    const id = createForm({ slug: `occ-${name}-${stamp}`, title: `Obsazenost ${name} ${stamp}`, cloneCatalogsFrom: 1, actor: ACTOR });
    forms.push(id);
    return id;
  };
  const cleanup = () => {
    for (const { key, formId } of customKeys) { try { deleteCustomField(key, { formId }); } catch {} }
    for (const id of forms.reverse()) { try { deleteForm(id, { actor: ACTOR }); } catch {} }
    if (isCatalogsLive() !== wasLive) setCatalogsLive(wasLive, ACTOR);
    invalidateCatalogState();
  };
  const run = () => {
    const formId = newForm('a');
    const add = (slug, data) => { const row = createRow(slug, data, ACTOR, { formId }); invalidateCatalogState(formId); return row; };
    const lecturer = add('lecturers', { name: `Lektor ${stamp}` });
    const [ws1, ws2] = [1, 2].map((i) => add('workshops', { name: `WS${i} ${stamp}`, lecturers: [lecturer.id] }));
    const blocks = Object.fromEntries(listRows(requireCatalog('blocks', { formId }).id).map((r) => [r.data.code, r.id]));
    const terms = () => listRows(requireCatalog('workshop_terms', { formId }).id);
    const archive = (slug, id, archived = true) => { setRowArchived(slug, id, archived, ACTOR, { formId }); invalidateCatalogState(formId); };
    let regNo = 0;
    const register = (data, target = formId) => insertRegistration({
      first_name: `Jméno${++regNo}`, last_name: `Příjmení${regNo}`, email: `occ.${regNo}.${stamp}@test.local`, ...data,
    }, { formId: target });
    /** Vlastní otázka napojená na termíny workshopů, založená v ročníku `owner`. */
    const customTermField = (owner) => {
      const column = createColumn('workshop_terms', { label: 'Popisek', type: 'text' }, ACTOR, { formId: owner });
      assert.ok(column);
      const key = createCustomField({ label: `Náhradní workshop ${stamp}`, type: 'select', catalogSource: { catalog: 'workshop_terms' }, formId: owner });
      customKeys.push({ key, formId: owner });
      invalidateCatalogState();
      assert.ok(FIELDS.findIndex((f) => f.key === key) > FIELDS.findIndex((f) => f.key === 'ws_block9'), 'vlastní otázka se počítá až po blocích');
      return key;
    };
    const roster = (columns) => getProgramRoster(formId, columns).byTermId;
    return fn({ formId, stamp, newForm, add, lecturer, ws1, ws2, blocks, terms, archive, register, customTermField, roster, customKeys });
  };
  let result;
  try { result = run(); } catch (err) { cleanup(); throw err; }
  if (result?.then) return result.finally(cleanup);
  cleanup();
  return result;
}

const isConflict = (err) => err.status === 409 && /přihlášky/.test(err.message);

test('#355: vlastní otázka jiného ročníku nevynuluje obsazenost a obsazený termín nejde smazat ani přesunout', () => withEdition((p) => {
  const term = p.add('workshop_terms', { block: p.blocks.BLOK1, workshop: p.ws1.id });
  const free = p.add('workshop_terms', { block: p.blocks.BLOK2, workshop: p.ws2.id });
  p.register({ ws_block1: p.ws1.data.name });
  p.register({ ws_block1: p.ws1.data.name });
  const key = p.customTermField(p.newForm('b'));
  assert.equal(findFormById(p.formId).fieldsConfig[key].deleted, true);

  assert.equal(getCatalogOccupancy('workshop_terms', p.formId)[term.id], 2);
  assert.equal(getCatalogOccupancy('workshop_terms', p.formId)[free.id], 0);
  assert.equal(getWorkshopPlanData(p.formId).terms.find((x) => x.id === term.id).taken, 2);
  assert.throws(() => saveWorkshopPlan(p.formId, { remove: [term.id] }, ACTOR), isConflict);
  assert.throws(() => saveWorkshopPlan(p.formId, { add: [{ workshopId: p.ws1.id, blockId: p.blocks.BLOK3 }], remove: [term.id] }, ACTOR), isConflict);
  assert.equal(p.terms().find((r) => r.id === term.id).data.block, p.blocks.BLOK1);

  // Volný termín jde dál přesunout.
  assert.deepEqual(saveWorkshopPlan(p.formId, { add: [{ workshopId: p.ws2.id, blockId: p.blocks.BLOK4 }], remove: [free.id] }, ACTOR),
    { formId: p.formId, added: 0, moved: 1, removed: 0 });
}));

test('#355: API – POST /workshop-plan na obsazený termín vrátí 409, i když jiný ročník má vlastní otázku na termíny', () => withEdition(async (p) => {
  const login = await fetch(`${BASE}/auth/dev/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ email: 'superadmin@test.local' }) });
  assert.equal(login.status, 200);
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  const api = async (method, url, body) => {
    const res = await fetch(`${BASE}${url}`, { method, headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };
  const formB = p.newForm('b');
  const term = p.add('workshop_terms', { block: p.blocks.BLOK1, workshop: p.ws1.id });
  p.register({ ws_block1: p.ws1.data.name });
  createColumn('workshop_terms', { label: 'Popisek', type: 'text' }, ACTOR, { formId: formB });
  // Založit přes API, aby otázku znal i proces serveru.
  const created = await api('POST', '/api/admin/custom-fields', { label: `API otázka ${p.stamp}`, type: 'select', catalogSource: { catalog: 'workshop_terms' }, formId: formB });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  try {
    const occ = await api('GET', `/api/admin/catalogs/workshop_terms/occupancy?formId=${p.formId}`);
    assert.equal(occ.body.counts[term.id], 1);
    const res = await api('POST', `/api/admin/catalogs/workshop-plan?formId=${p.formId}`, { remove: [term.id] });
    assert.equal(res.status, 409);
    assert.match(res.body.error, /přihlášky \(1\)/);
    assert.ok(p.terms().some((r) => r.id === term.id));
  } finally {
    await api('DELETE', `/api/admin/custom-fields/${created.body.key}?formId=${formB}`);
  }
}));

test('#355: účastník se u termínu počítá jednou, i když na něj ukazují dvě pole; kapacita se počítá v každém poli zvlášť', () => withEdition((p) => {
  setCatalogsLive(true, ACTOR);
  const term = p.add('workshop_terms', { block: p.blocks.BLOK1, workshop: p.ws1.id, capacity: 2 });
  const key = p.customTermField(p.formId);
  const name = p.ws1.data.name;
  const both = p.register({ ws_block1: name, [key]: name });
  p.register({ [key]: name });

  const numbers = () => ({
    occupancy: getCatalogOccupancy('workshop_terms', p.formId)[term.id],
    roster: (p.roster([...WS_FIELDS, key])[term.id] || []).length,
    impact: getProgramRowImpact('workshop_terms', term.id, p.formId).totalAffected,
    offers: ['ws_block1', key].map((k) => offerOf(p, k, name)[0]),
  });
  assert.deepEqual(numbers(), { occupancy: 2, roster: 2, impact: 2, offers: [[1, 2, false], [2, 2, true]] });
  assert.deepEqual(checkRegistrationLimits(p.formId, { ws_block1: name }), {}, 'v bloku je místo volné');
  assert.match(checkRegistrationLimits(p.formId, { [key]: name })[key], /plně obsazený/);
  p.register({ ws_block1: name });
  assert.deepEqual(numbers(), { occupancy: 3, roster: 3, impact: 3, offers: [[2, 2, true], [2, 2, true]] });
  assert.match(checkRegistrationLimits(p.formId, { ws_block1: name }).ws_block1, /plně obsazený/);
  assert.equal(findCapacityWarnings(p.formId, { ws_block1: name }).length, 1);

  // Bez práva na sloupec vlastní otázky se jeho jméno nevydá (ADR-003).
  assert.equal(p.roster(WS_FIELDS)[term.id].length, 2);
  deleteRegistration(both, ACTOR);
  assert.equal(numbers().occupancy, 2);
}));

test('#355: dopad workshopu počítá lidi, ne volby – účastník ve dvou blocích je jeden', () => withEdition((p) => {
  p.add('workshop_terms', { block: p.blocks.BLOK1, workshop: p.ws1.id });
  p.add('workshop_terms', { block: p.blocks.BLOK2, workshop: p.ws1.id });
  p.register({ ws_block1: p.ws1.data.name, ws_block2: p.ws1.data.name });
  p.register({ ws_block2: p.ws1.data.name });
  const impact = getProgramRowImpact('workshops', p.ws1.id, p.formId);
  assert.deepEqual(impact.blocks.map((b) => [b.fieldKey, b.count]), [['ws_block1', 1], ['ws_block2', 2]]);
  assert.equal(impact.totalAffected, 2);
}));

test('#355: starý název workshopu i popisek „Název - Lektor“ se počítají a jména v rozpisu sedí s počtem', () => withEdition((p) => {
  setCatalogsLive(false, ACTOR); // bez kaskády zůstane v přihlášce starý název
  const term = p.add('workshop_terms', { block: p.blocks.BLOK1, workshop: p.ws1.id });
  p.register({ ws_block1: p.ws1.data.name });
  updateRowWithCascade(requireCatalog('workshops', { formId: p.formId }).id, p.ws1.id, { name: `Přejmenovaný ${p.stamp}` }, ACTOR);
  p.register({ ws_block1: `Přejmenovaný ${p.stamp}` });
  p.register({ ws_block1: `Přejmenovaný ${p.stamp} - Někdo Jiný` });
  p.register({ ws_block1: 'Úplně jiný workshop' });
  assert.equal(getCatalogOccupancy('workshop_terms', p.formId)[term.id], 3);
  assert.deepEqual(p.roster(['ws_block1'])[term.id].map((x) => x.lastName), ['Příjmení1', 'Příjmení2', 'Příjmení3']);
  assert.equal(getProgramRowImpact('workshop_terms', term.id, p.formId).totalAffected, 3);
}));

test('#355: volby z pole, které se později vypnulo, odpojilo nebo přepnulo na ruční seznam, termín dál chrání', () => withEdition((p) => {
  const term = p.add('workshop_terms', { block: p.blocks.BLOK1, workshop: p.ws1.id });
  p.register({ ws_block1: p.ws1.data.name });
  for (const override of [{ enabled: false }, { deleted: true, enabled: false }, { optionsSource: 'manual', options: ['Jiné'] }, { catalogSource: null }, { catalogSource: { catalog: 'diets', column: 'name' } }]) {
    updateForm(p.formId, { fieldsConfig: { ws_block1: override } });
    assert.equal(getCatalogOccupancy('workshop_terms', p.formId)[term.id], 1, JSON.stringify(override));
    assert.equal(p.roster(['ws_block1'])[term.id].length, 1, JSON.stringify(override));
    assert.throws(() => saveWorkshopPlan(p.formId, { remove: [term.id] }, ACTOR), isConflict, JSON.stringify(override));
  }
}));

test('#355: vlastní otázka odebraná z ročníku až po vyplnění termín dál chrání', () => withEdition((p) => {
  const term = p.add('workshop_terms', { block: p.blocks.BLOK1, workshop: p.ws1.id });
  const key = p.customTermField(p.formId);
  const other = p.newForm('b');
  updateForm(other, { fieldsConfig: { [key]: { enabled: true } } }); // otázku používá i druhý ročník
  p.customKeys.push({ key, formId: other });
  p.register({ [key]: p.ws1.data.name });
  assert.equal(deleteCustomField(key, { formId: p.formId }).removed, false);
  assert.equal(getCatalogOccupancy('workshop_terms', p.formId)[term.id], 1);
  assert.throws(() => saveWorkshopPlan(p.formId, { remove: [term.id] }, ACTOR), isConflict);
}));

/** Nabídka pole ve veřejném formuláři: [obsazeno, kapacita, PLNO] pro každou položku s danou hodnotou. */
function offerOf(p, key, value) {
  return getFieldOptionsMeta(p.formId, FIELDS.find((f) => f.key === key)).filter((o) => o.value === value).map((o) => [o.taken, o.capacity, o.full]);
}

test('#355: odpověď ve vlastní otázce nezabírá místo v bloku ani naopak, i když má workshop jediný termín', () => withEdition((p) => {
  setCatalogsLive(true, ACTOR);
  const name = p.ws1.data.name;
  const term = p.add('workshop_terms', { block: p.blocks.BLOK1, workshop: p.ws1.id, capacity: 1 });
  p.add('workshop_terms', { block: p.blocks.BLOK1, workshop: p.ws2.id });
  const key = p.customTermField(p.formId);
  const assertFree = (field, message) => {
    assert.deepEqual(offerOf(p, field, name), [[0, 1, false]], message);
    assert.deepEqual(checkRegistrationLimits(p.formId, { [field]: name }), {}, message);
    assert.deepEqual(findCapacityWarnings(p.formId, { [field]: name }), [], message);
  };

  // V bloku má jiný workshop, W1 jen jako odpověď na otázku. Termín je chráněný, místo v bloku volné.
  const answered = p.register({ ws_block1: p.ws2.data.name, [key]: name });
  assert.equal(getCatalogOccupancy('workshop_terms', p.formId)[term.id], 1);
  assertFree('ws_block1', 'jediný termín');

  // Archivace nesouvisejícího termínu téhož workshopu na tom nic nemění.
  const second = p.add('workshop_terms', { block: p.blocks.BLOK2, workshop: p.ws1.id, capacity: 1 });
  assertFree('ws_block1', 'dva termíny');
  p.archive('workshop_terms', second.id);
  assertFree('ws_block1', 'po archivaci druhého');

  // Plný blok nezavře otázku.
  deleteRegistration(answered, ACTOR);
  p.register({ ws_block1: name });
  assert.deepEqual(offerOf(p, 'ws_block1', name), [[1, 1, true]]);
  assertFree(key, 'plný blok');
}));

test('#355: volba bez určeného bloku nezabírá místo ve více termínech a nabídka sedí s kontrolou', () => withEdition((p) => {
  setCatalogsLive(true, ACTOR);
  const name = p.ws1.data.name;
  const first = p.add('workshop_terms', { block: p.blocks.BLOK1, workshop: p.ws1.id, capacity: 1 });
  const second = p.add('workshop_terms', { block: p.blocks.BLOK2, workshop: p.ws1.id, capacity: 1 });
  const key = p.customTermField(p.formId);

  // BLOK1 je plný, vlastní otázku zatím nikdo nevyplnil: jde odeslat i podle nabídky.
  const blockReg = p.register({ ws_block1: name });
  assert.deepEqual(offerOf(p, 'ws_block1', name), [[1, 1, true]]);
  assert.deepEqual(offerOf(p, key, name), [[0, 1, false], [0, 1, false]]);
  assert.deepEqual(checkRegistrationLimits(p.formId, { [key]: name }), {});
  assert.deepEqual(findCapacityWarnings(p.formId, { [key]: name }), []);

  // Volba ve vlastní otázce chrání oba termíny, ale místo v blocích nezabere.
  deleteRegistration(blockReg, ACTOR);
  p.register({ [key]: name });
  const occupancy = getCatalogOccupancy('workshop_terms', p.formId);
  assert.deepEqual([occupancy[first.id], occupancy[second.id]], [1, 1]);
  for (const block of ['ws_block1', 'ws_block2']) {
    assert.deepEqual(offerOf(p, block, name), [[0, 1, false]], block);
    assert.deepEqual(checkRegistrationLimits(p.formId, { [block]: name }), {}, block);
  }
  assert.deepEqual(offerOf(p, key, name), [[1, 1, true], [1, 1, true]]);
  assert.match(checkRegistrationLimits(p.formId, { [key]: name })[key], /plně obsazený/);

  // Stejně nazvané položky mají v nabídce kapacitu termínu, podle kterého rozhoduje kontrola.
  updateRow('workshop_terms', second.id, { capacity: 5 }, ACTOR, { formId: p.formId });
  invalidateCatalogState(p.formId);
  assert.deepEqual(offerOf(p, key, name), [[1, 1, true], [1, 1, true]]);

  // Archivovaný první termín: nabídka i kontrola berou druhý.
  p.archive('workshop_terms', first.id);
  assert.deepEqual(offerOf(p, key, name), [[1, 5, false]]);
  assert.deepEqual(checkRegistrationLimits(p.formId, { [key]: name }), {});
}));

test('#355: volba z otázky, kterou ročník nenabízí, chrání termín, ale nezabírá kapacitu', () => withEdition((p) => {
  setCatalogsLive(true, ACTOR);
  const name = p.ws1.data.name;
  const term = p.add('workshop_terms', { block: p.blocks.BLOK1, workshop: p.ws1.id, capacity: 1 });
  const key = p.customTermField(p.formId);
  const other = p.newForm('b');
  updateForm(other, { fieldsConfig: { [key]: { enabled: true } } });
  p.customKeys.push({ key, formId: other });
  p.register({ [key]: name });
  assert.deepEqual(offerOf(p, 'ws_block1', name), [[0, 1, false]], 'ani nabízená otázka místo v bloku nezabírá');
  assert.equal(deleteCustomField(key, { formId: p.formId }).removed, false);

  const { fieldsConfig } = findFormById(p.formId);
  assert.equal(getCatalogOccupancy('workshop_terms', p.formId)[term.id], 1);
  assert.throws(() => saveWorkshopPlan(p.formId, { remove: [term.id] }, ACTOR), isConflict);
  assert.deepEqual(offerOf(p, 'ws_block1', name), [[0, 1, false]]);
  assert.deepEqual(checkRegistrationLimits(p.formId, { ws_block1: name }, fieldsConfig), {});
  assert.deepEqual(findCapacityWarnings(p.formId, { ws_block1: name }, null, fieldsConfig), []);

  // Vypnutý blok: admin je při přiřazení nad kapacitu varovaný dál.
  p.register({ ws_block1: name });
  updateForm(p.formId, { fieldsConfig: { ...fieldsConfig, ws_block1: { enabled: false } } });
  assert.equal(findCapacityWarnings(p.formId, { ws_block1: name }, null, findFormById(p.formId).fieldsConfig).length, 1);
}));

test('#355: „A - B“ se nepočítá k workshopu „A“, když „A - B“ je jiný existující workshop', () => withEdition((p) => {
  const term = p.add('workshop_terms', { block: p.blocks.BLOK1, workshop: p.ws1.id });
  const longName = `${p.ws1.data.name} - Pokročilí`;
  p.register({ ws_block1: longName });
  assert.equal(getCatalogOccupancy('workshop_terms', p.formId)[term.id], 1, 'dokud takový workshop není, jde o popisek s lektorem');
  const long = p.add('workshops', { name: longName, lecturers: [p.lecturer.id] });
  p.add('workshop_terms', { block: p.blocks.BLOK2, workshop: long.id });
  assert.equal(getCatalogOccupancy('workshop_terms', p.formId)[term.id], 0);
  assert.equal(getProgramRowImpact('workshop_terms', term.id, p.formId).totalAffected, 0);
  assert.equal(p.roster(['ws_block1'])[term.id], undefined);
}));

test('#355: pole přepnuté v ročníku na jiný blok chrání původní i nový termín', () => withEdition((p) => {
  const original = p.add('workshop_terms', { block: p.blocks.BLOK1, workshop: p.ws1.id });
  const current = p.add('workshop_terms', { block: p.blocks.BLOK2, workshop: p.ws2.id });
  p.register({ ws_block1: p.ws1.data.name });
  updateForm(p.formId, { fieldsConfig: { ws_block1: { catalogSource: { catalog: 'workshop_terms', filter: { block: 'BLOK2' } } } } });
  p.register({ ws_block1: p.ws2.data.name });
  const occupancy = getCatalogOccupancy('workshop_terms', p.formId);
  assert.deepEqual([occupancy[original.id], occupancy[current.id]], [1, 1]);
  assert.equal(p.roster(['ws_block1'])[original.id].length, 1);
  assert.equal(getProgramRowImpact('workshop_terms', original.id, p.formId).totalAffected, 1);
  for (const id of [original.id, current.id]) assert.throws(() => saveWorkshopPlan(p.formId, { remove: [id] }, ACTOR), isConflict);
}));

test('#355: přesun do bloku s archivovaným termínem téhož workshopu zachová kapacitu i místnost přesouvaného', () => withEdition((p) => {
  const room = p.add('rooms', { code: 'OCC4', name: 'Obsazenost sál 4' });
  const archived = p.add('workshop_terms', { block: p.blocks.BLOK2, workshop: p.ws1.id, capacity: 5 });
  p.archive('workshop_terms', archived.id);
  const moved = p.add('workshop_terms', { block: p.blocks.BLOK1, workshop: p.ws1.id, room: room.id, capacity: 20 });
  assert.deepEqual(saveWorkshopPlan(p.formId, { add: [{ workshopId: p.ws1.id, blockId: p.blocks.BLOK2 }], remove: [moved.id] }, ACTOR),
    { formId: p.formId, added: 0, moved: 1, removed: 0 });
  assert.deepEqual(p.terms().map((r) => [r.id, r.archived, r.data.block, r.data.room, r.data.capacity]), [[moved.id, false, p.blocks.BLOK2, room.id, 20]]);

  // Přibývá-li i blok bez archivovaného termínu, přesune se rušený termín tam a archivovaný se obnoví.
  const third = p.add('workshop_terms', { block: p.blocks.BLOK3, workshop: p.ws1.id, capacity: 7 });
  p.archive('workshop_terms', third.id);
  const add = [p.blocks.BLOK3, p.blocks.BLOK4].map((blockId) => ({ workshopId: p.ws1.id, blockId }));
  assert.deepEqual(saveWorkshopPlan(p.formId, { add, remove: [moved.id] }, ACTOR), { formId: p.formId, added: 1, moved: 1, removed: 0 });
  assert.deepEqual(p.terms().map((r) => [r.id, r.archived, r.data.block, r.data.capacity]), [[moved.id, false, p.blocks.BLOK4, 20], [third.id, false, p.blocks.BLOK3, 7]]);
}));

test('#355: na archivovaný termín v cílovém bloku odkazuje vlastní číselník: přesun projde a termín se obnoví', () => withEdition((p) => {
  const archived = p.add('workshop_terms', { block: p.blocks.BLOK2, workshop: p.ws1.id, capacity: 5 });
  const { id: linksId } = createCatalog({ name: `Odkazy ${p.stamp}` }, ACTOR, { formId: p.formId });
  createColumn(linksId, { label: 'Termín', type: 'link', linkCatalogId: requireCatalog('workshop_terms', { formId: p.formId }).id }, ACTOR);
  const linkColumn = listColumns(linksId).find((c) => c.type === 'link');
  p.add(linksId, { name: 'Odkaz', [linkColumn.key]: archived.id });
  p.archive('workshop_terms', archived.id);
  const moved = p.add('workshop_terms', { block: p.blocks.BLOK1, workshop: p.ws1.id, capacity: 20 });
  assert.deepEqual(saveWorkshopPlan(p.formId, { add: [{ workshopId: p.ws1.id, blockId: p.blocks.BLOK2 }], remove: [moved.id] }, ACTOR),
    { formId: p.formId, added: 1, moved: 0, removed: 1 });
  assert.deepEqual(p.terms().map((r) => [r.id, r.archived, r.data.block, r.data.capacity]), [[archived.id, false, p.blocks.BLOK2, 5]]);
}));

test('#355: pole napojené na termíny jen v nastavení ročníku se počítá taky', () => withEdition((p) => {
  const term = p.add('workshop_terms', { block: p.blocks.BLOK1, workshop: p.ws1.id });
  const field = FIELDS.find((f) => f.key === 'referral');
  assert.ok(field && !field.catalogSource);
  updateForm(p.formId, { fieldsConfig: { referral: { catalogSource: { catalog: 'workshop_terms', filter: { block: 'BLOK1' } } } } });
  p.register({ referral: p.ws1.data.name });
  assert.equal(getCatalogOccupancy('workshop_terms', p.formId)[term.id], 1);
  assert.equal(getProgramRowImpact('workshop_terms', term.id, p.formId).totalAffected, 1);
}));

test('#355: duplicitní nový termín v rozvrhu vznikne jednou', () => withEdition((p) => {
  const item = { workshopId: p.ws1.id, blockId: p.blocks.BLOK1 };
  assert.deepEqual(saveWorkshopPlan(p.formId, { add: [item, { workshopId: String(p.ws1.id), blockId: p.blocks.BLOK1 }] }, ACTOR),
    { formId: p.formId, added: 1, moved: 0, removed: 0 });
  assert.equal(p.terms().length, 1);

  p.archive('workshop_terms', p.terms()[0].id);
  assert.equal(saveWorkshopPlan(p.formId, { add: [item, item] }, ACTOR).added, 1, 'i obnova archivovaného');
  assert.deepEqual(p.terms().map((r) => r.archived), [false]);
}));

test('#355: obnovený archivovaný termín nevrátí workshop do obsazené místnosti, volnou si ponechá', () => withEdition((p) => {
  const room = p.add('rooms', { code: 'OCC1', name: 'Obsazenost sál' });
  const archived = p.add('workshop_terms', { block: p.blocks.BLOK1, workshop: p.ws1.id, room: room.id, capacity: 9 });
  p.archive('workshop_terms', archived.id);
  const revive = { add: [{ workshopId: p.ws1.id, blockId: p.blocks.BLOK1 }] };
  const state = (id) => { const r = p.terms().find((x) => x.id === id); return r && [r.archived, r.data.block, r.data.room ?? null, r.data.capacity]; };

  // Volná místnost: zůstane.
  assert.equal(saveWorkshopPlan(p.formId, revive, ACTOR).added, 1);
  assert.deepEqual(state(archived.id), [false, p.blocks.BLOK1, room.id, 9]);

  // Místnost mezitím dostal jiný workshop ve stejném bloku: obnovený termín je bez místnosti.
  p.archive('workshop_terms', archived.id);
  const holder = p.add('workshop_terms', { block: p.blocks.BLOK1, workshop: p.ws2.id, room: room.id });
  assert.equal(saveWorkshopPlan(p.formId, revive, ACTOR).added, 1);
  assert.deepEqual(state(archived.id), [false, p.blocks.BLOK1, null, 9]);
  assert.equal(state(holder.id)[2], room.id);

  // Místnost drží termín, který stejný koncept ruší: obnovený si ji ponechá.
  p.archive('workshop_terms', archived.id);
  updateRow('workshop_terms', archived.id, { room: room.id }, ACTOR, { formId: p.formId });
  assert.deepEqual(saveWorkshopPlan(p.formId, { ...revive, remove: [holder.id] }, ACTOR), { formId: p.formId, added: 1, moved: 0, removed: 1 });
  assert.deepEqual(state(archived.id), [false, p.blocks.BLOK1, room.id, 9]);
  assert.equal(state(holder.id), undefined);
}));

test('#355: přesun volného termínu a obnova archivovaného do téhož bloku a místnosti neskončí kolizí v žádném pořadí', () => {
  for (const reverse of [false, true]) {
    withEdition((p) => {
      const room = p.add('rooms', { code: 'OCC2', name: 'Obsazenost sál 2' });
      const archived = p.add('workshop_terms', { block: p.blocks.BLOK2, workshop: p.ws1.id, room: room.id });
      p.archive('workshop_terms', archived.id);
      const moved = p.add('workshop_terms', { block: p.blocks.BLOK1, workshop: p.ws2.id, room: room.id });
      const add = [{ workshopId: p.ws1.id, blockId: p.blocks.BLOK2 }, { workshopId: p.ws2.id, blockId: p.blocks.BLOK2 }];
      const result = saveWorkshopPlan(p.formId, { add: reverse ? add.reverse() : add, remove: [moved.id] }, ACTOR);
      assert.deepEqual(result, { formId: p.formId, added: 1, moved: 1, removed: 0 });
      const inRoom = p.terms().filter((r) => !r.archived && r.data.block === p.blocks.BLOK2 && r.data.room === room.id);
      assert.equal(inRoom.length, 1, 'v místnosti a bloku jen jeden workshop');
      assert.equal(p.terms().filter((r) => !r.archived).length, 2);
    });
  }
});

test('#355: uložení rozvrhu i detailu workshopu samo zneplatní cache číselníků', () => withEdition((p) => {
  const name = p.ws1.data.name;
  p.register({ ws_block1: name });
  assert.deepEqual(getCatalogOccupancy('workshop_terms', p.formId), {});
  saveWorkshopPlan(p.formId, { add: [{ workshopId: p.ws1.id, blockId: p.blocks.BLOK1 }] }, ACTOR);
  const [term] = p.terms();
  assert.equal(getCatalogOccupancy('workshop_terms', p.formId)[term.id], 1);

  const saved = saveWorkshopDetail(p.formId, { workshop: { id: p.ws2.id, data: {} }, term: { block: p.blocks.BLOK2 } }, ACTOR);
  assert.equal(getCatalogOccupancy('workshop_terms', p.formId)[saved.termId], 0);
}));

test('#355: nový odkaz na archivovaného lektora, blok nebo místnost se nepřijme, dosavadní zůstane upravitelný', () => withEdition((p) => {
  const { formId } = p;
  const refused = (err) => err.status === 400 && /archivovaný záznam/.test(err.message);
  const room = p.add('rooms', { code: 'OCC3', name: 'Obsazenost sál 3' });
  const second = p.add('lecturers', { name: `Druhý ${p.stamp}` });
  const term = p.add('workshop_terms', { block: p.blocks.BLOK1, workshop: p.ws1.id, room: room.id });
  p.archive('lecturers', p.lecturer.id);
  p.archive('blocks', p.blocks.BLOK1);
  p.archive('rooms', room.id);

  assert.throws(() => createRow('workshops', { name: `Nový ${p.stamp}`, lecturers: [p.lecturer.id] }, ACTOR, { formId }), refused);
  assert.throws(() => createRow('workshop_terms', { block: p.blocks.BLOK1, workshop: p.ws2.id }, ACTOR, { formId }), refused);
  assert.throws(() => createRow('workshop_terms', { block: p.blocks.BLOK2, workshop: p.ws2.id, room: room.id }, ACTOR, { formId }), refused);
  const other = p.add('workshop_terms', { block: p.blocks.BLOK2, workshop: p.ws2.id });
  assert.throws(() => updateRow('workshop_terms', other.id, { room: room.id }, ACTOR, { formId }), refused);
  assert.throws(() => updateRow('workshop_terms', other.id, { block: p.blocks.BLOK1 }, ACTOR, { formId }), refused);
  assert.throws(() => saveWorkshopDetail(formId, { workshop: { data: { name: `Detail ${p.stamp}` } }, lecturers: [{ id: p.lecturer.id }] }, ACTOR), refused);
  assert.throws(() => saveWorkshopDetail(formId, { workshop: { id: p.ws2.id, data: {} }, lecturers: [{ id: p.lecturer.id }], term: { id: other.id, block: p.blocks.BLOK1 } }, ACTOR), refused);

  // Workshop s odkazy archivovanými později: ostatní pole jdou měnit, přidat aktivního lektora také.
  const saved = saveWorkshopDetail(formId, {
    workshop: { id: p.ws1.id, data: { brief_description: 'Nový popis' } },
    lecturers: [{ id: p.lecturer.id }, { id: second.id }], room: { id: room.id }, term: { id: term.id, block: p.blocks.BLOK1, capacity: 7 },
  }, ACTOR);
  assert.equal(saved.termId, term.id);
  assert.deepEqual(p.terms().find((r) => r.id === term.id).data.capacity, 7);
  const ws = listRows(requireCatalog('workshops', { formId }).id).find((r) => r.id === p.ws1.id);
  assert.deepEqual([ws.data.brief_description, ws.data.lecturers], ['Nový popis', [p.lecturer.id, second.id]]);
}));

test('#355: archivovaný lektor si přes portál dál založí i přidá vlastní workshop', () => withEdition((p) => {
  p.archive('lecturers', p.lecturer.id);
  const sub = createLecturerSubmission({
    email: `occ.lektor.${p.stamp}@test.local`, formId: p.formId, lecturer: { name: p.lecturer.data.name }, workshops: [{ name: `Portál 1 ${p.stamp}` }], actor: ACTOR,
  });
  assert.equal(sub.lecturer.id, p.lecturer.id);
  assert.deepEqual(sub.workshops[0].data.lecturers, [p.lecturer.id]);
  const updated = updateLecturerSubmission({ formId: p.formId, lecturerRowId: p.lecturer.id, workshops: [{ name: `Portál 2 ${p.stamp}` }], actor: ACTOR });
  assert.deepEqual(updated.workshops[0].data.lecturers, [p.lecturer.id]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM lecturer_accounts WHERE lecturer_row_id = ?').get(p.lecturer.id).n, 1);
}));
