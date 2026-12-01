import test from 'node:test';
import assert from 'node:assert/strict';
import { db, tx, runMigrations, getCurrentEditionFormId } from '../src/db.js';
import { seedSystemCatalogs } from '../src/db/migrations-catalogs.js';
import {
  listCatalogs, getCatalogDetail, createCatalog, updateCatalog, deleteCatalog,
  createColumn, updateColumn, deleteColumn,
} from '../src/db/repos/catalogs.repo.js';
import {
  createRow, updateRow, setRowArchived, deleteRow, getRowUsage,
} from '../src/db/repos/catalog-rows.repo.js';
import { CatalogError } from '../src/domain/catalog-values.js';

const ACTOR = 'Test (catalogs-repo)';
const FORM_ID = getCurrentEditionFormId();

// ADR-001: každý DB zápis musí běžet v tx() (BEGIN IMMEDIATE).
function countBegins(fn) {
  const original = db.exec;
  let begins = 0;
  let result;
  db.exec = function patchedExec(sql, ...rest) {
    if (/^\s*BEGIN IMMEDIATE/i.test(String(sql))) begins++;
    return original.call(this, sql, ...rest);
  };
  try {
    result = fn();
  } finally {
    delete db.exec;
  }
  return { begins, result };
}

const lastCatalogAudit = () => db.prepare("SELECT * FROM audit_log WHERE action = 'catalog_change' ORDER BY id DESC LIMIT 1").get();

test('catalogs: migrace naplnila systémové číselníky a opakovaný seed nic nezdvojí', () => {
  const slugs = listCatalogs(FORM_ID).map((c) => c.slug);
  for (const s of ['blocks', 'lecturers', 'rooms', 'workshops', 'workshop_terms', 'diets', 'tshirts', 'houses', 'rooms_accommodation']) {
    assert.ok(slugs.includes(s), s);
  }
  const before = db.prepare('SELECT COUNT(*) AS n FROM catalog_rows').get().n;
  assert.deepEqual(tx(() => seedSystemCatalogs(db)), []);
  assert.deepEqual(runMigrations(), []);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM catalog_rows').get().n, before);
  const userCols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  assert.ok(userCols.includes('can_catalogs'));
});

test('catalogs: vlastní tabulka, sloupce a řádky (vše v tx() a v auditu)', async (t) => {
  const stamp = Date.now();
  let cat;
  try {
    await t.test('createCatalog', () => {
      const { begins, result } = countBegins(() => createCatalog({ name: `Požadavky ${stamp}`, group: 'Program' }, ACTOR, { formId: FORM_ID }));
      cat = result;
      assert.equal(begins, 1);
      assert.equal(cat.isSystem, false);
      assert.equal(cat.formId, FORM_ID);
      assert.deepEqual(cat.columns.map((c) => [c.key, c.locked, c.required]), [['name', true, true]]);
      assert.match(lastCatalogAudit().note, /vytvořena tabulka/);
      assert.throws(() => createCatalog({ name: `požadavky ${stamp}` }, ACTOR, { formId: FORM_ID }), (e) => e instanceof CatalogError && e.status === 409);
    });

    await t.test('createColumn + updateColumn', () => {
      const { begins } = countBegins(() => createColumn(cat.id, { label: 'Projektor', type: 'bool' }, ACTOR));
      assert.equal(begins, 1);
      createColumn(cat.id, { label: 'Úroveň', type: 'select', options: 'Nízká, Vysoká' }, ACTOR);
      cat = createColumn(cat.id, { label: 'Workshop', type: 'link', linkCatalogId: getCatalogDetail('workshops', { formId: FORM_ID }).id }, ACTOR);
      assert.deepEqual(cat.columns.map((c) => c.key), ['name', 'projektor', 'uroven', 'workshop']);
      assert.throws(() => createColumn(cat.id, { label: 'Výběr', type: 'select', options: '' }, ACTOR), CatalogError);
      cat = updateColumn(cat.id, cat.columns[2].id, { label: 'Náročnost' }, ACTOR);
      assert.equal(cat.columns[2].label, 'Náročnost');
      assert.throws(() => updateColumn(cat.id, cat.columns[2].id, { label: 'název' }, ACTOR), (e) => e.status === 409);
      assert.throws(() => createColumn(cat.id, { label: 'Odkaz', type: 'link' }, ACTOR), (e) => e.status === 400);
    });

    let row;
    await t.test('createRow validuje typy, odkazy a unikátnost', () => {
      const workshopId = getCatalogDetail('workshops', { formId: FORM_ID }).rows[0].id;
      const { begins, result } = countBegins(() => createRow(cat.id, { name: 'Plátno', projektor: 'ano', uroven: 'vysoká', workshop: workshopId }, ACTOR));
      row = result;
      assert.equal(begins, 1);
      assert.deepEqual(row.data, { name: 'Plátno', projektor: true, uroven: 'Vysoká', workshop: workshopId });
      assert.throws(() => createRow(cat.id, { name: 'PLÁTNO' }, ACTOR), (e) => e.status === 409);
      assert.throws(() => createRow(cat.id, { name: '' }, ACTOR), /Vyplňte „Název“/);
      assert.throws(() => createRow(cat.id, { name: 'X', workshop: 99999999 }, ACTOR), /neexistuje/);
      assert.throws(() => createRow(cat.id, { name: 'Y', uroven: 'Střední' }, ACTOR), /povolené hodnoty/);
    });

    await t.test('updateRow mění jen zadané sloupce', () => {
      const updated = updateRow(cat.id, row.id, { projektor: false }, ACTOR);
      assert.equal(updated.data.name, 'Plátno');
      assert.equal(updated.data.projektor, false);
      assert.match(lastCatalogAudit().note, /upraven záznam „Plátno“/);
    });

    await t.test('odebrání možnosti, kterou řádek používá, se odmítne', () => {
      assert.throws(() => updateColumn(cat.id, cat.columns[2].id, { options: ['Nízká'] }, ACTOR), (e) => e.status === 409);
    });

    await t.test('deleteColumn: zamčený nejde, vlastní se uloží do auditu', () => {
      assert.throws(() => deleteColumn(cat.id, cat.columns[0].id, ACTOR), (e) => e.status === 409);
      const after = deleteColumn(cat.id, cat.columns[1].id, ACTOR);
      assert.ok(!after.columns.some((c) => c.key === 'projektor'));
      assert.ok(!('projektor' in after.rows[0].data));
      const snap = JSON.parse(lastCatalogAudit().old_value);
      assert.equal(snap.column.key, 'projektor');
      assert.deepEqual(snap.values, [{ rowId: row.id, value: false }]);
    });

    await t.test('archivace a obnova', () => {
      assert.equal(setRowArchived(cat.id, row.id, true, ACTOR).archived, true);
      assert.equal(getCatalogDetail(cat.id, { includeArchived: false }).rows.length, 0);
      assert.equal(setRowArchived(cat.id, row.id, false, ACTOR).archived, false);
    });

    await t.test('deleteRow smaže nepoužívaný řádek', () => {
      const { begins } = countBegins(() => deleteRow(cat.id, row.id, ACTOR));
      assert.equal(begins, 1);
      assert.equal(getCatalogDetail(cat.id).rows.length, 0);
    });

    await t.test('updateCatalog + deleteCatalog', () => {
      assert.equal(updateCatalog(cat.id, { name: `Technika ${stamp}` }, ACTOR).name, `Technika ${stamp}`);
      assert.deepEqual(deleteCatalog(cat.id, ACTOR), { ok: true });
      assert.equal(listCatalogs(FORM_ID).some((c) => c.id === cat.id), false);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM catalog_columns WHERE catalog_id = ?').get(cat.id).n, 0);
      cat = null;
    });
  } finally {
    if (cat) db.prepare('DELETE FROM catalogs WHERE id = ?').run(cat.id);
  }
});

test('catalogs: použitý řádek nejde smazat, systémovou tabulku taky ne', () => {
  const lecturers = getCatalogDetail('lecturers', { formId: FORM_ID });
  const used = lecturers.rows.find((r) => getRowUsage(lecturers.id, r.id).length);
  assert.ok(used, 'seed obsahuje lektora s workshopem');
  const usage = getRowUsage(lecturers.id, used.id);
  assert.equal(usage[0].catalogName, 'Workshopy');
  assert.throws(() => deleteRow(lecturers.id, used.id, ACTOR), (e) => e.status === 409 && /archivovat/.test(e.message));
  assert.throws(() => deleteCatalog(lecturers.id, ACTOR), (e) => e.status === 409);
});

test('catalogs: termín nesmí mít stejný workshop dvakrát v jednom bloku', () => {
  const terms = getCatalogDetail('workshop_terms', { formId: FORM_ID });
  const first = terms.rows[0];
  assert.throws(() => createRow(terms.id, { block: first.data.block, workshop: first.data.workshop }, ACTOR), (e) => e.status === 409);
});
