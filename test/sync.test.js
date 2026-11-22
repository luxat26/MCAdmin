import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  matchesViewFilters,
  isTransientSheetsError,
  executeWithSheetsRetry,
  stopSyncScheduler,
  planOneWayTabSync,
} from '../src/sheets.js';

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

  await t.test('7. Statická ochrana: src/sheets.js nikdy nevolá mutace registrací do DB', () => {
    const sheetsSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'sheets.js'), 'utf8');
    for (const forbidden of ['insertRegistration(', 'updateRegistrationField(', 'deleteRegistration(']) {
      assert.equal(sheetsSrc.includes(forbidden), false, `src/sheets.js nesmí obsahovat ${forbidden}`);
    }
  });
});
