import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, runMigrations } from '../src/db/migrations.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

function makeMemTx(memDb) {
  let txDepth = 0;
  return (fn) => {
    if (txDepth > 0) return fn();
    txDepth += 1;
    memDb.exec('BEGIN IMMEDIATE');
    try {
      const r = fn();
      memDb.exec('COMMIT');
      return r;
    } catch (err) {
      try { memDb.exec('ROLLBACK'); } catch {}
      throw err;
    } finally {
      txDepth -= 1;
    }
  };
}

async function devLoginSuperadmin() {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email: 'superadmin@test.local' }),
  });
  assert.equal(res.status, 200, 'Dev login superadmin@test.local selhal');
  const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(cookie, 'Chybí session cookie');
  return cookie;
}

test('Issue #374 (ADR-010): runMigrations bez txFkOff vyhodí chybu pro foreignKeysOff: true a nespustí up()', () => {
  const memDb = new DatabaseSync(':memory:');
  const memTx = makeMemTx(memDb);
  let ran = false;

  try {
    assert.throws(
      () => runMigrations(memDb, memTx, [{
        name: '999_fk_off',
        foreignKeysOff: true,
        up() { ran = true; },
      }]),
      /ADR-010|txForeignKeysOff/,
    );
    assert.equal(ran, false, 'Migrace s foreignKeysOff bez txFkOff se nesmí spustit');
  } finally {
    memDb.close();
  }
});

test('Issue #374: migrace 017_payments přežije neplatný JSON v kv.sheets_sync_rev a nastaví 2', () => {
  const memDb = new DatabaseSync(':memory:');
  const memTx = makeMemTx(memDb);

  try {
    const idx017 = MIGRATIONS.findIndex((m) => m.name === '017_payments');
    assert.ok(idx017 > 0, 'Migrace 017_payments nebyla nalezena');

    runMigrations(memDb, memTx, MIGRATIONS.slice(0, idx017));
    memDb.prepare("INSERT INTO kv (key, value) VALUES ('sheets_sync_rev', '{broken') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();

    const migration017 = MIGRATIONS[idx017];
    assert.doesNotThrow(() => migration017.up(memDb));

    const row = memDb.prepare("SELECT value FROM kv WHERE key = 'sheets_sync_rev'").get();
    assert.equal(row?.value, '2');
  } finally {
    memDb.close();
  }
});

test('Issue #374: neplatný JSON na POST /api/admin/email/preview vrátí 400 a CSP obsahuje base-uri + object-src', async () => {
  const cookie = await devLoginSuperadmin();
  const res = await fetch(`${BASE}/api/admin/email/preview`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'fetch',
      Cookie: cookie,
    },
    body: '{broken',
  });

  assert.equal(res.status, 400);
  const csp = res.headers.get('content-security-policy') || '';
  assert.match(csp, /base-uri 'self'/);
  assert.match(csp, /object-src 'none'/);
});
