// Ticket #23 / issue #220: převzetí ubytování, stravy, triček, nastavení polí a pravidel z jiného ročníku.
import test from 'node:test';
import assert from 'node:assert/strict';
import { db, createForm, deleteForm, getForm } from '../src/db.js';
import { findCatalog, listRows } from '../src/db/repos/catalogs.repo.js';
import { createRow } from '../src/db/repos/catalog-rows.repo.js';
import { getFormRules, saveFormRules } from '../src/db/repos/form-rules.repo.js';
import { importFromEdition, EditionImportError } from '../src/db/repos/edition-import.repo.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const RULES = [{ id: 'r1', enabled: true, when: { field: 'diet', op: 'eq', value: 'Bezlepková' }, then: [{ action: 'hide', field: 'tshirt_size' }] }];

function makeSource(stamp) {
  const formId = createForm({ slug: `imp-src-${stamp}`, title: `Zdroj ${stamp}`, fieldsConfig: { diet: { required: true } } });
  const houses = findCatalog('houses', { formId });
  const rooms = findCatalog('rooms_accommodation', { formId });
  const fara = createRow(houses.id, { name: 'Fara', price_czk: 500, price_eur: 20 }, 'test', { formId });
  const sbor = createRow(houses.id, { name: 'Sbor', price_czk: 300, price_eur: 12 }, 'test', { formId });
  createRow(rooms.id, { house: fara.id, name: 'P1', beds: 3 }, 'test', { formId });
  createRow(rooms.id, { house: sbor.id, name: 'Sál', beds: 10, audience: 'Jen ženy' }, 'test', { formId });
  createRow(findCatalog('diets', { formId }).id, { name: 'Bezlepková' }, 'test', { formId });
  db.prepare('UPDATE forms SET rules = ? WHERE id = ?').run(JSON.stringify(RULES), formId);
  return formId;
}

const activeRows = (slug, formId) => listRows(findCatalog(slug, { formId }).id, { includeArchived: false });

test('#23 převzetí do prázdného ročníku zkopíruje ubytování s přemapovanou vazbou, stravu, pole i pravidla', (t) => {
  const stamp = Date.now();
  const sourceId = makeSource(stamp);
  const targetId = createForm({ slug: `imp-tgt-${stamp}`, title: `Cíl ${stamp}` });
  t.after(() => { deleteForm(targetId); deleteForm(sourceId); });

  const result = importFromEdition({
    sourceFormId: sourceId, targetFormId: targetId, parts: ['accommodation', 'services', 'fields', 'rules'], actor: 'test',
  });

  const targetHouses = activeRows('houses', targetId);
  const targetRooms = activeRows('rooms_accommodation', targetId);
  assert.deepEqual(targetHouses.map((h) => h.data.name), ['Fara', 'Sbor']);
  assert.equal(targetRooms.length, 2);
  const faraId = targetHouses.find((h) => h.data.name === 'Fara').id;
  const p1 = targetRooms.find((r) => r.data.name === 'P1');
  assert.equal(p1.data.house, faraId, 'pokoj odkazuje na objekt cílového ročníku');
  assert.equal(targetRooms.find((r) => r.data.name === 'Sál').data.audience, 'Jen ženy');
  assert.deepEqual(activeRows('diets', targetId).map((r) => r.data.name), ['Bezlepková']);
  assert.equal(getForm(targetId).fieldsConfig.diet?.required, true);
  assert.deepEqual(getFormRules(targetId), RULES);

  assert.ok(result.copied.some((c) => c.name === 'Pokoje' && c.rows === 2));
  assert.deepEqual(result.skipped, [], 'prázdná Trička zdroje = 0 převzatých řádků, ne přeskočení');
  // Zdroj zůstal nedotčený.
  assert.equal(activeRows('houses', sourceId).length, 2);
});

test('#23 neprázdné části cíle se přeskočí a nic se nezdvojí', (t) => {
  const stamp = Date.now() + 1;
  const sourceId = makeSource(stamp);
  const targetId = createForm({ slug: `imp-tgt2-${stamp}`, title: `Cíl2 ${stamp}` });
  t.after(() => { deleteForm(targetId); deleteForm(sourceId); });
  createRow(findCatalog('houses', { formId: targetId }).id, { name: 'Vlastní objekt' }, 'test', { formId: targetId });
  db.prepare('UPDATE forms SET fields_config = ? WHERE id = ?').run(JSON.stringify({ diet: { enabled: false } }), targetId);
  saveFormRules(targetId, [{ ...RULES[0], id: 'own' }]);

  const result = importFromEdition({
    sourceFormId: sourceId, targetFormId: targetId, parts: ['accommodation', 'services', 'fields', 'rules'], actor: 'test',
  });

  assert.deepEqual(activeRows('houses', targetId).map((h) => h.data.name), ['Vlastní objekt']);
  assert.equal(activeRows('rooms_accommodation', targetId).length, 0);
  assert.equal(getForm(targetId).fieldsConfig.diet?.enabled, false);
  assert.equal(getFormRules(targetId)[0].id, 'own');
  assert.deepEqual(result.skipped.map((s) => s.part).sort(), ['accommodation', 'fields', 'rules']);
  assert.deepEqual(activeRows('diets', targetId).map((r) => r.data.name), ['Bezlepková'], 'prázdná Strava se převzala');

  const again = importFromEdition({ sourceFormId: sourceId, targetFormId: targetId, parts: ['services'], actor: 'test' });
  assert.equal(again.copied.length, 1, 'Trička (0 řádků zdroje) se „převzala“, Strava se přeskočila');
  assert.equal(activeRows('diets', targetId).length, 1, 'opakované převzetí nezdvojí stravu');
});

test('#23 převzetí validuje vstup', () => {
  assert.throws(() => importFromEdition({ sourceFormId: 1, targetFormId: 1, parts: ['rules'] }), EditionImportError);
  assert.throws(() => importFromEdition({ sourceFormId: 1, targetFormId: 2, parts: [] }), EditionImportError);
  assert.throws(() => importFromEdition({ sourceFormId: 1, targetFormId: 999999, parts: ['rules'] }), /nebyl nalezen/);
});

test('#23 API: POST /api/admin/forms/:id/import-from', async (t) => {
  const stamp = Date.now() + 2;
  const sourceId = makeSource(stamp);
  const targetId = createForm({ slug: `imp-api-${stamp}`, title: `API ${stamp}` });
  t.after(() => { deleteForm(targetId); deleteForm(sourceId); });

  const login = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email: 'superadmin@test.local' }),
  });
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  const post = (body) => fetch(`${BASE}/api/admin/forms/${targetId}/import-from`, {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify(body),
  });

  const bad = await post({ sourceFormId: targetId, parts: ['accommodation'] });
  assert.equal(bad.status, 400);

  const res = await post({ sourceFormId: sourceId, parts: ['accommodation'] });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.deepEqual(data.copied.map((c) => c.rows), [2, 2]);

  assert.deepEqual(activeRows('houses', targetId).map((h) => h.data.name), ['Fara', 'Sbor']);
  assert.equal(activeRows('rooms_accommodation', targetId).length, 2);
});

test('#23 pokoj archivovaného objektu se nepřevezme (žádný sirotek bez objektu)', (t) => {
  const stamp = Date.now() + 3;
  const sourceId = makeSource(stamp);
  const targetId = createForm({ slug: `imp-orph-${stamp}`, title: `Sirotek ${stamp}` });
  t.after(() => { deleteForm(targetId); deleteForm(sourceId); });
  const sbor = activeRows('houses', sourceId).find((h) => h.data.name === 'Sbor');
  db.prepare("UPDATE catalog_rows SET archived_at = '2026-12-09 12:00:00' WHERE id = ?").run(sbor.id);

  const result = importFromEdition({ sourceFormId: sourceId, targetFormId: targetId, parts: ['accommodation'], actor: 'test' });
  assert.deepEqual(activeRows('rooms_accommodation', targetId).map((r) => r.data.name), ['P1']);
  assert.ok(result.copied.some((c) => c.name === 'Pokoje' && c.rows === 1));
});
