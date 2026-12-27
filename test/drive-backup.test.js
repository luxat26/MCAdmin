// #371: zálohy na Google Disk – oprávnění, účty, zmizelá složka a časové limity. Google zastupuje falešný fetch.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OAuth2Client } from 'google-auth-library';
import { config } from '../src/config.js';
import { db, tx, kvGet, kvSet } from '../src/db.js';
import { createBackup, createBackupWithDriveSync } from '../src/backup.js';
import {
  getDriveBackupPublicStatus, saveDriveBackupTokens, updateDriveBackupSettings, uploadBackupToDrive,
} from '../src/services/drive-backup.service.js';
import { adminState } from '../public/js/admin/core/index.js';
import { openServiceWindow } from '../public/js/admin/windows/service-window.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3456';
const CONFIG_KEY = 'drive_backup_config';
const KEYS = [CONFIG_KEY, 'drive_backup_status'];
const FILES = ['database.sqlite', 'registrace.csv', 'registrace.json'];
const CUSTOM = 'customFolder123';

/** Nastaví stav Disku v kv a po testu vrátí původní. */
async function withDriveKv(cfg, fn) {
  const prev = KEYS.map((k) => db.prepare('SELECT value FROM kv WHERE key = ?').get(k)?.value);
  try {
    tx(() => { kvSet(KEYS[0], cfg); kvSet(KEYS[1], {}); });
    return await fn();
  } finally {
    tx(() => KEYS.forEach((k, i) => {
      if (prev[i] === undefined) db.prepare('DELETE FROM kv WHERE key = ?').run(k);
      else db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run(k, prev[i]);
    }));
  }
}

/** Falešný Google Disk v paměti. */
class FakeDrive {
  constructor(folders = {}) {
    this.folders = new Map(Object.entries(folders)); // id → { name, trashed }
    this.uploads = 0;
    this.calls = [];
    this.refreshTokens = [];
    /** (kind) => Response | Error | null */
    this.fail = null;
    this.nextId = 1;
    this.uploadSizes = [];
  }

  roots() { return [...this.folders].filter(([, f]) => f.name === 'MCAdmin Zálohy' && !f.trashed); }

  fetch = async (url, options = {}) => {
    const { hostname, pathname } = new URL(url);
    if (hostname === 'upload.test') {
      const size = Buffer.byteLength(options.body);
      this.uploadSizes.push(size);
      return Response.json({ id: `file${++this.uploads}`, size });
    }
    assert.equal(hostname, 'www.googleapis.com');
    const kind = pathname.startsWith('/upload/') ? (new URL(url).searchParams.get('uploadType') === 'resumable' ? 'start' : 'upload') : (options.method === 'POST' ? 'create' : 'search');
    this.calls.push({ kind, signal: options.signal, timeout: options.signal?.[Symbol.for('nodejs.timeout')] });
    await new Promise((r) => { setImmediate(r); });
    const failure = this.fail?.(kind);
    if (failure instanceof Response) return failure;
    if (failure) throw failure;
    if (kind === 'upload') {
      const body = Buffer.from(options.body);
      const boundary = options.headers['Content-Type'].split('boundary=')[1];
      const secondPart = body.indexOf(Buffer.from(`\r\n--${boundary}\r\nContent-Type:`));
      const payloadStart = body.indexOf(Buffer.from('\r\n\r\n'), secondPart) + 4;
      const payloadEnd = body.lastIndexOf(Buffer.from(`\r\n--${boundary}--`));
      assert.ok(payloadStart > 3 && payloadEnd >= payloadStart, 'multipart body has file bytes');
      return Response.json({ id: `file${++this.uploads}`, size: payloadEnd - payloadStart });
    }
    if (kind === 'start') return new Response(null, { status: 200, headers: { location: 'https://upload.test/session' } });
    if (kind === 'search') return Response.json({ files: this.roots().map(([id, f]) => ({ id, name: f.name })) });
    const { name, parents } = JSON.parse(options.body);
    const parent = parents && this.folders.get(parents[0]);
    if (parents && !parent) return Response.json({ error: { message: `File not found: ${parents[0]}.` } }, { status: 404 });
    const id = `folder${this.nextId++}`;
    const trashed = Boolean(parent?.trashed);
    this.folders.set(id, { name, trashed });
    return Response.json({ id, name, trashed });
  };
}

/** Dočasná složka záloh a falešný Disk místo sítě. */
async function withDrive(t, { folderId = CUSTOM, folders = {} }, fn) {
  const prev = { backupDir: config.backupDir, googleClientId: config.googleClientId, googleClientSecret: config.googleClientSecret };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-drive-'));
  Object.assign(config, { backupDir: dir, googleClientId: 'test-client', googleClientSecret: 'test-secret' });
  const drive = new FakeDrive(folders);
  const fetchMock = t.mock.method(globalThis, 'fetch', drive.fetch);
  const tokenMock = t.mock.method(OAuth2Client.prototype, 'getAccessToken', async function getAccessToken() {
    drive.refreshTokens.push(this.credentials.refresh_token);
    return { token: 'test-access-token' };
  });
  try {
    await withDriveKv({ email: 'a@test.local', refreshToken: 'token-a', folderId, autoUpload: true }, () => fn(drive));
  } finally {
    fetchMock.mock.restore();
    tokenMock.mock.restore();
    Object.assign(config, prev);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('Připojení účtu: refresh token se nikdy nepřenese na jiný účet', async () => {
  const base = { email: 'A@test.local', refreshToken: 'token-a', folderId: CUSTOM, autoUpload: false };
  const token = () => kvGet(CONFIG_KEY).refreshToken;
  await withDriveKv(base, () => {
    const st = saveDriveBackupTokens({ email: 'a@test.local' });
    assert.equal(st.connected, true, 'stejný účet bez nového tokenu zůstává připojen');
    assert.equal(token(), 'token-a');
    assert.equal(st.folderId, CUSTOM);
    assert.equal(st.autoUpload, false);
  });
  await withDriveKv(base, () => {
    assert.equal(saveDriveBackupTokens({ email: 'b@test.local' }).connected, false);
    assert.equal(token(), '');
    assert.equal(kvGet(CONFIG_KEY).folderId, '', 'jiný účet nesmí zdědit cílovou složku');
  });
  await withDriveKv(base, () => {
    assert.equal(saveDriveBackupTokens({}).connected, false, 'neznámý účet starý token nepřebírá');
  });
  await withDriveKv({ refreshToken: 'token-x' }, () => {
    assert.equal(saveDriveBackupTokens({ email: 'b@test.local' }).connected, false);
  });
  await withDriveKv(base, () => {
    const st = saveDriveBackupTokens({ email: 'b@test.local', refreshToken: 'token-b' });
    assert.equal(st.email, 'b@test.local');
    assert.equal(token(), 'token-b');
  });
  await withDriveKv(base, () => {
    assert.equal(saveDriveBackupTokens({ refreshToken: 'token-c' }).email, '', 'nový token se nepodepíše starým účtem');
  });
});

test('Nahrání do nastavené složky; každý požadavek má časový limit podle velikosti', async (t) => {
  await withDrive(t, { folders: { [CUSTOM]: { name: 'Moje' } } }, async (drive) => {
    const timeouts = [];
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    const mock = t.mock.method(AbortSignal, 'timeout', (ms) => { timeouts.push(ms); return realTimeout(ms); });
    const name = createBackup();
    fs.truncateSync(path.join(config.backupDir, name, 'database.sqlite'), 20_000_000);
    const res = await uploadBackupToDrive(name);
    mock.mock.restore();
    assert.equal(res.ok, true);
    assert.equal(res.folderId, CUSTOM);
    assert.deepEqual(drive.calls.map((c) => c.kind), ['create', 'start', 'upload', 'upload']);
    assert.ok(drive.calls.every((c) => c.signal instanceof AbortSignal));
    assert.equal(timeouts[0], 60_000);
    assert.ok(timeouts.some((ms) => ms >= 5 * 60_000), `20 MB PUT má dostat víc než 60 s (${timeouts})`);
  });
});

for (const [label, folders] of [['smazaná', {}], ['v koši', { [CUSTOM]: { name: 'Moje', trashed: true } }]]) {
  test(`Cílová složka ${label}: vznikne jediná nová, i při souběžných nahráních`, async (t) => {
    await withDrive(t, { folders }, async (drive) => {
      const names = [createBackup(), createBackup('druha')];
      const results = await Promise.all(names.map((n) => uploadBackupToDrive(n)));
      assert.equal(drive.roots().length, 1);
      const [[rootId]] = drive.roots();
      assert.ok(results.every((r) => r.ok && r.folderId === rootId));
      assert.equal(getDriveBackupPublicStatus().folderId, rootId);
      assert.equal(drive.uploads, 6);
    });
  });
}

test('První nahrání bez složky: dvě souběžná založí jen jednu', async (t) => {
  await withDrive(t, { folderId: '' }, async (drive) => {
    await Promise.all([createBackup(), createBackup('druha')].map((n) => uploadBackupToDrive(n)));
    assert.equal(drive.roots().length, 1);
  });
});

test('Smazaná složka: existující „MCAdmin Zálohy“ se najde, nevytváří se druhá', async (t) => {
  await withDrive(t, { folders: { existing: { name: 'MCAdmin Zálohy' } } }, async (drive) => {
    assert.equal((await uploadBackupToDrive(createBackup())).folderId, 'existing');
    assert.equal(drive.roots().length, 1);
  });
});

test('Jiná chyba než 404 složku nevytváří a cíl nemění', async (t) => {
  for (const status of [401, 403, 429, 500]) {
    await withDrive(t, {}, async (drive) => {
      drive.fail = () => Response.json({ error: { message: 'odmítnuto' } }, { status });
      await assert.rejects(uploadBackupToDrive(createBackup()), new RegExp(String(status)));
      assert.deepEqual(drive.calls.map((c) => c.kind), ['create']);
      assert.equal(getDriveBackupPublicStatus().folderId, CUSTOM);
    });
  }
});

test('Složku změněnou správcem během nahrávání upload nepřepíše', async (t) => {
  await withDrive(t, {}, async (drive) => {
    drive.fail = (kind) => { if (kind === 'search') updateDriveBackupSettings({ folderInput: 'chosenByAdmin99' }); return null; };
    await uploadBackupToDrive(createBackup());
    assert.equal(getDriveBackupPublicStatus().folderId, 'chosenByAdmin99');
  });
});

test('Vypršení limitu a chyby neprozradí token a nezablokují další nahrání', async (t) => {
  await withDrive(t, { folders: { [CUSTOM]: { name: 'Moje' } } }, async (drive) => {
    const name = createBackup();
    drive.fail = () => new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    await assert.rejects(uploadBackupToDrive(name), /Google Disk neodpověděl včas/);
    drive.fail = () => new Error('bad header Bearer test-access-token');
    await assert.rejects(uploadBackupToDrive(name), (e) => !`${e.message}${e.stack}`.includes('test-access-token'));
    assert.doesNotMatch(JSON.stringify(getDriveBackupPublicStatus()), /test-access-token|token-a/);
    const logs = JSON.stringify(db.prepare('SELECT message, details FROM service_logs ORDER BY id DESC LIMIT 2').all());
    assert.doesNotMatch(logs, /test-access-token|token-a/);
    drive.fail = null;
    assert.equal((await uploadBackupToDrive(name)).ok, true);
  });
});

test('Na Disk jde jen složka s názvem zálohy', async (t) => {
  await withDrive(t, {}, async (drive) => {
    for (const bad of ['', '..', 'cizi', '.partial-2026-01-02_030000-auto-0123456789ab']) {
      if (bad.length > 2) {
        fs.mkdirSync(path.join(config.backupDir, bad));
        for (const f of FILES) fs.writeFileSync(path.join(config.backupDir, bad, f), 'x');
      }
      await assert.rejects(uploadBackupToDrive(bad), /Neplatný název zálohy/);
    }
    assert.equal(drive.calls.length, 0);
  });
});

test('Automatické nahrání po záloze nezávisí na tom, kdo ji spustil', async (t) => {
  await withDrive(t, { folders: { [CUSTOM]: { name: 'Moje' } } }, async (drive) => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    try {
      const { drive: result } = await createBackupWithDriveSync('manual');
      assert.equal(result.ok, true);
      assert.deepEqual(drive.refreshTokens, ['token-a']);
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  });
});

test('Velký DB soubor používá resumable upload a snapshot neobsahuje Drive token', async (t) => {
  await withDrive(t, { folders: { [CUSTOM]: { name: 'Moje' } } }, async (drive) => {
    const largeValueKey = 'test_drive_backup_large_value';
    try {
      tx(() => kvSet(largeValueKey, 'x'.repeat(6 * 1024 * 1024)));
      const name = createBackup();
      const dbPath = path.join(config.backupDir, name, 'database.sqlite');
      const snapshot = new (await import('node:sqlite')).DatabaseSync(dbPath);
      try {
        const driveConfig = JSON.parse(snapshot.prepare("SELECT value FROM kv WHERE key='drive_backup_config'").get().value);
        assert.equal(driveConfig.refreshToken, '');
        assert.equal(driveConfig.email, 'a@test.local');
        assert.equal(driveConfig.folderId, CUSTOM);
        assert.equal(driveConfig.autoUpload, true);
        const driveStatus = JSON.parse(snapshot.prepare("SELECT value FROM kv WHERE key='drive_backup_status'").get().value);
        assert.equal(driveStatus.lastUploadOk, false);
        assert.match(driveStatus.lastUploadError, /znovu připojte Google Disk/);
        assert.equal(fs.readFileSync(dbPath).includes(Buffer.from('token-a')), false, 'odstraněné tajemství není v SQLite stránkách');
        assert.ok(snapshot.prepare("SELECT length(value) AS size FROM kv WHERE key = ?").get(largeValueKey).size > 5 * 1024 * 1024);
      } finally {
        snapshot.close();
      }
      const result = await uploadBackupToDrive(name);
      assert.equal(result.ok, true);
      assert.ok(drive.calls.some((c) => c.kind === 'start'));
      assert.ok(drive.uploadSizes.some((size) => size > 5 * 1024 * 1024));
    } finally {
      tx(() => db.prepare('DELETE FROM kv WHERE key = ?').run(largeValueKey));
    }
  });
});

test('HTTP: Disk spravuje jen servis, místní zálohy dál i samotné canBackups', async () => {
  const ts = Date.now();
  const ids = [];
  const login = async (label, { canBackups, canService }) => {
    const email = `${label}-${ts}@test.local`;
    ids.push(Number(tx(() => db.prepare(`
      INSERT INTO users (email, name, role, status, columns, can_backups, can_service, is_test, created_at)
      VALUES (?, ?, 'admin', 'active', '[]', ?, ?, 1, datetime('now'))
    `).run(email, label, canBackups, canService)).lastInsertRowid));
    const res = await fetch(`${BASE}/auth/dev/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ email }),
    });
    assert.equal(res.status, 200);
    return res.headers.get('set-cookie').split(';')[0];
  };
  const call = (cookie, method, p, body) => fetch(`${BASE}/api/admin${p}`, {
    method,
    headers: { Cookie: cookie, 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

  await withDriveKv({ email: 'a@test.local', refreshToken: '', folderId: CUSTOM }, async () => {
    try {
      const backup = await login('bkp', { canBackups: 1, canService: 0 });
      const service = await login('svc', { canBackups: 0, canService: 1 });

      const made = await call(backup, 'POST', '/backups');
      assert.equal(made.status, 200);
      const { name } = await made.json();
      assert.ok((await (await call(backup, 'GET', '/backups')).json()).some((b) => b.name === name));
      const file = await call(backup, 'GET', `/backups/${name}/registrace.csv`);
      assert.equal(file.status, 200);
      assert.match(file.headers.get('content-disposition'), new RegExp(`${name}_registrace\\.csv`));
      assert.match(await file.text(), /form_id;seq_id/);

      for (const [p, body] of [
        ['/backups/drive-config', { folderInput: 'attackerFolder1', autoUpload: false }],
        ['/backups/drive-disconnect'],
        [`/backups/${name}/upload-drive`],
      ]) {
        assert.equal((await call(backup, 'POST', p, body)).status, 403, p);
      }
      assert.equal(kvGet(CONFIG_KEY).folderId, CUSTOM);
      const connect = await fetch(`${BASE}/auth/google/drive-connect`, { headers: { Cookie: backup }, redirect: 'manual' });
      assert.equal(connect.status, 403);

      assert.equal((await call(service, 'POST', '/backups/drive-config', { folderInput: 'serviceFolder1' })).status, 200);
      assert.equal(kvGet(CONFIG_KEY).folderId, 'serviceFolder1');
      assert.equal((await call(service, 'POST', `/backups/${name}/upload-drive`)).status, 400, 'nepřipojený Disk');
      assert.equal((await call(service, 'POST', '/backups/drive-disconnect')).status, 200);
    } finally {
      tx(() => ids.forEach((id) => {
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
        db.prepare('DELETE FROM users WHERE id = ?').run(id);
      }));
    }
  });
});

test('UI: okno Servis s ovládáním Disku se bez servisního práva neotevře', () => {
  const prevUser = adminState.currentUser;
  try {
    adminState.currentUser = { permissions: { canBackups: true, canService: false, superadmin: false } };
    assert.equal(openServiceWindow('backups'), false);
  } finally {
    adminState.currentUser = prevUser;
  }
});
