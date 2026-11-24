import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync, execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = process.env.TEST_PORT || '3456';
const TEST_BASE_URL = `http://127.0.0.1:${PORT}`;
const DB_PATH = path.join(ROOT, 'data', 'test-runner.db');
const BACKUP_DIR = path.join(ROOT, 'data', 'test-backups');

const testEnv = {
  ...process.env,
  PORT,
  DB_PATH,
  BACKUP_DIR,
  DISABLE_SHEETS_SYNC: '1',
  ALLOW_DEV_LOGIN: '1',
  TICKETS_API_TOKEN: 'test-tickets-api-token-0123456789abcdef',
  TEST_BASE_URL,
  NODE_ENV: 'test',
};

process.env.PORT = PORT;
process.env.DB_PATH = DB_PATH;
process.env.BACKUP_DIR = BACKUP_DIR;
process.env.DISABLE_SHEETS_SYNC = '1';
process.env.ALLOW_DEV_LOGIN = '1';
process.env.TICKETS_API_TOKEN = 'test-tickets-api-token-0123456789abcdef';
process.env.TEST_BASE_URL = TEST_BASE_URL;
process.env.NODE_ENV = 'test';

/**
 * Bezpečně vyčistí dočasné databázové soubory s opakovaným pokusem pro Windows file-lock.
 */
async function cleanupDbFiles(targetDbPath) {
  const files = [targetDbPath, `${targetDbPath}-wal`, `${targetDbPath}-shm`];
  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        fs.rmSync(file, { force: true });
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  }
}

/**
 * Ukončí proces serveru včetně jeho potomků (na Windows pomocí taskkill).
 */
function stopProcess(proc) {
  if (!proc || proc.killed || proc.exitCode !== null) return;
  try {
    if (process.platform === 'win32' && proc.pid) {
      execFileSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      proc.kill('SIGTERM');
    }
  } catch {
    try {
      proc.kill('SIGKILL');
    } catch {
      // ignorovat případnou chybu při již ukončeném procesu
    }
  }
}

/**
 * Aktivní healthcheck smyčka čekající na nastartování serveru.
 */
async function waitForServer(baseUrl, proc, maxWaitMs = 10000) {
  const started = Date.now();
  while (Date.now() - started < maxWaitMs) {
    if (proc.exitCode !== null) {
      throw new Error(`Testovací server se neočekávaně ukončil s kódem ${proc.exitCode}`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/config`);
      if (res.status === 200) return;
    } catch {
      // Server ještě nepřijímá spojení
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Testovací server nenaběhl do ${maxWaitMs} ms na adrese ${baseUrl}`);
}

/**
 * Nastaví v testovací databázi výchozí fixtures potřebné pro HTTP testy.
 */
async function setupFixtures(targetDbPath) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(targetDbPath);
  try {
    db.exec(`
      UPDATE forms SET title = 'Mission Camp 2026', layout_mode = 'steps' WHERE id = 1;

      INSERT INTO users (id, email, name, role, status, is_test, columns, can_edit, can_delete, can_export, can_stats, can_email, can_create, can_sync, can_backups, can_audit, created_at)
      VALUES (1, 'superadmin@test.local', 'Test Superadmin', 'superadmin', 'active', 1, '[]', 1, 1, 1, 1, 1, 1, 1, 1, 1, datetime('now'))
      ON CONFLICT(email) DO UPDATE SET name = excluded.name, role = excluded.role, status = excluded.status, is_test = 1;

      INSERT INTO users (id, email, name, role, status, is_test, columns, can_edit, can_delete, can_export, can_stats, can_email, can_create, can_sync, can_backups, can_audit, created_at)
      VALUES (2, 'pepik@test.local', 'Pepík Admin', 'admin', 'active', 1, '["first_name","last_name","email","phone","church_association","participant_group"]', 1, 0, 0, 0, 0, 1, 1, 0, 0, datetime('now'))
      ON CONFLICT(email) DO UPDATE SET name = excluded.name, role = excluded.role, status = excluded.status, is_test = 1;
    `);
  } finally {
    db.close();
  }
}

/**
 * Deterministicky rekurzivně najde všechny *.test.js soubory v adresáři.
 */
function findTestFiles(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...findTestFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.test.js')) {
      files.push(fullPath);
    }
  }
  return files.sort();
}

async function main() {
  fs.mkdirSync(path.join(ROOT, 'data'), { recursive: true });
  await cleanupDbFiles(DB_PATH);

  let serverProc = null;
  let exitCode = 1;

  const onSignal = () => {
    stopProcess(serverProc);
    cleanupDbFiles(DB_PATH).finally(() => process.exit(130));
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  try {
    serverProc = spawn(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'src', 'server.js')],
      {
        cwd: ROOT,
        env: testEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );

    let serverLogs = '';
    serverProc.stdout.on('data', (d) => { serverLogs += d.toString(); });
    serverProc.stderr.on('data', (d) => { serverLogs += d.toString(); });

    await waitForServer(TEST_BASE_URL, serverProc);
    await setupFixtures(DB_PATH);

    const cliArgs = process.argv.slice(2);
    const userFiles = cliArgs.filter((a) => a.endsWith('.test.js'));
    const userFlags = cliArgs.filter((a) => !a.endsWith('.test.js'));
    const allFoundFiles = findTestFiles(path.join(ROOT, 'test'));
    const targetFiles = userFiles.length > 0 ? userFiles : allFoundFiles;

    const testArgs = [
      '--disable-warning=ExperimentalWarning',
      '--test',
      '--test-concurrency=1',
      ...userFlags,
      ...targetFiles,
    ];

    const result = spawnSync(process.execPath, testArgs, {
      cwd: ROOT,
      env: testEnv,
      stdio: 'inherit',
    });

    exitCode = result.status ?? (result.error ? 1 : 0);
  } catch (err) {
    console.error('Chyba testovacího runneru:', err.message);
    exitCode = 1;
  } finally {
    stopProcess(serverProc);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await cleanupDbFiles(DB_PATH);
    fs.rmSync(BACKUP_DIR, { recursive: true, force: true });
  }

  process.exit(exitCode);
}

main();
