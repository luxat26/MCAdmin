// #459: Ochrana obsazených termínů workshopů v detailu a při mazání + kontrola místnosti při obnovení.
import test from 'node:test';
import assert from 'node:assert/strict';
import { insertRegistration } from '../src/db.js';
import { createForm, deleteForm } from '../src/db/repos/forms.repo.js';
import { requireCatalog, listRows } from '../src/db/repos/catalogs.repo.js';
import { createRow, setRowArchived } from '../src/db/repos/catalog-rows.repo.js';
import { invalidateCatalogState } from '../src/services/catalog-options.service.js';
import { saveWorkshopDetail } from '../src/services/workshop-detail.service.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const ACTOR = 'Test (workshop-term-guards)';
let counter = 0;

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
  headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
  body: method === 'GET' || method === 'DELETE' ? undefined : JSON.stringify(body ?? {}),
});

async function withEdition(fn) {
  const stamp = `${Date.now()}-${++counter}`;
  const formId = createForm({ slug: `guard459-${stamp}`, title: `Guards ${stamp}`, cloneCatalogsFrom: 1, actor: ACTOR });
  try {
    const add = (slug, data) => {
      const row = createRow(slug, data, ACTOR, { formId });
      invalidateCatalogState(formId);
      return row;
    };
    const blocks = Object.fromEntries(listRows(requireCatalog('blocks', { formId }).id).map((r) => [r.data.code, r.id]));
    const roomsCatalog = requireCatalog('rooms', { formId });
    const termsCatalog = requireCatalog('workshop_terms', { formId });
    const workshopsCatalog = requireCatalog('workshops', { formId });
    const room1 = add('rooms', { code: `M1-${stamp}`, name: `Místnost 1 ${stamp}` });
    const room2 = add('rooms', { code: `M2-${stamp}`, name: `Místnost 2 ${stamp}` });
    const ws1 = add('workshops', { name: `WS1 ${stamp}` });
    const ws2 = add('workshops', { name: `WS2 ${stamp}` });
    const ws3 = add('workshops', { name: `WS3 ${stamp}` });
    const getTerm = (id) => listRows(termsCatalog.id).find((r) => r.id === id);
    const getWorkshop = (id) => listRows(workshopsCatalog.id).find((r) => r.id === id);
    let regNo = 0;
    const register = (data) => insertRegistration({
      first_name: `Jméno${++regNo}`, last_name: `Příjmení${regNo}`, email: `g459.${regNo}.${stamp}@test.local`, ...data,
    }, { formId });
    await fn({ formId, stamp, add, blocks, roomsCatalog, termsCatalog, workshopsCatalog, room1, room2, ws1, ws2, ws3, getTerm, getWorkshop, register });
  } finally {
    deleteForm(formId, { actor: ACTOR });
    invalidateCatalogState(formId);
  }
}

test('#459: obsazený termín nejde přesunout v saveWorkshopDetail ani přes API a celá transakce se vrátí', () => withEdition(async (p) => {
  const term = p.add('workshop_terms', { block: p.blocks.BLOK1, workshop: p.ws1.id, room: p.room1.id, capacity: 20 });
  p.register({ ws_block1: p.ws1.data.name });
  p.register({ ws_block1: p.ws1.data.name });
  invalidateCatalogState(p.formId);

  // Přímé volání služby: 409 s počtem (2) + rollback názvu workshopu
  assert.throws(
    () => saveWorkshopDetail(p.formId, {
      workshop: { id: p.ws1.id, data: { name: `Přejmenováno ${p.stamp}` } },
      term: { id: term.id, block: p.blocks.BLOK2, capacity: 20 },
    }, ACTOR),
    (err) => err.status === 409 && /přihlášky/.test(err.message) && err.message.includes('2'),
  );
  assert.equal(p.getTerm(term.id).data.block, p.blocks.BLOK1, 'blok nesmí být změněn');
  assert.equal(p.getWorkshop(p.ws1.id).data.name, p.ws1.data.name, 'souběžné přejmenování workshopu se musí vrátit (rollback)');

  // HTTP POST /api/admin/catalogs/workshop-detail
  const admin = await devLogin('superadmin@test.local');
  const res = await api(admin, 'POST', `/api/admin/catalogs/workshop-detail?formId=${p.formId}`, {
    formId: p.formId,
    workshop: { id: p.ws1.id, data: { name: `Přejmenováno HTTP ${p.stamp}` } },
    term: { id: term.id, block: p.blocks.BLOK2, capacity: 20 },
  });
  const body = await res.json();
  assert.equal(res.status, 409, JSON.stringify(body));
  assert.match(body.error, /2/);
  assert.equal(p.getTerm(term.id).data.block, p.blocks.BLOK1);
  assert.equal(p.getWorkshop(p.ws1.id).data.name, p.ws1.data.name);
}));

test('#459: PATCH obsazeného termínu odmítne změnu bloku/workshopu (409), ale povolí místnost, kapacitu i název workshopu', () => withEdition(async (p) => {
  const term = p.add('workshop_terms', { block: p.blocks.BLOK1, workshop: p.ws1.id, room: p.room1.id, capacity: 15 });
  p.register({ ws_block1: p.ws1.data.name });
  invalidateCatalogState(p.formId);
  const admin = await devLogin('superadmin@test.local');

  const moveBlock = await api(admin, 'PATCH', `/api/admin/catalogs/${p.termsCatalog.id}/rows/${term.id}?formId=${p.formId}`, {
    data: { block: p.blocks.BLOK2 },
  });
  assert.equal(moveBlock.status, 409);
  assert.match((await moveBlock.json()).error, /1/);
  assert.equal(p.getTerm(term.id).data.block, p.blocks.BLOK1);

  const changeWs = await api(admin, 'PATCH', `/api/admin/catalogs/${p.termsCatalog.id}/rows/${term.id}?formId=${p.formId}`, {
    data: { workshop: p.ws2.id },
  });
  assert.equal(changeWs.status, 409);
  assert.match((await changeWs.json()).error, /1/);
  assert.equal(p.getTerm(term.id).data.workshop, p.ws1.id);

  // Ostatní úpravy (místnost, kapacita, název workshopu) zůstanou povolené
  const okTerm = await api(admin, 'PATCH', `/api/admin/catalogs/${p.termsCatalog.id}/rows/${term.id}?formId=${p.formId}`, {
    data: { room: p.room2.id, capacity: 25 },
  });
  assert.equal(okTerm.status, 200, JSON.stringify(await okTerm.json()));
  assert.equal(p.getTerm(term.id).data.room, p.room2.id);
  assert.equal(p.getTerm(term.id).data.capacity, 25);

  const okWs = await api(admin, 'PATCH', `/api/admin/catalogs/${p.workshopsCatalog.id}/rows/${p.ws1.id}?formId=${p.formId}`, {
    data: { name: `Nový název ${p.stamp}` },
  });
  assert.equal(okWs.status, 200);
}));

test('#459: DELETE obsazeného termínu vrátí 409, archivace projde a volný termín jde přesunout i smazat', () => withEdition(async (p) => {
  const busy = p.add('workshop_terms', { block: p.blocks.BLOK1, workshop: p.ws1.id, room: p.room1.id });
  const free = p.add('workshop_terms', { block: p.blocks.BLOK1, workshop: p.ws2.id, room: p.room2.id });
  p.register({ ws_block1: p.ws1.data.name });
  invalidateCatalogState(p.formId);
  const admin = await devLogin('superadmin@test.local');

  const delBusy = await api(admin, 'DELETE', `/api/admin/catalogs/${p.termsCatalog.id}/rows/${busy.id}?formId=${p.formId}`);
  const delBody = await delBusy.json();
  assert.equal(delBusy.status, 409, JSON.stringify(delBody));
  assert.match(delBody.error, /1/);
  assert.ok(p.getTerm(busy.id), 'obsazený termín musí zůstat v DB');

  const archBusy = await api(admin, 'POST', `/api/admin/catalogs/${p.termsCatalog.id}/rows/${busy.id}/archive?formId=${p.formId}`, {
    archived: true,
  });
  assert.equal(archBusy.status, 200);
  assert.equal(p.getTerm(busy.id).archived, true);

  // Volný termín: přesun v saveWorkshopDetail i trvalé smazání fungují
  saveWorkshopDetail(p.formId, {
    workshop: { id: p.ws2.id, data: {} },
    term: { id: free.id, block: p.blocks.BLOK2 },
  }, ACTOR);
  assert.equal(p.getTerm(free.id).data.block, p.blocks.BLOK2);

  const delFree = await api(admin, 'DELETE', `/api/admin/catalogs/${p.termsCatalog.id}/rows/${free.id}?formId=${p.formId}`);
  assert.equal(delFree.status, 200);
  assert.equal(p.getTerm(free.id), undefined);
}));

test('#459: obnovení archivovaného termínu do obsazené místnosti ji uvolní, volnou místnost zachová', () => withEdition(async (p) => {
  const occupied = p.add('workshop_terms', { block: p.blocks.BLOK1, workshop: p.ws1.id, room: p.room1.id });
  const freeRoom = p.add('workshop_terms', { block: p.blocks.BLOK1, workshop: p.ws2.id, room: p.room2.id });
  setRowArchived(p.termsCatalog.id, occupied.id, true, ACTOR, { formId: p.formId });
  setRowArchived(p.termsCatalog.id, freeRoom.id, true, ACTOR, { formId: p.formId });
  // Místnost room1 v BLOK1 mezitím zabere jiný aktivní termín
  p.add('workshop_terms', { block: p.blocks.BLOK1, workshop: p.ws3.id, room: p.room1.id });

  const admin = await devLogin('superadmin@test.local');
  const resConflict = await api(admin, 'POST', `/api/admin/catalogs/${p.termsCatalog.id}/rows/${occupied.id}/archive?formId=${p.formId}`, {
    archived: false,
  });
  assert.equal(resConflict.status, 200);
  assert.equal(p.getTerm(occupied.id).archived, false);
  assert.equal(p.getTerm(occupied.id).data.room, null, 'při kolizi místnosti se termín obnoví bez místnosti');

  // Volná místnost (přímé setRowArchived) se zachová
  setRowArchived(p.termsCatalog.id, freeRoom.id, false, ACTOR, { formId: p.formId });
  assert.equal(p.getTerm(freeRoom.id).archived, false);
  assert.equal(p.getTerm(freeRoom.id).data.room, p.room2.id, 'volná místnost musí zůstat zachována');
}));
