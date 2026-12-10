import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  db,
  tx,
  txForeignKeysOff,
  runMigrations,
  getAppliedMigrations,
  createForm,
  deleteForm,
  insertRegistration,
  getRegistration,
  getCurrentEditionFormId,
  setCurrentEditionFormId,
  kvGet,
} from '../src/db.js';
import { MIGRATIONS } from '../src/db/migrations.js';
import { WEEKDAYS } from '../src/domain/edition-days.js';
import { migrateCatalogsPerForm } from '../src/db/migrations-catalogs.js';
import {
  findCatalog,
  requireCatalog,
  listCatalogs,
  getCatalogDetail,
  createCatalog,
  deleteCatalog,
  createColumn,
  deleteColumn,
} from '../src/db/repos/catalogs.repo.js';
import { createRow, deleteRow } from '../src/db/repos/catalog-rows.repo.js';
import { cloneCatalogStructure } from '../src/db/repos/catalog-clone.repo.js';
import { loadProgramCatalogs } from '../src/db/repos/catalog-usage.repo.js';
import {
  distinctFieldValues,
  rewriteFieldValue,
  rewriteRoomBedValues,
} from '../src/db/repos/catalog-migration.repo.js';
import {
  createCatalogAttachment,
  createLecturerSubmission,
  findLecturerAccountByEmail,
  findLecturerSessionByToken,
} from '../src/db/repos/lecturer-portal.repo.js';
import {
  findLecturerPortalSchema,
  schemaKeyForForm,
  setLecturerPortalOpen,
  updateLecturerPortalSchema,
} from '../src/db/repos/lecturer-portal-schema.repo.js';
import { createCustomField, deleteCustomField } from '../src/db/repos/custom-fields.repo.js';
import { CatalogError } from '../src/domain/catalog-values.js';

function makeTempDbHelpers(targetDb) {
  let depth = 0;
  const localTx = (fn) => {
    if (depth > 0) return fn();
    depth++;
    targetDb.exec('BEGIN IMMEDIATE');
    try {
      const r = fn();
      targetDb.exec('COMMIT');
      return r;
    } catch (e) {
      try { targetDb.exec('ROLLBACK'); } catch {}
      throw e;
    } finally {
      depth--;
    }
  };
  const localTxFkOff = (fn) => {
    if (depth > 0) throw new Error('txForeignKeysOff nelze volat uvnitř běžné transakce.');
    targetDb.exec('PRAGMA foreign_keys = OFF');
    depth++;
    try {
      targetDb.exec('BEGIN IMMEDIATE');
      const r = fn();
      const fkErrors = targetDb.prepare('PRAGMA foreign_key_check').all();
      if (fkErrors.length) throw new Error(`FK errors: ${JSON.stringify(fkErrors)}`);
      targetDb.exec('COMMIT');
      return r;
    } catch (e) {
      try { targetDb.exec('ROLLBACK'); } catch {}
      throw e;
    } finally {
      depth--;
      targetDb.exec('PRAGMA foreign_keys = ON');
    }
  };
  return { localTx, localTxFkOff };
}

test('ADR-010 & 019: studený start (001->019), idempotence, FK check a guardy txForeignKeysOff', () => {
  const memDb = new DatabaseSync(':memory:');
  memDb.exec('PRAGMA foreign_keys = ON;');
  const { localTx, localTxFkOff } = makeTempDbHelpers(memDb);

  try {
    const applied = runMigrations(memDb, localTx, MIGRATIONS, localTxFkOff);
    assert.equal(applied.length, MIGRATIONS.length);
    assert.ok(applied.some((m) => m.name === '019_catalogs_per_form'));
    assert.deepEqual(memDb.prepare('PRAGMA foreign_key_check').all(), []);
    assert.equal(memDb.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);

    const catalogs = memDb.prepare('SELECT id, form_id, slug FROM catalogs ORDER BY id').all();
    assert.equal(catalogs.length, 10);
    assert.ok(catalogs.every((c) => c.form_id === 1));

    const schemaRow = memDb.prepare('SELECT value FROM kv WHERE key = ?').get('lecturer_portal_schema:1');
    assert.ok(schemaRow);
    assert.equal(memDb.prepare('SELECT value FROM kv WHERE key = ?').get('lecturer_portal_schema'), undefined);
    assert.equal(memDb.prepare('SELECT value FROM kv WHERE key = ?').get('current_edition_form_id')?.value, '1');

    // Idempotence opakovaného runMigrations i přímého migrateCatalogsPerForm
    assert.deepEqual(runMigrations(memDb, localTx, MIGRATIONS, localTxFkOff), []);
    localTxFkOff(() => migrateCatalogsPerForm(memDb));
    assert.equal(memDb.prepare('SELECT COUNT(*) AS n FROM catalogs').get().n, 10);
  } finally {
    memDb.close();
  }

  // txForeignKeysOff nelze volat uvnitř běžné tx()
  assert.throws(() => tx(() => txForeignKeysOff(() => {})), /uvnitř běžné transakce/);

  // txForeignKeysOff na izolované DB zachytí porušení FK, provede ROLLBACK a obnoví foreign_keys = ON
  const fkTestDb = new DatabaseSync(':memory:');
  fkTestDb.exec('PRAGMA foreign_keys = ON; CREATE TABLE p (id INTEGER PRIMARY KEY); CREATE TABLE c (id INTEGER PRIMARY KEY, pid INTEGER REFERENCES p(id));');
  try {
    assert.throws(
      () => txForeignKeysOff(() => {
        fkTestDb.prepare('INSERT INTO c (id, pid) VALUES (1, 999)').run();
      }, fkTestDb),
      /Porušení cizích klíčů/,
    );
    assert.equal(fkTestDb.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
    assert.equal(fkTestDb.prepare('SELECT COUNT(*) AS n FROM c').get().n, 0);
  } finally {
    fkTestDb.close();
  }
});

test('Migrace 020 (#198): upgrade z 019 doplní dny všem ročníkům a zachová vlastní možnosti', () => {
  const memDb = new DatabaseSync(':memory:');
  memDb.exec('PRAGMA foreign_keys = ON;');
  const { localTx, localTxFkOff } = makeTempDbHelpers(memDb);
  try {
    const idx020 = MIGRATIONS.findIndex((m) => m.name === '020_edition_dates');
    runMigrations(memDb, localTx, MIGRATIONS.slice(0, idx020), localTxFkOff);
    const now = '2026-12-03 10:00:00';
    const form2 = Number(memDb.prepare("INSERT INTO forms (slug, title, sheet_tab, created_at) VALUES ('mc-x', 'MC X', 'TabX', ?)").run(now).lastInsertRowid);
    const cat2 = Number(memDb.prepare("INSERT INTO catalogs (form_id, slug, name, is_system, created_at, updated_at) VALUES (?, 'blocks', 'Časové bloky', 1, ?, ?)").run(form2, now, now).lastInsertRowid);
    memDb.prepare("INSERT INTO catalog_columns (catalog_id, key, label, type, options) VALUES (?, 'day', 'Den', 'select', ?)")
      .run(cat2, JSON.stringify(['Pátek', 'Online']));
    memDb.prepare("UPDATE catalog_columns SET options = ? WHERE key = 'day' AND catalog_id IN (SELECT id FROM catalogs WHERE slug = 'blocks' AND form_id = 1)")
      .run(JSON.stringify(['Pátek', 'Sobota', 'Neděle']));

    assert.deepEqual(runMigrations(memDb, localTx, MIGRATIONS.slice(0, idx020 + 1), localTxFkOff).map((m) => m.name), ['020_edition_dates']);
    const optionsOf = (formId) => JSON.parse(memDb.prepare(`
      SELECT cc.options FROM catalog_columns cc JOIN catalogs c ON c.id = cc.catalog_id
      WHERE c.slug = 'blocks' AND c.form_id = ? AND cc.key = 'day'`).get(formId).options);
    assert.deepEqual(optionsOf(1), WEEKDAYS);
    assert.deepEqual(optionsOf(form2), [...WEEKDAYS, 'Online']);
    const cols = memDb.prepare('PRAGMA table_info(forms)').all().map((c) => c.name);
    assert.ok(cols.includes('event_start') && cols.includes('event_end'));
  } finally {
    memDb.close();
  }
});

test('Migrace 019: golden parita při upgradu ze stavu 018->019 včetně více formulářů', () => {
  const memDb = new DatabaseSync(':memory:');
  memDb.exec('PRAGMA foreign_keys = ON;');
  const { localTx, localTxFkOff } = makeTempDbHelpers(memDb);

  try {
    const idx019 = MIGRATIONS.findIndex((m) => m.name === '019_catalogs_per_form');
    const upTo018 = MIGRATIONS.slice(0, idx019);
    assert.equal(upTo018.at(-1).name, '018_payment_templates');
    runMigrations(memDb, localTx, upTo018, localTxFkOff);

    // Vložíme vlastní tabulku, řádek, lektorský účet a druhý formulář bez číselníků
    const now = '2026-12-01 10:00:00';
    const lecCatId = memDb.prepare("SELECT id FROM catalogs WHERE slug = 'lecturers'").get().id;
    const newLecId = Number(memDb.prepare('INSERT INTO catalog_rows (catalog_id, data, sort_order, created_at, updated_at) VALUES (?, ?, 999, ?, ?)')
      .run(lecCatId, JSON.stringify({ name: 'Golden Lektor' }), now, now).lastInsertRowid);
    memDb.prepare('INSERT INTO lecturer_accounts (lecturer_row_id, email, token_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(newLecId, 'golden@test.local', 'hash-golden', now, now);
    const extraFormId = Number(memDb.prepare("INSERT INTO forms (slug, title, sheet_tab, created_at) VALUES ('mc-2027-old', 'MC 2027 Old', 'Tab27', ?)")
      .run(now).lastInsertRowid);

    // Golden snapshot před 017
    const beforeCatalogs = memDb.prepare('SELECT id, slug, name, group_name, is_system, unique_keys, sort_order FROM catalogs ORDER BY id').all();
    const beforeCols = memDb.prepare('SELECT * FROM catalog_columns ORDER BY id').all();
    const beforeRows = memDb.prepare('SELECT * FROM catalog_rows ORDER BY id').all();
    const beforeAccounts = memDb.prepare('SELECT id, lecturer_row_id, email, token_hash FROM lecturer_accounts ORDER BY id').all();
    const beforeSchemaJson = memDb.prepare("SELECT value FROM kv WHERE key = 'lecturer_portal_schema'").get().value;

    const applied019 = runMigrations(memDb, localTx, MIGRATIONS.slice(0, idx019 + 1), localTxFkOff);
    assert.deepEqual(applied019.map((m) => m.name), ['019_catalogs_per_form']);
    assert.deepEqual(memDb.prepare('PRAGMA foreign_key_check').all(), []);

    // Golden parita pro form 1
    const afterCatalogs1 = memDb.prepare('SELECT id, slug, name, group_name, is_system, unique_keys, sort_order, form_id FROM catalogs WHERE form_id = 1 ORDER BY id').all();
    assert.equal(afterCatalogs1.length, beforeCatalogs.length);
    for (let i = 0; i < beforeCatalogs.length; i++) {
      const { form_id, ...rest } = afterCatalogs1[i];
      assert.equal(form_id, 1);
      assert.deepEqual(rest, { ...beforeCatalogs[i] });
    }
    assert.deepEqual(
      memDb.prepare('SELECT k.* FROM catalog_columns k JOIN catalogs c ON c.id = k.catalog_id WHERE c.form_id = 1 ORDER BY k.id').all(),
      beforeCols,
    );
    assert.deepEqual(
      memDb.prepare('SELECT r.* FROM catalog_rows r JOIN catalogs c ON c.id = r.catalog_id WHERE c.form_id = 1 ORDER BY r.id').all(),
      beforeRows,
    );
    const afterAccounts = memDb.prepare('SELECT id, form_id, lecturer_row_id, email, token_hash FROM lecturer_accounts ORDER BY id').all();
    assert.deepEqual(
      afterAccounts.map((a) => ({ ...a })),
      beforeAccounts.map((a) => ({ ...a, form_id: 1 })),
    );
    assert.equal(memDb.prepare("SELECT value FROM kv WHERE key = 'lecturer_portal_schema:1'").get().value, beforeSchemaJson);
    assert.equal(memDb.prepare("SELECT value FROM kv WHERE key = 'lecturer_portal_schema'").get(), undefined);

    // Extra formulář dostal čistou systémovou strukturu s kostrou 9 bloků a uzavřeným schématem
    const extraCatalogs = memDb.prepare('SELECT id, slug FROM catalogs WHERE form_id = ? ORDER BY id').all(extraFormId);
    assert.equal(extraCatalogs.length, 10);
    const extraBlocksId = extraCatalogs.find((c) => c.slug === 'blocks').id;
    const extraBlockRows = memDb.prepare('SELECT data FROM catalog_rows WHERE catalog_id = ? ORDER BY sort_order').all(extraBlocksId);
    assert.equal(extraBlockRows.length, 9);
    assert.ok(extraBlockRows.every((r) => JSON.parse(r.data).time === ''));
    const extraNonBlockRows = memDb.prepare('SELECT COUNT(*) AS n FROM catalog_rows r JOIN catalogs c ON c.id = r.catalog_id WHERE c.form_id = ? AND c.slug NOT IN (?, ?)').get(extraFormId, 'blocks', 'pricing').n;
    assert.equal(extraNonBlockRows, 0);
    const extraSchema = JSON.parse(memDb.prepare('SELECT value FROM kv WHERE key = ?').get(`lecturer_portal_schema:${extraFormId}`).value);
    assert.equal(extraSchema.isOpen, false);
  } finally {
    memDb.close();
  }
});

test('L1 per-form číselníky: fail-loud bez formId, klon, křížové linky 400, deleteCatalog/Column, portál, migrace a deleteForm', () => {
  const stamp = Date.now();
  const baseEditionId = getCurrentEditionFormId();
  assert.ok(getAppliedMigrations(db).some((m) => m.name === '019_catalogs_per_form'));
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);

  // 1. Fail-loud bez formId při hledání podle slugu / seznamu
  assert.throws(() => findCatalog('lecturers'), /formId/);
  assert.throws(() => requireCatalog('lecturers'), /formId/);
  assert.throws(() => getCatalogDetail('lecturers'), /formId/);
  assert.throws(() => listCatalogs(), /formId/);
  assert.throws(() => createCatalog({ name: 'Bez FormId' }, 'Test'), /formId/);
  assert.throws(() => loadProgramCatalogs(), /formId/);
  assert.throws(() => findLecturerAccountByEmail('a@test.local'), /formId/);

  let formA = null;
  let formB = null;
  let customFieldKey = null;
  try {
    // 2. Nový formulář se seedem má čisté číselníky (kromě 9 bloků) a uzavřené schéma portálu
    formA = createForm({ slug: `edition-a-${stamp}`, title: `Ročník A ${stamp}` });
    const catalogsA = listCatalogs(formA);
    assert.equal(catalogsA.length, 10);
    assert.equal(getCatalogDetail('blocks', { formId: formA }).rows.length, 9);
    assert.equal(getCatalogDetail('workshops', { formId: formA }).rows.length, 0);
    assert.equal(findLecturerPortalSchema(formA).isOpen, false);

    // 3. Stejný název vlastní tabulky ve dvou formulářích OK, ve stejném 409; duplicitní slug ve stejném 409
    let customA = createCatalog({ name: `Sdílený Název ${stamp}`, group: 'Test' }, 'Test', { formId: formA });
    const workshopsA = getCatalogDetail('workshops', { formId: formA });
    customA = createColumn(customA.id, { label: 'Vazba WS', type: 'link', linkCatalogId: workshopsA.id }, 'Test');
    assert.throws(
      () => createCatalog({ name: `sdílený název ${stamp}` }, 'Test', { formId: formA }),
      (e) => e instanceof CatalogError && e.status === 409,
    );
    assert.throws(
      () => db.prepare("INSERT INTO catalogs (form_id, slug, name, created_at, updated_at) VALUES (?, 'workshops', 'Dup', '2026-01-01', '2026-01-01')").run(formA),
      /UNIQUE constraint failed/,
    );

    // Připravíme bloky a schéma v formA pro test klonování (včetně času v bloku a archivovaného bloku)
    const blocksA = getCatalogDetail('blocks', { formId: formA });
    const b1 = blocksA.rows[0];
    db.prepare('UPDATE catalog_rows SET data = ? WHERE id = ?').run(JSON.stringify({ ...b1.data, time: '09:00' }), b1.id);
    const archivedBlock = createRow(blocksA.id, { code: 'ARCH_BLK', day: 'Neděle', part: 'Večer', time: '20:00' }, 'Test');
    db.prepare("UPDATE catalog_rows SET archived_at = '2026-12-01' WHERE id = ?").run(archivedBlock.id);
    setLecturerPortalOpen(true, { actor: 'Test', formId: formA });
    const portalSchemaA = findLecturerPortalSchema(formA);
    portalSchemaA.fields.push({
      entity: 'workshop', key: '', type: 'text', label: { cs: `Klon otázka ${stamp}` },
    });
    updateLecturerPortalSchema(portalSchemaA, { actor: 'Test', formId: formA });

    // 4. Klonování do formB: vlastní tabulky i sloupce se zkopírují, linky se přemapují, blocks bez time a bez archivovaných, ostatní 0 řádků, portál isOpen: false
    formB = createForm({ slug: `edition-b-${stamp}`, title: `Ročník B ${stamp}`, cloneCatalogsFrom: formA, actor: 'Test' });
    const catalogsB = listCatalogs(formB);
    assert.equal(catalogsB.length, 11);
    const customB = catalogsB.find((c) => c.slug === customA.slug);
    assert.ok(customB);
    const customBDetail = getCatalogDetail(customB.id);
    const linkColB = customBDetail.columns.find((c) => c.key === 'vazba_ws');
    assert.equal(linkColB.linkCatalogId, getCatalogDetail('workshops', { formId: formB }).id);
    assert.notEqual(linkColB.linkCatalogId, workshopsA.id);

    const blocksB = getCatalogDetail('blocks', { formId: formB });
    assert.equal(blocksB.rows.length, 9);
    assert.ok(blocksB.rows.every((r) => r.data.time === '' && r.data.code !== 'ARCH_BLK'));
    assert.equal(getCatalogDetail('workshops', { formId: formB }).rows.length, 0);
    assert.equal(findLecturerPortalSchema(formB).isOpen, false);
    assert.ok(findLecturerPortalSchema(formB).fields.some((f) => f.label.cs === `Klon otázka ${stamp}`));

    // Přímý cloneCatalogStructure také vynuluje link mimo sourceFormId
    const customBOutsideLink = createCatalog({ name: `Externí link ${stamp}` }, 'Test', { formId: formB });
    assert.throws(
      () => createColumn(customBOutsideLink.id, { label: 'Cizí', type: 'link', linkCatalogId: workshopsA.id }, 'Test'),
      (e) => e instanceof CatalogError && e.status === 400 && /stejného ročníku/.test(e.message),
    );
    // Pokud by v DB existoval link mimo sourceFormId, cloneCatalogStructure ho nastaví na null
    const tempFormC = createForm({ slug: `edition-c-${stamp}`, title: `Ročník C ${stamp}` });
    let crossColId = 0;
    try {
      crossColId = Number(db.prepare(`
        INSERT INTO catalog_columns (catalog_id, key, label, type, link_catalog_id, sort_order)
        VALUES (?, 'cizi_link', 'Cizí link', 'link', ?, 99)
      `).run(customBOutsideLink.id, workshopsA.id).lastInsertRowid);
      assert.ok(crossColId > 0);
      db.prepare('DELETE FROM catalogs WHERE form_id = ?').run(tempFormC);
      cloneCatalogStructure({ sourceFormId: formB, targetFormId: tempFormC, actor: 'Test' });
      const clonedOutside = getCatalogDetail(customBOutsideLink.slug, { formId: tempFormC });
      assert.equal(clonedOutside.columns.find((c) => c.key === 'cizi_link').linkCatalogId, null);
    } finally {
      if (crossColId) db.prepare('DELETE FROM catalog_columns WHERE id = ?').run(crossColId);
      deleteForm(tempFormC);
    }

    // 5. Stejný e-mail lektora ve formA i formB OK, v tomtéž formuláři 409; přílohy pro test deleteForm
    const attA = createCatalogAttachment({ ownerSlug: 'lecturers', filename: 'a.png', mimeType: 'image/png', dataBase64: 'YQ==' });
    const subA = createLecturerSubmission({
      email: `dual.${stamp}@test.local`,
      formId: formA,
      lecturer: { name: `Dual Lektor ${stamp}`, photo_attachment_id: attA.id },
      workshops: [{ name: `Dual WS A ${stamp}`, recording_consent: 'Ano' }],
    });
    const subB = createLecturerSubmission({
      email: `dual.${stamp}@test.local`,
      formId: formB,
      lecturer: { name: `Dual Lektor ${stamp}` },
      workshops: [{ name: `Dual WS B ${stamp}`, recording_consent: 'Ano' }],
    });
    assert.equal(subA.account.formId, formA);
    assert.equal(subB.account.formId, formB);
    assert.equal(findLecturerSessionByToken(subB.token).workshops[0].data.name, `Dual WS B ${stamp}`);
    assert.throws(
      () => createLecturerSubmission({ email: `DUAL.${stamp}@test.local`, formId: formA, lecturer: { name: 'Dup' }, workshops: [{ name: 'W' }] }),
      (e) => e instanceof CatalogError && e.status === 409,
    );

    // 6. deleteCatalog / deleteColumn respektuje fields_config jen v rámci catalog.formId
    const dietA = getCatalogDetail('diets', { formId: formA });
    createRow(dietA.id, { name: 'Test Dieta' }, 'Test');
    const customCatA = createCatalog({ name: `Stav ${stamp}` }, 'Test', { formId: formA });
    const customCatB = createCatalog({ name: `Stav ${stamp}` }, 'Test', { formId: formB });
    // Vlastní pole v form1 ukazuje na customCatA.slug, ale neexistuje v form1 -> zřídíme ve form1 a v formA ho zkusíme smazat
    customFieldKey = createCustomField({ label: `Otazka ${stamp}`, type: 'select', options: ['A'] });
    db.prepare('UPDATE forms SET fields_config = ? WHERE id = ?').run(
      JSON.stringify({ [customFieldKey]: { catalogSource: { catalog: customCatB.slug, column: 'name' } } }),
      formB,
    );
    // V formB je pole aktivní -> deleteCatalog(customCatB) zablokuje
    assert.throws(() => deleteCatalog(customCatB.id, 'Test'), (e) => e instanceof CatalogError && e.status === 409);
    // Pokud ho v formB označíme jako deleted: true nebo manual, deleteCatalog(customCatB) projde
    db.prepare('UPDATE forms SET fields_config = ? WHERE id = ?').run(
      JSON.stringify({ [customFieldKey]: { deleted: true, catalogSource: { catalog: customCatB.slug, column: 'name' } } }),
      formB,
    );
    assert.deepEqual(deleteCatalog(customCatB.id, 'Test'), { ok: true });
    // Ve formA není pole napojené -> deleteColumn/deleteCatalog projde
    assert.deepEqual(deleteCatalog(customCatA.id, 'Test'), { ok: true });

    // 7. catalog-migration.repo.js izolace podle formId
    const regA = insertRegistration({
      first_name: 'A', last_name: 'Reg', email: `mig.a.${stamp}@test.local`,
      diet: 'Stará', accommodation_house: 'Hotel Rada', accommodation_bed: 'Pokoj 01 / Lůžko 1',
    }, { formId: formA });
    const regB = insertRegistration({
      first_name: 'B', last_name: 'Reg', email: `mig.b.${stamp}@test.local`,
      diet: 'Stará', accommodation_house: 'Hotel Rada', accommodation_bed: 'Pokoj 01 / Lůžko 1',
    }, { formId: formB });
    assert.ok(distinctFieldValues('diet', { formId: formA }).some((v) => v.value === 'Stará'));
    rewriteFieldValue('diet', 'Stará', 'Nová', { formId: formA });
    assert.equal(getRegistration(regA).diet, 'Nová');
    assert.equal(getRegistration(regB).diet, 'Stará');
    rewriteRoomBedValues('Hotel Rada', 'Pokoj 01', 'Pokoj 02', { formId: formA });
    assert.equal(getRegistration(regA).accommodation_bed, 'Pokoj 02 / Lůžko 1');
    assert.equal(getRegistration(regB).accommodation_bed, 'Pokoj 01 / Lůžko 1');

    // 8. current_edition_form_id a zákaz smazání aktuálního ročníku i #1
    assert.throws(() => deleteForm(1), /#1/);
    setCurrentEditionFormId(formA, 'Test');
    assert.equal(getCurrentEditionFormId(), formA);
    assert.throws(() => deleteForm(formA), /Aktuální ročník/);
    setCurrentEditionFormId(baseEditionId, 'Test');

    // 9. deleteForm(formA) uklidí číselníky, přílohy, účty a kv schématu, aniž by sáhl na formB
    deleteForm(formA);
    formA = null;
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM catalogs WHERE form_id = ?').get(subA.account.formId).n, 0);
    assert.equal(kvGet(schemaKeyForForm(subA.account.formId), null), null);
    assert.equal(db.prepare('SELECT id FROM catalog_attachments WHERE id = ?').get(attA.id), undefined);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM lecturer_accounts WHERE form_id = ?').get(subA.account.formId).n, 0);
    assert.ok(findLecturerSessionByToken(subB.token), 'formB zůstává nedotčený');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    try { setCurrentEditionFormId(baseEditionId, 'Test cleanup'); } catch {}
    if (customFieldKey) { try { deleteCustomField(customFieldKey); } catch {} }
    if (formB) { try { deleteForm(formB); } catch {} }
    if (formA) { try { deleteForm(formA); } catch {} }
  }
});
