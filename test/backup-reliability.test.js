// #371: číselná nastavení záloh a synchronizace, časovač, obsah, souběh a mazání záloh.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { ROOT, config } from '../src/config.js';
import { db, tx } from '../src/db.js';
import { createBackup, listBackups, backupFilePath, scheduleDailyBackup } from '../src/backup.js';

const DAY = 86400_000;
const HOUR = 3600_000;
const FILES = ['database.sqlite', 'registrace.csv', 'registrace.json'];
const moduleUrl = (rel) => JSON.stringify(pathToFileURL(path.join(ROOT, rel)).href);
let importCounter = 0;

/** Načte config.js znovu s danou proměnnou prostředí. */
async function configWith(key, value) {
  const prev = process.env[key];
  process.env[key] = value;
  try {
    return (await import(`../src/config.js?env=${importCounter++}`)).config;
  } finally {
    if (prev === undefined) delete process.env[key];
    else process.env[key] = prev;
  }
}

/** Spustí test nad dočasnou složkou záloh. */
async function withBackupDir(fn, { retentionDays = 30 } = {}) {
  const prev = { backupDir: config.backupDir, backupRetentionDays: config.backupRetentionDays };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-backups-'));
  Object.assign(config, { backupDir: dir, backupRetentionDays: retentionDays });
  try {
    return await fn(dir);
  } finally {
    Object.assign(config, prev);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const pad = (n) => String(n).padStart(2, '0');
const stamp = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
};

function fakeBackup(dir, name, files = FILES) {
  fs.mkdirSync(path.join(dir, name));
  for (const f of files) fs.writeFileSync(path.join(dir, name, f), 'x');
  return name;
}

test('BACKUP_HOUR: jen celé číslo 0–23, jinak 3', async () => {
  const cases = { abc: 3, '': 3, '   ': 3, '-1': 3, '3.5': 3, 24: 3, 99999999999: 3, Infinity: 3, NaN: 3, '03': 3, ' 5 ': 5, 0: 0, 23: 23 };
  for (const [raw, expected] of Object.entries(cases)) {
    assert.equal((await configWith('BACKUP_HOUR', raw)).backupHour, expected, `BACKUP_HOUR=${JSON.stringify(raw)}`);
  }
});

test('SYNC_INTERVAL_SECONDS: nečíselná hodnota 60, jinak 10 s až největší prodleva časovače', async () => {
  const cases = { abc: 60, '': 60, '  ': 60, NaN: 60, Infinity: 60, '-5': 10, 0: 10, 5: 10, 10: 10, '030': 30, 90.5: 90.5, 3600: 3600 };
  for (const [raw, expected] of Object.entries(cases)) {
    assert.equal((await configWith('SYNC_INTERVAL_SECONDS', raw)).syncIntervalSeconds, expected, `SYNC_INTERVAL_SECONDS=${JSON.stringify(raw)}`);
  }
  const huge = (await configWith('SYNC_INTERVAL_SECONDS', '99999999999')).syncIntervalSeconds;
  assert.ok(huge >= DAY / 1000 && huge * 1000 <= 2 ** 31 - 1, 'setInterval nesmí přetéct');
});

test('BACKUP_RETENTION_DAYS: nejasná hodnota nikdy nemaže', async () => {
  const cases = { '': 30, ' ': 30, 7: 7, '007': 7, 7.5: 7.5, 0: 0, '-1': 0, 0.5: 0, abc: 0, '30 dní': 0, '30,5': 0 };
  for (const [raw, expected] of Object.entries(cases)) {
    assert.equal((await configWith('BACKUP_RETENTION_DAYS', raw)).backupRetentionDays, expected, `BACKUP_RETENTION_DAYS=${JSON.stringify(raw)}`);
  }
});

test('Denní záloha: další termín, nejmenší prodleva a přechod letního času', async () => {
  const script = `
    const { nextBackupTime, backupDelay } = await import(${moduleUrl('src/domain/backup-policy.js')});
    const at = (iso) => new Date(iso);
    const next = (hour, iso) => nextBackupTime(hour, at(iso)).toISOString();
    console.log(JSON.stringify({
      later: next(3, '2026-12-22T01:00:00Z'),
      passed: next(3, '2026-12-22T02:00:00Z'),
      midnight: next(0, '2026-12-31T12:00:00Z'),
      springBefore: next(3, '2026-03-28T02:00:00Z'),
      springAfter: next(3, '2026-03-29T01:00:00Z'),
      springGap: next(2, '2026-03-28T12:00:00Z'),
      springGapAfter: next(2, '2026-03-29T01:00:00Z'),
      autumnBefore: next(3, '2026-10-24T01:00:00Z'),
      autumnAfter: next(3, '2026-10-25T02:00:00Z'),
      autumnTwice: next(2, '2026-10-25T00:00:00Z'),
      autumnSecondTwo: next(2, '2026-10-25T01:30:00Z'),
      delay: backupDelay(at('2026-12-22T02:00:00Z'), at('2026-12-22T01:00:00Z')),
      delayPast: backupDelay(at('2026-12-22T02:00:00Z'), at('2026-12-22T02:00:05Z')),
    }));`;
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, TZ: 'Europe/Prague' } });
  assert.deepEqual(JSON.parse(stdout), {
    later: '2026-12-22T02:00:00.000Z',
    passed: '2026-12-23T02:00:00.000Z',
    midnight: '2026-12-31T23:00:00.000Z',
    springBefore: '2026-03-29T01:00:00.000Z',
    springAfter: '2026-03-30T01:00:00.000Z',
    springGap: '2026-03-29T01:00:00.000Z', // 2:00 neexistuje → 3:00 letního času
    springGapAfter: '2026-03-30T00:00:00.000Z',
    autumnBefore: '2026-10-25T02:00:00.000Z',
    autumnAfter: '2026-10-26T02:00:00.000Z',
    autumnTwice: '2026-10-26T01:00:00.000Z', // hodina 2 se opakuje, záloha jen jednou
    autumnSecondTwo: '2026-10-26T01:00:00.000Z',
    delay: HOUR,
    delayPast: 1000,
  });
});

test('Časovač spuštěný o chvilku dřív nenaplánuje tutéž zálohu znovu', async (t) => {
  const delays = [];
  let fire = null;
  const realSetTimeout = globalThis.setTimeout;
  await withBackupDir(async () => {
    const target = new Date();
    target.setDate(target.getDate() + 1);
    target.setHours(config.backupHour, 0, 0, 0);
    t.mock.timers.enable({ apis: ['Date'], now: target.getTime() - 10_000 });
    globalThis.setTimeout = (fn, ms) => { delays.push(ms); fire = fn; return {}; };
    try {
      assert.equal(scheduleDailyBackup().getTime(), target.getTime());
      assert.equal(delays.at(-1), 10_000);
      t.mock.timers.setTime(target.getTime() - 5);
      fire();
      assert.ok(delays.at(-1) > 20 * HOUR, `další běh za ${delays.at(-1)} ms`);
    } finally {
      globalThis.setTimeout = realSetTimeout;
      t.mock.timers.reset();
    }
    await new Promise((r) => { setImmediate(r); });
    assert.equal(listBackups().length, 1);
  });
});

test('CSV i JSON obsahují form_id a seq_id', async () => {
  const email = `backup-${Date.now()}@test.local`;
  const id = Number(tx(() => db.prepare(`
    INSERT INTO registrations (form_id, seq_id, first_name, last_name, email, created_at, updated_at)
    VALUES (1, 987654, 'Záloha', 'Testovací', ?, datetime('now'), datetime('now'))
  `).run(email)).lastInsertRowid);
  try {
    await withBackupDir(async (dir) => {
      const name = createBackup();
      const json = JSON.parse(fs.readFileSync(path.join(dir, name, 'registrace.json'), 'utf8'));
      const rec = json.registrations.find((r) => r.id === id);
      assert.equal(rec.form_id, 1);
      assert.equal(rec.seq_id, 987654);
      assert.ok(['id', 'form_id', 'seq_id', 'created_at', 'email'].every((k) => json.columns.some((c) => c.key === k)));

      const lines = fs.readFileSync(path.join(dir, name, 'registrace.csv'), 'utf8').replace(/^\uFEFF/, '').split('\r\n');
      assert.deepEqual(lines[0].split(';').slice(0, 3), ['ID', 'form_id', 'seq_id']);
      assert.ok(lines.some((l) => l.startsWith(`${id};1;987654;`)));

      const copy = new DatabaseSync(path.join(dir, name, 'database.sqlite'), { readOnly: true });
      try {
        assert.equal(copy.prepare('SELECT seq_id FROM registrations WHERE id = ?').get(id).seq_id, 987654);
      } finally {
        copy.close();
      }
    });
  } finally {
    tx(() => db.prepare('DELETE FROM registrations WHERE id = ?').run(id));
  }
});

test('Víc záloh ve stejné sekundě má každá svou složku a jde stáhnout', async (t) => {
  await withBackupDir(async () => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const names = [createBackup(), createBackup(), createBackup(), createBackup('pre-migrace-2')];
    t.mock.timers.reset();
    assert.equal(new Set(names).size, 4);
    assert.ok(names[3].endsWith('-pre-migrace-2'));
    assert.deepEqual(listBackups().map((b) => b.name).sort(), [...names].sort());
    for (const name of names) for (const f of FILES) assert.ok(backupFilePath(name, f), `${name}/${f}`);
  });
});

test('Souběžné zálohy z více procesů ve stejné sekundě', async () => {
  await withBackupDir(async (dir) => {
    const now = Date.now();
    const script = `
      const RealDate = Date;
      globalThis.Date = class extends RealDate {
        constructor(...a) { if (a.length) super(...a); else super(${now}); }
        static now() { return ${now}; }
      };
      const { createBackup } = await import(${moduleUrl('src/backup.js')});
      createBackup('soubeh');`;
    const env = { ...process.env, BACKUP_DIR: dir };
    await Promise.all([1, 2, 3].map(() => promisify(execFile)(process.execPath, ['--input-type=module', '-e', script], { env, cwd: ROOT })));
    const backups = listBackups();
    assert.equal(backups.length, 3);
    assert.ok(backups.every((b) => b.files.length === 3));
    assert.equal(fs.readdirSync(dir).length, 3, 'žádná rozpracovaná složka');
  });
});

test('Důvod zálohy nemůže vést mimo složku záloh', async () => {
  await withBackupDir(async (dir) => {
    const name = createBackup('../../Únik A');
    assert.match(name, /^\d{4}-\d{2}-\d{2}_\d{6}-[a-z0-9-]+$/);
    assert.deepEqual(fs.readdirSync(dir), [name]);
  });
});

test('Nedokončená záloha se nezobrazí a nezůstane po ní složka', async (t) => {
  await withBackupDir(async (dir) => {
    const realWrite = fs.writeFileSync;
    const mock = t.mock.method(fs, 'writeFileSync', (p, ...rest) => {
      if (String(p).endsWith('registrace.json')) throw new Error('ENOSPC: disk plný');
      return realWrite(p, ...rest);
    });
    assert.throws(() => createBackup(), /disk plný/);
    mock.mock.restore();
    assert.deepEqual(listBackups(), []);
    assert.deepEqual(fs.readdirSync(dir), []);
  });
});

test('Mazání: BACKUP_RETENTION_DAYS=0 nic nesmaže, čerstvá záloha zůstává vždy', async (t) => {
  await withBackupDir(async (dir) => {
    const old = fakeBackup(dir, `${stamp(Date.now() - 400 * DAY)}-auto`);
    for (const retention of [0, -5, NaN]) {
      config.backupRetentionDays = retention;
      const name = createBackup();
      assert.ok(fs.existsSync(path.join(dir, name)), `retence ${retention}`);
      assert.ok(fs.existsSync(path.join(dir, old)), `retence ${retention}`);
    }
  });
  // Záloha z 23:59 nesmí po půlnoci zmizet ani při retenci 1 den.
  await withBackupDir(async (dir) => {
    const midnight = new Date();
    midnight.setHours(24, 0, 0, 0);
    const late = fakeBackup(dir, `${stamp(midnight.getTime() - 60_000)}-manual`);
    t.mock.timers.enable({ apis: ['Date'], now: midnight.getTime() + 10 * 60_000 });
    createBackup();
    t.mock.timers.reset();
    assert.ok(fs.existsSync(path.join(dir, late)));
  }, { retentionDays: 1 });
});

test('Mazání se týká jen starých záloh, ne cizích složek a souborů', async () => {
  await withBackupDir(async (dir) => {
    const ts = stamp(Date.now() - 60 * DAY);
    const expired = [
      fakeBackup(dir, ts), // starý název bez důvodu
      fakeBackup(dir, `${ts}-auto`),
      fakeBackup(dir, `${ts}-manual-2`),
      fakeBackup(dir, `.partial-${ts}-auto-0123456789ab`, ['database.sqlite']), // pád procesu uprostřed
    ];
    const kept = [
      fakeBackup(dir, `${ts}-pred-migraci`, ['database.sqlite', 'poznamky.txt']),
      fakeBackup(dir, `${ts}-Rucni kopie`),
      fakeBackup(dir, 'dulezite'),
      fakeBackup(dir, '2020-13-45_996199-auto'),
      fakeBackup(dir, `${stamp(Date.now() - 29 * DAY)}-auto`),
    ];
    fs.writeFileSync(path.join(dir, `${ts}-soubor`), 'x');
    createBackup();
    for (const n of expired) assert.equal(fs.existsSync(path.join(dir, n)), false, `${n} se má smazat`);
    for (const n of [...kept, `${ts}-soubor`]) assert.equal(fs.existsSync(path.join(dir, n)), true, `${n} má zůstat`);
  });
});

test('Výpis a stažení: staré i nové názvy ano, nic mimo složku záloh', async () => {
  await withBackupDir(async (dir) => {
    const names = ['2026-01-02_030000', '2026-01-02_030000-auto', '2026-01-02_030000-manual', '2026-01-02_030000-manual-2'];
    for (const n of names) fakeBackup(dir, n);
    fakeBackup(dir, '.partial-2026-01-02_030000-auto-0123456789ab');
    fs.writeFileSync(path.join(dir, '2026-01-02_030000-x'), 'soubor');
    assert.deepEqual(listBackups().map((b) => b.name).sort(), names);
    assert.ok(backupFilePath('2026-01-02_030000-manual-2', 'database.sqlite'));
    for (const bad of [
      '..', '../x', '2026-01-02_030000-../x', '2026-01-02_030000-auto/..', '2026-01-02_030000-a.b',
      '.partial-2026-01-02_030000-auto-0123456789ab', '2026-01-02_030000-auto\n',
    ]) {
      assert.equal(backupFilePath(bad, 'database.sqlite'), null, JSON.stringify(bad));
    }
    assert.equal(backupFilePath('2026-01-02_030000-auto', '../../app.db'), null);
  });
});
