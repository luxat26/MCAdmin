// #487: Posun hodin zpět a omezení prodlevy denní zálohy (bez zastavení i bez zacyklení).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { ROOT, config } from '../src/config.js';
import { backupDelay, nextBackupTime } from '../src/domain/backup-policy.js';
import { listBackups, scheduleDailyBackup } from '../src/backup.js';

const DAY = 86400_000;
const HOUR = 3600_000;
const MAX_DELAY = 25 * HOUR;
const moduleUrl = (rel) => JSON.stringify(pathToFileURL(path.join(ROOT, rel)).href);

async function withBackupDir(fn) {
  const prev = { backupDir: config.backupDir, backupRetentionDays: config.backupRetentionDays };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-backups-487-'));
  Object.assign(config, { backupDir: dir, backupRetentionDays: 30 });
  try {
    return await fn(dir);
  } finally {
    Object.assign(config, prev);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('#487: backupDelay omezí dlouhou prodlevu na nejvýš 25 hodin (nepřeteče 32bit setTimeout)', () => {
  const now = new Date('2026-12-01T10:00:00Z');
  const future30d = new Date(now.getTime() + 30 * DAY);
  const delay = backupDelay(future30d, now);
  assert.ok(delay <= MAX_DELAY, `čekal jsem prodlevu <= ${MAX_DELAY} ms, dostal jsem ${delay} ms`);
  assert.ok(delay < 2 ** 31 - 1, 'prodleva nesmí přetéct 32bit setTimeout');
});

test('#487: hodiny posunuté o 30 dní zpět před scheduleDailyBackup nezastaví ani nezacyklí zálohy', async (t) => {
  const calls = [];
  const realSetTimeout = globalThis.setTimeout;
  await withBackupDir(async () => {
    const now = new Date(2026, 11, 1, 10, 0, 0).getTime();
    const lastRunIn30Days = new Date(now + 30 * DAY);
    t.mock.timers.enable({ apis: ['Date'], now });
    globalThis.setTimeout = (fn, ms) => { calls.push({ fn, ms }); return { unref() {} }; };
    try {
      const next = scheduleDailyBackup(lastRunIn30Days);
      assert.ok(calls.length === 1);
      assert.ok(calls[0].ms >= 1000 && calls[0].ms <= MAX_DELAY, `prodleva ${calls[0].ms} ms musí být v rozmezí 1 s – 25 h`);
      assert.ok(next.getTime() - now <= MAX_DELAY, `další termín musí být do 25 h, ne ${next.toISOString()}`);

      t.mock.timers.setTime(next.getTime());
      calls[0].fn();
      assert.equal(calls.length, 2);
      assert.ok(calls[1].ms > 20 * HOUR && calls[1].ms <= MAX_DELAY, `další prodleva ${calls[1].ms} ms musí být ~24 h`);
    } finally {
      globalThis.setTimeout = realSetTimeout;
      t.mock.timers.reset();
    }
    await new Promise((r) => { setImmediate(r); });
    assert.equal(listBackups().length, 1, 'vznikne právě jedna záloha');
  });
});

test('#487: posun hodin zpět o 30 dní během čekání přepočítá termín bez předčasné zálohy', async (t) => {
  const calls = [];
  const realSetTimeout = globalThis.setTimeout;
  await withBackupDir(async () => {
    const start = new Date(2026, 11, 31, 10, 0, 0).getTime();
    t.mock.timers.enable({ apis: ['Date'], now: start });
    globalThis.setTimeout = (fn, ms) => { calls.push({ fn, ms }); return { unref() {} }; };
    try {
      scheduleDailyBackup();
      assert.equal(calls.length, 1);

      // Posun hodin o 30 dní zpět během čekání na časovač
      const rolledBack = start - 30 * DAY;
      t.mock.timers.setTime(rolledBack);
      calls[0].fn();

      assert.equal(calls.length, 2);
      assert.ok(calls[1].ms >= 1000 && calls[1].ms <= MAX_DELAY, `prodleva po rollbacku ${calls[1].ms} ms`);
      assert.equal(listBackups().length, 0, 'po posunu hodin zpět nevznikne předčasná záloha');

      const recalculated = nextBackupTime(config.backupHour, new Date(rolledBack));
      assert.ok(recalculated.getTime() - rolledBack <= MAX_DELAY);
      t.mock.timers.setTime(recalculated.getTime() - 5); // předčasné probuzení o 5 ms (#371)
      calls[1].fn();
      assert.equal(calls.length, 3);
      assert.ok(calls[2].ms > 20 * HOUR && calls[2].ms <= MAX_DELAY, `ochrana #371: další prodleva ${calls[2].ms} ms`);
    } finally {
      globalThis.setTimeout = realSetTimeout;
      t.mock.timers.reset();
    }
    await new Promise((r) => { setImmediate(r); });
    assert.equal(listBackups().length, 1, 'po dosažení přepočítaného termínu vznikne právě jedna záloha');
  });
});

test('#487: obě změny letního času v Europe/Prague (hodina 2 i 3) dají právě jednu zálohu denně a prodlevu <= 25 h', async () => {
  const script = `
    const { backupAnchor, backupDelay, isBackupDue, nextBackupTime } = await import(${moduleUrl('src/domain/backup-policy.js')});
    const out = {};
    for (const hour of [2, 3]) {
      for (const [label, startIso, days] of [
        ['spring', '2026-03-28T00:00:00Z', 3],
        ['autumn', '2026-10-24T00:00:00Z', 3],
      ]) {
        const runs = [];
        const delays = [];
        let now = new Date(startIso);
        let lastRun = new Date(0);
        for (let i = 0; i < days; i++) {
          const next = nextBackupTime(hour, backupAnchor(now, lastRun));
          delays.push(backupDelay(next, now));
          const wake = new Date(next.getTime() - 5); // simulace předčasného probuzení #371
          if (isBackupDue(next, wake)) {
            runs.push(next.toISOString());
            lastRun = next;
          }
          now = wake;
        }
        out[label + '_' + hour] = { runs, delays };
      }
    }
    console.log(JSON.stringify(out));`;
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, TZ: 'Europe/Prague' } });
  const data = JSON.parse(stdout);
  for (const [key, res] of Object.entries(data)) {
    assert.equal(res.runs.length, 3, `${key}: musí vzniknout právě 3 zálohy za 3 dny`);
    assert.equal(new Set(res.runs).size, 3, `${key}: žádné duplicitní termíny`);
    for (const d of res.delays) {
      assert.ok(d >= 1000 && d <= MAX_DELAY, `${key}: prodleva ${d} ms mimo 1 s – 25 h`);
    }
    // Ověř unikátní lokální kalendářní dny v Europe/Prague
    const localDays = res.runs.map((iso) => new Intl.DateTimeFormat('cs-CZ', { timeZone: 'Europe/Prague' }).format(new Date(iso)));
    assert.equal(new Set(localDays).size, 3, `${key}: přesně jedna záloha na každý den (${localDays.join(', ')})`);
  }
});
