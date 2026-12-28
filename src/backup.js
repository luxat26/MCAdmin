import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { db, allRegistrations, audit } from './db.js';
import { COLUMNS } from './fields.js';
import { backupAnchor, backupDelay, isBackupDue, isBackupName, nextBackupTime, parseBackupTime } from './domain/backup-policy.js';
import { toCSV } from './exporters.js';
import { getDriveBackupPublicStatus, uploadBackupToDrive } from './services/drive-backup.service.js';

const FILE_RE = /^(database\.sqlite|registrace\.csv|registrace\.json)$/;
/** Rozpracovaná záloha; název zálohy dostane až hotová. */
const PARTIAL_PREFIX = '.partial-';
const HOUR_MS = 3600_000;

const pad = (n) => String(n).padStart(2, '0');

/** Důvod do názvu složky: jen a-z, 0-9 a pomlčky. */
const cleanReason = (reason) => String(reason).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'manual';

/** Přejmenuje hotovou zálohu na první volný název (víc záloh ve stejné sekundě, i z jiného procesu). */
function publishBackup(partialDir, baseName) {
  for (let n = 1; ; n++) {
    const name = n === 1 ? baseName : `${baseName}-${n}`;
    const target = path.join(config.backupDir, name);
    if (fs.existsSync(target)) continue;
    try {
      fs.renameSync(partialDir, target);
      return name;
    } catch (err) {
      if (!fs.existsSync(target)) throw err;
    }
  }
}

export function createBackup(reason = 'manual') {
  fs.mkdirSync(config.backupDir, { recursive: true });
  const d = new Date();
  const baseName = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${cleanReason(reason)}`;
  const dir = path.join(config.backupDir, `${PARTIAL_PREFIX}${baseName}-${crypto.randomBytes(6).toString('hex')}`);
  let name;
  let count;
  try {
    fs.mkdirSync(dir);
    count = writeBackupFiles(dir, d);
    name = publishBackup(dir, baseName);
  } catch (err) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw err;
  }

  audit({ actor: 'Systém', action: 'backup', note: `Záloha ${name} (${count} registrací)` });
  pruneBackups();
  return name;
}

/** Zapíše obsah zálohy do složky a vrátí počet registrací. */
function writeBackupFiles(dir, d) {
  // 1) Kompletní konzistentní kopie databáze (lze z ní vše obnovit).
  const dbFile = path.join(dir, 'database.sqlite');
  db.exec(`VACUUM INTO '${dbFile.replace(/'/g, "''")}'`);
  // OAuth refresh token is runtime-only; never include it in downloadable backup snapshots.
  const snapshot = new DatabaseSync(dbFile);
  try {
    snapshot.exec('PRAGMA secure_delete = ON');
    const configRow = snapshot.prepare("SELECT value FROM kv WHERE key = 'drive_backup_config'").get();
    if (configRow) {
      const driveConfig = JSON.parse(configRow.value);
      driveConfig.refreshToken = '';
      snapshot.prepare("UPDATE kv SET value = ? WHERE key = 'drive_backup_config'").run(JSON.stringify(driveConfig));
    }
    const statusRow = snapshot.prepare("SELECT value FROM kv WHERE key = 'drive_backup_status'").get();
    if (statusRow) {
      const driveStatus = JSON.parse(statusRow.value);
      driveStatus.lastUploadOk = false;
      driveStatus.lastUploadError = 'Po obnově zálohy znovu připojte Google Disk.';
      snapshot.prepare("UPDATE kv SET value = ? WHERE key = 'drive_backup_status'").run(JSON.stringify(driveStatus));
    }
    snapshot.exec('VACUUM');
  } finally {
    snapshot.close();
  }

  // 2) CSV + 3) JSON – čitelné, normované formáty registrací.
  const rows = allRegistrations();
  const cols = [{ key: 'id', label: 'ID' }, { key: 'form_id', label: 'form_id' }, { key: 'seq_id', label: 'seq_id' }, ...COLUMNS];
  fs.writeFileSync(path.join(dir, 'registrace.csv'), toCSV(cols, rows));
  fs.writeFileSync(
    path.join(dir, 'registrace.json'),
    JSON.stringify(
      {
        exported_at: d.toISOString(),
        event: config.eventName,
        columns: cols.map((c) => ({ key: c.key, label: c.label, type: c.type ?? 'integer' })),
        count: rows.length,
        registrations: rows.map((r) => Object.fromEntries(cols.map((c) => [c.key, r[c.key]]))),
      },
      null,
      2
    )
  );
  return rows.length;
}

/** Smaže zálohy starší než BACKUP_RETENTION_DAYS; složky s cizím obsahem a zálohy do 1 hodiny nechá být. */
function pruneBackups() {
  if (!(config.backupRetentionDays > 0)) return;
  const maxAge = Math.max(HOUR_MS, config.backupRetentionDays * 24 * HOUR_MS);
  for (const entry of fs.readdirSync(config.backupDir, { withFileTypes: true })) {
    const createdAt = parseBackupTime(entry.name.startsWith(PARTIAL_PREFIX) ? entry.name.slice(PARTIAL_PREFIX.length) : entry.name);
    if (!entry.isDirectory() || !createdAt || Date.now() - createdAt.getTime() < maxAge) continue;
    const dir = path.join(config.backupDir, entry.name);
    try {
      const onlyBackupFiles = fs.readdirSync(dir).every((f) => FILE_RE.test(f.replace(/-(journal|wal|shm)$/, '')));
      if (onlyBackupFiles) fs.rmSync(dir, { recursive: true, force: true });
    } catch (err) {
      console.error(`[záloha] starou zálohu ${entry.name} nelze smazat:`, err.message);
    }
  }
}

export function listBackups() {
  if (!fs.existsSync(config.backupDir)) return [];
  return fs
    .readdirSync(config.backupDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && isBackupName(entry.name))
    .map((entry) => entry.name)
    .sort()
    .reverse()
    .map((name) => {
      const dir = path.join(config.backupDir, name);
      const files = fs
        .readdirSync(dir)
        .filter((f) => FILE_RE.test(f))
        .map((f) => ({ name: f, size: fs.statSync(path.join(dir, f)).size }));
      return { name, files, size: files.reduce((a, f) => a + f.size, 0) };
    });
}

export function backupFilePath(name, file) {
  if (!isBackupName(name) || !FILE_RE.test(file)) return null;
  const p = path.join(config.backupDir, name, file);
  return fs.existsSync(p) ? p : null;
}

/**
 * Creates a local backup and optionally uploads it to Google Drive when connected and autoUpload is enabled.
 * @param {string} [reason='manual']
 * @returns {Promise<{ name: string, drive: object|null }>}
 */
export async function createBackupWithDriveSync(reason = 'manual') {
  const name = createBackup(reason);
  if (process.env.NODE_ENV === 'test') {
    return { name, drive: { ok: false, skipped: true, reason: 'Testovací režim.' } };
  }
  let drive = null;
  try {
    const status = getDriveBackupPublicStatus();
    if (status.connected && status.autoUpload) {
      drive = await uploadBackupToDrive(name);
    } else {
      drive = {
        ok: false,
        skipped: true,
        reason: !status.connected ? 'Google Disk není připojen.' : 'Automatické nahrávání je vypnuto.'
      };
    }
  } catch (err) {
    drive = { ok: false, error: err?.message || String(err) };
  }
  return { name, drive };
}

/**
 * Naplánuje denní zálohu na nejbližší BACKUP_HOUR.
 * @param {Date} [lastRun] Termín právě spuštěné zálohy – časovač se může ozvat o chvilku dřív.
 * @returns {Date} Čas další zálohy
 */
export function scheduleDailyBackup(lastRun = new Date(0)) {
  const now = new Date();
  const next = nextBackupTime(config.backupHour, backupAnchor(now, lastRun));
  setTimeout(() => {
    if (!isBackupDue(next, new Date())) {
      scheduleDailyBackup();
      return;
    }
    createBackupWithDriveSync('auto')
      .then(({ name }) => console.log(`[záloha] vytvořena ${name}`))
      .catch((e) => console.error('[záloha] chyba:', e));
    scheduleDailyBackup(next);
  }, backupDelay(next, now)).unref?.();
  return next;
}
