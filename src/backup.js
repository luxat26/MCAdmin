import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { db, allRegistrations, audit } from './db.js';
import { COLUMNS } from './fields.js';
import { toCSV } from './exporters.js';
import { getDriveBackupPublicStatus, uploadBackupToDrive } from './services/drive-backup.service.js';

const NAME_RE = /^\d{4}-\d{2}-\d{2}_\d{6}(-[a-z]+)?$/;
const FILE_RE = /^(database\.sqlite|registrace\.csv|registrace\.json)$/;

const pad = (n) => String(n).padStart(2, '0');

export function createBackup(reason = 'manual') {
  fs.mkdirSync(config.backupDir, { recursive: true });
  const d = new Date();
  const name = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${reason}`;
  const dir = path.join(config.backupDir, name);
  fs.mkdirSync(dir, { recursive: true });

  // 1) Kompletní konzistentní kopie databáze (lze z ní vše obnovit).
  const dbFile = path.join(dir, 'database.sqlite');
  db.exec(`VACUUM INTO '${dbFile.replace(/'/g, "''")}'`);

  // 2) CSV + 3) JSON – čitelné, normované formáty registrací.
  const rows = allRegistrations();
  const cols = [{ key: 'id', label: 'ID' }, ...COLUMNS];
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

  audit({ actor: 'Systém', action: 'backup', note: `Záloha ${name} (${rows.length} registrací)` });
  pruneBackups();
  return name;
}

export function pruneBackups() {
  if (!fs.existsSync(config.backupDir)) return;
  const limit = Date.now() - config.backupRetentionDays * 86400_000;
  for (const name of fs.readdirSync(config.backupDir)) {
    if (!NAME_RE.test(name)) continue;
    const [y, m, d] = name.slice(0, 10).split('-').map(Number);
    if (new Date(y, m - 1, d).getTime() < limit) fs.rmSync(path.join(config.backupDir, name), { recursive: true, force: true });
  }
}

export function listBackups() {
  if (!fs.existsSync(config.backupDir)) return [];
  return fs
    .readdirSync(config.backupDir)
    .filter((n) => NAME_RE.test(n))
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
  if (!NAME_RE.test(name) || !FILE_RE.test(file)) return null;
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

export function scheduleDailyBackup() {
  const next = new Date();
  next.setHours(config.backupHour, 0, 0, 0);
  if (next <= new Date()) next.setDate(next.getDate() + 1);
  setTimeout(() => {
    createBackupWithDriveSync('auto')
      .then(({ name }) => console.log(`[záloha] vytvořena ${name}`))
      .catch((e) => console.error('[záloha] chyba:', e));
    scheduleDailyBackup();
  }, next - Date.now()).unref?.();
  return next;
}
