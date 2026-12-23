// Issue #369: view export works with inline credentials, never loses a tab on a narrow grid and never overwrites edition tabs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../src/config.js';
import { db, kvGet, kvSet, createForm, deleteForm, updateForm, insertRegistration, deleteRegistration } from '../src/db.js';
import { COLUMNS } from '../src/fields.js';
import { saveView } from '../src/db/repos/views.repo.js';
import { isReservedSheetTab, gridRowExpansion } from '../src/domain/sheet-targets.js';
import { checkSheetsConfig, getExportSheetDefaults } from '../src/services/sheets-client.js';
import {
  autoDiscoverExistingSavedViewTabs, exportViewToSheet, inspectExportedViewSheet, writeToExportedViewSheet,
} from '../src/services/sheets-views.js';
import { runSync, forcePush } from '../src/sheets.js';
import { CREDENTIALS, FOREIGN, MISSING_FILE, PRIMARY, filled, syncedView, withSheets } from './helpers/fake-sheets.js';

const run = `v369${Date.now()}`;
const wideColumns = [{ key: 'id', label: 'ID' }, ...COLUMNS.slice(0, 34)];
const narrowColumns = [{ key: 'id', label: 'ID' }, ...COLUMNS.slice(0, 2)];

const exportTo = (tabName, extra = {}) => exportViewToSheet({ sheetUrl: FOREIGN, tabName, columns: narrowColumns, rows: [{ id: 1 }], ...extra });
const pausedAudits = (tabName) => db.prepare("SELECT note FROM audit_log WHERE action = 'view_sync_paused' AND note LIKE ?").all(`%„${tabName}“%`);

test('#369 klíč jen v GOOGLE_SERVICE_ACCOUNT_JSON: okno exportu i export fungují', () => withSheets(async ({ fake }) => {
  assert.equal(fs.existsSync(config.serviceAccountFile), false);
  for (const json of [CREDENTIALS, Buffer.from(CREDENTIALS).toString('base64')]) {
    config.serviceAccountJson = json;
    const defaults = getExportSheetDefaults();
    assert.deepEqual([defaults.configured, defaults.serviceAccountEmail], [true, 'sheets@test.local']);
    assert.equal((await exportTo('Pohled')).ok, true);
  }
  assert.equal(fake.tab(FOREIGN, 'Pohled').rows[0][0], 'ID');
}));

test('#369 neplatný nebo chybějící klíč: česká chyba bez obsahu klíče a bez požadavku na Google', () => withSheets(async ({ fake, cleanups }) => {
  const file = path.join(os.tmpdir(), `${run}-bad.json`);
  fs.writeFileSync(file, 'tajne-heslo {');
  cleanups.push(() => fs.rmSync(file, { force: true }));
  config.disableSheetsSync = false;
  for (const [json, keyFile, expected] of [
    ['{"private_key": "tajne-heslo"', MISSING_FILE, /Neplatný JSON v GOOGLE_SERVICE_ACCOUNT_JSON/],
    ['tajne-heslo', MISSING_FILE, /Neplatný JSON v GOOGLE_SERVICE_ACCOUNT_JSON/],
    ['', MISSING_FILE, /Chybí JSON klíč/],
    ['', file, /Neplatný JSON klíč/],
  ]) {
    Object.assign(config, { serviceAccountJson: json, serviceAccountFile: keyFile });
    assert.equal(getExportSheetDefaults().configured, false);
    assert.match(checkSheetsConfig().reason, expected);
    await assert.rejects(exportTo('Pohled'), (e) => expected.test(e.message) && !e.message.includes('tajne'));
  }
  assert.deepEqual(fake.calls, []);
}));

test('#369 export 35 sloupců do listu s 26: nejdřív rozšíření, pak zápis', () => withSheets(async ({ fake }) => {
  assert.equal(wideColumns.length, 35);
  const old = fake.add(FOREIGN, 'Stary', { rows: [['ID', 'x'], ['1', 'y'], ['2', 'zbytek']] });
  await exportTo('stary', { columns: wideColumns });
  assert.deepEqual(fake.kinds().filter((k) => k !== 'meta'), ['appendDimension', 'PUT values', 'POST batchClear']);
  assert.equal(old.columnCount, 35);
  assert.deepEqual(old.rows[0], wideColumns.map((c) => c.label));
  assert.equal(filled(old).length, 2, 'starý řádek navíc zmizí');

  fake.calls = [];
  await exportTo('Novy', { columns: wideColumns });
  assert.deepEqual(fake.kinds(), ['meta', 'addSheet', 'appendDimension', 'PUT values', 'POST batchClear']);

  fake.calls = [];
  await exportTo('Novy');
  assert.ok(!fake.kinds().includes('appendDimension'), 'dost široký list se nerozšiřuje');
  assert.deepEqual(filled(fake.tab(FOREIGN, 'Novy')), [narrowColumns.map((c) => c.label), ['1']]);
}));

test('#369 export víc než 1000 řádků rozšíří i řádky', () => withSheets(async ({ fake }) => {
  assert.equal(gridRowExpansion({ sheetId: 1 }, 1000), null);
  const rows = Array.from({ length: 1200 }, (_, i) => ({ id: i + 1 }));
  await exportTo('Velky', { rows });
  const tab = fake.tab(FOREIGN, 'Velky');
  assert.deepEqual([tab.rowCount, tab.rows.length, tab.columnCount], [1201, 1201, 26]);
}));

test('#369 selže-li rozšíření nebo zápis, původní obsah listu zůstane', () => withSheets(async ({ fake, userId }) => {
  const before = [['ID', 'Poznámka'], ['1', 'důležité']];
  const tab = fake.add(FOREIGN, 'Obsah', { rows: before });
  const columns = COLUMNS.slice(0, 34).map((c) => c.key);
  const sv = syncedView(userId, FOREIGN, 'Obsah', columns);
  for (const kind of ['appendDimension', 'PUT values']) {
    fake.fail = kind;
    await assert.rejects(exportTo('Obsah', { columns: wideColumns }), /fake/);
    await assert.rejects(writeToExportedViewSheet({ sv, actualTabName: 'Obsah', currentSheetRows: before }), /fake/);
    assert.deepEqual(tab.rows, before, kind);
  }
  assert.deepEqual(kvGet('synced_view_sheets', []), []);
}));

test('#369 synchronizace pohledu s 35 sloupci rozšíří list před zápisem, podruhé už ne', () => withSheets(async ({ fake, userId, cleanups }) => {
  const regId = insertRegistration({ first_name: 'Test', last_name: run, email: `${run}@test.local` });
  cleanups.push(() => deleteRegistration(regId));
  const tab = fake.add(FOREIGN, 'Sync', { rows: [['ID']] });
  const sv = syncedView(userId, FOREIGN, 'Sync', COLUMNS.slice(0, 34).map((c) => c.key));
  const sync = async () => {
    fake.calls = [];
    const state = await inspectExportedViewSheet(sv);
    await writeToExportedViewSheet({ sv, ...state });
    return fake.kinds();
  };
  assert.deepEqual(await sync(), ['meta', 'GET values', 'appendDimension', 'PUT values', 'POST batchClear']);
  assert.equal(tab.columnCount, 35);
  assert.deepEqual(await sync(), ['meta', 'GET values']);

  sv.columns = ['first_name'];
  assert.ok(!(await sync()).includes('appendDimension'));
  assert.deepEqual(filled(tab)[0].length, 2, 'odebrané sloupce z listu zmizí');

  fake.files.set(FOREIGN, []);
  await assert.rejects(writeToExportedViewSheet({ sv, actualTabName: 'Sync' }), /„Sync“ v Google Sheets neexistuje/);
}));

test('#369 isReservedSheetTab(): velikost písmen, mezery, Unicode a listy všech ročníků; jiná tabulka je volná', () => {
  const forms = [{ id: 1, sheet_tab: 'Tábor 2026' }, { id: 2, sheet_tab: 'Tábor 2027', sheet_spreadsheet_id: 'EDITION' }, { id: 3, sheet_tab: 'Tábor 2028' }];
  const check = (spreadsheetId, tabName) => isReservedSheetTab({ spreadsheetId, tabName, forms, defaultSheetId: 'MAIN', defaultTab: 'Registrace' });
  for (const name of ['Workshopy', 'WORKSHOPY', ' workshopy\u00a0', 'Účastníci', 'účastníci'.normalize('NFD'), 'ÚČASTNÍCI', 'registrace', 'tábor 2026', 'Tábor 2027', 'Tábor 2028']) {
    assert.equal(check('MAIN', name), true, name);
    assert.equal(check('EDITION', name), true, name);
    assert.equal(check('OTHER', name), false, name);
  }
  for (const name of ['Workshopy 2', 'Můj pohled', '']) assert.equal(check('MAIN', name), false, name);
});

test('#369 export do hlavního listu ročníku je odmítnut, v cizí tabulce je název volný', () => withSheets(async ({ fake, cleanups }) => {
  const edition = `${'E'.repeat(20)}${run}`;
  const formId = createForm({ slug: run, title: `Rocnik ${run}`.slice(0, 26) });
  cleanups.push(() => deleteForm(formId));
  const { sheet_tab: ownTab } = updateForm(formId, { sheetSpreadsheet: edition });
  config.sheetTab = 'Hlavni';
  for (const file of [PRIMARY, edition]) {
    const before = [['ID', 'Název'], ['1', 'Workshop']];
    const main = fake.add(file, 'Workshopy', { rows: before });
    for (const name of ['Workshopy', ' WORKSHOPY ', `Workshopy${' '.repeat(80)}x`, 'Účastníci', 'Účastníci'.normalize('NFD'), 'hlavni', ownTab]) {
      await assert.rejects(exportTo(name, { sheetUrl: file }), (e) => e.message.includes(name.trim().slice(0, 9)) && /patří ročníku/.test(e.message));
    }
    assert.deepEqual(main.rows, before);
  }
  await assert.rejects(exportTo('Workshopy', { sheetUrl: '' }), /„Workshopy“ patří ročníku/);
  assert.deepEqual(fake.calls, []);
  assert.deepEqual(kvGet('synced_view_sheets', []), []);
  assert.equal((await exportTo('Workshopy')).ok, true);
}));

test('#369 autoDiscover nepropojí pohled pojmenovaný jako hlavní list', () => withSheets(async ({ fake, userId }) => {
  for (const name of ['Workshopy', 'účastníci', 'Tab ročníku', `Volny ${run}`]) {
    fake.add(PRIMARY, name);
    saveView(userId, name, { columns: ['first_name'] });
  }
  await autoDiscoverExistingSavedViewTabs([{ id: 1, sheet_tab: 'Tab ročníku' }]);
  assert.deepEqual(kvGet('synced_view_sheets', []).map((sv) => sv.tabName), [`Volny ${run}`]);
}));

test('#369 pohled už propojený s hlavním listem se pozastaví: sync ani přepsání listů ho nezapíšou', () => withSheets(async ({ fake, userId, cleanups }) => {
  config.disableSheetsSync = false;
  const { sheet_tab: previousTab } = db.prepare('SELECT sheet_tab FROM forms WHERE id = 1').get();
  cleanups.push(() => updateForm(1, { sheetTab: previousTab }));
  const workshops = fake.add(PRIMARY, 'Workshopy');
  const ok = fake.add(PRIMARY, `Pohled ${run}`);
  const auditsBefore = pausedAudits('Workshopy').length;
  kvSet('synced_view_sheets', [syncedView(userId, PRIMARY, 'Workshopy', ['last_name']), syncedView(userId, PRIMARY, ok.title)]);

  for (const push of [() => runSync(), () => runSync(), () => forcePush('Test 369')]) {
    await push();
    assert.equal(workshops.rows[0][0], 'ID');
    assert.ok(!workshops.rows[0].includes(COLUMNS.find((c) => c.key === 'last_name').label));
    assert.equal(ok.rows[0].length, 2);
  }
  assert.deepEqual(kvGet('synced_view_sheets', []).map((sv) => Boolean(sv.paused)), [true, false]);
  const audits = pausedAudits('Workshopy');
  assert.equal(audits.length, auditsBefore + 1, 'jeden zápis do auditu');
  assert.match(audits.at(-1).note, /patří ročníku/);

  // Přejmenování listu ročníku na název listu pohledu: vyhrává ročník.
  updateForm(1, { sheetTab: ok.title.slice(0, 30) });
  await runSync();
  assert.ok(ok.rows[0].length > 2);
  assert.equal(kvGet('synced_view_sheets', [])[1].paused, true);

  // Po uvolnění názvu se pohled sám obnoví.
  updateForm(1, { sheetTab: previousTab });
  await runSync();
  assert.deepEqual([filled(ok)[0].length, kvGet('synced_view_sheets', [])[1].paused], [2, undefined]);
}));
