// Issue #369: view export works with inline credentials, never loses a tab on a narrow grid and never overwrites edition tabs.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JWT } from 'google-auth-library';
import { config } from '../src/config.js';
import { db, tx, kvGet, kvSet, createForm, deleteForm, updateForm, insertRegistration, deleteRegistration } from '../src/db.js';
import { COLUMNS } from '../src/fields.js';
import { nowLocal } from '../src/validate.js';
import { saveView } from '../src/db/repos/views.repo.js';
import { isReservedSheetTab, gridRowExpansion } from '../src/domain/sheet-targets.js';
import { checkSheetsConfig, getExportSheetDefaults } from '../src/services/sheets-client.js';
import {
  autoDiscoverExistingSavedViewTabs, exportViewToSheet, inspectExportedViewSheet, writeToExportedViewSheet,
} from '../src/services/sheets-views.js';
import { runSync, forcePush, stopSyncScheduler } from '../src/sheets.js';

const run = `v369${Date.now()}`;
const PRIMARY = `primary-${run}`;
const FOREIGN = `foreign-${run}`;
const MISSING_FILE = path.join(os.tmpdir(), `${run}-missing.json`);
const KV_KEYS = ['synced_view_sheets', 'unlinked_view_sheet_ids', 'sheets_sync_rev', 'sync_status'];
const wideColumns = [{ key: 'id', label: 'ID' }, ...COLUMNS.slice(0, 34)];
const narrowColumns = [{ key: 'id', label: 'ID' }, ...COLUMNS.slice(0, 2)];

const { privateKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const CREDENTIALS = JSON.stringify({ type: 'service_account', client_email: 'sheets@test.local', private_key: privateKey });

const colIndex = (letters) => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;

/** In-memory Google Sheets with real grid limits; no request leaves the process. */
class FakeSheets {
  constructor() {
    this.files = new Map();
    this.calls = [];
    this.fail = null;
    this.nextId = 1;
  }

  add(file, title, { rows = [], columnCount = 26, rowCount = 1000 } = {}) {
    if (!this.files.has(file)) this.files.set(file, []);
    const tab = { sheetId: this.nextId++, title, columnCount, rowCount, rows: rows.map((r) => [...r]) };
    this.files.get(file).push(tab);
    return tab;
  }

  tab(file, title) {
    const found = (this.files.get(file) || []).find((t) => t.title.toLowerCase() === title.toLowerCase());
    if (!found) throw new Error(`Unable to parse range: ${title}`);
    return found;
  }

  range(file, a1) {
    const [, title, from = '', row = '1', to = ''] = a1.match(/^'(.*)'(?:!([A-Z]+)(\d+)(?::([A-Z]+))?)?$/);
    return { tab: this.tab(file, title.replaceAll("''", "'")), col: from ? colIndex(from) : 0, row: Number(row) - 1, lastCol: to ? colIndex(to) : Infinity };
  }

  clear(file, a1) {
    const { tab, col, row, lastCol } = this.range(file, a1);
    assert.ok(row < tab.rowCount && col < tab.columnCount, `clear mimo mřížku: ${a1}`);
    tab.rows = tab.rows.map((r, i) => (i < row ? r : r.map((v, j) => (j >= col && j <= lastCol ? '' : v))));
  }

  write(file, a1, values) {
    const { tab, col, row } = this.range(file, a1);
    if (row + values.length > tab.rowCount || values.some((r) => col + r.length > tab.columnCount)) {
      throw new Error(`Range (${a1}) exceeds grid limits`);
    }
    values.forEach((r, i) => {
      const target = (tab.rows[row + i] ??= []);
      r.forEach((v, j) => { target[col + j] = v; });
    });
  }

  request = async ({ method, url, data }) => {
    const [, file, rest] = new URL(url).pathname.match(/\/spreadsheets\/([^/:]+)(.*)$/);
    const kind = rest === ':batchUpdate' ? Object.keys(data.requests[0])[0]
      : rest.startsWith('/values') ? `${method} ${rest.match(/:(\w+)$/)?.[1] ?? 'values'}` : 'meta';
    this.calls.push({ file, kind, data });
    if (this.fail === kind) throw new Error(`fake ${kind} failure`);
    const a1 = decodeURIComponent(rest.replace(/^\/values\//, '').replace(/:(clear|append)$/, ''));
    if (kind === 'meta') {
      return { data: { sheets: (this.files.get(file) || []).map(({ sheetId, title, rowCount, columnCount }) => ({ properties: { sheetId, title, gridProperties: { rowCount, columnCount } } })) } };
    }
    if (kind === 'addSheet') {
      const { sheetId, title, rowCount, columnCount } = this.add(file, data.requests[0].addSheet.properties.title);
      return { data: { replies: [{ addSheet: { properties: { sheetId, title, gridProperties: { rowCount, columnCount } } } }] } };
    }
    if (kind === 'appendDimension' || kind === 'deleteDimension') {
      for (const { appendDimension: a, deleteDimension: d } of data.requests) {
        const tab = this.files.get(file).find((t) => t.sheetId === (a ?? d.range).sheetId);
        if (a) tab[a.dimension === 'ROWS' ? 'rowCount' : 'columnCount'] += a.length;
        else tab.rows.splice(d.range.startIndex, 1);
      }
      return { data: {} };
    }
    if (kind === 'GET values') return { data: { values: this.range(file, a1).tab.rows.map((r) => [...r]) } };
    if (kind === 'PUT values') this.write(file, a1, data.values);
    else if (kind === 'POST clear') this.clear(file, a1);
    else if (kind === 'POST batchClear') data.ranges.forEach((r) => this.clear(file, r));
    else if (kind === 'POST append') { const { tab } = this.range(file, a1); tab.rows.push(...data.values); }
    else if (kind === 'POST batchUpdate') data.data.forEach((d) => this.write(file, d.range, d.values));
    else throw new Error(`neznámý požadavek ${kind}`);
    return { data: {} };
  };

  kinds() { return this.calls.map((c) => c.kind); }
}

const filled = (tab) => tab.rows.map((r) => r.filter((v) => v !== '')).filter((r) => r.length);

async function withSheets(fn) {
  const previousKv = KV_KEYS.map((k) => [k, kvGet(k, null)]);
  const previousConfig = Object.fromEntries(['serviceAccountFile', 'serviceAccountJson', 'sheetId', 'sheetTab', 'disableSheetsSync'].map((k) => [k, config[k]]));
  const previousRequest = JWT.prototype.request;
  const fake = new FakeSheets();
  const cleanups = [];
  try {
    Object.assign(config, { serviceAccountFile: MISSING_FILE, serviceAccountJson: CREDENTIALS, sheetId: PRIMARY });
    JWT.prototype.request = fake.request;
    kvSet('synced_view_sheets', []);
    kvSet('unlinked_view_sheet_ids', []);
    const userId = Number(tx(() => db.prepare(`
      INSERT INTO users (email, name, role, status, columns, access_admin, can_export, is_test, created_at)
      VALUES (?, 'Test 369', 'superadmin', 'active', '[]', 1, 1, 1, ?)
    `).run(`${run}.${Math.random()}@test.local`, nowLocal())).lastInsertRowid);
    cleanups.push(() => db.prepare('DELETE FROM users WHERE id = ?').run(userId));
    await fn({ fake, userId, cleanups });
  } finally {
    stopSyncScheduler();
    JWT.prototype.request = previousRequest;
    Object.assign(config, previousConfig);
    for (const cleanup of cleanups.reverse()) cleanup();
    tx(() => {
      for (const [key, value] of previousKv) {
        if (value === null) db.prepare('DELETE FROM kv WHERE key = ?').run(key);
        else kvSet(key, value);
      }
    });
  }
}

const exportTo = (tabName, extra = {}) => exportViewToSheet({ sheetUrl: FOREIGN, tabName, columns: narrowColumns, rows: [{ id: 1 }], ...extra });
const syncedView = (userId, spreadsheetId, tabName, columns = ['first_name']) => ({
  id: `${spreadsheetId}::${tabName.toLowerCase()}`, spreadsheetId, tabName, sheetId: 1, viewId: null, ownerUserId: userId,
  formId: 1, columns, filters: {}, q: '', sort: 'id', dir: 'asc', rowSnapshots: null,
});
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
