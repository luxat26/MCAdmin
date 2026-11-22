import test from 'node:test';
import assert from 'node:assert/strict';
import {
  matchesViewFilters,
  isTransientSheetsError,
  executeWithSheetsRetry,
  stopSyncScheduler,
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
