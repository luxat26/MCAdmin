import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { resolveDisableSheetsSync, config } from '../src/config.js';
import {
  db,
  kvGet,
  kvSet,
  getSheetsSyncRevision,
  bumpSheetsSyncRevision,
  insertRegistration,
  updateRegistrationField,
  deleteRegistration,
} from '../src/db.js';
import {
  matchesViewFilters,
  isTransientSheetsError,
  executeWithSheetsRetry,
  requestSync,
  runSync,
  sheetsStatus,
  stopSyncScheduler,
  planOneWayTabSync,
  ensureCustomTab,
  getExportSheetDefaults,
  removeSyncedViewByViewId,
  exportViewToSheet,
} from '../src/sheets.js';
import * as sheetsClient from '../src/services/sheets-client.js';
import * as sheetsViews from '../src/services/sheets-views.js';

test('Synchronizace pohledů: matchesViewFilters()', async (t) => {
  const row1 = {
    id: 10,
    seq_id: 10,
    first_name: 'Simona',
    last_name: 'Konečná',
    gender: 'Žena',
    city: 'Brno',
    allergies: 'Celiakie, pyl',
    tshirt_size: 'M'
  };

  const row2 = {
    id: 11,
    seq_id: 11,
    first_name: 'Petr',
    last_name: 'Novák',
    gender: 'Muž',
    city: 'Praha',
    allergies: '',
    tshirt_size: 'XL'
  };

  await t.test('Filtruje podle jedné hodnoty sloupce', () => {
    assert.equal(matchesViewFilters(row1, { gender: { values: ['Žena'] } }), true);
    assert.equal(matchesViewFilters(row2, { gender: { values: ['Žena'] } }), false);
  });

  await t.test('Filtruje podle pole více povolených hodnot', () => {
    const filter = { city: { values: ['Brno', 'Ostrava'] } };
    assert.equal(matchesViewFilters(row1, filter), true);
    assert.equal(matchesViewFilters(row2, filter), false);
  });

  await t.test('Filtruje textovým vyhledáváním v konkrétním sloupci', () => {
    const filter = { allergies: { text: 'celiakie' } };
    assert.equal(matchesViewFilters(row1, filter), true);
    assert.equal(matchesViewFilters(row2, filter), false);
  });

  await t.test('Filtruje globálním hledáním q přes všechny sloupce', () => {
    assert.equal(matchesViewFilters(row1, {}, 'konecna'), true);
    assert.equal(matchesViewFilters(row2, {}, 'konecna'), false);
    assert.equal(matchesViewFilters(row2, {}, '11'), true);
  });

  await t.test('Kombinace více filtrů (AND logika)', () => {
    const combined = {
      gender: { values: ['Žena'] },
      city: { values: ['Brno'] },
    };
    assert.equal(matchesViewFilters(row1, combined), true);

    const nonMatching = {
      gender: { values: ['Žena'] },
      city: { values: ['Praha'] },
    };
    assert.equal(matchesViewFilters(row1, nonMatching), false);
  });
});

test('Google Sheets retry: isTransientSheetsError() rozlišuje GET vs. POST', () => {
  const errWithStatus = (status) => ({ response: { status } });

  for (const status of [429, 500, 502, 503, 504]) {
    assert.equal(isTransientSheetsError(errWithStatus(status), 'GET'), true, `GET ${status}`);
  }
  assert.equal(isTransientSheetsError(errWithStatus(403), 'GET'), false, 'GET 403');

  for (const status of [429, 502, 503]) {
    assert.equal(isTransientSheetsError(errWithStatus(status), 'POST'), true, `POST ${status}`);
  }
  for (const status of [500, 504, 403]) {
    assert.equal(isTransientSheetsError(errWithStatus(status), 'POST'), false, `POST ${status}`);
  }

  const unavailableErr = { response: { data: { error: { status: 'UNAVAILABLE' } } } };
  assert.equal(isTransientSheetsError(unavailableErr, 'GET'), true);
  assert.equal(isTransientSheetsError(unavailableErr, 'POST'), true);

  const resetErr = { code: 'ECONNRESET' };
  assert.equal(isTransientSheetsError(resetErr, 'GET'), true);
  assert.equal(isTransientSheetsError(resetErr, 'POST'), false);

  const refusedErr = { code: 'ECONNREFUSED' };
  assert.equal(isTransientSheetsError(refusedErr, 'GET'), true);
  assert.equal(isTransientSheetsError(refusedErr, 'POST'), true);
});

test('Google Sheets retry: executeWithSheetsRetry()', async (t) => {
  await t.test('Zotaví se na 3. pokus po dvou chybách 503', async () => {
    let attempts = 0;
    const result = await executeWithSheetsRetry(
      async () => {
        attempts += 1;
        if (attempts <= 2) {
          const err = new Error('The service is currently unavailable.');
          err.response = { status: 503 };
          throw err;
        }
        return 'ok';
      },
      { method: 'GET', retryDelays: [0, 0], sleep: async () => {} }
    );

    assert.equal(result, 'ok');
    assert.equal(attempts, 3);
  });

  await t.test('Okamžitě selže (1 pokus) při 403', async () => {
    let attempts = 0;
    await assert.rejects(
      () =>
        executeWithSheetsRetry(
          async () => {
            attempts += 1;
            const err = new Error('Forbidden');
            err.response = { status: 403 };
            throw err;
          },
          { method: 'GET', retryDelays: [0, 0], sleep: async () => {} }
        ),
      /Forbidden/
    );
    assert.equal(attempts, 1);
  });

  await t.test('Neopakuje 504 na POST (1 pokus)', async () => {
    let attempts = 0;
    await assert.rejects(
      () =>
        executeWithSheetsRetry(
          async () => {
            attempts += 1;
            const err = new Error('Gateway Timeout');
            err.response = { status: 504 };
            throw err;
          },
          { method: 'POST', retryDelays: [0, 0], sleep: async () => {} }
        ),
      /Gateway Timeout/
    );
    assert.equal(attempts, 1);
  });

  await t.test('Po vyčerpání pokusů při trvalém 503 vyhodí chybu', async () => {
    let attempts = 0;
    await assert.rejects(
      () =>
        executeWithSheetsRetry(
          async () => {
            attempts += 1;
            const err = new Error('The service is currently unavailable.');
            err.response = { status: 503 };
            throw err;
          },
          { method: 'GET', retryDelays: [0, 0], sleep: async () => {} }
        ),
      /unavailable/
    );
    assert.equal(attempts, 3);
  });
});

test('Google Sheets scheduler: stopSyncScheduler() lze bezpečně zavolat bez výjimky', () => {
  assert.doesNotThrow(() => stopSyncScheduler());
});

test('Jednosměrná synchronizace (MCAdmin -> Sheets): planOneWayTabSync() & statická bezpečnost', async (t) => {
  const testCols = [
    { key: 'first_name', label: 'Jméno' },
    { key: 'last_name', label: 'Příjmení' },
    { key: 'city', label: 'Město' },
  ];

  await t.test('1. Ruční změna v buňce Sheets je přepsána autoritativní hodnotou z MCAdmin DB', () => {
    const plan = planOneWayTabSync({
      header: ['ID', 'Jméno', 'Příjmení', 'Město'],
      rows: [
        ['ID', 'Jméno', 'Příjmení', 'Město'],
        ['1', 'Jan', 'Novák', 'Praha (upraveno v Sheets)'],
      ],
      formRecs: [{ id: 1, seq_id: 1, first_name: 'Jan', last_name: 'Novák', city: 'Brno' }],
      columns: testCols,
      tabName: 'Registrace',
    });

    assert.equal(plan.statsDelta.toSheets, 1);
    assert.equal(plan.statsDelta.appended, 0);
    assert.equal(plan.statsDelta.deletedRows, 0);
    assert.deepEqual(plan.cellWrites, [{ range: "'Registrace'!D2", values: [['Brno']] }]);
  });

  await t.test('2. Řádek smazaný v Sheets je znovu doplněn z MCAdmin (nikdy se nemaže z DB)', () => {
    const plan = planOneWayTabSync({
      header: ['ID', 'Jméno', 'Příjmení', 'Město'],
      rows: [['ID', 'Jméno', 'Příjmení', 'Město']],
      formRecs: [{ id: 10, seq_id: 5, first_name: 'Marie', last_name: 'Svobodová', city: 'Olomouc' }],
      columns: testCols,
      tabName: 'Registrace',
    });

    assert.equal(plan.statsDelta.appended, 1);
    assert.equal(plan.statsDelta.deletedRows, 0);
    assert.deepEqual(plan.toAppend, [['5', 'Marie', 'Svobodová', 'Olomouc']]);
  });

  await t.test('3. Prázdné ID, neznámé ID, smazané ID i duplicitní ID v Sheets se zařadí do rowsToDelete', () => {
    const plan = planOneWayTabSync({
      header: ['ID', 'Jméno', 'Příjmení', 'Město'],
      rows: [
        ['ID', 'Jméno', 'Příjmení', 'Město'],
        ['', 'Ručně', 'Přidaný', 'Ostrava'],
        ['999', 'Neznámý', 'Uživatel', 'Plzeň'],
        ['2', 'Smazaný', 'VDB', 'Zlín'],
        ['1', 'Jan', 'Novák', 'Brno'],
        ['1', 'Jan', 'Duplicitní', 'Brno'],
      ],
      formRecs: [{ id: 1, seq_id: 1, first_name: 'Jan', last_name: 'Novák', city: 'Brno' }],
      columns: testCols,
      deletedGlobalIds: new Set([2]),
      isPrimaryForm: true,
      tabName: 'Registrace',
    });

    assert.deepEqual(plan.rowsToDelete, [1, 2, 3, 5]);
    assert.equal(plan.statsDelta.deletedRows, 4);
    assert.equal(plan.statsDelta.toSheets, 0);
    assert.equal(plan.statsDelta.appended, 0);
  });

  await t.test('4. Vlastní sloupce přidané uživatelem v hlavičce Sheets zůstanou zachovány a nedotčeny', () => {
    const plan = planOneWayTabSync({
      header: ['ID', 'Jméno', 'Poznámka týmu', 'Příjmení', 'Město'],
      rows: [
        ['ID', 'Jméno', 'Poznámka týmu', 'Příjmení', 'Město'],
        ['1', 'Jan', 'VIP stan 4', 'Novák', 'Brno'],
      ],
      formRecs: [
        { id: 1, seq_id: 1, first_name: 'Jan', last_name: 'Novák', city: 'Brno' },
        { id: 2, seq_id: 2, first_name: 'Eva', last_name: 'Dvořáková', city: 'Brno' },
      ],
      columns: testCols,
      tabName: 'Registrace',
    });

    assert.deepEqual(plan.header, ['ID', 'Jméno', 'Poznámka týmu', 'Příjmení', 'Město']);
    assert.equal(plan.cellWrites.length, 0);
    assert.deepEqual(plan.toAppend, [['2', 'Eva', '', 'Dvořáková', 'Brno']]);
  });

  await t.test('5. Při shodě DB a Sheets je plán idempotentní no-op (0 zápisů)', () => {
    const plan = planOneWayTabSync({
      header: ['ID', 'Jméno', 'Příjmení', 'Město'],
      rows: [
        ['ID', 'Jméno', 'Příjmení', 'Město'],
        ['1', 'Jan', 'Novák', 'Brno'],
      ],
      formRecs: [{ id: 1, seq_id: 1, first_name: 'Jan', last_name: 'Novák', city: 'Brno' }],
      columns: testCols,
      tabName: 'Registrace',
    });

    assert.equal(plan.cellWrites.length, 0);
    assert.equal(plan.rowsToDelete.length, 0);
    assert.equal(plan.toAppend.length, 0);
  });

  await t.test('6. Nečíselné ID, prázdná hlavička a izolace vedlejšího formuláře', () => {
    const emptySheetPlan = planOneWayTabSync({
      header: [],
      rows: [],
      formRecs: [{ id: 1, seq_id: 1, first_name: 'Jan', last_name: 'Novák', city: 'Brno' }],
      columns: testCols,
      tabName: 'Registrace',
    });
    assert.deepEqual(emptySheetPlan.cellWrites, [
      { range: "'Registrace'!A1", values: [['ID', 'Jméno', 'Příjmení', 'Město']] },
    ]);
    assert.deepEqual(emptySheetPlan.toAppend, [['1', 'Jan', 'Novák', 'Brno']]);

    const secondaryPlan = planOneWayTabSync({
      header: ['ID', 'Jméno', 'Příjmení', 'Město'],
      rows: [
        ['ID', 'Jméno', 'Příjmení', 'Město'],
        ['abc', 'Nečíselný', 'Řádek', 'Praha'],
        ['2', 'Aktivní', 'Vedlejší', 'Brno'],
      ],
      formRecs: [{ id: 20, seq_id: 2, first_name: 'Aktivní', last_name: 'Vedlejší', city: 'Brno' }],
      columns: testCols,
      deletedGlobalIds: new Set([2]),
      deletedSeqSet: new Set(),
      isPrimaryForm: false,
      tabName: 'Tábor 2',
    });
    assert.deepEqual(secondaryPlan.rowsToDelete, [1]);
    assert.equal(secondaryPlan.toAppend.length, 0);
  });

  await t.test('7. Statická ochrana: moduly Sheets synchronizace nikdy nevolají mutace registrací do DB ani nepoužívají sync_snapshot/sync_issues', () => {
    for (const rel of [
      'src/sheets.js',
      'src/services/sheets-client.js',
      'src/services/sheets-views.js',
    ]) {
      const sheetsSrc = fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
      for (const forbidden of [
        'insertRegistration(',
        'updateRegistrationField(',
        'deleteRegistration(',
        'sync_snapshot',
        'sync_issues',
      ]) {
        assert.equal(sheetsSrc.includes(forbidden), false, `${rel} nesmí obsahovat ${forbidden}`);
      }
    }
  });
});

test('Modulární exporty: sheets-client.js, sheets-views.js a zpětně kompatibilní re-exporty v src/sheets.js', async () => {
  assert.equal(sheetsClient.ACTOR, 'Google Sheets');
  assert.equal(typeof sheetsClient.API, 'string');
  assert.equal(sheetsClient.q("Tab '1'"), "'Tab ''1'''");
  assert.equal(sheetsClient.colLetter(0), 'A');
  assert.equal(sheetsClient.colLetter(26), 'AA');
  assert.ok(Array.isArray(sheetsClient.getHeaders()));
  assert.equal(sheetsClient.getHeaders()[0], 'ID');

  for (const fnName of [
    'checkSheetsConfig',
    'serviceAccountEmail',
    'getExportSheetDefaults',
    'isTransientSheetsError',
    'executeWithSheetsRetry',
    'requestSheetsApi',
    'ensureTabByName',
    'ensureCustomTab',
  ]) {
    assert.equal(typeof sheetsClient[fnName], 'function', `sheets-client.js musí exportovat ${fnName}`);
  }

  for (const fnName of [
    'matchesViewFilters',
    'autoDiscoverExistingSavedViewTabs',
    'inspectExportedViewSheet',
    'writeToExportedViewSheet',
    'removeSyncedViewByViewId',
    'exportViewToSheet',
  ]) {
    assert.equal(typeof sheetsViews[fnName], 'function', `sheets-views.js musí exportovat ${fnName}`);
  }

  assert.equal(isTransientSheetsError, sheetsClient.isTransientSheetsError);
  assert.equal(executeWithSheetsRetry, sheetsClient.executeWithSheetsRetry);
  assert.equal(ensureCustomTab, sheetsClient.ensureCustomTab);
  assert.equal(getExportSheetDefaults, sheetsClient.getExportSheetDefaults);
  assert.equal(matchesViewFilters, sheetsViews.matchesViewFilters);
  assert.equal(removeSyncedViewByViewId, sheetsViews.removeSyncedViewByViewId);
  assert.equal(exportViewToSheet, sheetsViews.exportViewToSheet);

  const prevDisable = config.disableSheetsSync;
  try {
    config.disableSheetsSync = true;
    const cfg = sheetsClient.checkSheetsConfig();
    assert.equal(cfg.ok, false);
    const customRes = await ensureCustomTab('TestTab');
    assert.deepEqual(customRes, { ok: false, reason: 'Google Sheets není nakonfigurováno.' });
  } finally {
    config.disableSheetsSync = prevDisable;
  }
});

test('Konfigurace: resolveDisableSheetsSync() rozlišuje env a Railway doménu', () => {
  assert.equal(resolveDisableSheetsSync('1', 'app.up.railway.app'), true);
  assert.equal(resolveDisableSheetsSync('true', 'app.up.railway.app'), true);
  assert.equal(resolveDisableSheetsSync(' TRUE ', ''), true);

  assert.equal(resolveDisableSheetsSync('0', ''), false);
  assert.equal(resolveDisableSheetsSync('false', ''), false);
  assert.equal(resolveDisableSheetsSync(' FALSE ', ''), false);

  assert.equal(resolveDisableSheetsSync('', ''), true);
  assert.equal(resolveDisableSheetsSync(undefined, '   '), true);
  assert.equal(resolveDisableSheetsSync('auto', ''), true);

  assert.equal(resolveDisableSheetsSync('', 'mcadmin.up.railway.app'), false);
  assert.equal(resolveDisableSheetsSync(undefined, 'mcadmin.up.railway.app'), false);
});

test('DB revize synchronizace: getSheetsSyncRevision(), bumpSheetsSyncRevision() a mutace registrací', () => {
  const prevRev = kvGet('sheets_sync_rev', null);
  const prevDeletedSeq = kvGet('deleted_seq_form_1', null);
  let regId = null;

  try {
    const startRev = getSheetsSyncRevision();
    assert.ok(Number.isInteger(startRev) && startRev >= 1);

    const bumped = bumpSheetsSyncRevision();
    assert.equal(bumped, startRev + 1);
    assert.equal(getSheetsSyncRevision(), bumped);

    regId = insertRegistration({
      first_name: 'Revize',
      last_name: 'Test',
      email: 'revize@test.local',
      phone: '+420 111 222 333',
      city: 'Brno',
    });
    const afterInsert = getSheetsSyncRevision();
    assert.equal(afterInsert, bumped + 1);

    updateRegistrationField(regId, 'city', 'Praha');
    const afterUpdate = getSheetsSyncRevision();
    assert.equal(afterUpdate, afterInsert + 1);

    deleteRegistration(regId);
    const afterDelete = getSheetsSyncRevision();
    assert.equal(afterDelete, afterUpdate + 1);
  } finally {
    if (regId) {
      db.prepare('DELETE FROM registrations WHERE id = ?').run(regId);
      db.prepare('DELETE FROM deleted_registrations WHERE id = ?').run(regId);
    }
    if (prevDeletedSeq === null) {
      db.prepare("DELETE FROM kv WHERE key = 'deleted_seq_form_1'").run();
    } else {
      kvSet('deleted_seq_form_1', prevDeletedSeq);
    }
    if (prevRev === null) {
      db.prepare("DELETE FROM kv WHERE key = 'sheets_sync_rev'").run();
    } else {
      kvSet('sheets_sync_rev', prevRev);
    }
  }
});

test('Sheets sync dirty revize: requestSync() navýší revizi a runSync({ force: false }) přeskočí beze změn bez síťového volání', async () => {
  const prevDisable = config.disableSheetsSync;
  const prevSheetId = config.sheetId;
  const prevSaJson = config.serviceAccountJson;
  const prevRev = kvGet('sheets_sync_rev', null);
  const prevSyncStatus = kvGet('sync_status', null);

  try {
    config.disableSheetsSync = false;
    config.sheetId = 'test-sheet-id';
    config.serviceAccountJson = JSON.stringify({ client_email: 'test@example.com', private_key: 'test-key' });

    const revBefore = getSheetsSyncRevision();
    requestSync(60_000);
    const revAfter = getSheetsSyncRevision();
    assert.equal(revAfter, revBefore + 1);
    assert.equal(sheetsStatus().dirty, true);

    const syncedStatus = { lastSyncedRev: revAfter, lastResult: 'ok' };
    kvSet('sync_status', syncedStatus);
    assert.equal(sheetsStatus().dirty, false);

    const skippedRes = await runSync({ force: false });
    assert.deepEqual(skippedRes, { skipped: true, reason: 'Žádné změny od poslední synchronizace' });
    assert.deepEqual(kvGet('sync_status', null), syncedStatus);
  } finally {
    stopSyncScheduler();
    config.disableSheetsSync = prevDisable;
    config.sheetId = prevSheetId;
    config.serviceAccountJson = prevSaJson;
    if (prevRev === null) {
      db.prepare("DELETE FROM kv WHERE key = 'sheets_sync_rev'").run();
    } else {
      kvSet('sheets_sync_rev', prevRev);
    }
    if (prevSyncStatus === null) {
      db.prepare("DELETE FROM kv WHERE key = 'sync_status'").run();
    } else {
      kvSet('sync_status', prevSyncStatus);
    }
  }
});

test('API /api/admin/sync/*: RBAC oprávnění canSync', async (t) => {
  const baseUrl = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
  const stamp = Date.now();
  const deniedEmail = `sync.denied.${stamp}@test.local`;
  const allowedEmail = `sync.allowed.${stamp}@test.local`;

  const insertUser = (email, canSync) => Number(
    db.prepare(`
      INSERT INTO users (email, name, role, status, columns, can_sync, access_admin, is_test, created_at)
      VALUES (?, 'Sync RBAC Test', 'admin', 'active', '["first_name"]', ?, 1, 1, datetime('now'))
    `).run(email, canSync ? 1 : 0).lastInsertRowid
  );

  const devLogin = async (email) => {
    const res = await fetch(`${baseUrl}/auth/dev/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ email }),
    });
    assert.equal(res.status, 200, `dev-login failed for ${email}`);
    const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(cookie, 'Session cookie must exist');
    return cookie;
  };

  const api = (cookie, method, url) => fetch(`${baseUrl}${url}`, {
    method,
    headers: { Cookie: cookie, 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' },
    body: method === 'GET' ? undefined : '{}',
  });

  const deniedId = insertUser(deniedEmail, false);
  const allowedId = insertUser(allowedEmail, true);

  try {
    const deniedCookie = await devLogin(deniedEmail);
    const allowedCookie = await devLogin(allowedEmail);

    await t.test('uživatel bez canSync dostane 403 na všech /api/admin/sync/* routách', async () => {
      for (const [method, url] of [
        ['GET', '/api/admin/sync/status'],
        ['POST', '/api/admin/sync/run'],
        ['POST', '/api/admin/sync/force-push'],
      ]) {
        const res = await api(deniedCookie, method, url);
        assert.equal(res.status, 403, `${method} ${url}`);
      }
    });

    await t.test('uživatel s canSync dostane 200 na GET /status a POST /run', async () => {
      const statusRes = await api(allowedCookie, 'GET', '/api/admin/sync/status');
      assert.equal(statusRes.status, 200);
      const statusJson = await statusRes.json();
      assert.equal(typeof statusJson.running, 'boolean');

      const runRes = await api(allowedCookie, 'POST', '/api/admin/sync/run');
      assert.equal(runRes.status, 200);
      const runJson = await runRes.json();
      assert.equal(runJson.ok, true);
    });
  } finally {
    db.prepare('DELETE FROM users WHERE id IN (?, ?)').run(deniedId, allowedId);
  }
});
