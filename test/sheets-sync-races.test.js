// Issue #370: Google Sheets runs never interleave, nothing written during a run is lost and unchanged data are not rewritten.
import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';
import {
  db, kvGet, kvSet, getSheetsSyncRevision, insertRegistration, deleteRegistration, createCustomField, deleteCustomField,
} from '../src/db.js';
import { withUniqueLabels } from '../src/domain/sheet-targets.js';
import { SHEETS_REQUEST_TIMEOUT_MS } from '../src/services/sheets-client.js';
import { exportViewToSheet, removeSyncedViewByViewId } from '../src/services/sheets-views.js';
import { runSync, forcePush, planOneWayTabSync, sheetsStatus } from '../src/sheets.js';
import { FOREIGN, PRIMARY, filled, syncedView, withSheets } from './helpers/fake-sheets.js';

const run = `v370${Date.now()}`;
const WRITES = ['PUT values', 'POST clear', 'POST batchClear', 'POST append', 'POST batchUpdate', 'deleteDimension'];
const views = () => kvGet('synced_view_sheets', []);
const status = () => kvGet('sync_status', {});
const stopped = (tabName) => db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'view_sync_stopped' AND note LIKE ?").get(`%„${tabName}“%`).n;
const httpError = (code) => Object.assign(new Error(`HTTP ${code}`), { response: { status: code } });
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
/** Lets the scheduled retry come without waiting for it. */
const retryNow = () => { const s = status(); kvSet('sync_status', { ...s, retry: { ...s.retry, at: 0 } }); };

const withSync = (fn) => withSheets(async (ctx) => {
  config.disableSheetsSync = false;
  kvSet('sync_status', {});
  const register = (name) => {
    const id = insertRegistration({ first_name: name, last_name: run, email: `${name}.${Math.random()}@test.local` });
    ctx.cleanups.push(() => deleteRegistration(id));
    return id;
  };
  await fn({ ...ctx, register });
});
const hasName = (tab, name) => tab.rows.some((r) => r.includes(name));
const participants = (fake) => fake.files.get(PRIMARY).find((t) => t.title !== 'Workshopy' && !t.title.startsWith('Pohled'));

test('#370 souběžné forcePush běží striktně za sebou', () => withSync(async ({ fake }) => {
  await forcePush('Test 370');
  fake.calls = [];
  await forcePush('Test 370');
  const single = fake.kinds();

  fake.calls = [];
  const gate = fake.hold((kind) => kind === 'PUT values');
  const pushes = [1, 2, 3].map(() => forcePush('Test 370'));
  await gate.reached;
  await settle();
  assert.deepEqual(fake.kinds(), single.slice(0, single.indexOf('PUT values') + 1), 'druhý čeká na dokončení prvního');
  assert.equal(sheetsStatus().running, true);
  gate.open();
  await Promise.all(pushes);
  assert.deepEqual(fake.kinds(), [...single, ...single, ...single]);
  assert.equal(sheetsStatus().running, false);
}));

test('#370 registrace vzniklá během forcePush i runSync se neoznačí za synchronizovanou', () => withSync(async ({ fake, register }) => {
  for (const [i, start] of [() => forcePush('Test 370'), () => runSync()].entries()) {
    const gate = fake.hold((kind, file) => file === PRIMARY && kind === ['PUT values', 'GET values'][i]);
    const before = getSheetsSyncRevision();
    const running = start();
    await gate.reached;
    register(`Pozdni${i}`);
    gate.open();
    await running;
    assert.equal(status().lastSyncedRev, before);
    assert.equal(sheetsStatus().dirty, true);
    assert.equal(hasName(participants(fake), `Pozdni${i}`), false);
    assert.equal((await runSync({ force: false })).lastResult, 'ok');
    assert.equal(hasName(participants(fake), `Pozdni${i}`), true);
  }
}));

test('#370 požadavky během běhu se sloučí do jednoho opakování a každý dostane svůj výsledek', () => withSync(async ({ fake, register }) => {
  const passes = () => fake.calls.filter((c) => c.kind === 'GET values').length;
  await runSync();
  fake.calls = [];
  await runSync();
  const single = passes();

  fake.calls = [];
  const gate = fake.hold((kind) => kind === 'GET values');
  const first = runSync();
  await gate.reached;
  register('Sloucena');
  const later = Array.from({ length: 10 }, (_, i) => runSync({ force: i === 5 }));
  gate.open();
  const results = await Promise.all([first, ...later]);
  assert.equal(passes(), 2 * single);
  assert.equal(results[0].lastSyncedRev, getSheetsSyncRevision() - 1);
  for (const r of results.slice(1)) assert.equal(r.lastSyncedRev, getSheetsSyncRevision());
  assert.equal(hasName(participants(fake), 'Sloucena'), true);
  assert.equal((await runSync({ force: false })).skipped, true);
}));

test('#370 runSync během forcePush se odbaví po něm', () => withSync(async ({ fake, register }) => {
  const gate = fake.hold((kind) => kind === 'PUT values');
  const push = forcePush('Test 370');
  await gate.reached;
  register('PoPushi');
  const sync = runSync({ force: false });
  gate.open();
  await push;
  assert.equal((await sync).lastResult, 'ok');
  assert.equal(hasName(participants(fake), 'PoPushi'), true);
}));

test('#370 změny pohledů během běhu platí: nový zůstane, odpojený se nevrátí, odebraný vlastník se nezapíše', () => withSync(async ({ fake, userId, register }) => {
  register('Pohledova');
  for (const start of [() => runSync(), () => forcePush('Test 370')]) {
    const tabs = Object.fromEntries(['Drzi', 'Odpojeny', 'Pauza', 'Novy'].map((n) => [n, fake.add(FOREIGN, `${n} ${Math.random()}`)]));
    const sv = (name, extra = {}) => ({ ...syncedView(userId, FOREIGN, tabs[name].title), sheetId: tabs[name].sheetId, ...extra });
    kvSet('synced_view_sheets', [sv('Drzi'), sv('Odpojeny', { viewId: 987654 }), sv('Pauza', { ownerUserId: null })]);
    const gate = fake.hold((kind, file) => file === PRIMARY && kind !== 'meta');
    const running = start();
    await gate.reached;
    removeSyncedViewByViewId(987654);
    kvSet('synced_view_sheets', [
      ...views().map((v) => (v.id === sv('Pauza').id ? { ...v, needsNewExport: true } : { ...v, columns: ['last_name'] })),
      sv('Novy', { rowSnapshots: { 1: { first_name: 'x' } } }),
    ]);
    gate.open();
    await running;

    const after = new Map(views().map((v) => [v.id, v]));
    assert.deepEqual([...after.keys()], ['Drzi', 'Pauza', 'Novy'].map((n) => sv(n).id));
    assert.deepEqual(after.get(sv('Drzi').id).columns, ['last_name']);
    assert.ok(Object.values(after.get(sv('Drzi').id).rowSnapshots).some((s) => s.last_name === run));
    assert.deepEqual([after.get(sv('Pauza').id).needsNewExport, after.get(sv('Pauza').id).paused], [true, true]);
    assert.ok(kvGet('unlinked_view_sheet_ids', []).includes(sv('Odpojeny').id));
    assert.deepEqual([tabs.Odpojeny.rows, tabs.Pauza.rows], [[], []]);
  }
}));

test('#370 export pohledu z dialogu počká na běžící synchronizaci a zůstane propojený', () => withSync(async ({ fake, userId }) => {
  const gate = fake.hold((kind) => kind === 'GET values');
  const running = runSync();
  await gate.reached;
  const exporting = exportViewToSheet({
    sheetUrl: FOREIGN, tabName: 'Z dialogu', columns: [{ key: 'id', label: 'ID' }, { key: 'first_name', label: 'Jméno' }], rows: [], viewConfig: { ownerUserId: userId },
  });
  await settle();
  assert.equal(fake.calls.some((c) => c.file === FOREIGN), false);
  gate.open();
  await Promise.all([running, exporting]);
  assert.deepEqual(views().map((v) => v.tabName), ['Z dialogu']);
  assert.equal(sheetsStatus().dirty, true);
}));

test('#370 smazaný list pohledu se odpojí a zapíše do auditu jednou, i když zbytek běhu selže', () => withSync(async ({ fake, userId }) => {
  const name = `Smazany ${run}`;
  fake.files.set(FOREIGN, []);
  kvSet('synced_view_sheets', [syncedView(userId, FOREIGN, name)]);
  fake.fail = (kind) => (kind === 'GET values' ? new Error('pád') : null);
  await assert.rejects(runSync(), /pád/);
  await assert.rejects(runSync(), /pád/);
  assert.equal(stopped(name), 1);
  assert.deepEqual(views(), []);
  assert.ok(kvGet('unlinked_view_sheet_ids', []).includes(`${FOREIGN}::${name.toLowerCase()}`));
}));

test('#370 pád běhu nezablokuje další a nehotový zápis se zopakuje i beze změny dat, s rostoucím odstupem', () => withSync(async ({ fake, register }) => {
  register('Obnova');
  await forcePush('Test 370');
  const before = structuredClone(participants(fake).rows);

  fake.fail = 'PUT values';
  const failed = forcePush('Test 370');
  const next = forcePush('Test 370');
  await assert.rejects(failed, /fake PUT values failure/);
  await assert.rejects(next, /fake PUT values failure/);
  assert.deepEqual(participants(fake).rows, before, 'selhaný zápis list nevyprázdní');
  assert.deepEqual([status().lastResult, sheetsStatus().dirty, status().retry.attempts], ['error', true, 2]);

  fake.calls = [];
  assert.equal((await runSync({ force: false })).skipped, true, 'opakování má odstup');
  assert.deepEqual(fake.calls, []);

  fake.fail = null;
  retryNow();
  participants(fake).rows.length = 1;
  assert.equal((await runSync({ force: false })).lastResult, 'ok');
  assert.equal(hasName(participants(fake), 'Obnova'), true);
  assert.equal(status().retry, undefined);
  assert.equal((await runSync({ force: false })).skipped, true);
}));

test('#370 odstup opakování roste nejvýš do 30 minut a změna dat ho zruší', () => withSync(async ({ fake, register }) => {
  fake.fail = 'GET values';
  const delays = [];
  for (let i = 0; i < 12; i++) {
    await assert.rejects(runSync({ force: false }));
    delays.push(Math.round((status().retry.at - Date.now()) / 30_000));
    retryNow();
  }
  assert.deepEqual(delays, [1, 2, 4, 8, 16, 32, 60, 60, 60, 60, 60, 60]);
  await assert.rejects(runSync({ force: false }));
  register('Zmena');
  await assert.rejects(runSync({ force: false }), /GET values/);
}));

test('#370 Google neodpoví: požadavek po limitu skončí a fronta pokračuje', (t) => withSync(async ({ fake }) => {
  await runSync();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const gate = fake.hold((kind) => kind === 'PUT values'); // PUT se po vypršení opakuje, další pokus projde
  const push = forcePush('Test 370');
  await gate.reached;
  t.mock.timers.tick(SHEETS_REQUEST_TIMEOUT_MS);
  await settle();
  t.mock.timers.tick(500);
  assert.equal((await push).lastResult, 'ok');

  const clear = fake.hold((kind) => kind === 'POST batchClear');
  const stuck = forcePush('Test 370');
  const waiting = runSync();
  await clear.reached;
  t.mock.timers.tick(SHEETS_REQUEST_TIMEOUT_MS);
  await assert.rejects(stuck, /neodpověděl/);
  assert.equal((await waiting).lastResult, 'ok');
}));

test('#370 forcePush: selhaný úklid pohledu se nezamlčí a příští běh ho dokončí', () => withSync(async ({ fake, userId, register }) => {
  register('Uklid');
  const tab = fake.add(FOREIGN, 'Uklid', { rows: Array.from({ length: 500 }, (_, i) => [`stary ${i}`]) });
  kvSet('synced_view_sheets', [syncedView(userId, FOREIGN, 'Uklid')]);
  fake.fail = (kind, file) => (file === FOREIGN && kind === 'POST batchClear' ? new Error('úklid selhal') : null);
  const result = await forcePush('Test 370');
  assert.equal(result.lastResult, 'error');
  assert.match(result.lastError, /„Uklid“.*úklid selhal/);
  assert.equal(sheetsStatus().dirty, true);
  assert.equal(hasName(tab, 'stary 499'), true);

  fake.fail = null;
  retryNow();
  assert.equal((await runSync({ force: false })).lastResult, 'ok');
  assert.equal(hasName(tab, 'stary 499'), false);
  assert.deepEqual([status().lastError, sheetsStatus().dirty], [null, false]);
}));

test('#370 runSync: nepřečtená tabulka pohledu běh neoznačí za hotový, ostatní listy se zapíšou', () => withSync(async ({ fake, userId, register }) => {
  register('Vypadek');
  const other = fake.add(PRIMARY, `Pohled ${run}`);
  const lost = fake.add(FOREIGN, 'Vypadek');
  kvSet('synced_view_sheets', [syncedView(userId, FOREIGN, 'Vypadek'), syncedView(userId, PRIMARY, other.title)]);
  for (const failing of ['meta', 'GET values', 'PUT values']) {
    lost.rows = [];
    fake.fail = (kind, file) => (file === FOREIGN && kind === failing ? new Error('výpadek') : null);
    const result = await runSync();
    assert.match(result.lastError, /„Vypadek“.*výpadek/, failing);
    assert.deepEqual([hasName(participants(fake), 'Vypadek'), hasName(other, 'Vypadek'), sheetsStatus().dirty], [true, true, true]);
    fake.fail = null;
    retryNow();
    assert.equal((await runSync({ force: false })).lastResult, 'ok');
    assert.equal(hasName(lost, 'Vypadek'), true);
  }
}));

test('#370 smazaná nebo nedostupná tabulka pohledu: zkusí se jen při další změně, bez auditu', () => withSync(async ({ fake, userId, register }) => {
  const audits = () => db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action LIKE 'view_sync%'").get().n;
  const logs = () => db.prepare("SELECT COUNT(*) AS n FROM service_logs WHERE source = 'sheets'").get().n;
  kvSet('synced_view_sheets', [syncedView(userId, FOREIGN, 'Nedostupny')]);
  for (const code of [404, 403]) {
    kvSet('sync_status', {});
    fake.fail = (kind, file) => (file === FOREIGN ? httpError(code) : null);
    const before = [audits(), logs()];
    const result = await runSync();
    assert.match(result.lastError, /„Nedostupny“/);
    assert.equal(result.lastSyncedRev, getSheetsSyncRevision());
    fake.calls = [];
    assert.equal((await runSync({ force: false })).skipped, true);
    assert.deepEqual(fake.calls, []);

    register(`Zkus${code}`);
    await runSync({ force: false });
    assert.equal(fake.calls.filter((c) => c.file === FOREIGN).length, 1);
    assert.deepEqual([audits(), logs()], [before[0], before[1] + 1], 'stejná chyba se zapíše do servisního logu jednou');
    assert.equal(views().length, 1, 'propojení zůstává');
  }
}));

test('#370 shodné popisky vlastních otázek: každá má svůj sloupec a druhý běh nic nezapisuje', () => withSync(async ({ fake, cleanups, register }) => {
  const keys = ['ID', 'Jméno', 'Souhlas GDPR', `Stejna ${run}`, `Stejna ${run}`].map((label) => createCustomField({ label, type: 'text', formId: 1 }));
  cleanups.push(() => keys.forEach((key) => deleteCustomField(key, { formId: 1 })));
  const id = register('Popisek');
  db.prepare(`UPDATE registrations SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run('a', ' b \r\nc\n', 'd', 'e', 'f', id);
  const check = async (start) => {
    await start();
    const tab = participants(fake);
    const row = tab.rows.find((r) => r.includes('Popisek'));
    const value = (label) => row[tab.rows[0].indexOf(label)];
    assert.equal(new Set(tab.rows[0]).size, tab.rows[0].length, 'hlavičky jsou jedinečné');
    assert.match(value('ID'), /^\d+$/);
    assert.deepEqual(
      [value('ID (2)'), value('Jméno'), value('Jméno (2)'), value('Souhlas GDPR (2)'), value(`Stejna ${run}`), value(`Stejna ${run} (2)`)],
      ['a', 'Popisek', ' b \r\nc\n', 'd', 'e', 'f'],
    );
    fake.calls = [];
    await runSync();
    assert.deepEqual(fake.kinds().filter((k) => WRITES.includes(k)), []);
  };
  await check(() => runSync());
  fake.files.set(PRIMARY, []);
  await check(() => forcePush('Test 370'));
}));

test('#370 withUniqueLabels(): systémový sloupec a první výskyt si název nechají', () => {
  const labels = (list) => withUniqueLabels(list.map(([label, isCustom], key) => ({ key, label, isCustom }))).map((c) => c.label);
  assert.deepEqual(labels([['A'], ['B', true], ['C']]), ['A', 'B', 'C']);
  assert.deepEqual(labels([['GDPR', true], ['GDPR']]), ['GDPR (2)', 'GDPR']);
  assert.deepEqual(labels([['X', true], ['X', true], ['X (2)', true], [' X ', true]]), ['X', 'X (3)', 'X (2)', 'X (4)']);
  assert.deepEqual(labels([['ID', true]]), ['ID (2)']);
});

test('#370 list, který už má duplicitní hlavičky a ruční sloupce: nic se nepřejmenuje, nepřesune ani nepřepíše', () => {
  const columns = [{ key: 'a', label: 'X' }, { key: 'b', label: 'X' }];
  const formRecs = [{ seq_id: 1, a: 'A', b: 'B' }];
  const plan = (rows) => planOneWayTabSync({ header: rows[0], rows, formRecs, columns, tabName: 'T' });
  // Poznámka vpravo bez hlavičky nesmí zmizet pod novým sloupcem.
  const rows = [['ID', 'X', 'X', 'Ručně'], ['1', 'B', 'stará', 'můj text', 'bez hlavičky']];
  const first = plan(rows);
  assert.deepEqual(first.header, ['ID', 'X', 'X', 'Ručně', '', 'X (2)']);
  assert.deepEqual(first.cellWrites, [
    { range: "'T'!F1", values: [['X (2)']] },
    { range: "'T'!B2", values: [['A']] },
    { range: "'T'!F2", values: [['B']] },
  ]);
  const second = plan([first.header, ['1', 'A', 'stará', 'můj text', 'bez hlavičky', 'B']]);
  assert.deepEqual([second.cellWrites, second.rowsToDelete, second.toAppend, second.header], [[], [], [], first.header]);
});

test('#370 mezera a konec řádku na okraji nespouští přepis; skutečná změna ano a zapíše se beze změny', () => {
  const plan = (cell, value) => planOneWayTabSync({
    header: ['ID', 'X'], rows: [['ID', 'X'], ['1', cell]], formRecs: [{ seq_id: 1, a: value }], columns: [{ key: 'a', label: 'X' }], tabName: 'T',
  }).cellWrites;
  assert.deepEqual(plan('text ', 'text\n'), []);
  assert.deepEqual(plan('a\nb', ' a\r\nb '), []);
  assert.deepEqual(plan('jiný', ' text '), [{ range: "'T'!B2", values: [[' text ']] }]);
});
