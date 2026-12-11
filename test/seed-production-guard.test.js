// #264: seed (smaže registrace i audit log) nesmí v produkci nikdy běžet.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, isProductionEnvironment, resolveStartupSeed } from '../src/config.js';
import { db } from '../src/db.js';
import { seedParticipants } from '../src/services/seed.service.js';

test('isProductionEnvironment(): Railway nebo NODE_ENV=production', () => {
  assert.equal(isProductionEnvironment({}), false);
  assert.equal(isProductionEnvironment({ NODE_ENV: 'test' }), false);
  assert.equal(isProductionEnvironment({ NODE_ENV: 'production' }), true);
  assert.equal(isProductionEnvironment({ RAILWAY_ENVIRONMENT_NAME: 'production' }), true);
  assert.equal(isProductionEnvironment({ RAILWAY_PUBLIC_DOMAIN: 'mc.up.railway.app' }), true);
});

test('resolveStartupSeed(): v produkci ani v testech se při startu neseeduje', () => {
  const risky = { AUTO_SEED_MIN_COUNT: '500', SEED_DEMO_IF_EMPTY: '1' };
  assert.deepEqual(resolveStartupSeed(risky), { autoSeedMinCount: 500, seedDemoIfEmpty: true });
  assert.deepEqual(resolveStartupSeed({ ...risky, NODE_ENV: 'production' }), { autoSeedMinCount: 0, seedDemoIfEmpty: false });
  assert.deepEqual(resolveStartupSeed({ ...risky, RAILWAY_ENVIRONMENT_NAME: 'production' }), { autoSeedMinCount: 0, seedDemoIfEmpty: false });
  assert.deepEqual(resolveStartupSeed({ ...risky, NODE_ENV: 'test' }), { autoSeedMinCount: 0, seedDemoIfEmpty: false });
});

test('seedParticipants() v produkci odmítne běžet a nic nesmaže', () => {
  const before = db.prepare('SELECT COUNT(*) AS n FROM registrations').get().n;
  const prev = process.env.RAILWAY_ENVIRONMENT_NAME;
  process.env.RAILWAY_ENVIRONMENT_NAME = 'production';
  try {
    assert.throws(() => seedParticipants({ count: 1, mode: 'replace' }), (err) => err.status === 403 && /produkci/.test(err.message));
  } finally {
    if (prev === undefined) delete process.env.RAILWAY_ENVIRONMENT_NAME;
    else process.env.RAILWAY_ENVIRONMENT_NAME = prev;
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM registrations').get().n, before);
});

test('Dockerfile nezapíná demo seed v produkčním image', () => {
  const dockerfile = fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8');
  assert.ok(!/SEED_DEMO_IF_EMPTY\s*=\s*1/.test(dockerfile), 'Dockerfile nesmí nastavovat SEED_DEMO_IF_EMPTY=1');
  assert.ok(!/AUTO_SEED_MIN_COUNT/.test(dockerfile), 'Dockerfile nesmí nastavovat AUTO_SEED_MIN_COUNT');
});
