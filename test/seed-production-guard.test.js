// #264 / #442: seed (smaže registrace i audit log) nesmí v produkci nikdy běžet + čištění vypršelých sessions.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, isProductionEnvironment, resolveStartupSeed } from '../src/config.js';
import { db } from '../src/db.js';
import { createUserSession, pruneExpiredSessions } from '../src/db/repos/users.repo.js';
import { seedParticipants } from '../src/services/seed.service.js';

const PROD_ENV_CASES = [
  { NODE_ENV: 'production' },
  { RAILWAY_ENVIRONMENT_NAME: 'production' },
  { RAILWAY_PUBLIC_DOMAIN: 'mc.up.railway.app' },
  { RAILWAY_ENVIRONMENT: 'production' },
  { RAILWAY_PROJECT_ID: 'proj-123' },
  { RAILWAY_SERVICE_ID: 'svc-456' },
];

test('isProductionEnvironment(): Railway nebo NODE_ENV=production', () => {
  assert.equal(isProductionEnvironment({}), false);
  assert.equal(isProductionEnvironment({ NODE_ENV: 'test' }), false);
  for (const envCase of PROD_ENV_CASES) {
    assert.equal(isProductionEnvironment(envCase), true, JSON.stringify(envCase));
  }
});

test('resolveStartupSeed(): v produkci ani v testech se při startu neseeduje', () => {
  const risky = { AUTO_SEED_MIN_COUNT: '500', SEED_DEMO_IF_EMPTY: '1' };
  assert.deepEqual(resolveStartupSeed(risky), { autoSeedMinCount: 500, seedDemoIfEmpty: true });
  for (const envCase of PROD_ENV_CASES) {
    assert.deepEqual(resolveStartupSeed({ ...risky, ...envCase }), { autoSeedMinCount: 0, seedDemoIfEmpty: false }, JSON.stringify(envCase));
  }
  assert.deepEqual(resolveStartupSeed({ ...risky, NODE_ENV: 'test' }), { autoSeedMinCount: 0, seedDemoIfEmpty: false });
});

test('seedParticipants() v produkci odmítne běžet a nic nesmaže', () => {
  const before = db.prepare('SELECT COUNT(*) AS n FROM registrations').get().n;
  for (const envCase of PROD_ENV_CASES) {
    const [key, val] = Object.entries(envCase)[0];
    const prev = process.env[key];
    process.env[key] = val;
    try {
      assert.throws(() => seedParticipants({ count: 1, mode: 'replace' }), (err) => err.status === 403 && /produkci/.test(err.message), key);
    } finally {
      if (prev === undefined) delete process.env[key];
      else process.env[key] = prev;
    }
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM registrations').get().n, before);
});

test('Dockerfile nezapíná demo seed v produkčním image', () => {
  const dockerfile = fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8');
  assert.ok(!/SEED_DEMO_IF_EMPTY\s*=\s*1/.test(dockerfile), 'Dockerfile nesmí nastavovat SEED_DEMO_IF_EMPTY=1');
  assert.ok(!/AUTO_SEED_MIN_COUNT/.test(dockerfile), 'Dockerfile nesmí nastavovat AUTO_SEED_MIN_COUNT');
});

test('server.js má pojistku proti auto-seedu v produkci a uklízí vypršelé sessions', () => {
  const serverSrc = fs.readFileSync(path.join(ROOT, 'src/server.js'), 'utf8');
  assert.match(serverSrc, /isProductionEnvironment\(\)/, 'src/server.js musí kontrolovat isProductionEnvironment()');
  assert.match(serverSrc, /pruneExpiredSessions\(\)/, 'src/server.js musí volat pruneExpiredSessions()');
  assert.match(serverSrc, /console\.warn\(/, 'src/server.js musí varovat při zablokovaném auto-seedu v produkci');
});

test('pruneExpiredSessions() smaže vypršelé relace včetně hraniční a zachová aktivní', (t) => {
  const user = db.prepare('SELECT id FROM users LIMIT 1').get();
  assert.ok(user, 'v testovací DB musí existovat uživatel');
  const nowMs = Date.now();
  const suffix = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  const expiredHash = `expired-${suffix}`;
  const boundaryHash = `boundary-${suffix}`;
  const activeHash = `active-${suffix}`;
  const hashes = [expiredHash, boundaryHash, activeHash];

  t.after(() => {
    for (const h of hashes) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(h);
    }
  });

  createUserSession({ tokenHash: expiredHash, userId: user.id, expiresAt: nowMs - 1000 });
  createUserSession({ tokenHash: boundaryHash, userId: user.id, expiresAt: nowMs });
  createUserSession({ tokenHash: activeHash, userId: user.id, expiresAt: nowMs + 60_000 });

  const deleted = pruneExpiredSessions(nowMs);
  assert.ok(deleted >= 2, `očekáváno >= 2 smazaných relací, dostáno ${deleted}`);
  const getRow = (h) => db.prepare('SELECT token_hash FROM sessions WHERE token_hash = ?').get(h);
  assert.equal(getRow(expiredHash), undefined, 'vypršelá session musí být smazaná');
  assert.equal(getRow(boundaryHash), undefined, 'hraniční session (expires_at === nowMs) musí být smazaná');
  assert.ok(getRow(activeHash), 'aktivní session musí zůstat zachována');
});

